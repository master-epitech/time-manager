"use client";

import { useEffect } from "react";
import { EcranErreur } from "@/components/erreurs/EcranErreur";
import { journaliserErreur, referenceErreur } from "@/lib/erreurs";

/**
 * Erreur inattendue dans un écran de l'espace connecté.
 * Le menu (layout de (app)) reste affiché : l'utilisateur peut changer d'écran.
 */
export default function ErreurEcran({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => journaliserErreur(error, "ecran"), [error]);

  return (
    <EcranErreur titre="Cet écran n'a pas pu s'afficher" onReessayer={retry} reference={referenceErreur(error)}>
      <p>Une erreur inattendue s&apos;est produite. Réessayez, ou utilisez le menu pour continuer.</p>
    </EcranErreur>
  );
}
