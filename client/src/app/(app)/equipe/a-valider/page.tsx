import type { Metadata } from "next";
import { AValider } from "./AValider";

export const metadata: Metadata = { title: "À valider · Time Manager" };

/** Demandes de l'équipe en attente de décision du manager (TM-123, maquettes 06 et 07) */
export default function AValiderPage() {
  return <AValider />;
}
