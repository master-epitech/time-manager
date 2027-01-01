import type { Metadata } from "next";
import { MonPlanning } from "./MonPlanning";

export const metadata: Metadata = { title: "Mon planning · Time Manager" };

/** Calendrier du mois : bureau, télétravail, congés, jours fériés et sessions pointées (TM-125, maquette 11) */
export default function PlanningPage() {
  return <MonPlanning />;
}
