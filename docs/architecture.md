# Architecture · Time Manager

Document de référence de l'architecture technique (TM-88, TM-118). Les choix décrits ici sont en place
dans le dépôt.

## En bref : une architecture 3-tiers, conteneurisée, derrière un reverse proxy

L'application est découpée en **trois couches indépendantes** (« 3-tiers »), chacune avec un seul rôle :

| Couche | Service | Rôle |
| --- | --- | --- |
| 1. Présentation | Next.js (`client`) | Ce que l'utilisateur voit : les écrans |
| 2. Logique métier | FastAPI (`api`) | Les règles : droits, calcul des heures, KPI, anomalies |
| 3. Données | PostgreSQL (`db`) + Redis (`redis`) | Le stockage : pointages, comptes, sessions |

Une couche ne parle qu'à sa voisine : **le front ne touche jamais à la base**, il passe toujours par
l'**API REST**. Autour de ces couches : un **reverse proxy** nginx, seul point d'entrée, et **Docker**,
qui lance chaque service dans son conteneur en une seule commande.

## Justification des choix d'architecture

- **Un back unique plutôt que des microservices** : à l'échelle de Trinity Market (600 puis plus de
  2 000 salariés), une API bien découpée suffit ; des microservices ajouteraient plusieurs bases et des
  échanges entre services sans bénéfice.
- **Montée en charge** : chaque couche se multiplie indépendamment (plusieurs instances ou workers de
  l'API derrière le proxy) ; la base reste unique.
- **Reverse proxy** : un seul port ouvert, pas de CORS entre front et back, en-têtes de sécurité
  centralisés ; c'est aussi là que se place le HTTPS en production.
- **Redis** : stockage des sessions et des jetons de rafraîchissement, rapide, avec une déconnexion
  effective immédiatement.
- **Deux réseaux Docker** : défense en profondeur ; le front n'a aucun accès direct à la base.

## 1. Modèle C4

L'architecture est décrite avec le **modèle C4**, en trois niveaux de zoom : le **contexte** (qui utilise le
système et avec quoi il échange), les **conteneurs** (les applications et bases qui tournent), puis les
**composants** (les modules à l'intérieur de l'API et du front, et comment ils communiquent).

Légende commune : 🟪 élément du projet · ⬜ élément extérieur · chaque flèche indique **ce qui transite**.

### 1.1 Niveau 1 · Contexte

```mermaid
flowchart TB
    EMP["<b>Employé</b><br/><i>[Personne]</i><br/>Pointe, consulte ses heures"]
    MAN["<b>Manager</b><br/><i>[Personne]</i><br/>Suit son équipe et ses indicateurs"]
    RH["<b>RH / Direction</b><br/><i>[Personne]</i><br/>Gère les comptes et les équipes"]

    TM["<b>Time Manager</b><br/><i>[Système]</i><br/>Pointage, suivi du temps de travail,<br/>indicateurs d'équipe"]

    MS["<b>Microsoft Entra ID</b><br/><i>[Système externe]</i><br/>Comptes Microsoft de l'entreprise"]
    GH["<b>GitHub</b><br/><i>[Système externe]</i><br/>Code, CI/CD, registre d'images ghcr.io"]

    EMP -- "Pointe, consulte<br/>(HTTPS)" --> TM
    MAN -- "Consulte, valide<br/>(HTTPS)" --> TM
    RH -- "Administre<br/>(HTTPS)" --> TM
    TM -- "Connexion Microsoft<br/>(OAuth 2.0 / OpenID Connect + PKCE)" --> MS
    GH -- "Images Docker<br/>publiées et déployées" --> TM

    classDef personne fill:#6b4fbb,stroke:#553c9e,color:#fff
    classDef systeme fill:#e6def8,stroke:#6b4fbb,color:#2a2238
    classDef externe fill:#f4f1fa,stroke:#6f6385,color:#2a2238,stroke-dasharray:4 3
    class EMP,MAN,RH personne
    class TM systeme
    class MS,GH externe
```

### 1.2 Niveau 2 · Conteneurs

