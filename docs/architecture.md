# Architecture · Time Manager

Document de référence de l'architecture technique (TM-88). Les choix décrits ici sont en place dans
le dépôt ; le code du service `api` est en cours de développement.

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

## 1. Vue d'ensemble

```mermaid
flowchart LR
    U["Navigateur<br/>(employé, manager, RH)"]

    subgraph DOCKER["docker compose · un seul point d'entrée : localhost:8080"]
        direction LR
        P["<b>proxy</b><br/>nginx 1.27<br/>reverse proxy"]

        subgraph FRONT["réseau front"]
            C["<b>client</b><br/>Next.js 16 · React 19<br/>TypeScript · :3000"]
        end

        subgraph BACK["réseau back (jamais exposé au navigateur)"]
            A["<b>api</b><br/>FastAPI · Python 3.12<br/>:8000 · à venir"]
            D[("<b>db</b><br/>PostgreSQL 16<br/>26 tables")]
            R[("<b>redis</b><br/>Redis 7<br/>sessions")]
        end
    end

    U -- "HTTP :8080" --> P
    P -- "/ (pages)" --> C
    P -- "/api/v1/…" --> A
    A -- "SQL" --> D
    A -- "jetons de session" --> R
```

| Service | Technologie | Rôle |
| --- | --- | --- |
| `proxy` | nginx 1.27 | Seul port ouvert (8080). `/api/…` vers FastAPI, tout le reste vers Next.js. Ajoute les en-têtes de sécurité. |
| `client` | Next.js 16 (App Router), React 19, TypeScript | Interface web. Appelle l'API par un client unique (`src/lib/api`), avec un mode « données factices » tant que le back n'est pas branché. |
| `api` | FastAPI, Python 3.12, uv | API REST `/api/v1`, conforme au contrat `docs/api/`. Authentification, règles métier, calcul des KPI. *(à venir)* |
| `db` | PostgreSQL 16 | Données métier. Schéma et données de démo : `server/db/trinity_market_db-4.sql`, chargé au premier démarrage. |
| `redis` | Redis 7 | Sessions et jetons de rafraîchissement (TM-98). |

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
server/                Back FastAPI (à venir) + db/ : schéma PostgreSQL et données de démo
proxy/                 configuration nginx (prod et dev)
docs/api/              contrat d'API v1 (collection Postman)
docs/maquettes/        maquettes HTML des 15 écrans
.github/workflows/     CI et miroir vers le dépôt Epitech
```

**Contrat d'API d'abord** : le contrat `docs/api/` a été figé avant le code. Le front le respecte déjà
(types TypeScript, client API, données factices) : brancher le vrai back revient à passer
`NEXT_PUBLIC_API_MOCK=false`, sans modifier les écrans.

Conventions du contrat : JSON en camelCase, base `/api/v1`, authentification `Bearer`,
erreurs `{ error: { code, message, details }, requestId }`, pagination `page` / `page_size`.

## 5. Environnements

| | Développement | Production |
| --- | --- | --- |
| Commande | `docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build` | `docker compose up --build` |
| Front | `next dev`, rechargement automatique (code monté) | serveur autonome Next.js, image légère, utilisateur non-root |
| Base / Redis | exposés sur le PC (5432, 6379) | non exposés |
| API | `uvicorn --reload` | `uvicorn`, 2 workers, utilisateur non-root |

Les variables sont décrites dans `.env.example` ; le fichier `.env` n'est jamais versionné.

## 6. Sécurité

- **Un seul point d'entrée** : seul le proxy est exposé ; la base et Redis sont sur un réseau interne.
- **Authentification** par jeton `Bearer` ; la session expirée (401) renvoie vers la page de connexion.
- **Droits par profil** (employé, manager, RH, direction, administrateur) : menus et pages filtrés côté front,
  vérifiés côté API (403 hors périmètre).
- **Mots de passe** hachés (Argon2id) ; connexion Microsoft liée par l'identifiant Microsoft, jamais par l'email seul.
- **RGPD** : aucune moyenne de groupe sous 3 personnes dans les indicateurs.
- Images Docker sans droits administrateur, en-têtes de sécurité ajoutés par nginx.

## 7. Intégration continue et livraison

```mermaid
flowchart LR
    B["branche feat/…"] -- "pull request" --> CI{"CI GitHub Actions"}
    CI -- "front : lint, types,<br/>tests, build" --> OK
    CI -- "docker : compose,<br/>image du front" --> OK
    CI -- "back : Ruff, pytest" --> OK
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
