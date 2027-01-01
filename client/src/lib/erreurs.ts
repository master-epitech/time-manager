/**
 * Erreurs inattendues du front (TM-116).
 *
 * Les pages d'erreur appellent `journaliserErreur` une seule fois par erreur : une ligne
 * courte et identifiable dans la console, sans données personnelles. Le détail technique
 * reste côté serveur, retrouvable grâce à la référence (`digest`) fournie par Next.js.
 */

/** Référence d'une erreur serveur (digest Next.js), à communiquer au support ; null sinon */
export function referenceErreur(erreur: unknown): string | null {
  if (erreur && typeof erreur === "object" && "digest" in erreur) {
    const digest = (erreur as { digest?: unknown }).digest;
    return typeof digest === "string" && digest ? digest : null;
  }
  return null;
}

/** Nom court de l'erreur (TypeError, ApiError…), jamais son message complet */
function nomErreur(erreur: unknown): string {
  if (erreur instanceof Error) return erreur.name || "Error";
  return typeof erreur;
}

/** Journalise une erreur inattendue : où elle s'est produite, son type et sa référence */
export function journaliserErreur(erreur: unknown, lieu: string): void {
  const reference = referenceErreur(erreur);
  const details = [`lieu=${lieu}`, `type=${nomErreur(erreur)}`];
  if (reference) details.push(`ref=${reference}`);
  console.error(`[Time Manager] Erreur inattendue (${details.join(", ")})`);
  // En développement, l'objet complet aide à déboguer ; jamais en production
  if (process.env.NODE_ENV === "development") console.error(erreur);
}
