/**
 * Règles du télétravail (TM-101) : jours réguliers ou ponctuels, en attente tant que le manager
 * ne les a pas validés, et contrôles avant d'envoyer une demande ponctuelle.
 */
import type { RequestStatus, TeleworkPlan } from "@/lib/api/types";
import { jourSemaineIso } from "@/lib/temps";

const NOMS_JOURS = ["lundis", "mardis", "mercredis", "jeudis", "vendredis", "samedis", "dimanches"];

/** "21/12" à partir de "2026-12-21" */
const jourMois = (jour: string) => `${jour.slice(8, 10)}/${jour.slice(5, 7)}`;

/** Une demande ponctuelle porte sur un seul jour */
export function estPonctuel(plan: TeleworkPlan): boolean {
  return plan.endDate === plan.startDate;
}

/** Statut de la demande : celui du back (TM-127), sinon déduit de la validation */
export function statutTeletravail(plan: TeleworkPlan): RequestStatus {
  return plan.status ?? (plan.validatedAt ? "APPROUVEE" : "EN_ATTENTE");
}

/** "23/12 · ponctuel" ou "Tous les mercredis depuis le 01/09" */
export function detailTeletravail(plan: TeleworkPlan): string {
  if (estPonctuel(plan)) return `${jourMois(plan.startDate)} · ponctuel`;
  const jours = `Tous les ${NOMS_JOURS[plan.isoWeekday - 1]}`;
  return plan.endDate
    ? `${jours} du ${jourMois(plan.startDate)} au ${jourMois(plan.endDate)}`
    : `${jours} depuis le ${jourMois(plan.startDate)}`;
}

/** Le plan couvre-t-il ce jour ? */
export function couvre(plan: TeleworkPlan, jour: string): boolean {
  return (
    plan.isoWeekday === jourSemaineIso(jour) && plan.startDate <= jour && (!plan.endDate || jour <= plan.endDate)
  );
}

/**
 * Vérifie un jour de télétravail ponctuel avant l'envoi ; null si la demande est possible.
 * Le serveur reste la référence : ces contrôles évitent seulement les demandes inutiles.
 */
export function verifierJourTeletravail(jour: string, aujourdhui: string, plans: TeleworkPlan[]): string | null {
  if (!jour) return "Choisissez un jour.";
  if (jour < aujourdhui) return "Le jour doit être aujourd'hui ou plus tard.";
  if (jourSemaineIso(jour) > 5) return "Choisissez un jour ouvré (du lundi au vendredi).";
  // Une demande refusée ne bloque pas une nouvelle demande pour le même jour
  const existant = plans.find((p) => couvre(p, jour) && statutTeletravail(p) !== "REFUSEE");
  if (existant) {
    return statutTeletravail(existant) === "APPROUVEE"
      ? "Ce jour est déjà en télétravail."
      : "Vous avez déjà une demande de télétravail en attente pour ce jour.";
  }
  return null;
}
