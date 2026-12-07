# Time Manager API

Backend de l'application de gestion du temps **Trinity Market**.
103 endpoints, FastAPI, PostgreSQL 16, Redis, JWT et connexion Microsoft.

> Service `server/` du monorepo Time Manager (Epitech T-DEV-700).
> Le proxy nginx route `/api` vers ce service (préfixe retiré : `/api/v1/x` → `/v1/x`).

## Démarrage

Prérequis : Docker Desktop. Depuis la racine du dépôt :

```bash
./start.sh --back
```

En mode dev, le script lance aussi `scripts.seed_dev` (mots de passe des comptes de démo).
En prod (`./start.sh prod --back`), le lancer à la main : `docker compose exec api python -m scripts.seed_dev`.

- API : http://localhost:8080/api/v1
- Documentation interactive : http://localhost:8080/api/docs
- Schéma OpenAPI : http://localhost:8080/api/openapi.json

Le schéma de référence `db/trinity_market_db-4.sql` est monté tel quel dans
PostgreSQL au premier démarrage. Il n'est jamais modifié par l'application.

## Comptes de démonstration

Mot de passe commun : `MotDePasse!2026`

| Email | Profil | Périmètre |
|---|---|---|
| `superadmin@trinity-market.example` | SUPER_ADMIN | administration |
| `pdg@trinity-market.example` | CEO | tous les KPI et pointages |
| `hugo.bernard@trinity-market.example` | DIRECTOR | département IT |
| `sofia.lopez@trinity-market.example` | MANAGER | équipe IT — Plateforme |
| `karim.benali@trinity-market.example` | MANAGER | équipe Service Client — N1 |
| `nadia.roux@trinity-market.example` | HR | soldes de congés |
| `lea.dubois@trinity-market.example` | EMPLOYEE | son propre périmètre |

Sans `seed_dev`, aucun mot de passe ne fonctionne : les hashes du fichier SQL
sont des placeholders.

## Tests

PostgreSQL doit tourner sur localhost:5432 (`./start.sh` à la racine l'expose en mode dev). Depuis `server/` :

```bash
uv sync
uv run pytest
```

La base `time_manager_test` est créée et initialisée automatiquement à partir du
schéma de référence, puis chaque test s'exécute dans une transaction annulée.

## Connexion Microsoft

Par défaut `MS_AUTH_MODE=fake` : aucun tenant n'est nécessaire, et les tests
restent autonomes. Le flux réel s'active avec :

```env
ENV=production
MS_AUTH_MODE=real
MS_CLIENT_ID=<application (client) id>
MS_TENANT_ID=<tenant id>
MS_REDIRECT_URI=<redirect uri enregistrée>
MS_CLIENT_SECRET=<secret, si client confidentiel>
```

Créer l'application dans [Entra ID](https://entra.microsoft.com) →
*App registrations*. Le compte est retrouvé **uniquement par `oid`** ; aucune
liaison automatique par email. Un compte non lié reçoit
`403 AUTH_MICROSOFT_NOT_LINKED` et doit passer par `POST /v1/auth/microsoft/link`.

Guide pas à pas (portail, variables, liaison, dépannage) :
[`docs/microsoft-setup.txt`](docs/microsoft-setup.txt).

## Points d'exploitation

- **Sessions** : access token JWT de 15 minutes, refresh token opaque de 8 heures
  (durée absolue de la session). `POST /v1/auth/refresh` fait tourner le refresh
  token à chaque appel : un token déjà consommé est refusé
  (`401 REFRESH_TOKEN_REUSED`). Le frontend doit donc stocker le nouveau token
  renvoyé à chaque rafraîchissement.
- Les sessions vivent dans Redis (seul le hash du refresh token est stocké).
  **Redis indisponible = authentification fermée** (`503`), comportement volontaire.
- `POST /v1/auth/logout` révoque réellement le token et son refresh token.
- Réinitialiser la base : `./stop.sh --reset` à la racine, puis `./start.sh --back` et `seed_dev`.
- Variables : voir `.env.example`.
