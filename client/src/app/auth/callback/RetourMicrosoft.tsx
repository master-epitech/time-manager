"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/ui";
import { ApiError } from "@/lib/api";
import { terminerConnexionMicrosoft } from "@/lib/auth/microsoft";
import styles from "../../connexion/page.module.css";

/** Échange le code renvoyé par Microsoft puis redirige vers l'application */
export function RetourMicrosoft() {
  const router = useRouter();
  const [erreur, setErreur] = useState<string | null>(null);
  const demarre = useRef(false);

  useEffect(() => {
    // Le code Microsoft ne sert qu'une fois : on ne lance l'échange qu'une seule fois
    if (demarre.current) return;
    demarre.current = true;

    terminerConnexionMicrosoft(new URLSearchParams(window.location.search))
      .then(() => router.replace("/accueil"))
      .catch((err: unknown) => {
        if (err instanceof ApiError && err.code === "AUTH_MICROSOFT_NOT_LINKED") {
          router.replace("/connexion?microsoft=non-lie");
          return;
        }
        setErreur(err instanceof ApiError ? err.message : "Une erreur inattendue est survenue.");
      });
  }, [router]);

  if (!erreur) {
    return (
      <p className={styles.info} role="status">
        <Icon name="info" size={16} />
        Connexion en cours…
      </p>
    );
  }

  return (
    <>
      <p className={styles.erreur} role="alert">
        <Icon name="warning" size={16} />
        {erreur}
      </p>
      <Link href="/connexion">Revenir à la page de connexion</Link>
    </>
  );
}
