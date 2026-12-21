import type { Metadata } from "next";
import { EcranErreur } from "@/components/erreurs/EcranErreur";

export const metadata: Metadata = { title: "Page introuvable · Time Manager" };

/** Page 404 : adresse inconnue ou élément supprimé */
export default function PageIntrouvable() {
  return (
    <EcranErreur code="404" titre="Page introuvable" pleinePage>
      <p>Cette page n&apos;existe pas ou n&apos;est plus disponible. Vérifiez l&apos;adresse ou revenez à l&apos;accueil.</p>
    </EcranErreur>
  );
}
