import type { Metadata } from "next";
import { MonCompte } from "./MonCompte";

export const metadata: Metadata = { title: "Mon compte · Time Manager" };

/** Mon compte : informations, connexion et sécurité, données personnelles (TM-71, maquette 15) */
export default function MonComptePage() {
  return <MonCompte />;
}
