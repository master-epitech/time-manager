"use client";

import { useEffect } from "react";
import { EcranErreur } from "@/components/erreurs/EcranErreur";
import { journaliserErreur, referenceErreur } from "@/lib/erreurs";
import "./globals.css";

/**
 * Dernier filet de sécurité : erreur dans la mise en page racine.
 * Remplace tout le document, d'où les balises <html> et <body>.
 */
export default function ErreurGlobale({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => journaliserErreur(error, "global"), [error]);

  return (
    <html lang="fr">
      <body>
        <title>Erreur · Time Manager</title>
        <EcranErreur
          titre="Time Manager est momentanément indisponible"
          onReessayer={retry}
          reference={referenceErreur(error)}
          lien={{ href: "/", libelle: "Recharger l'application" }}
          pleinePage
        >
          <p>Une erreur inattendue empêche l&apos;application de s&apos;afficher. Réessayez dans un instant.</p>
        </EcranErreur>
      </body>
    </html>
  );
}
