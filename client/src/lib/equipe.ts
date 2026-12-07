import type { Absence, WorkSession } from "@/lib/api";
import { formatHeure } from "./temps";

export type CodeStatut = "present" | "teletravail" | "conge" | "parti" | "absent" | "repos";

export type StatutMaintenant = { code: CodeStatut; libelle: string; detail: string };

export const LIBELLE_STATUT: Record<CodeStatut, string> = {
  present: "Présent",
  teletravail: "Télétravail",
  conge: "En congé",
  parti: "Journée terminée",
  absent: "Absent",
  repos: "Non travaillé",
};

/**
 * Statut « maintenant » d'un membre de l'équipe (colonne de la maquette 03).
 * Ordre de priorité : congé validé > session en cours > journée terminée > week-end > absent.
 * @param sessionsDuJour sessions du membre pour la date du jour
 * @param absences absences VALIDÉES du membre
 */
export function statutMaintenant(
  sessionsDuJour: WorkSession[],
  absences: Absence[],
  jour: string,
  fuseau?: string,
): StatutMaintenant {
  const conge = absences.find((a) => a.status === "APPROUVEE" && a.startDate <= jour && a.endDate >= jour);
  if (conge) {
    return { code: "conge", libelle: LIBELLE_STATUT.conge, detail: `${conge.typeLabel} · jusqu'au ${jourCourt(conge.endDate)}` };
  }

  const ouverte = sessionsDuJour.find((s) => s.status === "OPEN");
  if (ouverte) {
    const code = ouverte.workMode === "REMOTE" ? "teletravail" : "present";
    return { code, libelle: LIBELLE_STATUT[code], detail: `depuis ${formatHeure(ouverte.entryAt, fuseau)}` };
  }

  const terminees = sessionsDuJour.filter((s) => s.exitAt).sort((a, b) => (b.exitAt ?? "").localeCompare(a.exitAt ?? ""));
  if (terminees.length > 0) {
    return { code: "parti", libelle: LIBELLE_STATUT.parti, detail: `sortie à ${formatHeure(terminees[0].exitAt!, fuseau)}` };
  }

  const jourSemaine = new Date(`${jour}T12:00:00Z`).getUTCDay();
  if (jourSemaine === 0 || jourSemaine === 6) return { code: "repos", libelle: LIBELLE_STATUT.repos, detail: "week-end" };

  return { code: "absent", libelle: LIBELLE_STATUT.absent, detail: "pas de pointage" };
}

/** "2026-11-27" → "27/11" */
function jourCourt(jour: string): string {
  return `${jour.slice(8, 10)}/${jour.slice(5, 7)}`;
}
