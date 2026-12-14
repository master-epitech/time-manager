"use client";

import { useEffect } from "react";
import { EcranErreur } from "@/components/erreurs/EcranErreur";
import { journaliserErreur, referenceErreur } from "@/lib/erreurs";

/** Erreur inattendue hors de l'espace connecté (page de connexion, retour Microsoft…) */
export default function ErreurPage({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => journaliserErreur(error, "page"), [error]);

  return (
    <EcranErreur titre="Une erreur est survenue" onReessayer={retry} reference={referenceErreur(error)} pleinePage>
      <p>La page n&apos;a pas pu s&apos;afficher. Réessayez ; si le problème continue, contactez le support.</p>
    </EcranErreur>
  );
}
