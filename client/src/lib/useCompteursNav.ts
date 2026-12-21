"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { Feature } from "@/lib/api/types";
import { COMPTEURS_VIDES, compterNav, EVENEMENT_COMPTEURS, type Compteurs } from "@/lib/compteurs";

/** Relecture périodique : les demandes des employés arrivent sans action du manager */
const INTERVALLE_MS = 60_000;

/**
 * Compteurs du menu (TM-126), relus au changement de page, après une décision
 * (signalerChangementCompteurs) et toutes les minutes.
 */
export function useCompteursNav(features: Feature[] | null, pathname: string): Compteurs {
  const [compteurs, setCompteurs] = useState<Compteurs>(COMPTEURS_VIDES);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const relire = () => setVersion((v) => v + 1);
    window.addEventListener(EVENEMENT_COMPTEURS, relire);
    const minuterie = window.setInterval(relire, INTERVALLE_MS);
    return () => {
      window.removeEventListener(EVENEMENT_COMPTEURS, relire);
      window.clearInterval(minuterie);
    };
  }, []);

  useEffect(() => {
    if (!features) return;
    let actif = true;
    compterNav(features, api.perimetre).then((resultat) => actif && setCompteurs(resultat));
    return () => {
      actif = false;
    };
  }, [features, pathname, version]);

  return features ? compteurs : COMPTEURS_VIDES;
}