```mermaid
flowchart LR
    U["<b>Navigateur</b><br/><i>[Personne]</i><br/>employé, manager, RH"]
    MS["<b>Microsoft Entra ID</b><br/><i>[Système externe]</i>"]

    subgraph TM["Time Manager · docker compose · un seul port ouvert"]
        direction LR
        P["<b>proxy</b><br/><i>[Conteneur : nginx 1.27]</i><br/>Point d'entrée unique,<br/>en-têtes de sécurité"]

        subgraph FRONT["réseau front"]
            C["<b>client</b><br/><i>[Conteneur : Next.js 16, React 19, TypeScript]</i><br/>Écrans selon le rôle"]
        end

        subgraph BACK["réseau back (jamais exposé au navigateur)"]
            A["<b>api</b><br/><i>[Conteneur : FastAPI, Python 3.12]</i><br/>API REST /v1, droits, règles métier, KPI"]
            D[("<b>db</b><br/><i>[Base : PostgreSQL 16]</i><br/>26 tables, fonctions métier")]
            R[("<b>redis</b><br/><i>[Cache : Redis 7]</i><br/>Sessions, jetons, limites")]
        end
    end

    U -- "HTTPS :443 (prod) / HTTP :8080 (dev)" --> P
    P -- "pages · HTTP :3000" --> C
    P -- "/api/v1/… → /v1/…<br/>JSON · HTTP :8000" --> A
    A -- "SQL (psycopg) :5432" --> D
    A -- "sessions, jetons de rafraîchissement,<br/>compteurs de tentatives · :6379" --> R
    A -- "échange du code, clés JWKS<br/>(HTTPS)" --> MS
    U -. "redirection de connexion<br/>(code + PKCE)" .-> MS

    classDef conteneur fill:#e6def8,stroke:#6b4fbb,color:#2a2238
    classDef externe fill:#f4f1fa,stroke:#6f6385,color:#2a2238,stroke-dasharray:4 3
    class P,C,A,D,R conteneur
    class U,MS externe
```

| Conteneur | Technologie | Rôle | Communique avec |
| --- | --- | --- | --- |
| `proxy` | nginx 1.27 | Seul port ouvert. `/api/…` vers l'API, le reste vers le front. En-têtes de sécurité. | navigateur, `client`, `api` |
| `client` | Next.js 16 (App Router), React 19, TypeScript | Interface web ; appelle l'API par un client unique (`src/lib/api`). | `proxy` (le navigateur appelle l'API via le proxy) |
| `api` | FastAPI, Python 3.12, SQLAlchemy, uv | API REST `/v1` conforme au contrat `docs/api/` : authentification, droits, règles métier, KPI. | `db`, `redis`, Microsoft Entra ID |
| `db` | PostgreSQL 16 | Données métier ; schéma et données de démo dans `server/db/`. | `api` uniquement |
| `redis` | Redis 7 | Sessions, jetons de rafraîchissement à usage unique, limite des tentatives de connexion. | `api` uniquement |

### 1.3 Niveau 3 · Composants de l'API

```mermaid
flowchart TB
    IN["Requête HTTP<br/>depuis le proxy"]

    subgraph API["api · FastAPI"]
        direction TB
        MW["<b>main.py</b><br/>Middlewares : identifiant de requête,<br/>CORS, gestion des erreurs"]
        RT["<b>api/routes/</b><br/>14 routeurs : auth, users, teams, clocking,<br/>absences, anomalies, planning, dashboard…"]
        DEPS["<b>api/deps.py</b><br/>Authentification et droits :<br/>utilisateur connecté, profil actif,<br/>périmètre (équipe, département, tout)"]
        SCH["<b>schemas/</b><br/>Validation Pydantic<br/>des entrées et sorties (contrat v1)"]
        SEC["<b>core/security.py</b><br/>Hachage Argon2id, jetons JWT"]
        MSA["<b>core/ms_auth.py</b><br/>Connexion Microsoft :<br/>échange du code, vérification du jeton"]
        RC["<b>core/redis_client.py</b><br/>Sessions, rotation des jetons,<br/>limite des tentatives"]
        DB["<b>db/session.py</b><br/>Accès SQL (SQLAlchemy)"]
        ERR["<b>core/errors.py</b><br/>Format d'erreur unique<br/>{ error: { code, message }, requestId }"]
    end

    PG[("PostgreSQL<br/>tables + fonctions métier<br/>fn_record_clock_event…")]
    RD[("Redis")]
    MS["Microsoft Entra ID"]

    IN --> MW --> RT
    RT -- "valide le corps" --> SCH
    RT -- "« qui appelle et a-t-il le droit ? »" --> DEPS
    DEPS -- "lit la session" --> RC
    DEPS -- "profils et droits" --> DB
    RT -- "connexion, mot de passe" --> SEC
    RT -- "connexion Microsoft" --> MSA
    RT -- "requêtes et fonctions SQL" --> DB
    RT -. "erreurs métier" .-> ERR
    DB --> PG
    RC --> RD
    MSA --> MS
```

