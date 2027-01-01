# Tests et documentation de l'API · Time Manager

Document de référence (TM-89) : comment l'application est testée, comment lancer les tests, et où
trouver la documentation de l'API.

## 1. Stratégie de test

| Niveau | Outil | Ce qui est vérifié | Où |
| --- | --- | --- | --- |
| Tests unitaires du front | Vitest | Règles de calcul (heures, sessions, indicateurs), statut des membres, client API, gestion des erreurs | `client/src/**/*.test.ts` |
| Contrôles statiques | ESLint, TypeScript | Style du code, règles React, cohérence des types avec le contrat d'API | `client/` |
| Build | Next.js | L'application se construit en version de production | `client/` |
| Infrastructure | Docker Compose | Validité des fichiers `docker-compose`, construction de l'image de production du front | racine du dépôt |
| Tests du back | pytest, Ruff | Règles métier côté serveur, routes de l'API | `server/` |

Tous ces contrôles sont lancés automatiquement par la **CI** (section 4) à chaque pull request.

Principe retenu : **les règles métier sont isolées dans des fonctions pures** (`client/src/lib/`),
sans dépendance à l'affichage, pour être testées directement. Les écrans se contentent de les appeler.

## 2. Lancer les tests

Depuis le dossier `client/` :

```bash
npm install          # une seule fois
npm test             # tous les tests, une fois
npm run test:watch   # relance automatique à chaque modification
npm run lint         # style du code (ESLint)
npx next typegen && npx tsc --noEmit   # vérification des types
```

Convention : chaque fichier de test est placé **à côté du fichier testé**, sous le nom `*.test.ts`
(configuration : `client/vitest.config.mts`).

## 3. Ce qui est couvert

### Règles de calcul et d'affichage (`client/src/lib/`)

| Fichier | Règles vérifiées |
| --- | --- |
| `temps.test.ts` | Formats d'heures et de durées, jour courant dans le fuseau de l'organisation (passage de minuit en UTC), lundi de la semaine, numéro de semaine ISO (dont la semaine 53), libellés de dates |
| `pointage.test.ts` | Durée d'une session terminée, en cours ou incomplète ; **session incomplète exclue des totaux** (R15) ; statut d'une journée ; reconstitution des sessions à partir des pointages bruts ; **session ouverte depuis plus de 16 h marquée incomplète** |
| `equipe.test.ts` | Statut « maintenant » d'un membre : présent, télétravail, congé validé prioritaire, journée terminée, absent, week-end |
| `indicateurs.test.ts` | Périodes du filtre (semaine, mois, 4 semaines), période précédente de même durée, moyenne par jour de présence, moyenne par semaine, répartition bureau / télétravail |
| `comptes.test.ts` | État d'un compte (actif, désactivé, invitation Microsoft), périmètre des équipes d'un manager |

### Client API (`client/src/lib/api/`)

| Fichier | Règles vérifiées |
| --- | --- |
| `errors.test.ts` | Traduction des erreurs de l'API (format `{ error: { code, message } }`) en messages français |
| `http.test.ts` | Construction des URL, jeton `Bearer`, réponse 204, **déconnexion automatique sur 401**, coupure réseau |
| `mock-client.test.ts` | Mêmes règles que le back dans les données factices : double pointage interdit, sortie sans entrée refusée, droits par profil (employé, manager, RH), création de compte (domaine de l'email, doublon, matricule unique), équipes (code unique, transfert, désactivation refusée si l'équipe a des membres) |
| `mock-dashboard.test.ts` | Indicateurs d'équipe recalculés selon la période, accès refusé hors périmètre, **aucune moyenne sous 3 personnes (RGPD)** |
| `mock-mot-de-passe.test.ts` | Changement de mot de passe : 12 caractères minimum, mot de passe actuel vérifié, ancien mot de passe refusé à la connexion |

Les données factices (`client/src/mocks/`) appliquent les mêmes règles que celles attendues du back :
les tests qui les vérifient servent aussi de **spécification exécutable** pour l'API.

## 4. Intégration continue

Le workflow `.github/workflows/ci.yml` s'exécute à chaque pull request et à chaque push sur `dev` et `main` :

| Job | Étapes |
| --- | --- |
| Front | installation → ESLint → génération des types de routes → TypeScript → Vitest → build de production |
| Docker | validité de `docker-compose.yml` et de la surcharge de développement → build de l'image de production du front |
| Back | Ruff → pytest (dès que `server/pyproject.toml` existe) |
| Secrets | gitleaks sur tout l'historique ; faux positifs connus dans `.gitleaks.toml` ; échec aussi si aucun commit n'a pu être lu |
| Dépendances | `npm audit` du front (bloquant à partir de « high » pour la production, avertissement pour les outils de dev) → `pip-audit` sur les versions de production de `uv.lock` (bloquant) |

Une étape en échec arrête le job et marque la pull request en rouge ; le détail de l'erreur est
consultable dans l'onglet **Checks** de la pull request.

## 5. Documentation de l'API

- **Contrat de référence** : `docs/api/`, collection Postman v3 (un dossier par domaine, un fichier par
  route, avec des exemples de réponses). Conventions dans [`docs/api/README.md`](api/README.md) :
  base `/api/v1`, authentification `Bearer`, JSON en camelCase, pagination `page` / `page_size`,
  format d'erreur unique.
- **Import dans Postman** : *Import* → *Folder* → `docs/api/`, puis renseigner `base_url` et `access_token`.
- **Documentation interactive** : FastAPI génère automatiquement la documentation OpenAPI (Swagger UI)
  à partir du code des routes.
- **Types côté front** : `client/src/lib/api/types.ts` reprend le contrat route par route ;
  `client/src/lib/api/client.ts` liste toutes les routes appelées par l'interface.
