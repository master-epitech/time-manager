import type { Metadata } from "next";
import { Indicateurs } from "./Indicateurs";

export const metadata: Metadata = { title: "Indicateurs · Time Manager" };

/** Indicateurs de l'équipe : KPI, graphiques (TM-80) et filtres équipe / période (TM-81) — maquette 09 */
export default function IndicateursPage() {
  return <Indicateurs />;
}
