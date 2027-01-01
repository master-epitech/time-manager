/**
 * Pastilles du menu manager (TM-126) : nombre de demandes à valider et d'anomalies ouvertes
 * dans le périmètre du profil actif, lus sur l'API (total de la pagination, une ligne par appel).
 */
import type { Feature, ListResponse } from "@/lib/api/types";
import type { FiltresPerimetre } from "@/lib/api/client";
import type { CompteurNav } from "@/lib/navigation";
import { porteeDe } from "@/lib/validations";

export type Compteurs = Record<CompteurNav, number>;

export const COMPTEURS_VIDES: Compteurs = { aValider: 0, anomalies: 0 };

/** Les quatre listes interrogées : seul leur total compte */
export type SourceCompteurs = {
  absences(f: FiltresPerimetre): Promise<ListResponse<unknown>>;
  corrections(f: FiltresPerimetre): Promise<ListResponse<unknown>>;
  anomalies(f: FiltresPerimetre): Promise<ListResponse<unknown>>;
  teletravail(f: FiltresPerimetre): Promise<ListResponse<unknown>>;
};

/** Statuts comptés : ce qui attend une action du manager */
const EN_ATTENTE = "EN_ATTENTE";
const ANOMALIES_OUVERTES = ["OUVERTE", "A_JUSTIFIER"] as const;

/** Total d'une liste paginée ; sans pagination, le nombre de lignes reçues */
export function totalDe(reponse: ListResponse<unknown>): number {
  return reponse.meta?.total ?? reponse.data.length;
}

/**
 * Calcule les deux compteurs. Un droit absent donne 0 sans appel ;
 * une liste en échec compte 0 (la pastille est une aide, jamais bloquante).
 */
export async function compterNav(features: Feature[], source: SourceCompteurs): Promise<Compteurs> {
  const porteeAbsences = porteeDe(features, "ABSENCE_APPROVE");
  const porteeCorrections = porteeDe(features, "POINTAGE_CORRECT");
  const porteeAnomalies = porteeDe(features, "ANOMALY_MANAGE");
  const porteeTeletravail = porteeDe(features, "TELEWORK_VALIDATE");

  const compter = (lire: Promise<ListResponse<unknown>>) => lire.then(totalDe, () => 0);
  const filtre = (scope: NonNullable<FiltresPerimetre["scope"]>, status: string): FiltresPerimetre => ({
    scope,
    status,
    page: 1,
    pageSize: 1,
  });

  const [absences, corrections, teletravail, ...anomalies] = await Promise.all([
    porteeAbsences ? compter(source.absences(filtre(porteeAbsences, EN_ATTENTE))) : 0,
    porteeCorrections ? compter(source.corrections(filtre(porteeCorrections, EN_ATTENTE))) : 0,
    porteeTeletravail ? compter(source.teletravail(filtre(porteeTeletravail, EN_ATTENTE))) : 0,
    ...ANOMALIES_OUVERTES.map((statut) =>
      porteeAnomalies ? compter(source.anomalies(filtre(porteeAnomalies, statut))) : 0,
    ),
  ]);

  return { aValider: absences + corrections + teletravail, anomalies: anomalies.reduce((a, b) => a + b, 0) };
}

/** Événement émis après une décision ou un classement : le menu relit ses compteurs */
export const EVENEMENT_COMPTEURS = "tm:compteurs";

export function signalerChangementCompteurs(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(EVENEMENT_COMPTEURS));
}
