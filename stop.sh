#!/usr/bin/env bash
# Arrête Time Manager (TM-110), quel que soit le mode de lancement. Démarrage : ./start.sh
#
#   ./stop.sh             arrête et supprime les conteneurs ; la base et Redis gardent leurs données
#   ./stop.sh --reset     supprime aussi les données de la base et de Redis : au prochain démarrage,
#                         la base est recréée à partir de server/db/trinity_market_db-4.sql
#
# Options :
#   -y, --yes    pas de confirmation avant --reset
#   -h, --help   affiche cette aide
set -euo pipefail

# Fonctionne depuis n'importe quel dossier
cd "$(dirname "$0")"

usage() { sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'; }

reset=false
yes=false
for arg in "$@"; do
  case $arg in
    --reset) reset=true ;;
    -y | --yes) yes=true ;;
    -h | --help) usage; exit 0 ;;
    *) echo "Argument inconnu : $arg" >&2; usage >&2; exit 1 ;;
  esac
done

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker n'est pas installé." >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "Docker ne répond pas : lancez Docker Desktop (ou le service docker) puis réessayez." >&2
  exit 1
fi

# Le nom du projet (time-manager, dans docker-compose.yml) suffit à retrouver les conteneurs,
# quel que soit le mode ; le profil « back » inclut l'API si elle a été lancée.
compose=(docker compose -f docker-compose.yml --profile back)

if $reset; then
  if ! $yes; then
    read -r -p "Supprimer définitivement les données de la base et de Redis ? [o/N] " answer || answer=
    case $answer in
      o | O | oui | y | Y | yes) ;;
      *) echo "Annulé."; exit 0 ;;
    esac
  fi
  "${compose[@]}" down --remove-orphans --volumes
  echo "Time Manager est arrêté, données supprimées."
else
  # rm -v supprime les volumes anonymes du mode dev (node_modules, .next), que « down » laisserait
  # s'accumuler à chaque arrêt, sans toucher aux volumes nommés de la base et de Redis
  "${compose[@]}" rm --stop --force -v
  "${compose[@]}" down --remove-orphans
  echo "Time Manager est arrêté (données conservées)."
fi
