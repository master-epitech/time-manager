# Versions et déploiement · Time Manager

Document de référence de la livraison (TM-33, TM-108) : comment une version est numérotée, publiée
et déployée en préproduction puis en production.

## En bref

```mermaid
flowchart LR
    F["branche feat/TM-xx"] -- "PR + CI verte" --> DEV["dev"]
    DEV -- "CD : images sha-… et preprod" --> PRE["préproduction"]
    DEV -- "PR de livraison<br/>(VERSION augmentée)" --> MAIN["main"]
    MAIN -- "CD : images X.Y.Z et latest,<br/>tag vX.Y.Z + release" --> PROD["production"]
```

| Événement | Images publiées (ghcr.io) | Release | Déploiement |
| --- | --- | --- | --- |
| merge sur `dev` | `sha-xxxxxxx`, `preprod` | non | préproduction, tag `sha-xxxxxxx` |
| merge sur `main` avec une nouvelle `VERSION` | `sha-xxxxxxx`, `X.Y.Z`, `latest` | tag `vX.Y.Z` + release GitHub | production, tag `X.Y.Z` |
| merge sur `main` sans changer `VERSION` | `sha-xxxxxxx` | non | aucun |

Le déploiement suit toujours une CI verte : un code qui ne passe pas les tests n'est jamais publié.

## Le fichier `VERSION`

Une seule ligne à la racine du dépôt, au format [semver](https://semver.org/lang/fr/) `MAJEUR.MINEUR.CORRECTIF` :

| On augmente… | quand… | exemple |
| --- | --- | --- |
| `CORRECTIF` | corrections sans changement visible du contrat | `0.1.0` → `0.1.1` |
| `MINEUR` | nouvelles fonctionnalités, compatibles | `0.1.1` → `0.2.0` |
| `MAJEUR` | changement incompatible (contrat d'API v2, migration de données) | `0.9.0` → `1.0.0` |

- Tant que le projet n'est pas livré, la version reste en `0.x` ; `1.0.0` marque le rendu final.
- On augmente `VERSION` dans la **PR de livraison `dev` → `main`**, pas dans chaque PR de fonctionnalité.
- La CI vérifie le format sur chaque PR, et sur une PR vers `main` que la version est supérieure à
  celle de `main` (job « Version »). C'est ce changement de version qui déclenche la release et le
  déploiement en production.
- La version est inscrite dans les images (étiquette `org.opencontainers.image.version`).

## Environnements GitHub

Deux environnements (Settings → Environments), chacun avec ses propres secrets, pour pouvoir viser
deux serveurs ou deux dossiers d'une même machine :

| Secret | Contenu |
| --- | --- |
| `DEPLOY_HOST` | adresse IP ou nom du serveur |
| `DEPLOY_USER` | utilisateur SSH (membre du groupe `docker`) |
| `DEPLOY_SSH_KEY` | clé privée **dédiée au déploiement** (`ssh-keygen -t ed25519 -C deploy-time-manager`) |
| `DEPLOY_KNOWN_HOSTS` | empreinte du serveur : sortie de `ssh-keyscan -t ed25519 <serveur>` |

Variable facultative de l'environnement : `DEPLOY_PATH` (dossier sur le serveur, `/opt/time-manager`
par défaut). Sans `DEPLOY_HOST`, le job de déploiement est sauté avec une note, sans échouer.

Variables du dépôt (Settings → Secrets and variables → Actions → Variables) :

- `IMAGE_PLATFORMS` : `linux/amd64` par défaut ; `linux/amd64,linux/arm64` pour un serveur ARM.
- `NEXT_PUBLIC_API_MOCK` : `true` par défaut (le front affiche les données factices). À passer à
  `false` quand le front est branché sur l'API ; la valeur est intégrée à l'image au build.

## Préparer un serveur (une fois)

1. Installer Docker et le plugin compose ; créer l'utilisateur de déploiement et l'ajouter au groupe `docker`.
2. Ajouter la clé publique de déploiement dans `~/.ssh/authorized_keys` de cet utilisateur.
3. Créer le dossier et son `.env` (jamais versionné), à partir du `.env.example` du dépôt :
   ```
   sudo mkdir -p /opt/time-manager && sudo chown deploy: /opt/time-manager
   scp .env.example deploy@<serveur>:/opt/time-manager/.env   # puis y changer POSTGRES_PASSWORD, JWT_SECRET, PROXY_PORT…
   ```
   Préproduction et production sur la même machine : deux dossiers (variable `DEPLOY_PATH`) et deux
   `PROXY_PORT` différents ; chaque environnement est un projet compose distinct
   (`time-manager-preprod`, `time-manager-production`).
4. Images : le dépôt est public, mais un paquet ghcr.io peut être privé. Le rendre public
   (Packages → Package settings → Change visibility) ou faire `docker login ghcr.io` sur le serveur
   avec un jeton `read:packages`.

## Ce que fait un déploiement

Le job `deploy` de `.github/workflows/cd.yml` :

1. copie sur le serveur les fichiers de lancement **de la version déployée** (`docker-compose.yml`,
   `docker-compose.images.yml`, `proxy/nginx.conf`, le schéma SQL, `deploy/deploy.sh`) ;
2. lance `deploy/deploy.sh <environnement> <tag>` : `docker compose pull`, `up -d`, recréation du
   proxy (pour relire la configuration nginx), comptes de démonstration en préproduction,
   `docker image prune -f`.

La clé SSH est écrite dans un fichier privé et effacée à la fin ; GitHub masque les secrets dans les
journaux. Un déploiement apparaît dans l'onglet Actions et dans l'environnement GitHub concerné.

Revenir à une version précédente : sur le serveur, `/opt/time-manager/deploy/deploy.sh production 0.1.0`
(toutes les versions publiées restent sur ghcr.io).

## Déployer la préproduction à la main

`./deploy-preprod.sh`, à la racine du dépôt, évite de passer par l'onglet Actions :

| Commande | Effet |
| --- | --- |
| `./deploy-preprod.sh` | relance la CD sur `dev`, attend la fin, puis vérifie l'API et le front |
| `./deploy-preprod.sh --check` | vérifie seulement que la préproduction répond |
| `./deploy-preprod.sh --tag sha-1a2b3c4` | remet une image déjà publiée, par SSH (retour arrière) |
| `./deploy-preprod.sh --no-wait` | lance la CD sans attendre |

Prérequis : `gh` connecté avec un droit d'écriture sur le dépôt, et `curl`. L'adresse vient de la
variable `PREPROD_URL` de l'environnement GitHub `preprod` (ou de la variable d'environnement du même
nom). `--tag` demande aussi la clé de déploiement (`PREPROD_SSH_KEY`, par défaut `~/.ssh/tm_deploy`).

