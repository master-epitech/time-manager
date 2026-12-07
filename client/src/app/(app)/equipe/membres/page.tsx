import type { Metadata } from "next";
import { MembresEquipe } from "./MembresEquipe";

export const metadata: Metadata = { title: "Mon équipe · Time Manager" };

/** Tableau de bord manager : présence et heures de l'équipe (TM-78, maquette 03) */
export default function MembresPage() {
  return <MembresEquipe />;
}
