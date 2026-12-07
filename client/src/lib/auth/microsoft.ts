/**
 * Connexion Microsoft (Entra ID) côté front, flux « code d'autorisation + PKCE » (TM-56, TM-57).
 *
 * 1. `demarrerConnexionMicrosoft` : génère un `state` et un `code_verifier`, les garde dans
 *    sessionStorage, puis redirige vers la page de connexion Microsoft.
 * 2. Microsoft renvoie sur /auth/callback avec `code` et `state`.
 * 3. `terminerConnexionMicrosoft` : vérifie le `state`, puis envoie le code et le verifier au back,
 *    qui l'échange auprès de Microsoft et ouvre la session (ou lie le compte).
 *
 * Le back ne retrouve le compte que par l'identifiant Microsoft (oid), jamais par l'email :
 * la première fois, l'utilisateur se connecte avec son mot de passe puis lie son compte (intention « lier »).
 */
import { api, ApiError } from "@/lib/api";
import { messageFor } from "@/lib/api/errors";

export type IntentionMicrosoft = "connexion" | "liaison";

type Tentative = { state: string; codeVerifier: string; redirectUri: string; intention: IntentionMicrosoft };

const CLE = "tm-microsoft-pkce";

/** Chaîne aléatoire encodée en base64url (sans +, / ni =) */
function aleatoire(octets: number): string {
  const tableau = new Uint8Array(octets);
  crypto.getRandomValues(tableau);
  return base64Url(tableau);
}

function base64Url(octets: Uint8Array): string {
  let binaire = "";
  octets.forEach((o) => (binaire += String.fromCharCode(o)));
  return btoa(binaire).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** code_challenge = BASE64URL(SHA-256(code_verifier)) (RFC 7636, méthode S256) */
export async function calculerChallenge(codeVerifier: string): Promise<string> {
  const empreinte = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(codeVerifier));
  return base64Url(new Uint8Array(empreinte));
}

/** Redirige vers Microsoft ; lève une ApiError si la connexion Microsoft n'est pas configurée */
export async function demarrerConnexionMicrosoft(intention: IntentionMicrosoft): Promise<void> {
  const config = await api.auth.microsoftConfig();
  if (!config?.clientId) {
    throw new ApiError(503, "MICROSOFT_UNAVAILABLE", messageFor("MICROSOFT_UNAVAILABLE"));
  }

  const tentative: Tentative = {
    state: aleatoire(16),
    codeVerifier: aleatoire(48),
    redirectUri: config.redirectUri,
    intention,
  };
  sessionStorage.setItem(CLE, JSON.stringify(tentative));

  const url = new URL(config.authorizationEndpoint);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    redirect_uri: config.redirectUri,
    response_mode: "query",
    scope: config.scopes.join(" "),
    state: tentative.state,
    code_challenge: await calculerChallenge(tentative.codeVerifier),
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  window.location.assign(url.toString());
}

/**
 * Termine la connexion au retour de Microsoft (page /auth/callback).
 * Renvoie l'intention de départ pour savoir où rediriger.
 */
export async function terminerConnexionMicrosoft(params: URLSearchParams): Promise<IntentionMicrosoft> {
  const brut = sessionStorage.getItem(CLE);
  sessionStorage.removeItem(CLE); // un code ne sert qu'une fois
  const tentative = brut ? (JSON.parse(brut) as Tentative) : null;

  const erreurMicrosoft = params.get("error");
  if (erreurMicrosoft) {
    // ex. l'utilisateur a annulé ou refusé le consentement
    throw new ApiError(401, "AUTH_MICROSOFT_EXCHANGE_FAILED", messageFor("AUTH_MICROSOFT_EXCHANGE_FAILED"));
  }

  const code = params.get("code");
  if (!tentative || !code || params.get("state") !== tentative.state) {
    throw new ApiError(400, "MICROSOFT_STATE_MISMATCH", messageFor("MICROSOFT_STATE_MISMATCH"));
  }

  const echange = { code, redirectUri: tentative.redirectUri, state: tentative.state, codeVerifier: tentative.codeVerifier };
  if (tentative.intention === "liaison") await api.auth.microsoftLink(echange);
  else await api.auth.microsoftLogin(echange);
  return tentative.intention;
}