**Exemple · pointer son arrivée** : `routes/clocking.py` reçoit la requête → `deps.py` vérifie le jeton
(session dans Redis) et le droit de pointer → la fonction SQL `fn_record_clock_event` enregistre le
pointage avec l'heure du serveur et applique les règles (double pointage refusé) → réponse au format du
contrat, ou erreur au format unique de `errors.py`.

### 1.4 Niveau 3 · Composants du front

```mermaid
flowchart TB
    NAV["Navigateur"]

    subgraph CLIENT["client · Next.js"]
        direction TB
        PAGES["<b>app/</b><br/>Écrans par route : accueil, pointages,<br/>équipe, pilotage, gestion, mon compte"]
        SHELL["<b>components/layout/AppShell</b><br/>Menu selon le profil,<br/>garde « Accès refusé »"]
        SESS["<b>lib/auth/SessionProvider</b><br/>Utilisateur connecté (GET /auth/me),<br/>déconnexion"]
        NAVR["<b>lib/navigation.ts</b><br/>Pages autorisées par profil"]
        MSF["<b>lib/auth/microsoft.ts</b><br/>Connexion Microsoft (PKCE),<br/>page /auth/callback"]
        CLI["<b>lib/api/client.ts</b><br/>Client API unique, typé<br/>sur le contrat (types.ts)"]
        HTTP["<b>lib/api/http.ts + session.ts</b><br/>Jeton Bearer, prolongation<br/>automatique de la session, erreurs"]
        MOCK["<b>lib/api/mock-client.ts</b><br/>Données factices conformes au contrat<br/>(NEXT_PUBLIC_API_MOCK=true)"]
        LIB["<b>lib/*.ts</b><br/>Règles d'affichage testées :<br/>temps, pointage, indicateurs"]
        UI["<b>components/ui/</b><br/>Charte « Lilas Pro » :<br/>boutons, cartes, champs"]
        ERRF["<b>app/error.tsx, not-found.tsx</b><br/>Pages d'erreur"]
    end

    API["api (via le proxy)<br/>/api/v1"]

    NAV --> PAGES
    PAGES --> SHELL
    SHELL --> SESS
    SHELL --> NAVR
    PAGES --> UI
    PAGES --> LIB
    PAGES -- "api.users.list()…" --> CLI
    SESS --> CLI
    MSF --> CLI
    CLI -- "mode réel" --> HTTP
    CLI -- "mode démo" --> MOCK
    HTTP -- "JSON · Authorization: Bearer" --> API
    PAGES -. "erreur inattendue" .-> ERRF
```

**Règle d'or** : aucun écran n'appelle `fetch` directement ; tout passe par `lib/api`, typé sur le contrat.
Changer de back (réel ou données factices) ne touche aucun écran.

## 2. Choix des technologies

Choix fait le 07/10/2026 par une matrice de décision pondérée (10 critères, poids 1 à 3, notes de 1 à 5,
score sur 105), validée par toute l'équipe :

