/**
 * Conservation des jetons renvoyés par POST /auth/login (contrat v1 : jeton Bearer).
 *
 * - jeton d'accès : court (15 min), envoyé à chaque appel ;
 * - jeton de rafraîchissement : sert à obtenir un nouveau jeton d'accès sans se reconnecter
 *   (POST /auth/refresh, à usage unique : chaque rafraîchissement en renvoie un nouveau).
 *
 * Les jetons sont gardés en mémoire et dans sessionStorage (ils disparaissent à la fermeture
 * de l'onglet). Si l'équipe passe à un cookie httpOnly, seul ce fichier et http.ts changent.
 */
const CLE_ACCES = "tm-access-token";
const CLE_RAFRAICHISSEMENT = "tm-refresh-token";

let jetonEnMemoire: string | null = null;
let rafraichissementEnMemoire: string | null = null;

function lire(cle: string): string | null {
  try {
    return sessionStorage.getItem(cle);
  } catch {
    return null; // stockage indisponible (rendu serveur, navigation privée stricte)
  }
}

function ecrire(cle: string, valeur: string | null): void {
  try {
    if (valeur === null) sessionStorage.removeItem(cle);
    else sessionStorage.setItem(cle, valeur);
  } catch {
    /* la valeur en mémoire suffit */
  }
}

export function getToken(): string | null {
  if (!jetonEnMemoire) jetonEnMemoire = lire(CLE_ACCES);
  return jetonEnMemoire;
}

export function getRefreshToken(): string | null {
  if (!rafraichissementEnMemoire) rafraichissementEnMemoire = lire(CLE_RAFRAICHISSEMENT);
  return rafraichissementEnMemoire;
}

/** Enregistre le jeton d'accès et, s'il est fourni, le jeton de rafraîchissement */
export function setToken(token: string, refreshToken?: string | null): void {
  jetonEnMemoire = token;
  ecrire(CLE_ACCES, token);
  if (refreshToken !== undefined) {
    rafraichissementEnMemoire = refreshToken;
    ecrire(CLE_RAFRAICHISSEMENT, refreshToken);
  }
}

export function clearToken(): void {
  jetonEnMemoire = null;
  rafraichissementEnMemoire = null;
  ecrire(CLE_ACCES, null);
  ecrire(CLE_RAFRAICHISSEMENT, null);
}

/* ---------- Session expirée ---------- */
type Ecouteur = () => void;
const ecouteurs = new Set<Ecouteur>();

/** Appelé quand la session ne peut plus être prolongée : le layout redirige vers /connexion (TM-65) */
export function onSessionExpired(ecouteur: Ecouteur): () => void {
  ecouteurs.add(ecouteur);
  return () => ecouteurs.delete(ecouteur);
}

export function notifySessionExpired(): void {
  ecouteurs.forEach((ecouteur) => ecouteur());
}
