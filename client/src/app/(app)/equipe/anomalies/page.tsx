import type { Metadata } from "next";
import { AnomaliesEquipe } from "./AnomaliesEquipe";

export const metadata: Metadata = { title: "Anomalies · Time Manager" };

/** Anomalies de pointage de l'équipe, à traiter ou à classer (TM-124, maquette 08) */
export default function AnomaliesPage() {
  return <AnomaliesEquipe />;
}