| Couche | Retenu | Score | Écartés | Raison principale |
| --- | --- | --- | --- | --- |
| Serveur | **FastAPI** | 86 | Django 82,5 · Express 73,5 | Python adapté aux calculs d'heures et de KPI, meilleure performance, documentation de l'API générée automatiquement |
| Interface | **React + Next.js** | 82 | Angular 74 · Vue 65 | Expérience de l'équipe, écosystème (graphiques, tests, connexion Microsoft), routage intégré |
| Base | **PostgreSQL** | – | – | Relationnel (heures, équipes, absences), fonctions de date, contraintes d'intégrité |

## 3. Parcours d'une requête : pointer son arrivée

```mermaid
sequenceDiagram
    actor E as Employé
    participant N as nginx (proxy)
    participant F as Next.js (client)
    participant A as FastAPI (api)
    participant DB as PostgreSQL

    E->>N: GET /accueil
    N->>F: transmet
    F-->>E: page d'accueil (bouton « Entrée »)
    E->>N: POST /api/v1/me/clock-events {type: "ENTREE"}<br/>Authorization: Bearer jeton
    N->>A: transmet /v1/me/clock-events (préfixe /api retiré)
    A->>A: vérifie le jeton et le profil
    A->>DB: enregistre le pointage (heure du serveur)
    DB-->>A: OK (ou refus : double pointage)
    A-->>E: 201 pointage enregistré
```

L'heure enregistrée est **toujours celle du serveur** : le navigateur n'envoie que le type de pointage.

## 4. Organisation du code

```
client/                Front Next.js
  src/app/             écrans (une route par dossier), protégés selon le rôle
  src/components/      composants de la charte « Lilas Pro » (ui/) et mise en page (layout/)
  src/lib/api/         client API unique : vraie API ou données factices (NEXT_PUBLIC_API_MOCK)
  src/lib/             règles d'affichage testées (temps, pointage, indicateurs…)
  src/mocks/           données factices conformes au contrat d'API
server/                Back FastAPI (app/) + db/ : schéma PostgreSQL et données de démo
proxy/                 configuration nginx (prod et dev)
docs/api/              contrat d'API v1 (collection Postman)
docs/maquettes/        maquettes HTML des 15 écrans
.github/workflows/     CI et miroir vers le dépôt Epitech
```

**Contrat d'API d'abord** : le contrat `docs/api/` a été figé avant le code. Le front (types TypeScript,
client API, données factices) et le back (un test vérifie chaque route du contrat) le respectent : le front
utilise l'API réelle par défaut, et `NEXT_PUBLIC_API_MOCK=true` le fait tourner sans back, sans modifier
les écrans.

Conventions du contrat : JSON en camelCase, base `/api/v1`, authentification `Bearer`,
erreurs `{ error: { code, message, details }, requestId }`, pagination `page` / `page_size`.

## 5. Environnements

| | Développement | Production |
| --- | --- | --- |
| Commande | `docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build` | `docker compose up --build` |
| Front | `next dev`, rechargement automatique (code monté) | serveur autonome Next.js, image légère, utilisateur non-root |
| Base / Redis | exposés sur le PC seulement (`DB_PORT` 5432, `REDIS_PORT` 6379) | non exposés |
| API | `uvicorn --reload` | `uvicorn`, 2 workers, utilisateur non-root |

Les variables sont décrites dans `.env.example` ; le fichier `.env` n'est jamais versionné.

## 6. Sécurité

- **Un seul point d'entrée** : seul le proxy est exposé ; la base et Redis sont sur un réseau interne.
- **Authentification** par jeton `Bearer` de 15 minutes, prolongé automatiquement par un jeton de
  rafraîchissement à usage unique (Redis) ; si la session ne peut plus être prolongée, retour à la connexion.
- **Droits par profil** (employé, manager, RH, direction, administrateur) : menus et pages filtrés côté front,
  vérifiés côté API (403 hors périmètre).
