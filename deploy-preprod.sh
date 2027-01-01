#!/usr/bin/env bash
# Déploie la préproduction (TM-108) et vérifie qu'elle répond.
#
#   ./deploy-preprod.sh                    relance la CD sur dev : images du dernier commit de dev, puis déploiement
#   ./deploy-preprod.sh --check            vérifie seulement que la préproduction répond
#   ./deploy-preprod.sh --tag sha-1a2b3c4  remet une image déjà publiée, directement par SSH (retour arrière)
#
# Options :
#   --no-wait    lance la CD sans attendre la fin
#   -h, --help   affiche cette aide
#
# Prérequis : gh connecté (droit d'écriture sur le dépôt) et curl ; --tag demande aussi la clé SSH de
# déploiement (PREPROD_SSH_KEY, par défaut ~/.ssh/tm_deploy). Adresse : PREPROD_URL, sinon la variable
# PREPROD_URL de l'environnement GitHub preprod. Voir docs/deploiement.md.
set -euo pipefail

# Fonctionne depuis n'importe quel dossier
cd "$(dirname "$0")"

usage() { sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; }

mode=deploiement
tag=
attendre=true
while [ $# -gt 0 ]; do
  case $1 in
    --check) mode=check ;;
    --tag)
      mode=tag tag=${2:-}
      if [ -z "$tag" ]; then echo "--tag attend un tag publié, par exemple sha-1a2b3c4" >&2; exit 1; fi
      shift ;;
    --no-wait) attendre=false ;;
    -h | --help) usage; exit 0 ;;
    *) echo "Argument inconnu : $1" >&2; usage >&2; exit 1 ;;
  esac
  shift
done

for outil in gh curl; do
  if ! command -v "$outil" >/dev/null 2>&1; then
    echo "$outil est introuvable : installez-le puis réessayez." >&2
    exit 1
  fi
done

url=${PREPROD_URL:-}
if [ -z "$url" ]; then
  url=$(gh variable get PREPROD_URL --env preprod 2>/dev/null || true)
fi
if [ -z "$url" ]; then
  echo "Adresse de la préproduction inconnue : lancer avec PREPROD_URL=http://<serveur> ./deploy-preprod.sh," >&2
  echo "ou créer la variable PREPROD_URL de l'environnement GitHub preprod (Settings → Environments → preprod)." >&2
  exit 1
fi
url=${url%/}

# L'API et le front doivent répondre ; quelques essais, le temps que les conteneurs démarrent
verifier() {
  local reponse code_api corps code_front
  for _ in $(seq 1 10); do
    reponse=$(curl -s --max-time 10 -w '\n%{http_code}' "$url/api/v1/health" || true)
    code_api=${reponse##*$'\n'}
    corps=${reponse%$'\n'*}
    code_front=$(curl -s -L -o /dev/null --max-time 10 -w '%{http_code}' "$url/" || true)
    if [ "$code_api" = 200 ] && [[ $corps == *'"status":"ok"'* ]] && [ "$code_front" = 200 ]; then
      echo "Préproduction en ligne : $url"
      echo "  API   $url/api/v1/health → $corps"
      echo "  front $url/ → $code_front"
      return 0
    fi
    sleep 3
  done
  echo "La préproduction ne répond pas correctement sur $url (API : ${code_api:-aucune réponse}, front : ${code_front:-aucune réponse})." >&2
  return 1
}

case $mode in
  check)
    verifier ;;

  tag)
    cle=${PREPROD_SSH_KEY:-$HOME/.ssh/tm_deploy}
    dossier=${PREPROD_PATH:-/opt/time-manager}
    hote=${url#*://}
    hote=${hote%%[:/]*}
    if [ ! -f "$cle" ]; then
      echo "Clé de déploiement introuvable : $cle (variable PREPROD_SSH_KEY)." >&2
      exit 1
    fi
    echo "Remise de $tag en préproduction sur $hote"
    ssh -i "$cle" -o BatchMode=yes -o StrictHostKeyChecking=yes "deploy@$hote" \
      "bash '$dossier/deploy/deploy.sh' preprod '$tag' --rollback"
    verifier ;;

  deploiement)
    depot=$(gh repo view --json nameWithOwner -q .nameWithOwner)
    commit=$(gh api "repos/$depot/commits/dev" -q .sha)
    # Les identifiants de run croissent : le nouveau run est le premier au-delà du dernier connu
    dernier=$(gh run list --repo "$depot" --workflow CD --limit 1 --json databaseId -q '.[0].databaseId // 0')
    echo "Déploiement de dev (${commit:0:7}) en préproduction par la CD de $depot"
    gh workflow run CD --repo "$depot" --ref dev >/dev/null
    run=
    for _ in $(seq 1 20); do
      run=$(gh run list --repo "$depot" --workflow CD --branch dev --event workflow_dispatch --limit 5 \
        --json databaseId -q "[.[] | select(.databaseId > $dernier)][0].databaseId // empty")
      if [ -n "$run" ]; then break; fi
      sleep 3
    done
    if [ -z "$run" ]; then
      echo "Run de la CD introuvable : voir l'onglet Actions de $depot." >&2
      exit 1
    fi
    echo "Run : https://github.com/$depot/actions/runs/$run"
    if [ "$attendre" = false ]; then exit 0; fi
    echo "Construction des images puis déploiement, environ 5 minutes…"
    # Interroge l'état toutes les 15 s ; une coupure réseau passagère ne vaut pas un échec de la CD
    etat=''
    coupures=0
    for _ in $(seq 1 120); do
      sleep 15
      if ! etat=$(gh run view "$run" --repo "$depot" --json status,conclusion -q '.status + " " + .conclusion' 2>/dev/null); then
        coupures=$((coupures + 1))
        if [ "$coupures" -ge 8 ]; then
          echo "GitHub ne répond plus depuis 2 minutes : suivre le run dans l'onglet Actions." >&2
          exit 1
        fi
        continue
      fi
      coupures=0
      if [[ $etat == completed* ]]; then break; fi
    done
    case $etat in
      "completed success") echo "CD terminée." ;;
      completed*)
        echo "La CD s'est terminée en « ${etat#completed } » : gh run view $run --repo $depot --log-failed" >&2
        exit 1 ;;
      *)
        echo "La CD n'est pas terminée après 30 minutes : voir l'onglet Actions." >&2
        exit 1 ;;
    esac
    verifier ;;
esac
