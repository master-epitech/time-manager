import { describe, expect, it } from "vitest";
import type { Absence, Anomaly, PlanningDay, WorkSession } from "@/lib/api/types";
import { calculerIndicateurs, debutPeriodeFiche, elementsEnCours, joursPointes } from "./fiche";

const session = (jour: string, minutes: number, extra: Partial<WorkSession> = {}): WorkSession => ({
  userId: "u1",
  workDate: jour,
  entryAt: `${jour}T08:00:00Z`,
  exitAt: `${jour}T16:00:00Z`,
  minutes,
  status: "COMPLETE",
  workMode: "BUREAU",
  ...extra,
});
const jour = (date: string, sessions: WorkSession[] = []): PlanningDay => ({ date, workMode: "BUREAU", sessions });

const anomalie = (extra: Partial<Anomaly>): Anomaly => ({
  id: "an1",
  userId: "u1",
  anomalyDate: "2026-12-08",
  type: "RETARD",
  status: "OUVERTE",
  ...extra,
});
const absence = (extra: Partial<Absence>): Absence => ({
  id: "ab1",
  userId: "u1",
  typeId: 1,
  typeCode: "CP",
  typeLabel: "Congés payés",
  startDate: "2026-12-10",
  endDate: "2026-12-11",
  status: "APPROUVEE",
  daysCount: 2,
  ...extra,
});

describe("période de la fiche", () => {
  it("commence au 1er du mois, au lundi, ou trois semaines avant le lundi", () => {
    expect(debutPeriodeFiche("MOIS", "2026-12-21")).toBe("2026-12-01");
    expect(debutPeriodeFiche("SEMAINE", "2026-12-23")).toBe("2026-12-21");
    expect(debutPeriodeFiche("QUATRE_SEMAINES", "2026-12-23")).toBe("2026-11-30");
  });
});

describe("calculerIndicateurs", () => {
  // Semaine du 7/12 : 5 jours de 7 h 30 (37 h 30) dont un en télétravail ; semaine du 14/12 : 1 jour de 7 h
  const jours = [
    ...["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"].map((d, i) =>
      jour(d, [session(d, 450, { workMode: i === 2 ? "REMOTE" : "BUREAU" })]),
    ),
    jour("2026-12-14", [session("2026-12-14", 420)]),
    jour("2026-12-15", [session("2026-12-15", 0, { status: "INCOMPLETE", exitAt: null })]),
    jour("2026-11-30", [session("2026-11-30", 480)]), // hors période
  ];
  const ind = calculerIndicateurs(
    jours,
    [absence({}), absence({ id: "ab2", status: "EN_ATTENTE", startDate: "2026-12-28", endDate: "2026-12-29" })],
    [anomalie({}), anomalie({ id: "an2", type: "SESSION_INCOMPLETE", anomalyDate: "2026-12-15" }), anomalie({ id: "an3", status: "RESOLUE", anomalyDate: "2026-11-20" })],
    "2026-12-01",
    "2026-12-16",
  );

  it("calcule moyennes, heures supplémentaires et retards sur la période", () => {
    expect(ind.minutes).toBe(5 * 450 + 420);
    expect(ind.joursTravailles).toBe(6);
    expect(ind.moyenneJour).toBe(445);
    expect(ind.moyenneSemaine).toBe(Math.round((5 * 450 + 420) / 2));
    expect(ind.heuresSup).toBe(5 * 450 - 35 * 60);
    expect(ind.retards).toBe(1);
    expect(ind.tauxRetard).toBe(17);
    expect(ind.anomaliesOuvertes).toBe(2);
  });

  it("range les heures par semaine et mesure la part de télétravail et les congés pris", () => {
    expect(ind.semaines.map((s) => s.minutes)).toEqual([0, 5 * 450, 420]);
    expect(ind.partTeletravail).toBe(17);
    expect(ind.congesPris).toBe(2);
  });
});

describe("listes", () => {
  it("réunit anomalies ouvertes et demandes en attente, les plus récentes d'abord", () => {
    const liste = elementsEnCours(
      [anomalie({}), anomalie({ id: "an3", status: "RESOLUE" })],
      [absence({ status: "EN_ATTENTE", startDate: "2026-12-28" }), absence({ id: "ab9" })],
      [],
    );
    expect(liste.map((e) => e.nature)).toEqual(["ABSENCE", "ANOMALIE"]);
  });

  it("garde les jours pointés de la période, du plus récent au plus ancien", () => {
    const jours = [jour("2026-12-02", [session("2026-12-02", 400)]), jour("2026-12-03"), jour("2026-12-04", [session("2026-12-04", 400)])];
    expect(joursPointes(jours, "2026-12-01", "2026-12-21").map((j) => j.date)).toEqual(["2026-12-04", "2026-12-02"]);
  });
});
