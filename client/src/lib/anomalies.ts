/**
 * Règles de l'écran manager « Anomalies » (TM-124) : libellés, niveau de gravité,
 * filtres par état, type et période.
 */
import type { Anomaly } from "@/lib/api/types";
import { nomComplet } from "@/lib/validations";

/**
 * À traiter : les heures sont fausses ou manquantes (il faut agir).
 * Information : situation inhabituelle, mais les heures sont justes.
 */
export type Niveau = "A_TRAITER" | "INFORMATION";
export type EtatFiltre = "OUVERTES" | "TRAITEES";
export type PeriodeFiltre = "SEMAINE" | "30_JOURS" | "TOUT";

const TYPES: Record<string, { libelle: string; niveau: Niveau }> = {
  SESSION_INCOMPLETE: { libelle: "Session incomplète", niveau: "A_TRAITER" },
  ABSENCE_A_JUSTIFIER: { libelle: "Absence à justifier", niveau: "A_TRAITER" },
  POINTAGE_MANQUANT: { libelle: "Pointage manquant", niveau: "A_TRAITER" },
  RETARD: { libelle: "Retard", niveau: "INFORMATION" },
  JOUR_NON_TRAVAILLE: { libelle: "Travail un jour non travaillé", niveau: "INFORMATION" },
  SEUIL_DEPASSE: { libelle: "Seuil journalier dépassé", niveau: "INFORMATION" },
  HORS_RESEAU: { libelle: "Pointage hors réseau", niveau: "INFORMATION" },
};

/** Libellé lisible d'un type, y compris pour un type que le front ne connaît pas encore */
export function libelleType(type: string): string {
  if (TYPES[type]) return TYPES[type].libelle;
  const mots = type.toLowerCase().replace(/_/g, " ");
  return mots.charAt(0).toUpperCase() + mots.slice(1);
}

/** Un type inconnu est « à traiter » par prudence */
export function niveauDe(type: string): Niveau {
  return TYPES[type]?.niveau ?? "A_TRAITER";
}

export type LigneAnomalie = {
  id: string;
  employe: string;
  type: string;
  libelle: string;
  niveau: Niveau;
  jour: string;
  detail: string | null;
  justification: string | null;
  ouverte: boolean;
};

export function versLignes(anomalies: Anomaly[]): LigneAnomalie[] {
  return anomalies
    .map((a) => ({
      id: a.id,
      employe: nomComplet(a.user),
      type: a.type,
      libelle: libelleType(a.type),
      niveau: niveauDe(a.type),
      jour: a.anomalyDate,
      detail: a.detail ?? null,
      justification: a.employeeComment ?? null,
      ouverte: a.status !== "RESOLUE",
    }))
    .sort((a, b) => {
      // À traiter d'abord, puis les plus récentes
      const rang = (l: LigneAnomalie) => (l.niveau === "A_TRAITER" ? 0 : 1);
      return rang(a) - rang(b) || b.jour.localeCompare(a.jour);
    });
}

/** Premier jour de la période affichée (inclus), ou null pour tout afficher */
export function debutPeriode(periode: PeriodeFiltre, aujourdhui: string): string | null {
  if (periode === "TOUT") return null;
  const jour = new Date(`${aujourdhui}T12:00:00Z`);
  if (periode === "SEMAINE") jour.setUTCDate(jour.getUTCDate() - ((jour.getUTCDay() + 6) % 7));
  else jour.setUTCDate(jour.getUTCDate() - 29);
  return jour.toISOString().slice(0, 10);
}

export function filtrerLignes(
  lignes: LigneAnomalie[],
  filtres: { etat: EtatFiltre; type: string; depuis: string | null },
): LigneAnomalie[] {
  return lignes.filter(
    (l) =>
      (filtres.etat === "OUVERTES" ? l.ouverte : !l.ouverte) &&
      (!filtres.type || l.type === filtres.type) &&
      (!filtres.depuis || l.jour >= filtres.depuis),
  );
}
