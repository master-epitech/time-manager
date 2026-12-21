"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Card } from "@/components/ui";
import { useSession } from "@/lib/auth/SessionProvider";
import { aDesCompteurs, peutAcceder } from "@/lib/navigation";
import { useCompteursNav } from "@/lib/useCompteursNav";
import { Sidebar } from "./Sidebar";
import styles from "./AppShell.module.css";

/**
 * Squelette de toutes les pages connectées : menu de gauche + zone de contenu.
 * Attend la session, puis vérifie que le profil actif a le droit d'ouvrir la page (TM-65).
 */
export function AppShell({ children }: { children: ReactNode }) {
  const { session } = useSession();
  const pathname = usePathname();
  // Pastilles « À valider » et « Anomalies », lues sur l'API pour les profils qui les voient (TM-126)
  const me = session.statut === "connecte" ? session.me : null;
  const compteurs = useCompteursNav(me && aDesCompteurs(me.activeProfile.code) ? me.features : null, pathname);

  // Pendant le chargement ou la redirection vers /connexion : rien de sensible à l'écran
  if (session.statut !== "connecte") {
    return (
      <div className={styles.chargement} role="status">
        Chargement…
      </div>
    );
  }

  const profil = session.me.activeProfile.code;
  const autorise = peutAcceder(profil, pathname);

  return (
    <div className={styles.app}>
      {/* Lien d'évitement : permet aux utilisateurs clavier de sauter le menu */}
      <a href="#contenu" className={styles.evitement}>
        Aller au contenu
      </a>
      <Sidebar me={session.me} compteurs={compteurs} />
      <main id="contenu" className={styles.contenu} tabIndex={-1}>
        {autorise ? (
          children
        ) : (
          <Card titre="Accès refusé">
            <p>Votre profil ne permet pas d&apos;ouvrir cette page.</p>
            <p>
              <Link href="/accueil">Retour à l&apos;accueil</Link>
            </p>
          </Card>
        )}
      </main>
    </div>
  );
}
