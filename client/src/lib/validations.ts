/**
 * Règles de l'écran manager « À valider » (TM-123) : demandes en attente de l'équipe
 * (absences, corrections, télétravail ponctuel depuis TM-101),
 * périmètre du manager, validation groupée avec résultat ligne par ligne.
 */
import type { Absence, CorrectionRequest, Feature, TeleworkPlan, UserSummary } from "@/lib/api/types";
import { detailAbsence, detailCorrection, messageErreurDemande } from "@/lib/demandes";
import { detailTeletravail, statutTeletravail } from "@/lib/teletravail";

export type Portee = "TEAM" | "DEPARTMENT" | "ALL";

const ORDRE: Portee[] = ["TEAM", "DEPARTMENT", "ALL"];

/**
 * Périmètre le plus large accordé par une famille de droits (ex. ABSENCE_APPROVE_TEAM → TEAM).
 * null : le profil actif n'a pas ce droit.
 */
export function porteeDe(features: Feature[], famille: string): Portee | null {
  const portees = features
    .filter((f) => f.code.startsWith(`${famille}_`))
    .map((f) => f.scope)
    .filter((s): s is Portee => (ORDRE as string[]).includes(s));
  if (portees.length === 0) return null;
  return portees.reduce((a, b) => (ORDRE.indexOf(b) > ORDRE.indexOf(a) ? b : a));
}

export type NatureAValider = "ABSENCE" | "CORRECTION" | "TELETRAVAIL";
export type FiltreAValider = "TOUS" | NatureAValider;

export type DemandeAValider = {
  id: string;
  nature: NatureAValider;
  demandeur: string;
  type: string;
  detail: string;
  jour: string;
  commentaire: string | null;
  /** Les corrections se traitent une par une (elles modifient des pointages) */
  groupable: boolean;
};

export function nomComplet(user?: UserSummary | null): string {
  return user ? `${user.firstName} ${user.lastName}` : "Collaborateur";
}

/** Absences, corrections et télétravail en attente, les plus anciennes d'abord (traitées en premier) */
export function versDemandesAValider(
  absences: Absence[],
  corrections: CorrectionRequest[],
  fuseau?: string,
  teletravail: TeleworkPlan[] = [],
): DemandeAValider[] {
  return [
    ...absences
      .filter((a) => a.status === "EN_ATTENTE")
      .map((a) => ({
        id: a.id,
        nature: "ABSENCE" as const,
        demandeur: nomComplet(a.user),
        type: a.typeLabel,
        detail: detailAbsence(a),
        jour: a.startDate,
        commentaire: a.reason ?? null,
        groupable: true,
      })),
    ...corrections
      .filter((c) => c.status === "EN_ATTENTE")
      .map((c) => ({
        id: c.id,
        nature: "CORRECTION" as const,
        demandeur: nomComplet(c.user),
        type: "Correction de pointage",
        detail: detailCorrection(c, fuseau),
        jour: c.workDate,
        commentaire: c.reason ?? null,
        groupable: false,
      })),
    ...teletravail
      .filter((t) => statutTeletravail(t) === "EN_ATTENTE")
      .map((t) => ({
        id: t.id,
        nature: "TELETRAVAIL" as const,
        demandeur: nomComplet(t.user),
        type: "Télétravail",
        detail: detailTeletravail(t),
        jour: t.startDate,
        commentaire: null,
        groupable: true,
      })),
  ].sort((a, b) => a.jour.localeCompare(b.jour) || a.demandeur.localeCompare(b.demandeur));
}

export function filtrerAValider(demandes: DemandeAValider[], filtre: FiltreAValider): DemandeAValider[] {
  return filtre === "TOUS" ? demandes : demandes.filter((d) => d.nature === filtre);
}

export type ResultatDecision = { demande: DemandeAValider; ok: boolean; message?: string };

/**
 * Applique une décision à plusieurs demandes : chacune est envoyée séparément et le back
 * la revérifie ; un échec n'empêche pas les autres (résultat ligne par ligne).
 */
export async function deciderEnLot(
  demandes: DemandeAValider[],
  decision: (demande: DemandeAValider) => Promise<unknown>,
): Promise<ResultatDecision[]> {
  const issues = await Promise.allSettled(demandes.map((d) => decision(d)));
  return issues.map((issue, i) =>
    issue.status === "fulfilled"
      ? { demande: demandes[i], ok: true }
      : { demande: demandes[i], ok: false, message: messageErreurDemande(issue.reason) },
  );
}
