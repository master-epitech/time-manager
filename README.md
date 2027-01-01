# Time Manager

Epitech T-DEV-700. React client, FastAPI server, Postgres, behind a reverse proxy.

## Layout

```
client/   React + Next.js + TypeScript  (npm run dev | build | test)
server/   FastAPI + psycopg          (uv sync, uv run uvicorn app.main:app --reload)
proxy/    nginx reverse proxy config: /api -> server, / -> client
.env.example  the variables every environment needs; copy to .env
```

Each service gets a `Dockerfile.dev` and a `Dockerfile.prod`; `docker-compose.yml`
runs production, `docker-compose.dev.yml` is the development override.

## Run with Docker

The start and stop scripts wrap docker compose: they create `.env` from `.env.example`
if it is missing, build, wait until the database and Redis are ready, and print the URLs.

```
./start.sh                 # development: hot reload, Postgres on 5432 and Redis on 6379 (DB_PORT, REDIS_PORT)
./start.sh prod            # production build
./start.sh images          # production from the images published on ghcr.io
./start.sh --logs          # follow the logs after starting (Ctrl+C leaves the app running)

./stop.sh                  # stop everything, keep the database and Redis data
./stop.sh --reset          # stop and wipe the data (asks first; --yes to skip)
```

On Windows, run them from Git Bash (installed with Git for Windows) or WSL.

`./deploy-preprod.sh` redeploys the preprod server from `dev` and checks it answers
(`--check` to only check, `--tag` to roll back); see `docs/deploiement.md`.

The plain docker compose commands still work:

```
cp .env.example .env          # optional: the same values are used by default
docker compose up --build                                               # production
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build  # development
```

Open http://localhost:8080. The proxy sends `/api` to FastAPI and everything else to
Next.js. The database is created on first start from `server/db/trinity_market_db-4.sql`
(26 tables + demo data); `./stop.sh --reset` (or `docker compose down -v`) wipes it.

`./start.sh` also starts the FastAPI service and, in development, sets the demo passwords
(accounts in `server/README.md`). API docs: http://localhost:8080/api/docs. The front calls the
real API; set `NEXT_PUBLIC_API_MOCK=true` in `.env` to run it on mock data without the back.

## Versions and deployment

`VERSION` holds the semantic version (`MAJOR.MINOR.PATCH`). Every merge on `dev` deploys to
preprod; a merge on `main` with a higher `VERSION` creates the `vX.Y.Z` release and deploys to
production. Details, secrets and server setup: [docs/deploiement.md](docs/deploiement.md).

## Twin repositories

This project lives in two GitHub repositories that must hold exactly the same history:

| Repository | Role |
| --- | --- |
| `rronaldo007/time-manager` (personal) | Where the work happens. Pull requests, GitHub Actions, CI/CD. |
| `EpitechMscProPromo2028/T-DEV-700-LYN-7-1-time_manager-11` (organization) | The one that gets graded. SAML SSO and Actions are locked down there, so it only receives a copy. |

Twin means the same commits, same hashes, same authors and dates, in both places. Nothing
is ever committed on the organization repository directly: everything goes through the
personal one, otherwise the two diverge and the next push fails.

Two mechanisms keep them in sync:

1. **Local git config.** The `origin` remote has two push URLs, the personal repository
   then the organization one. A single `git push` from the laptop lands on both. It needs
   an SSH key authorized for the organization's SAML SSO.
2. **GitHub Actions.** `.github/workflows/mirror.yml` pushes `main` to the organization
   after every push or merge on the personal repository, with the `EPITECH_MIRROR_TOKEN`
   secret. This covers merges done on GitHub that never touch the laptop. Without the
   secret the workflow skips instead of failing.

To set up a clone:

```
git clone git@github.com:rronaldo007/time-manager.git
cd time-manager
git remote set-url --add --push origin git@github.com:rronaldo007/time-manager.git
git remote set-url --add --push origin git@github.com:EpitechMscProPromo2028/T-DEV-700-LYN-7-1-time_manager-11.git
git remote add epitech git@github.com:EpitechMscProPromo2028/T-DEV-700-LYN-7-1-time_manager-11.git
```

Check with `git remote -v`: `origin` must show two `(push)` lines.
