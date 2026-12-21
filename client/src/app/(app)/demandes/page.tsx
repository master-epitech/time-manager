import type { Metadata } from "next";
import { MesDemandes } from "./MesDemandes";

export const metadata: Metadata = { title: "Mes demandes · Time Manager" };

/** Congés, absences et corrections de pointage de l'employé (TM-122, maquette 12) */
export default function DemandesPage() {
  return <MesDemandes />;
}
