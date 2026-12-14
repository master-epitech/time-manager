import type { ApiErrorBody } from "./types";

/**
 * Erreur renvoyée par le client API, quelle que soit sa cause
 * (réponse d'erreur de l'API, réseau coupé, réponse illisible).
 * Les écrans affichent `message`, déjà traduit en français.
 */
export class ApiError extends Error {
  constructor(
    /** Code HTTP ; 0 si le serveur n'a pas pu être joint */
    readonly status: number,
    /** Code métier stable, ex. POINTAGE_ALREADY_OPEN (R46) */
    readonly code: string,
    message: string,
    readonly details?: unknown,
    readonly requestId?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * Messages affichés à l'utilisateur pour chaque code d'erreur connu.
 * À compléter avec la liste des codes fournie par le back.
 */
const MESSAGES: Record<string, string> = {
  NETWORK_ERROR: "Impossible de joindre le serveur. Vérifiez votre connexion puis réessayez.",
  INVALID_CREDENTIALS: "Email ou mot de passe incorrect.",
  UNAUTHORIZED: "Votre session a expiré. Reconnectez-vous.",
  FORBIDDEN: "Vous n'avez pas les droits pour effectuer cette action.",
  NOT_FOUND: "Élément introuvable.",
  VALIDATION_ERROR: "Certaines informations sont invalides. Vérifiez le formulaire.",
  RATE_LIMITED: "Trop de tentatives. Patientez quelques minutes avant de réessayer.",
  POINTAGE_ALREADY_OPEN: "Vous avez déjà pointé votre arrivée.",
  POINTAGE_NO_OPEN_SESSION: "Vous devez pointer votre arrivée avant votre départ.",
  INVALID_CURRENT_PASSWORD: "Le mot de passe actuel est incorrect.",
  PASSWORD_MANAGED_BY_MICROSOFT: "Votre connexion passe par Microsoft : le mot de passe se gère dans votre compte Microsoft.",
  EMAIL_DOMAIN_NOT_ALLOWED: "L'adresse email doit appartenir au domaine de l'entreprise.",
  EMAIL_ALREADY_USED: "Un compte existe déjà avec cette adresse email.",
  CONFLICT: "Cette action entre en conflit avec des données existantes.",
  TEAM_NOT_EMPTY: "L'équipe a encore des membres : transférez-les avant de la désactiver.",
  TEAM_CODE_ALREADY_USED: "Une équipe utilise déjà ce code.",
  UNAUTHENTICATED: "Votre session a expiré. Reconnectez-vous.",
  SESSION_EXPIRED: "Votre session a expiré. Reconnectez-vous.",
  INVALID_STATE: "Cette action n'est plus possible dans l'état actuel de l'élément.",
  BUSINESS_RULE_VIOLATION: "Cette action n'est pas autorisée par les règles de gestion.",
  SERVICE_UNAVAILABLE: "Le service est momentanément indisponible. Réessayez dans un instant.",
  NO_ACTIVE_PROFILE: "Aucun profil actif n'est attribué à votre compte. Contactez les RH.",
  ABSENCE_OVERLAP: "Cette absence chevauche une absence déjà déclarée.",
  AUTH_MICROSOFT_NOT_LINKED:
    "Ce compte Microsoft n'est pas encore lié à Time Manager. Connectez-vous une première fois avec votre email et votre mot de passe pour le lier.",
  AUTH_MICROSOFT_TENANT_MISMATCH: "Ce compte Microsoft n'appartient pas à l'organisation.",
  AUTH_MICROSOFT_INVALID_ISSUER: "La réponse de Microsoft n'a pas pu être vérifiée. Réessayez.",
  AUTH_MICROSOFT_NO_ID_TOKEN: "La réponse de Microsoft n'a pas pu être vérifiée. Réessayez.",
  AUTH_MICROSOFT_EXCHANGE_FAILED: "La connexion Microsoft a échoué ou a expiré. Réessayez.",
  MICROSOFT_UNAVAILABLE: "La connexion Microsoft n'est pas disponible pour le moment.",
  MICROSOFT_STATE_MISMATCH: "La connexion Microsoft a été interrompue. Recommencez depuis la page de connexion.",
  MEMBER_STILL_ACTIVE: "Un employé actif doit rester dans une équipe : transférez-le plutôt que de le retirer.",
};

/** Code utilisé quand le code HTTP ne suffit pas à identifier l'erreur */
const CODE_PAR_STATUT: Record<number, string> = {
  400: "VALIDATION_ERROR",
  401: "UNAUTHORIZED",
  409: "CONFLICT",
  503: "SERVICE_UNAVAILABLE",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  422: "VALIDATION_ERROR",
  429: "RATE_LIMITED",
};

export function messageFor(code: string): string {
  return MESSAGES[code] ?? "Une erreur inattendue est survenue. Réessayez plus tard.";
}

function isApiErrorBody(body: unknown): body is ApiErrorBody {
  return typeof body === "object" && body !== null && "error" in body && typeof (body as ApiErrorBody).error?.code === "string";
}

/** Transforme une réponse d'erreur de l'API (format R46) en ApiError */
export function toApiError(status: number, body: unknown): ApiError {
  if (isApiErrorBody(body)) {
    const { code, details } = body.error;
    return new ApiError(status, code, messageFor(code), details, body.requestId);
  }
  const code = CODE_PAR_STATUT[status] ?? "UNKNOWN_ERROR";
  return new ApiError(status, code, messageFor(code));
}
