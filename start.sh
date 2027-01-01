#!/usr/bin/env bash
# Lance Time Manager avec Docker (TM-110). Arrêt : ./stop.sh
#
#   ./start.sh            développement : front en rechargement automatique, base et Redis ouverts sur le PC
#   ./start.sh prod       production : images construites depuis le code
#   ./start.sh images     production à partir des images publiées sur ghcr.io (TM-33)
#
# Options :
#   --logs       suit les journaux après le démarrage (Ctrl+C pour quitter, l'application continue)
#   -h, --help   affiche cette aide
set -euo pipefail

# Fonctionne depuis n'importe quel dossier
cd "$(dirname "$0")"

usage() { sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; }

mode=dev
logs=false
for arg in "$@"; do
  case $arg in
    dev | prod | images) mode=$arg ;;
    --back) ;; # ancienne option : l'API démarre désormais toujours
    --logs) logs=true ;;
    -h | --help) usage; exit 0 ;;
    *) echo "Argument inconnu : $arg" >&2; usage >&2; exit 1 ;;
  esac
done

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker n'est pas installé : https://docs.docker.com/get-docker/" >&2
  exit 1
fi
if ! docker compose version >/dev/null 2>&1; then
  echo "« docker compose » (v2) est introuvable : mettez Docker à jour." >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "Docker ne répond pas : lancez Docker Desktop (ou le service docker) puis réessayez." >&2
  exit 1
fi

if [ ! -f .env ]; then
  cp .env.example .env
  echo "Fichier .env créé à partir de .env.example."
else
  # Un .env créé avant l'ajout d'une variable obligatoire (REDIS_PASSWORD…) : on la complète
  # avec la valeur de développement, sans toucher aux lignes existantes
  while IFS= read -r ligne; do
    cle=${ligne%%=*}
    if ! grep -q "^$cle=" .env; then
      [ -n "$(tail -c1 .env)" ] && echo >> .env
      echo "$ligne" >> .env
      echo "Variable $cle ajoutée à .env (valeur de .env.example)."
    fi
  done < <(grep -E '^[A-Z_]+=' .env.example)
fi

compose=(docker compose -f docker-compose.yml)
case $mode in
  dev) compose+=(-f docker-compose.dev.yml) ;;
  images) compose+=(-f docker-compose.images.yml) ;;
esac

echec() {
  {
    echo
    echo "Échec du démarrage. Pistes :"
    echo "  - port déjà utilisé (8080, et en dev 5432 et 6379) : changer PROXY_PORT, DB_PORT ou REDIS_PORT dans .env, ou arrêter l'autre programme"
    if [ "$mode" = images ]; then
      echo "  - images introuvables : elles sont publiées par la CD après un merge sur main ; si elles sont privées, docker login ghcr.io"
    fi
    echo "  - journaux : ${compose[*]} logs"
  } >&2
  exit 1
}

echo "Démarrage de Time Manager (mode $mode)..."

# Toujours reconstruire (rapide grâce au cache) : dev et prod partagent le nom d'image
# time-manager-client, réutiliser l'image existante lancerait celle de l'autre mode.
if [ "$mode" != images ]; then
  "${compose[@]}" build || echec
fi

# Migrations Alembic (TM-129) : le SQL de référence ne joue que sur une base neuve, une base
# existante reçoit ici les nouvelles colonnes
"${compose[@]}" run --rm -T api alembic upgrade head || echec

# Le front repart d'un conteneur neuf, supprimé avec ses volumes anonymes (node_modules et .next
# du mode dev) : sinon docker compose les réutiliserait (dépendances périmées après un changement
# de package.json, ou celles de l'autre mode) et les laisserait s'accumuler.
# Le proxy aussi : sa configuration est un fichier monté, et après un git pull qui la modifie,
# un conteneur existant garderait l'ancienne version.
"${compose[@]}" rm --stop --force -v client proxy >/dev/null 2>&1 || true

# --wait rend la main quand la base et Redis sont prêts et que les autres services tournent
"${compose[@]}" up -d --wait || echec

# --wait ne voit pas un service qui plante en boucle (le front et le proxy n'ont pas de
# healthcheck) : on vérifie quelques secondes plus tard qu'aucun ne redémarre ni ne s'est arrêté
sleep 3
if [ -n "$("${compose[@]}" ps -q --status restarting --status exited)" ]; then
  {
    echo
    echo "Un service ne démarre pas :"
    "${compose[@]}" ps -a --status restarting --status exited --format '  {{.Service}} : {{.Status}}'
  } >&2
  echec
fi

# En dev, mots de passe des comptes de démonstration : le SQL de référence ne contient que des
# placeholders. Relançable sans risque (remet seulement MotDePasse!2026 sur les comptes existants).
seed=false
if [ "$mode" = dev ]; then
  if "${compose[@]}" exec -T api python -m scripts.seed_dev >/dev/null; then
    seed=true
  else
    echo "Attention : comptes de démonstration non initialisés (voir server/README.md)." >&2
  fi
fi

# Port réellement publié par le proxy (PROXY_PORT du shell ou de .env, 8080 par défaut)
published=$("${compose[@]}" port proxy 80 2>/dev/null || true)
port=${published##*:}
port=${port:-8080}

echo
echo "Time Manager est lancé (mode $mode) :"
echo "  Application   http://localhost:$port"
echo "  API           http://localhost:$port/api/v1"
echo "  Documentation http://localhost:$port/api/docs"
if $seed; then
  echo "  Comptes       ceux de server/README.md, mot de passe MotDePasse!2026"
fi
if [ "$mode" = dev ]; then
  db=$("${compose[@]}" port db 5432 2>/dev/null || true)
  redis=$("${compose[@]}" port redis 6379 2>/dev/null || true)
  echo "  PostgreSQL    localhost:${db##*:}"
  echo "  Redis         localhost:${redis##*:} (mot de passe : REDIS_PASSWORD de .env)"
  echo "La première page peut mettre quelques secondes à s'afficher (compilation de Next.js)."
fi
echo
echo "Journaux : ${compose[*]} logs -f"
echo "Arrêt :    ./stop.sh"

if $logs; then
  echo
  exec "${compose[@]}" logs -f
fi
