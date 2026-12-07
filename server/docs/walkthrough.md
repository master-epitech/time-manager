# Comprendre le backend

Ce document suit le trajet d'une requête, puis les cinq sujets qu'on te
demandera en soutenance. Chaque section cite les fichiers concernés.

## 1. Le trajet d'une requête

```
HTTP /v1/clock-events?scope=TEAM
  |
  v
app/main.py
  middleware requestId  -> X-Request-ID (ou uuid4)
  CORS                  -> origines de CORS_ORIGINS
  handlers d'erreur     -> { error: { code, message, details }, requestId }
  |
  v
app/api/routes/clocking.py   (router mince)
  dépendance require_scope("POINTAGE_READ")
    -> app/api/deps.py : JWT + Redis + profil actif + features
  |
  v
requête SQL paramétrée (app/db/session.py)
  clock_event + "user" + filtre de périmètre
  |
  v
schéma Pydantic (app/schemas/clocking.py)
  alias camelCase + dates ISO UTC
  |
  v
JSON { data: [...], meta: { page, pageSize, total, totalPages } }
```

Ce découpage est volontairement simple : **router → dépendance → SQL → schéma**.
Pas de couche service séparée, parce que les règles métier lourdes (pointage,
jours ouvrés) vivent déjà dans PostgreSQL.

## 2. Authentification

Fichiers : `app/core/security.py`, `app/core/redis_client.py`,
`app/api/routes/auth.py`, `app/api/deps.py`.

```
POST /auth/login
  rate limit Redis (email + IP)        -> 429 RATE_LIMITED
  SELECT user par email (insensible casse)
  verify Argon2id                      -> 401 INVALID_CREDENTIALS (message identique
                                          pour email inconnu et mauvais mot de passe)
  choisit le profil actif (order_priority)
  sid = uuid4
  Redis: sess:{sid} = {user_id, active_profile_id, refresh_hash}, TTL 8h
         refresh:{sha256(token)} -> sid
  access token HS256 (15 min): sub, sid, jti, iat, exp, iss, aud
  refresh token opaque (48 octets aléatoires, 8h, stocké haché)
  -> { accessToken, refreshToken, tokenType, expiresIn }
```

Pourquoi deux tokens : l'access token est court (15 min) pour limiter la fenêtre
d'un vol, le refresh token est long (8 h) pour éviter de retaper le mot de passe,
et il est **opaque** : ce n'est pas un JWT, donc il ne transporte aucune donnée
et ne peut pas être décodé. Redis ne stocke que son SHA-256.

```
POST /auth/refresh { refreshToken }
  hash = sha256(token)
  refresh:{hash} -> sid ?            sinon 401 INVALID_REFRESH_TOKEN
  déjà dans refresh:used:{hash} ?    -> 401 REFRESH_TOKEN_REUSED
  sess:{sid} existe encore ?         sinon 401 INVALID_REFRESH_TOKEN
  consomme l'ancien, émet un nouveau (rotation à usage unique)
  -> { accessToken, refreshToken, ... }
```

La rotation est le point important : un refresh token ne sert **qu'une fois**.
Si quelqu'un le rejoue, il est refusé. Le nouveau token a la même durée que le
temps restant de la session (8 h absolues), donc se rafraîchir n'étend pas la
session indéfiniment.

À chaque requête protégée (`get_principal`) :

1. décode le JWT (signature, `exp`, `iss`, `aud`) ;
2. lit `sess:{sid}` dans Redis ; absent = `401 SESSION_EXPIRED` ;
3. recharge l'utilisateur (actif, non supprimé) et ses profils ;
4. lit le profil actif dans la session, ses features, l'organisation.

Trois conséquences concrètes :

- **Logout réel** : `DEL sess:{sid}` et suppression du refresh token. Le token
  seul ne suffit plus.
- **Changement de profil instantané** : on met à jour `active_profile_id` dans
  Redis. Aucun nouveau token n'est émis — c'est ce que suppose le contrat.
- **Révocation en masse** : `sessions:{user_id}` contient les `sid`. Le
  changement de mot de passe révoque les autres sessions, la désactivation
  révoque toutes les sessions.

