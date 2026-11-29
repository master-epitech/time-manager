import type { ClockEvent, WorkSession } from "@/lib/api";
import { jourIso, minutesEntre } from "./temps";

/** Durée hebdomadaire due par défaut, en minutes. TODO : la lire depuis le régime de l'employé. */
export const MINUTES_DUES_SEMAINE = 35 * 60;

/** Au-delà de 16 h sans sortie, une session est incomplète (R15) */
const LIMITE_SESSION_MINUTES = 16 * 60;

/**
 * Règles de calcul du temps travaillé, partagées par l'accueil et l'écran « Mes pointages ».
 * - Session terminée : sa durée enregistrée.
 * - Session en cours : temps écoulé depuis l'entrée.
 * - Session incomplète (sortie oubliée) : exclue des calculs jusqu'à sa régularisation (R15).
 */
export function dureeSession(session: WorkSession, maintenant: Date): number {
  if (session.status === "INCOMPLETE") return 0;
  if (session.status === "OPEN") return minutesEntre(session.entryAt, maintenant);
  return session.minutes;
}

/** Total des minutes travaillées sur un ensemble de sessions */
export function totalMinutes(sessions: WorkSession[], maintenant: Date): number {
  return sessions.reduce((total, s) => total + dureeSession(s, maintenant), 0);
}

export type StatutJour = "complet" | "en-cours" | "incomplet" | "vide" | "non-travaille" | "a-venir";

/** Statut d'une journée, pour le tableau des pointages */
export function statutJour(jour: string, sessions: WorkSession[], aujourdhui: string): StatutJour {
  if (sessions.some((s) => s.status === "INCOMPLETE")) return "incomplet";
  if (sessions.some((s) => s.status === "OPEN")) return "en-cours";
  if (sessions.length > 0) return "complet";
  if (jour > aujourdhui) return "a-venir";
  const jourSemaine = new Date(`${jour}T12:00:00Z`).getUTCDay();
  return jourSemaine === 0 || jourSemaine === 6 ? "non-travaille" : "vide";
}

/**
 * Reconstitue les sessions de travail à partir des pointages bruts (entrées et sorties),
 * tels que renvoyés par GET /clock-events pour une équipe.
 * Chaque entrée ouvre une session, la sortie suivante du même employé la ferme.
 */
export function sessionsDepuisEvenements(evenements: ClockEvent[], maintenant: Date, fuseau?: string): WorkSession[] {
  const parEmploye = new Map<string, ClockEvent[]>();
  for (const e of evenements) {
    if (e.status === "REJETE") continue; // un pointage rejeté ne compte pas
    parEmploye.set(e.userId, [...(parEmploye.get(e.userId) ?? []), e]);
  }

  const sessions: WorkSession[] = [];
  for (const [userId, liste] of parEmploye) {
    let entree: ClockEvent | null = null;
    for (const e of [...liste].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))) {
      if (e.type === "ENTREE") {
        if (entree) sessions.push(sessionOuverte(entree, userId, maintenant, fuseau)); // entrée sans sortie
        entree = e;
      } else if (entree) {
        sessions.push({
          userId,
          user: entree.user,
          teamId: entree.teamId ?? null,
          workDate: jourIso(new Date(entree.occurredAt), fuseau),
          entryAt: entree.occurredAt,
          exitAt: e.occurredAt,
          minutes: minutesEntre(entree.occurredAt, new Date(e.occurredAt)),
          status: "COMPLETE",
          workMode: entree.workMode,
        });
        entree = null;
      }
    }
    if (entree) sessions.push(sessionOuverte(entree, userId, maintenant, fuseau));
  }
  return sessions;
}

function sessionOuverte(entree: ClockEvent, userId: string, maintenant: Date, fuseau?: string): WorkSession {
  const incomplete = minutesEntre(entree.occurredAt, maintenant) > LIMITE_SESSION_MINUTES;
  return {
    userId,
    user: entree.user,
    teamId: entree.teamId ?? null,
    workDate: jourIso(new Date(entree.occurredAt), fuseau),
    entryAt: entree.occurredAt,
    exitAt: null,
    minutes: 0,
    status: incomplete ? "INCOMPLETE" : "OPEN",
    workMode: entree.workMode,
  };
}