## Hébergement (recherche du 07/12/2026)

Besoin : la stack compose (5 conteneurs, environ 1,5 à 2 Go de RAM par environnement), un accès SSH,
deux environnements, 0 €. Les offres gratuites changent souvent : vérifier avant de s'inscrire.

| Hébergeur | Gratuit | Préprod + prod ? | Points d'attention |
| --- | --- | --- | --- |
| **Oracle Cloud Always Free** | VM Arm A1 : 2 OCPU / 12 Go au total (2 VM de 1 OCPU / 6 Go), 200 Go de disque, 10 To de trafic par mois, sans limite de durée | **Oui** | processeur ARM (images arm64) ; carte bancaire demandée (refus des cartes prépayées ou virtuelles) ; région choisie à l'inscription et définitive ; capacité A1 parfois indisponible ; VM inactive 7 jours récupérable |
| Azure for Students | 100 $ pour 12 mois, sans carte | Une VM payée par le crédit (4 Go ≈ 31 $/mois) | crédit épuisé en 3 mois environ ; les VM gratuites (1 Go) sont trop petites |
| AWS (offre depuis juillet 2025) | 100 à 200 $ de crédits | Oui, pendant 6 mois | compte fermé au bout de 6 mois |
| Google Cloud | 1 e2-micro (1 Go, régions USA) | Non | trop petit, hors UE |
| PaaS : Render, Fly.io, Railway, Northflank, Koyeb | mises en veille, bases qui expirent (Render : 30 jours), 1 service par conteneur | Non | ne lancent pas un docker compose ; Koyeb n'a plus d'offre gratuite |

GitHub Student Pack : le crédit DigitalOcean a disparu (août 2026) ; le pack offre encore Azure
(ci-dessus) et un nom de domaine `.me` ou `.tech` gratuit un an, utile pour le HTTPS.

**Choix proposé : Oracle Cloud Always Free**, seule offre gratuite sans limite de durée avec assez
de mémoire : une VM `VM.Standard.A1.Flex` (1 OCPU, 6 Go) pour la préproduction, une pour la
production, dans une région UE (Paris, Marseille ou Francfort). **Plan B : Azure for Students** (sans
carte, processeur x64), le temps du crédit.

Ce que ce choix implique :

- Images ARM : variable du dépôt `IMAGE_PLATFORMS=linux/amd64,linux/arm64`. Le build arm64 passe par
  l'émulation (QEMU), plus lente ; le dépôt étant public, les runners GitHub `ubuntu-24.04-arm`
  (gratuits) permettraient un build natif si la durée devient gênante.
- Pare-feu : ouvrir 22, 80 et 443 dans la « security list » Oracle (et vérifier le pare-feu de l'image Ubuntu).
- Rester actif : se connecter à la console Oracle au moins une fois par mois (compte inactif 30 jours
  considéré comme abandonné).
- HTTPS (ticket à part) : un domaine du Student Pack (`app.` et `preprod.`) ou `<ip>.sslip.io`,
  avec un certificat Let's Encrypt.

Mise en place :

1. Créer le compte Oracle Cloud (région UE) et les deux VM ; installer Docker et préparer chaque
   serveur (section « Préparer un serveur »).
2. Dans GitHub : environnements `preprod` et `production` avec leurs secrets `DEPLOY_*`, variable
   `IMAGE_PLATFORMS`.
3. Merger sur `dev` : la préproduction se déploie ; PR `dev` → `main` avec `VERSION` augmentée : la
   production se déploie.

Sources (consultées le 07/12/2026) :
[Oracle Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm),
[Oracle FAQ](https://www.oracle.com/cloud/free/faq/),
[Azure for Students](https://azure.microsoft.com/en-us/free/students/),
[AWS Free plan](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html),
[Google Cloud](https://docs.cloud.google.com/free/docs/free-cloud-features),
[GitHub Student Pack](https://education.github.com/pack),
[Render](https://render.com/docs/free),
[runners GitHub](https://docs.github.com/en/billing/concepts/product-billing/github-actions).
