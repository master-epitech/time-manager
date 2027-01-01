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
3. Créer le dossier et son `.env` (jamais versionné), à partir du `.env.production.example` du dépôt
   (`.env.example` en préproduction, qui garde `MS_AUTH_MODE=fake` et n'a pas `ENV=production`) :
   ```
   sudo mkdir -p /opt/time-manager && sudo chown deploy: /opt/time-manager
   scp .env.production.example deploy@<serveur>:/opt/time-manager/.env
   ```
   Puis générer les secrets **sur le serveur**, sans jamais les afficher ni les copier ailleurs, un jeu
   différent par environnement (TM-112) :
   ```
   cd /opt/time-manager
   for cle in POSTGRES_PASSWORD REDIS_PASSWORD JWT_SECRET; do
     sed -i "/^$cle=/d" .env && echo "$cle=$(openssl rand -hex 32)" >> .env
   done
   chmod 600 .env
   ```
   Sans l'un de ces trois secrets, `docker compose` refuse de démarrer (le déploiement échoue avant
   de toucher aux conteneurs). Les seuls secrets hors du serveur sont ceux de GitHub (`DEPLOY_*`).
   Attention : changer `POSTGRES_PASSWORD` après le premier démarrage ne change pas le mot de passe
   d'une base déjà créée (il faut aussi un `ALTER USER` dans PostgreSQL).
   Préproduction et production sur la même machine : deux dossiers (variable `DEPLOY_PATH`) et deux
   `PROXY_PORT` différents ; chaque environnement est un projet compose distinct
   (`time-manager-preprod`, `time-manager-production`).
4. Images : le dépôt est public, mais un paquet ghcr.io peut être privé. Le rendre public
   (Packages → Package settings → Change visibility) ou faire `docker login ghcr.io` sur le serveur
   avec un jeton `read:packages`.

## HTTPS (TM-106)

Un serveur passe en HTTPS dès que son `.env` contient `DOMAIN=<domaine>` ; sans cette ligne, il reste en
HTTP. Avant de l'ajouter :

1. le domaine pointe vers le serveur (sans domaine à soi : `<ip>.sslip.io`, qui renvoie vers l'IP) ;
2. les ports 80 et 443 sont ouverts et `PROXY_PORT=80` ;
3. `https://<domaine>/auth/callback` est déclarée dans l'application Entra ID (connexion Microsoft).

Au déploiement suivant, `deploy/deploy.sh` ajoute `docker-compose.https.yml` et demande le certificat
Let's Encrypt. Le site est coupé quelques secondes, la première fois seulement : certbot prend le port 80.
Si la demande échoue, l'ancien proxy redémarre et le déploiement s'arrête.

- Le port 80 redirige tout vers `https://<domaine>`, même une visite par l'adresse IP.
- `CORS_ORIGINS` et `MS_REDIRECT_URI` sont déduits de `DOMAIN` ; leurs valeurs dans le `.env` sont ignorées.
- Le service `certbot` renouvelle le certificat avant son expiration, et nginx le relit toutes les 6 h.
- HSTS dure un an : un navigateur déjà venu refuse ensuite le HTTP sur ce domaine.

Contrôle sur le serveur : `docker logs time-manager-production-certbot-1` (vide si tout va bien).

## Ce que fait un déploiement

Le job `deploy` de `.github/workflows/cd.yml` :

1. copie sur le serveur les fichiers de lancement **de la version déployée** (`docker-compose.yml`,
   `docker-compose.images.yml`, `docker-compose.https.yml`, `proxy/`, le schéma SQL, `deploy/deploy.sh`) ;
2. lance `deploy/deploy.sh <environnement> <tag>` : `docker compose pull`, migrations de la base
   (`alembic upgrade head`), `up -d`, recréation du proxy (pour relire la configuration nginx), comptes
   de démonstration en préproduction, `docker image prune -f`.

Si une migration échoue, la CD est rouge et l'ancienne version de l'API reste en ligne. L'ancienne API
tourne quelques secondes sur le nouveau schéma : une migration ajoute, elle ne retire une colonne
qu'une version après celle qui a cessé de la lire.

La clé SSH est écrite dans un fichier privé et effacée à la fin ; GitHub masque les secrets dans les
journaux. Un déploiement apparaît dans l'onglet Actions et dans l'environnement GitHub concerné.

Revenir à une version précédente : sur le serveur,
`/opt/time-manager/deploy/deploy.sh production 0.1.0 --rollback` (toutes les versions publiées restent
sur ghcr.io). `--rollback` laisse la base telle quelle : une ancienne image ne connaît pas les
migrations plus récentes.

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

**Choix retenu : Azure for Students.** L'inscription Oracle a été refusée à la dernière étape (contrôle
anti-fraude) ; Azure for Students s'active avec le compte Epitech, sans carte (100 $ pour 12 mois).

