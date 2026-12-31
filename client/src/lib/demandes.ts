/**
 * Règles d'affichage de l'écran « Mes demandes » (TM-122) : absences, corrections de pointage
 * et télétravail (TM-101) réunis dans une seule liste, triés, filtrés, et messages d'erreur métier.
 */
import { ApiError } from "@/lib/api";
import type { Absence, CorrectionRequest, RequestStatus, TeleworkPlan } from "@/lib/api/types";
import { detailTeletravail, statutTeletravail } from "@/lib/teletravail";
import { formatHeure } from "@/lib/temps";

export { joursOuvres } from "@/lib/temps";

export type NatureDemande = "ABSENCE" | "CORRECTION" | "TELETRAVAIL";
export type Onglet = "TOUTES" | "EN_ATTENTE" | "TRAITEES";

/** Une ligne de la liste « Mes demandes », quelle que soit sa nature */
export type Demande = {
  id: string;
  nature: NatureDemande;
  type: string;
  detail: string;
  /** Date de référence pour le tri (premier jour concerné) */
  jour: string;
  statut: RequestStatus;
  commentaire: string | null;
  /** Seule une absence en attente peut être annulée par l'employé */
  annulable: boolean;
};

export const LIBELLE_STATUT: Record<RequestStatus, string> = {
  EN_ATTENTE: "En attente",
  APPROUVEE: "Validée",
  REFUSEE: "Refusée",
};

/** "21/12" à partir de "2026-12-21" */
export function jourMois(jour: string): string {
  const [, mois, j] = jour.split("-");
  return `${j}/${mois}`;
}

function pluriel(n: number, mot: string): string {
  return `${n} ${mot}${n > 1 ? "s" : ""}`;
}

/** "21/12 → 24/12 · 4 jours" ou "23/11 · 1 jour" */
export function detailAbsence(absence: Pick<Absence, "startDate" | "endDate" | "daysCount">): string {
  const periode =
    absence.startDate === absence.endDate
      ? jourMois(absence.startDate)
      : `${jourMois(absence.startDate)} → ${jourMois(absence.endDate)}`;
  return `${periode} · ${pluriel(absence.daysCount, "jour")}`;
}

/** "13/11 · entrée 08:50 · sortie 17:05" (heures dans le fuseau de l'organisation) */
export function detailCorrection(
  correction: Pick<CorrectionRequest, "workDate" | "proposedEntryAt" | "proposedExitAt">,
  fuseau?: string,
): string {
  const morceaux = [jourMois(correction.workDate)];
  if (correction.proposedEntryAt) morceaux.push(`entrée ${formatHeure(correction.proposedEntryAt, fuseau)}`);
  if (correction.proposedExitAt) morceaux.push(`sortie ${formatHeure(correction.proposedExitAt, fuseau)}`);
  return morceaux.join(" · ");
}

/** Réunit absences, corrections et télétravail : demandes en attente d'abord, puis les plus récentes */
export function versDemandes(
  absences: Absence[],
  corrections: CorrectionRequest[],
  fuseau?: string,
  teletravail: TeleworkPlan[] = [],
): Demande[] {
  const lignes: Demande[] = [
    ...absences.map((a) => ({
      id: a.id,
      nature: "ABSENCE" as const,
      type: a.typeLabel,
      detail: detailAbsence(a),
      jour: a.startDate,
      statut: a.status,
      commentaire: a.reason ?? null,
      annulable: a.status === "EN_ATTENTE",
    })),
    ...corrections.map((c) => ({
      id: c.id,
      nature: "CORRECTION" as const,
      type: "Correction de pointage",
      detail: detailCorrection(c, fuseau),
      jour: c.workDate,
      statut: c.status,
      commentaire: c.reason ?? null,
      annulable: false,
    })),
    ...teletravail.map((t) => ({
      id: t.id,
      nature: "TELETRAVAIL" as const,
      type: "Télétravail",
      detail: detailTeletravail(t),
      jour: t.startDate,
      statut: statutTeletravail(t),
      commentaire: t.decisionReason ?? null,
      annulable: false,
    })),
  ];
  const enAttente = (d: Demande) => (d.statut === "EN_ATTENTE" ? 0 : 1);
  return lignes.sort((a, b) => enAttente(a) - enAttente(b) || b.jour.localeCompare(a.jour));
}

export function filtrerDemandes(demandes: Demande[], onglet: Onglet): Demande[] {
  if (onglet === "EN_ATTENTE") return demandes.filter((d) => d.statut === "EN_ATTENTE");
  if (onglet === "TRAITEES") return demandes.filter((d) => d.statut !== "EN_ATTENTE");
  return demandes;
}

/** Message d'erreur d'une demande, avec la précision donnée par le serveur (solde restant…) */
export function messageErreurDemande(erreur: unknown): string {
  if (!(erreur instanceof ApiError)) return "La demande n'a pas pu être envoyée. Réessayez.";
  if (erreur.code === "ABSENCE_OVERLAP") return "Vous avez déjà une absence sur cette période.";
  if (erreur.code === "INVALID_STATE") return "Cette demande a déjà été traitée.";
  const precision = Array.isArray(erreur.details)
    ? (erreur.details as { message?: unknown }[]).map((d) => d.message).find((m) => typeof m === "string")
    : undefined;
  return precision ? `${erreur.message} (${precision})` : erreur.message;
}
