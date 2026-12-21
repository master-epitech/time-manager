/**
 * Règles de la fiche d'un employé vue par son manager (TM-79, maquette 04) :
 * indicateurs de la période, heures par semaine, répartition bureau / télétravail,
 * demandes et anomalies en cours, pointages détaillés.
 * Tout est calculé à partir du planning de l'équipe (GET /teams/:id/planning),
 * des absences, des corrections et des anomalies du périmètre.
 */
import type { Absence, Anomaly, CorrectionRequest, PlanningDay } from "@/lib/api/types";
import { MINUTES_DUES_SEMAINE } from "@/lib/pointage";
import { ajouterJours, joursOuvres, lundiDe, numeroSemaine } from "@/lib/temps";

export type PeriodeFiche = "MOIS" | "QUATRE_SEMAINES" | "SEMAINE";

export const LIBELLE_PERIODE: Record<PeriodeFiche, string> = {
  MOIS: "Ce mois",
  QUATRE_SEMAINES: "4 dernières semaines",
  SEMAINE: "Cette semaine",
};

/** Premier jour de la période (incluse) ; la période s'arrête aujourd'hui */
export function debutPeriodeFiche(periode: PeriodeFiche, aujourdhui: string): string {
  if (periode === "MOIS") return `${aujourdhui.slice(0, 7)}-01`;
  if (periode === "SEMAINE") return lundiDe(aujourdhui);
  return ajouterJours(lundiDe(aujourdhui), -21);
}

/** Minutes des sessions terminées d'un jour ; une session incomplète est exclue jusqu'à sa régularisation */
export function minutesDuJour(jour: PlanningDay): number {
  return jour.sessions.filter((s) => s.status === "COMPLETE").reduce((t, s) => t + s.minutes, 0);
}

export type Semaine = { lundi: string; numero: number; minutes: number };

export type IndicateursFiche = {
  minutes: number;
  joursTravailles: number;
  moyenneJour: number;
  moyenneSemaine: number;
  heuresSup: number;
  retards: number;
  /** Part des jours travaillés avec un retard, de 0 à 100 */
  tauxRetard: number;
  anomaliesOuvertes: number;
  semaines: Semaine[];
  /** Part des jours travaillés en télétravail, de 0 à 100 */
  partTeletravail: number;
  congesPris: number;
};

/** Indicateurs de la période [debut, aujourdhui] */
export function calculerIndicateurs(
  jours: PlanningDay[],
  absences: Absence[],
  anomalies: Anomaly[],
  debut: string,
  aujourdhui: string,
): IndicateursFiche {
  const periode = jours.filter((j) => j.date >= debut && j.date <= aujourdhui);
  const travailles = periode.filter((j) => minutesDuJour(j) > 0);
  const minutes = travailles.reduce((t, j) => t + minutesDuJour(j), 0);

  // Heures par semaine, du lundi de la première semaine à la semaine en cours
  const semaines: Semaine[] = [];
  for (let lundi = lundiDe(debut); lundi <= aujourdhui; lundi = ajouterJours(lundi, 7)) {
    const dimanche = ajouterJours(lundi, 6);
    const total = periode.filter((j) => j.date >= lundi && j.date <= dimanche).reduce((t, j) => t + minutesDuJour(j), 0);
    semaines.push({ lundi, numero: numeroSemaine(lundi), minutes: total });
  }

  const semainesTravaillees = semaines.filter((s) => s.minutes > 0);
  const retards = anomalies.filter((a) => a.type === "RETARD" && a.anomalyDate >= debut && a.anomalyDate <= aujourdhui).length;
  const teletravail = travailles.filter((j) => j.sessions.some((s) => s.workMode === "REMOTE")).length;
  const congesPris = absences
    .filter((a) => a.status === "APPROUVEE" && a.startDate <= aujourdhui && a.endDate >= debut)
    .reduce((t, a) => t + joursOuvres(a.startDate < debut ? debut : a.startDate, a.endDate > aujourdhui ? aujourdhui : a.endDate), 0);

  return {
    minutes,
    joursTravailles: travailles.length,
    moyenneJour: travailles.length ? Math.round(minutes / travailles.length) : 0,
    // Moyenne sur les semaines où la personne a travaillé (une semaine de congés ne fait pas baisser la moyenne)
    moyenneSemaine: semainesTravaillees.length ? Math.round(minutes / semainesTravaillees.length) : 0,
    heuresSup: semaines.reduce((t, s) => t + Math.max(0, s.minutes - MINUTES_DUES_SEMAINE), 0),
    retards,
    tauxRetard: travailles.length ? Math.round((retards / travailles.length) * 100) : 0,
    anomaliesOuvertes: anomalies.filter((a) => a.status !== "RESOLUE").length,
    semaines,
    partTeletravail: travailles.length ? Math.round((teletravail / travailles.length) * 100) : 0,
    congesPris,
  };
}

/** Ce qui attend le manager pour cet employé */
export type EnCours =
  | { nature: "ANOMALIE"; id: string; jour: string; anomalie: Anomaly }
  | { nature: "ABSENCE"; id: string; jour: string; absence: Absence }
  | { nature: "CORRECTION"; id: string; jour: string; correction: CorrectionRequest };

/** Anomalies ouvertes et demandes en attente, les plus récentes d'abord */
export function elementsEnCours(
  anomalies: Anomaly[],
  absences: Absence[],
  corrections: CorrectionRequest[],
): EnCours[] {
  const lignes: EnCours[] = [
    ...anomalies
      .filter((a) => a.status !== "RESOLUE")
      .map((a) => ({ nature: "ANOMALIE" as const, id: a.id, jour: a.anomalyDate, anomalie: a })),
    ...absences
      .filter((a) => a.status === "EN_ATTENTE")
      .map((a) => ({ nature: "ABSENCE" as const, id: a.id, jour: a.startDate, absence: a })),
    ...corrections
      .filter((c) => c.status === "EN_ATTENTE")
      .map((c) => ({ nature: "CORRECTION" as const, id: c.id, jour: c.workDate, correction: c })),
  ];
  return lignes.sort((a, b) => b.jour.localeCompare(a.jour));
}

/** Jours pointés de la période, du plus récent au plus ancien */
export function joursPointes(jours: PlanningDay[], debut: string, aujourdhui: string): PlanningDay[] {
  return jours
    .filter((j) => j.date >= debut && j.date <= aujourdhui && j.sessions.length > 0)
    .sort((a, b) => b.date.localeCompare(a.date));
}