Ce que permet l'abonnement (vérifié le 07/12/2026 avec `az`) :

- Régions autorisées : `switzerlandnorth`, `norwayeast`, `austriaeast`, `germanywestcentral`,
  `spaincentral` (aucune en France).
- Petites VM proposées : seulement `Standard_B2ats_v2` (2 vCPU, 1 Go) et `Standard_B2als_v2` (2 vCPU,
  4 Go), en `austriaeast` et `spaincentral`. La B1s (750 h gratuites) n'est proposée dans aucune
  région autorisée.
- Quota : 6 vCPU par région.
- Prix (API publique Azure, Linux) : B2ats_v2 ≈ 7,90 $/mois en Autriche, 8,90 $ en Espagne ; B2als_v2
  ≈ 31,50 $ / 35,70 $ ; IP publique statique ≈ 3,65 $/mois.

Plan retenu (option A) : **deux VM `B2ats_v2` en `austriaeast`**, `tm-preprod` et `tm-prod`, Ubuntu
24.04, Docker et 2 Go de swap (la stack mesurée prend environ 650 Mo en mode dev), soit
25 à 28 $/mois au total : le crédit tient environ 3,5 à 4 mois. Arrêter (désallouer) la préproduction
quand elle ne sert pas réduit la facture. Option B : une seule `B2als_v2` (4 Go) pour les deux
environnements, environ 37 $/mois.

Ce que ce choix implique :

- Processeur x64 : `IMAGE_PLATFORMS` reste à sa valeur par défaut (`linux/amd64`).
- Ouvrir 80 et 443 (règles du groupe de sécurité réseau de chaque VM).
- Une alerte de budget (20 $/mois) pour suivre la consommation du crédit.
- HTTPS (voir « HTTPS ») : un domaine du Student Pack (`app.` et `preprod.`) ou `<ip>.sslip.io`,
  avec un certificat Let's Encrypt.

Mise en place :

1. Azure CLI (`uv tool install --python 3.12 --prerelease allow azure-cli`), puis `az login`.
2. Créer le groupe de ressources et les deux VM (cloud-init : Docker, swap, utilisateur `deploy`),
   ouvrir 80 et 443.
3. Préparer chaque serveur (section « Préparer un serveur ») et renseigner les secrets `DEPLOY_*`
   des environnements GitHub `preprod` et `production`.
4. Merger sur `dev` : la préproduction se déploie ; PR `dev` → `main` avec `VERSION` augmentée : la
   production se déploie.

Sources (consultées le 07/12/2026) :
[Prix Azure (API publique)](https://prices.azure.com/api/retail/prices),
[Oracle Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm),
[Oracle FAQ](https://www.oracle.com/cloud/free/faq/),
[Azure for Students](https://azure.microsoft.com/en-us/free/students/),
[AWS Free plan](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html),
[Google Cloud](https://docs.cloud.google.com/free/docs/free-cloud-features),
[GitHub Student Pack](https://education.github.com/pack),
[Render](https://render.com/docs/free),
[runners GitHub](https://docs.github.com/en/billing/concepts/product-billing/github-actions).