Microsoft : `app/core/ms_auth.py` et les trois routes `/auth/microsoft*`.
Le flux réel valide la signature de l'`id_token` via JWKS, puis `aud`, `iss`,
`exp`, `tid`. Le compte est cherché par `microsoft_oid`, **jamais par email**.
Le mode `fake` accepte un code `fake:<oid>` : il sert aux tests et à la démo
sans tenant Azure, et le démarrage refuse ce mode si `ENV=production`.

## 3. Autorisation (RBAC)

Fichiers : `app/api/deps.py`, puis chaque router.

```
profil actif -> profile_feature -> feature(code, scope)
                                    scope ∈ SELF < TEAM < DEPARTMENT < ALL
```

Le seed contient 45 features. Une famille + un périmètre donnent un code exact :

| Famille | SELF | TEAM | DEPARTMENT | ALL |
|---|---|---|---|---|
| `POINTAGE_READ` | `_OWN` | `_TEAM` | `_DEPT` | `_ALL` |
| `ABSENCE_APPROVE` | — | `_TEAM` | `_DEPT` | `_ALL` |
| `KPI_READ` | `_SELF` | `_TEAM` | `_DEPT` | `_ALL` |

`require_scope(famille)` lit `?scope=`, refuse si le profil actif n'a pas le
code correspondant. `require_codes(...)` couvre les endpoints sans `scope`
(administration, validation).

**Le contrôle objet par objet est la partie qui compte.** Avoir
`POINTAGE_READ_TEAM` ne suffit pas : `scope_user_ids` résout les équipes
réellement managées (`team_manager.end_date IS NULL`) et la requête ajoute
`ce.user_id = ANY(:allowed_users)`. Sans ça, un manager verrait toute
l'organisation — c'est le trou classique (IDOR).

Exemple testé : Sofia manage IT — Plateforme, Léa est en Service Client — N1.
Sofia reçoit `403` si elle tente d'approuver l'absence de Léa
(`tests/test_rbac.py`).

À noter : `SUPER_ADMIN` n'a **pas** les features de lecture métier dans le
seed. Pour voir tous les pointages, c'est le profil `CEO`. C'est voulu par le
jeu de données, pas un bug.

## 4. Le contrat HTTP

Fichier : `app/schemas/common.py`, `app/core/errors.py`.

- **camelCase** : `CamelModel` avec `alias_generator=to_camel`. Les modèles
  Python restent en snake_case ; FastAPI sérialise avec les alias.
- **Dates** : `UtcDateTime` force `...Z` ; les dates restent `YYYY-MM-DD` ;
  les heures `HH:MM`.
- **Pagination** : `{ data, meta: { page, pageSize, total, totalPages } }`,
  `page_size <= 100` (au-delà : `400`).
- **Erreurs** : enveloppe unique avec `requestId`, y compris pour les erreurs
  de validation Pydantic (`details[{field, message}]`).
- **Codes maison** : `POINTAGE_ALREADY_OPEN`, `ABSENCE_OVERLAP`,
  `AUTH_MICROSOFT_NOT_LINKED`, `SESSION_EXPIRED`… Le contrat ne spécifiait que
  `VALIDATION_ERROR` ; cette table est notre choix, documenté ici.

## 5. Le métier

### Pointage

`app/api/routes/clocking.py`. `POST /me/clock-events` n'accepte que `{ type }` :
l'heure est celle du serveur. La machine à états est donc dans
`fn_record_clock_event` (schéma fourni) :

- `ENTREE` alors qu'une entrée est déjà ouverte → `POINTAGE_ALREADY_OPEN` ;
- `SORTIE` sans entrée ouverte → `POINTAGE_NO_OPEN_SESSION`.

Le routeur traduit ces exceptions PostgreSQL en `409`. Les sessions sont lues
dans la vue `v_clock_sessions`, jamais recalculées en Python.

### Absences

`app/api/routes/absences.py`. Une demande :

1. vérifie la plage et l'absence de chevauchement ;
2. insère l'absence ;
3. appelle `fn_generate_absence_days` : jours ouvrés, hors week-ends et jours
   fériés (vue/fonction du schéma) ;
