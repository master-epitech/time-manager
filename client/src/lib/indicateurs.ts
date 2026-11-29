import type { WorkSession } from "@/lib/api";
import { dureeSession } from "./pointage";
import { ajouterJours, lundiDe, numeroSemaine } from "./temps";

export type ChoixPeriode = "semaine" | "mois" | "4-semaines" | "personnalisee";

export type Periode = { from: string; to: string };

/** Période correspondant à un choix du filtre, terminée aujourd'hui */
export function periodePour(choix: Exclude<ChoixPeriode, "personnalisee">, aujourdhui: string): Periode {
  if (choix === "semaine") return { from: lundiDe(aujourdhui), to: aujourdhui };
  if (choix === "mois") return { from: `${aujourdhui.slice(0, 8)}01`, to: aujourdhui };
  return { from: ajouterJours(lundiDe(aujourdhui), -21), to: aujourdhui };
}

/** Période de même durée, juste avant (pour la comparaison « vs période précédente ») */
export function periodePrecedente({ from, to }: Periode): Periode {
  const jours = Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000) + 1;
  return { from: ajouterJours(from, -jours), to: ajouterJours(from, -1) };
}

export type Semaine = { lundi: string; libelle: string; minutesMoyennes: number };

export type Statistiques = {
  /** Moyenne travaillée par jour de présence, en minutes ; null sans aucune présence */
  moyenneJour: number | null;
  /** Moyenne par membre pour chaque semaine de la période */
  parSemaine: Semaine[];
  /** Répartition du temps travaillé (en %) ; null sans aucune heure */
  repartition: { bureau: number; teletravail: number } | null;
};

/**
 * Indicateurs calculés à partir des sessions d'une équipe (complètent les KPI du serveur).
 * Les sessions incomplètes sont exclues, comme partout ailleurs (R15).
 */
export function statistiques(sessions: WorkSession[], effectif: number, periode: Periode, maintenant: Date): Statistiques {
  const utiles = sessions.filter((s) => s.status !== "INCOMPLETE" && s.workDate >= periode.from && s.workDate <= periode.to);
  const duree = (s: WorkSession) => dureeSession(s, maintenant);
  const total = utiles.reduce((t, s) => t + duree(s), 0);

  const joursPresence = new Set(utiles.map((s) => `${s.userId}|${s.workDate}`)).size;

  const parSemaine: Semaine[] = [];
  for (let lundi = lundiDe(periode.from); lundi <= periode.to; lundi = ajouterJours(lundi, 7)) {
    const dimanche = ajouterJours(lundi, 6);
    const minutes = utiles.filter((s) => s.workDate >= lundi && s.workDate <= dimanche).reduce((t, s) => t + duree(s), 0);
    parSemaine.push({
      lundi,
      libelle: `S${numeroSemaine(lundi)}`,
      minutesMoyennes: effectif > 0 ? Math.round(minutes / effectif) : 0,
    });
  }

  const teletravail = utiles.filter((s) => s.workMode === "REMOTE").reduce((t, s) => t + duree(s), 0);
  const partTeletravail = total > 0 ? Math.round((teletravail / total) * 100) : 0;

  return {
    moyenneJour: joursPresence > 0 ? Math.round(total / joursPresence) : null,
    parSemaine,
    repartition: total > 0 ? { bureau: 100 - partTeletravail, teletravail: partTeletravail } : null,
  };
}

