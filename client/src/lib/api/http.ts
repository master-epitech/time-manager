import { API_BASE_URL } from "./config";
import { ApiError, messageFor, toApiError } from "./errors";
import { clearToken, getRefreshToken, getToken, notifySessionExpired, setToken } from "./session";
import type { LoginResponse } from "./types";

type Query = Record<string, string | number | boolean | null | undefined>;

export type RequestOptions = {
  body?: unknown;
  /** Paramètres d'URL, en snake_case comme dans le contrat (date_from, page_size…) */
  query?: Query;
  /** false pour les routes publiques (connexion) */
  auth?: boolean;
};

/**
 * Codes 401 qui ne signifient pas « session expirée » : l'utilisateur reste connecté
 * et l'écran affiche simplement le message (ex. mauvais mot de passe actuel).
 */
const ERREURS_401_METIER = new Set(["INVALID_CREDENTIALS"]);

/** Construit l'URL complète en ignorant les paramètres vides */
export function buildUrl(path: string, query?: Query): string {
  const params = new URLSearchParams();
  for (const [cle, valeur] of Object.entries(query ?? {})) {
    if (valeur !== undefined && valeur !== null && valeur !== "") params.set(cle, String(valeur));
  }
  const qs = params.toString();
  return `${API_BASE_URL}${path}${qs ? `?${qs}` : ""}`;
}

async function envoyer(method: string, path: string, options: RequestOptions): Promise<Response> {
  const { body, query, auth = true } = options;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const token = auth ? getToken() : null;
  if (token) headers.Authorization = `Bearer ${token}`;

  try {
    return await fetch(buildUrl(path, query), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, "NETWORK_ERROR", messageFor("NETWORK_ERROR"));
  }
}

/** Rafraîchissement en cours, partagé : plusieurs appels en 401 n'en déclenchent qu'un */
let rafraichissementEnCours: Promise<boolean> | null = null;

/**
 * Échange le jeton de rafraîchissement contre un nouveau couple de jetons (POST /auth/refresh).
 * Renvoie false si la session ne peut pas être prolongée.
 */
export function rafraichirSession(): Promise<boolean> {
  rafraichissementEnCours ??= (async () => {
    const refreshToken = getRefreshToken();
    if (!refreshToken) return false;
    try {
      const reponse = await envoyer("POST", "/auth/refresh", { body: { refreshToken }, auth: false });
      if (!reponse.ok) return false;
      const jetons = (await reponse.json()) as LoginResponse;
      setToken(jetons.accessToken, jetons.refreshToken ?? null);
      return true;
    } catch {
      return false;
    }
  })().finally(() => {
    rafraichissementEnCours = null;
  });
  return rafraichissementEnCours;
}

/**
 * Point de passage unique de tous les appels à l'API :
 * ajoute le jeton, envoie le JSON, traduit les erreurs (R46) et gère la session :
 * sur un 401, on tente une fois de rafraîchir la session puis on rejoue l'appel.
 */
export async function request<T>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
  const { auth = true } = options;
  let reponse = await envoyer(method, path, options);
  let contenu: unknown = reponse.status === 204 ? null : await reponse.json().catch(() => null);

  const sessionExpiree = () => reponse.status === 401 && auth && !ERREURS_401_METIER.has(toApiError(401, contenu).code);

  if (sessionExpiree() && (await rafraichirSession())) {
    reponse = await envoyer(method, path, options);
    contenu = reponse.status === 204 ? null : await reponse.json().catch(() => null);
  }

  if (reponse.status === 204) return undefined as T;

  if (!reponse.ok) {
    if (sessionExpiree()) {
      clearToken();
      notifySessionExpired();
    }
    throw toApiError(reponse.status, contenu);
  }
  return contenu as T;
}