- **Mots de passe** hachés (Argon2id) ; connexion Microsoft liée par l'identifiant Microsoft, jamais par l'email seul.
- **RGPD** : aucune moyenne de groupe sous 3 personnes dans les indicateurs.
- Images Docker sans droits administrateur.
- **En-têtes de sécurité** ajoutés par nginx en production (TM-113) : `Content-Security-Policy` (tout vient du
  site, `frame-ancestors 'none'`, `object-src 'none'`, `connect-src` limité au site et à
  `login.microsoftonline.com`), `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`,
  `Permissions-Policy`. Compromis : `script-src` garde `'unsafe-inline'`, car les pages Next.js sont
  pré-rendues au build et leurs scripts inline ne peuvent pas porter un nonce par requête ; le retirer
  demanderait un rendu dynamique de toutes les pages. La documentation de l'API (`/api/docs`, `/api/redoc`) a sa
  propre CSP, qui autorise `cdn.jsdelivr.net` (Swagger et ReDoc). `Strict-Transport-Security` est ajouté avec le HTTPS (TM-106).
- **CORS** : en production, l'API refuse de démarrer si `CORS_ORIGINS` contient `*`, est vide ou vise
  `localhost` ; seul le domaine réel est autorisé.
- **CSRF** : risque faible, l'API n'utilise aucun cookie ; le jeton est envoyé dans l'en-tête
  `Authorization`, qu'un autre site ne peut pas ajouter à une requête. Si un cookie de session
  apparaissait un jour : `SameSite=Strict` et un jeton CSRF.
- **Limite de débit** (nginx) sur la connexion, la connexion Microsoft et le changement de mot de passe :
  30 requêtes par minute et par IP, rafale de 10, puis `429` ; en plus de la limite de l'API par email et par IP.

## 7. Intégration continue et livraison

```mermaid
flowchart LR
    B["branche feat/…"] -- "pull request" --> CI{"CI GitHub Actions"}
    CI -- "front : lint, types,<br/>tests, build" --> OK
    CI -- "docker : compose,<br/>image du front" --> OK
    CI -- "back : Ruff, pytest" --> OK
    CI -- "secrets : gitleaks" --> OK
    CI -- "dépendances : npm audit,<br/>pip-audit" --> OK
    OK["✓ checks verts<br/>+ relecture"] -- "squash merge" --> DEV["dev"]
    DEV -- "merge à chaque jalon" --> MAIN["main"]
    MAIN -- "miroir automatique" --> EPI["dépôt Epitech<br/>(noté)"]
```

- **Branches** : une branche par ticket (`feat/TM-xx-…`), pull request vers `dev`, relue par un autre membre,
  mergée en squash. `dev` est fusionnée dans `main` à chaque jalon (follow-up, rendu).
- **CI** (`.github/workflows/ci.yml`) : à chaque PR et push sur `dev` et `main`. Le contrôle Docker et
  celui du back s'activent automatiquement dès que leurs fichiers existent.
- **Miroir** (`.github/workflows/mirror.yml`) : `main` est copiée sur le dépôt Epitech après chaque mise à jour.

## 8. Décisions d'architecture

| Date | Décision | Raison |
| --- | --- | --- |
| 07/10 | FastAPI + Next.js + PostgreSQL | Matrice de décision (section 2) |
| 20/10 | Monorepo client / server / proxy + deux dépôts jumeaux | Actions bloquées sur le dépôt Epitech : on travaille sur un dépôt dédié, copié automatiquement |
| 21/10 | Détection nocturne des anomalies et des sessions incomplètes (16 h) | Règles métier R15 ; calcul côté serveur |
| 11/11 | Contrat d'API v1 figé : camelCase, valeurs métier en français, `/api/v1` | Le front et le back avancent en parallèle |
| 11/11 | Connexion Microsoft dans le MVP | Les comptes Microsoft existants du client (R39) |
| 14/11 | Front avec données factices conformes au contrat | Ne pas bloquer le front en attendant le back |
| 06/12 | docker compose (proxy, client, api, db, redis) + CI GitHub Actions | Lancer tout le projet en une commande, vérifier chaque PR |

**Authentification** : jeton d'accès transmis dans l'en-tête `Authorization: Bearer`, jeton de
rafraîchissement et session conservés dans Redis (TM-98).
