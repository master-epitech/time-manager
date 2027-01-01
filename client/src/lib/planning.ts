/**
 * Règles de l'écran « Mon planning » (TM-125) : calendrier du mois, du lundi au dimanche,
 * construit à partir des jours renvoyés par GET /me/planning et des demandes de congé en attente.
 */
import type { Absence, PlanningDay, TeleworkPlan, WorkSession } from "@/lib/api/types";
import { couvre, statutTeletravail } from "@/lib/teletravail";
import { ajouterJours, lundiDe } from "@/lib/temps";

/** Une case du calendrier */
export type CaseJour = {
  jour: string;
  /** Faux pour les jours du mois précédent ou suivant qui complètent la grille */
  dansLeMois: boolean;
  aujourdhui: boolean;
  weekend: boolean;
  ferie: string | null;
  /** Absence validée (libellé du type) */
  absence: string | null;
  /** Congé demandé mais pas encore validé */
  congeEnAttente: string | null;
  /** Télétravail validé ce jour-là (hors week-end, férié et absence) */
  teletravail: boolean;
  /** Télétravail demandé pour ce jour, pas encore validé (TM-101) */
  teletravailEnAttente: boolean;
  /** Jour à venir */
  aVenir: boolean;
  sessions: WorkSession[];
  /** Minutes des sessions terminées ; une session incomplète est exclue jusqu'à sa régularisation */
  minutes: number;
  aRegulariser: boolean;
  enCours: boolean;
};

export type ResumeMois = {
  minutes: number;
  joursTeletravail: number;
  aRegulariser: number;
};

/** Premier jour du mois d'un jour ISO (2026-12-21 → 2026-12-01) */
export function debutMois(jour: string): string {
  return `${jour.slice(0, 7)}-01`;
}

/** Premier jour du mois décalé de n mois (n négatif : mois précédents) */
export function decalerMois(premier: string, n: number): string {
  const [annee, mois] = premier.split("-").map(Number);
  const total = annee * 12 + (mois - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, "0")}-01`;
}

/** Dernier jour du mois */
export function finMois(premier: string): string {
  return ajouterJours(decalerMois(premier, 1), -1);
}

/** Bornes de la grille : du lundi de la semaine du 1er au dimanche de la semaine du dernier jour */
export function bornesGrille(premier: string): { debut: string; fin: string } {
  return {
    debut: lundiDe(premier),
    fin: ajouterJours(lundiDe(finMois(premier)), 6),
  };
}

/** « décembre 2026 » → « Décembre 2026 » */
export function libelleMois(premier: string): string {
  const texte = new Date(`${premier}T12:00:00Z`).toLocaleDateString("fr-FR", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
  return texte.charAt(0).toUpperCase() + texte.slice(1);
}

/** Construit les cases du mois, semaine par semaine */
export function construireGrille(
  premier: string,
  jours: PlanningDay[],
  demandes: Absence[],
  aujourdhui: string,
  teletravail: TeleworkPlan[] = [],
): CaseJour[][] {
  const parJour = new Map(jours.map((j) => [j.date, j]));
  const enAttente = demandes.filter((a) => a.status === "EN_ATTENTE");
  const teletravailEnAttente = teletravail.filter((t) => statutTeletravail(t) === "EN_ATTENTE");
  const { debut, fin } = bornesGrille(premier);
  const mois = premier.slice(0, 7);

  const semaines: CaseJour[][] = [];
  for (let lundi = debut; lundi <= fin; lundi = ajouterJours(lundi, 7)) {
    semaines.push(
      Array.from({ length: 7 }, (_, i) => {
        const jour = ajouterJours(lundi, i);
        const p = parJour.get(jour);
        const weekend = i >= 5;
        const ferie = p?.holiday ?? null;
        const absence = p?.absence ?? null;
        const sessions = [...(p?.sessions ?? [])].sort((a, b) =>
          a.entryAt.localeCompare(b.entryAt),
        );
        return {
          jour,
          dansLeMois: jour.startsWith(mois),
          aujourdhui: jour === aujourdhui,
          weekend,
          ferie,
          absence,
          congeEnAttente: absence
            ? null
            : (enAttente.find((a) => a.startDate <= jour && jour <= a.endDate)
                ?.typeLabel ?? null),
          teletravail:
            p?.workMode === "REMOTE" && !weekend && !ferie && !absence,
          teletravailEnAttente:
            p?.workMode !== "REMOTE" &&
            !weekend &&
            !ferie &&
            !absence &&
            teletravailEnAttente.some((t) => couvre(t, jour)),
          aVenir: jour > aujourdhui,
          sessions,
          minutes: sessions
            .filter((s) => s.status === "COMPLETE")
            .reduce((t, s) => t + s.minutes, 0),
          // Une session encore ouverte un jour passé est une sortie oubliée : elle est à régulariser
          aRegulariser: sessions.some(
            (s) =>
              s.status === "INCOMPLETE" ||
              (s.status === "OPEN" && jour < aujourdhui),
          ),
          enCours:
            jour === aujourdhui && sessions.some((s) => s.status === "OPEN"),
        };
      }),
    );
  }
  return semaines;
}

/** Résumé du mois affiché : heures réalisées, jours de télétravail (passés et prévus), sessions à régulariser */
export function resumerMois(semaines: CaseJour[][]): ResumeMois {
  const cases = semaines.flat().filter((c) => c.dansLeMois);
  return {
    minutes: cases.reduce((t, c) => t + c.minutes, 0),
    joursTeletravail: cases.filter((c) => c.teletravail).length,
    aRegulariser: cases.filter((c) => c.aRegulariser).length,
  };
}
