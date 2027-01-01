#!/usr/bin/env bash
# Mise à jour d'un environnement sur le serveur (TM-108), lancée par la CD après la copie des
# fichiers de lancement dans le dossier de déploiement (par défaut /opt/time-manager).
#
#   deploy/deploy.sh preprod sha-1a2b3c4      préproduction : image du dernier commit de dev
#   deploy/deploy.sh production 0.1.0         production : version publiée (fichier VERSION)
#   deploy/deploy.sh production 0.1.0 --rollback   retour arrière : sans migration de la base
#
# Le .env du dossier (jamais versionné) contient la configuration du serveur : PROXY_PORT,
# POSTGRES_PASSWORD, JWT_SECRET… Avec DOMAIN, le serveur passe en HTTPS (TM-106). Voir docs/deploiement.md.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ $# -lt 2 ] || [ $# -gt 3 ] || [ "${3:---rollback}" != --rollback ]; then
  echo "Usage : $0 <preprod|production> <tag> [--rollback]" >&2
  exit 1
fi
environnement=$1
export TAG=$2
rollback=${3:-}
export IMAGE_PREFIX=${IMAGE_PREFIX:-ghcr.io/master-epitech}

# Un projet docker compose par environnement : préprod et prod peuvent tourner sur la même machine
compose=(docker compose -p "time-manager-$environnement" -f docker-compose.yml -f docker-compose.images.yml)
domaine=$(sed -n 's/^DOMAIN=//p' .env)
if [ -n "$domaine" ]; then
  compose+=(-f docker-compose.https.yml)
fi

echo "Déploiement de $IMAGE_PREFIX/*:$TAG en $environnement"
"${compose[@]}" pull
# Migrations Alembic (TM-129) avant de remplacer l'API : si elles échouent, le déploiement s'arrête
# et l'ancienne version reste en ligne. Une ancienne image ne connaît pas les migrations récentes.
if [ -z "$rollback" ]; then
  "${compose[@]}" run --rm -T api alembic upgrade head
fi
# Premier certificat Let's Encrypt (TM-106) : certbot prend le port 80 le temps de la demande. En cas
# d'échec, l'ancien proxy redémarre et le déploiement s'arrête.
if [ -n "$domaine" ] &&
  ! "${compose[@]}" run --rm -T --entrypoint test certbot -e "/etc/letsencrypt/live/$domaine/fullchain.pem"; then
  "${compose[@]}" stop proxy
  if ! "${compose[@]}" run --rm -T -p 80:80 --entrypoint certbot certbot certonly --standalone \
    --non-interactive --agree-tos --register-unsafely-without-email --cert-name "$domaine" -d "$domaine"; then
    "${compose[@]}" start proxy
    exit 1
  fi
fi
"${compose[@]}" up -d --remove-orphans --wait
# La configuration nginx est un fichier monté que la copie vient de remplacer : un proxy déjà
# lancé garderait l'ancienne version
"${compose[@]}" up -d --force-recreate --no-deps proxy

# En préproduction, mots de passe des comptes de démonstration (MotDePasse!2026)
if [ "$environnement" = preprod ]; then
  "${compose[@]}" exec -T api python -m scripts.seed_dev >/dev/null
fi

docker image prune -f >/dev/null
"${compose[@]}" ps
