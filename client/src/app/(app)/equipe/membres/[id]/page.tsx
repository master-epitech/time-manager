import type { Metadata } from "next";
import { FicheEmploye } from "./FicheEmploye";

export const metadata: Metadata = { title: "Fiche employé · Time Manager" };

/** Fiche d'un membre de l'équipe vue par son manager (TM-79, maquette 04) */
export default async function FicheEmployePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ equipe?: string }>;
}) {
  const { id } = await params;
  const { equipe } = await searchParams;
  return <FicheEmploye userId={id} equipeId={equipe ?? null} />;
}