4. si le type est compté et qu'un solde existe, refuse un solde insuffisant.

Les soldes viennent de `v_leave_balances` (`acquis + ajustements - approuvés`).
Approuver une absence ne réécrit pas le solde : la vue le recalcule. Une seule
source de vérité.

## 6. Ce que prouvent les tests

| Fichier | Preuve |
|---|---|
| `test_contract.py` | les 103 opérations du contrat existent dans l'OpenAPI |
| `test_auth.py` | login, logout révocatoire, changement de profil, Microsoft |
| `test_rbac.py` | 401/403, périmètres, absence et pointage hors équipe refusés |
| `test_clocking.py` | machine à états, validation unique, batch, CSV |
| `test_absences.py` | jours ouvrés, chevauchement, double approbation, soldes |
| `test_smoke.py` | pagination, enveloppe d'erreur, dashboards, aucun 500 |

## 7. Questions probables

1. **Pourquoi Redis et pas une colonne `active_profile` ?** Parce qu'un logout
   doit révoquer, et qu'un JWT seul reste valable jusqu'à expiration. Redis
   donne le TTL, la révocation et le rate limit au même endroit.
2. **Pourquoi des requêtes SQL plutôt qu'un ORM complet ?** Le schéma contient
   des vues et des fonctions métier. Les réécrire en Python dupliquerait la
   logique et ses bugs.
3. **Où est vérifié le droit de voir un pointage ?** Dans
   `require_scope` (droit) puis `scope_user_ids` (périmètre réel).
4. **Pourquoi 403 et pas 404 hors périmètre ?** Le contrat montre 403. On
   distingue « inexistant » (404) de « existe mais interdit » (403).
5. **Comment le mot de passe est-il stocké ?** Argon2id, jamais en clair ;
   rehash automatique à la connexion si les paramètres changent.
6. **Que se passe-t-il si Redis tombe ?** L'authentification échoue en 503 :
   on ferme plutôt que de laisser passer.
7. **Comment Microsoft évite-t-il l'usurpation par email ?** Le lookup se fait
   sur `oid`, l'identifiant immuable du tenant, et l'`id_token` est vérifié.
8. **Pourquoi `must_change_password` n'apparaît pas dans `/auth/me` ?** Le
   contrat ne le demande pas. Le champ existe en base.
9. **Le pluriel des jours fériés ?** `fn_is_holiday` gère NATIONAL,
   ENTREPRISE, REGIONAL (selon la région de l'organisation) et les exclusions.
10. **Que se passe-t-il pour un compte `MICROSOFT` sans mot de passe ?** Le
    `CHECK` de la base l'autorise, et `/auth/login` répond `401` : seul le flux
    Microsoft peut ouvrir une session.
11. **Pourquoi un refresh token opaque et pas un JWT ?** Parce qu'il ne sert
    qu'une fois : il est stocké haché dans Redis, tourne à chaque appel, et ne
    transporte aucun claim. Un JWT de refresh resterait décodable et valable
    après rotation.
12. **Pourquoi une rotation à chaque refresh ?** Un refresh token volé ne peut
    pas être rejoué indéfiniment : le premier usage le consomme, le suivant
    reçoit `401 REFRESH_TOKEN_REUSED`. La session, elle, garde une durée
    absolue de 8 h.

## 8. Carte des fichiers

```
app/
  main.py              app, middleware, CORS, handlers
  core/
    config.py          settings + garde-fous production
    errors.py          exceptions + enveloppe {error, requestId}
    security.py        Argon2id, JWT
    redis_client.py    sessions, révocation, rate limit
    ms_auth.py         Microsoft réel + factice
  db/session.py        engine, session, helpers SQL
  api/
    deps.py            Principal, RBAC, périmètres
    router.py          assemblage des routers
    routes/            un fichier par domaine du contrat
  schemas/             modèles Pydantic camelCase
scripts/seed_dev.py    mots de passe de démo + matrice des comptes
tests/                 contrat, auth, RBAC, métier, smoke
```
