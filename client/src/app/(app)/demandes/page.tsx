import type { Metadata } from "next";
import { Suspense } from "react";
import { MesDemandes } from "./MesDemandes";

export const metadata: Metadata = { title: "Mes demandes · Time Manager" };

/** Congés, absences et corrections de pointage de l'employé (TM-122, maquette 12) */
export default function DemandesPage() {
  // Suspense : l'écran lit l'adresse (?nouvelle=1) pour ouvrir le formulaire
  return (
    <Suspense>
      <MesDemandes />
    </Suspense>
  );
}
