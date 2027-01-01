import Link from "next/link";
import type { ReactNode } from "react";
import { Button, Icon, type IconName } from "@/components/ui";
import { cn } from "@/lib/cn";
import styles from "./EcranErreur.module.css";

type EcranErreurProps = {
  /** Code affiché en grand (404…) ; une icône sinon */
  code?: string;
  icone?: IconName;
  titre: string;
  children: ReactNode;
  /** Bouton « Réessayer » : relance l'affichage de la partie en erreur */
  onReessayer?: () => void;
  /** Lien de repli, par défaut vers l'accueil */
  lien?: { href: string; libelle: string } | null;
  /** Référence technique à communiquer au support */
  reference?: string | null;
  /** true : occupe toute la page (hors de l'application connectée) */
  pleinePage?: boolean;
};

/** Écran commun aux pages d'erreur : explique, propose une action, ne montre aucun détail technique */
export function EcranErreur({
  code,
  icone = "warning",
  titre,
  children,
  onReessayer,
  lien = { href: "/accueil", libelle: "Retour à l'accueil" },
  reference,
  pleinePage = false,
}: EcranErreurProps) {
  return (
    <div className={cn(styles.zone, pleinePage && styles.pleinePage)}>
      <section className={styles.carte} aria-labelledby="titre-erreur">
        {code ? (
          <p className={styles.code} aria-hidden="true">
            {code}
          </p>
        ) : (
          <span className={styles.icone}>
            <Icon name={icone} size={28} />
          </span>
        )}
        <h1 id="titre-erreur" className={styles.titre}>
          {titre}
        </h1>
        <div className={styles.texte}>{children}</div>
        {(onReessayer || lien) && (
          <div className={styles.actions}>
            {onReessayer && <Button onClick={onReessayer}>Réessayer</Button>}
            {lien && (
              <Link href={lien.href} className={styles.lien}>
                {lien.libelle}
              </Link>
            )}
          </div>
        )}
        {reference && (
          <p className={styles.reference}>
            Référence de l&apos;erreur : <code>{reference}</code>
          </p>
        )}
      </section>
    </div>
  );
}
