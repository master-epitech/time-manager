import { describe, expect, it } from "vitest";
import type { Absence, PlanningDay, WorkSession } from "@/lib/api/types";
import {
  bornesGrille,
  construireGrille,
  decalerMois,
  finMois,
  libelleMois,
  resumerMois,
} from "./planning";

const session = (
  jour: string,
  minutes: number,
  status: WorkSession["status"] = "COMPLETE",
): WorkSession => ({
  userId: "u1",
  workDate: jour,
  entryAt: `${jour}T08:00:00Z`,
  exitAt: status === "COMPLETE" ? `${jour}T12:00:00Z` : null,
  minutes,
  status,
  workMode: "BUREAU",
});

const jour = (date: string, extra: Partial<PlanningDay> = {}): PlanningDay => ({
  date,
  workMode: "BUREAU",
  holiday: null,
  absence: null,
  sessions: [],
  ...extra,
});

describe("mois", () => {
  it("décale d'un mois à l'autre, y compris au changement d'année", () => {
    expect(decalerMois("2026-12-01", 1)).toBe("2027-01-01");
    expect(decalerMois("2027-01-01", -1)).toBe("2026-12-01");
    expect(finMois("2027-02-01")).toBe("2027-02-28");
    expect(libelleMois("2026-12-01")).toBe("Décembre 2026");
  });

  it("couvre des semaines complètes, du lundi au dimanche", () => {
    // Décembre 2026 : le 1er est un mardi, le 31 un jeudi
    expect(bornesGrille("2026-12-01")).toEqual({
      debut: "2026-11-30",
      fin: "2027-01-03",
    });
  });
});

describe("construireGrille", () => {
  const demandes: Absence[] = [
    {
      id: "a1",
      userId: "u1",
      typeId: 1,
      typeCode: "CP",
      typeLabel: "Congés payés",
      startDate: "2026-12-28",
      endDate: "2026-12-29",
      status: "EN_ATTENTE",
      daysCount: 2,
    },
  ];
  const jours = [
    jour("2026-12-02", {
      workMode: "REMOTE",
      sessions: [session("2026-12-02", 240), session("2026-12-02", 210)],
    }),
    jour("2026-12-09", { workMode: "REMOTE", absence: "Congés payés" }),
    jour("2026-12-14", { sessions: [session("2026-12-14", 0, "INCOMPLETE")] }),
    jour("2026-12-15", { sessions: [session("2026-12-15", 0, "OPEN")] }),
    jour("2026-12-21", { sessions: [session("2026-12-21", 0, "OPEN")] }),
    jour("2026-12-23", { workMode: "REMOTE" }),
    jour("2026-12-25", { holiday: "Noël" }),
  ];
  const semaines = construireGrille(
    "2026-12-01",
    jours,
    demandes,
    "2026-12-21",
  );
  const cas = (j: string) => semaines.flat().find((c) => c.jour === j)!;

  it("range les jours en semaines de 7 cases", () => {
    expect(semaines).toHaveLength(5);
    expect(semaines.every((s) => s.length === 7)).toBe(true);
    expect(cas("2026-11-30").dansLeMois).toBe(false);
  });

  it("marque le télétravail, sauf un jour d'absence ; distingue le télétravail prévu", () => {
    expect(cas("2026-12-02").teletravail).toBe(true);
    expect(cas("2026-12-02").aVenir).toBe(false);
    expect(cas("2026-12-09").teletravail).toBe(false);
    expect(cas("2026-12-09").absence).toBe("Congés payés");
    expect(cas("2026-12-23")).toMatchObject({
      teletravail: true,
      aVenir: true,
    });
  });

  it("additionne les sessions terminées et signale les sessions incomplètes", () => {
    expect(cas("2026-12-02").minutes).toBe(450);
    expect(cas("2026-12-14")).toMatchObject({ minutes: 0, aRegulariser: true });
    // Ouverte un jour passé : sortie oubliée ; ouverte aujourd'hui : en cours
    expect(cas("2026-12-15")).toMatchObject({
      aRegulariser: true,
      enCours: false,
    });
    expect(cas("2026-12-21")).toMatchObject({
      aRegulariser: false,
      enCours: true,
    });
  });

  it("affiche les congés en attente, les fériés et les week-ends", () => {
    expect(cas("2026-12-28").congeEnAttente).toBe("Congés payés");
    expect(cas("2026-12-25")).toMatchObject({ ferie: "Noël", weekend: false });
    expect(cas("2026-12-26").weekend).toBe(true);
    expect(cas("2026-12-21").aujourdhui).toBe(true);
  });

  it("résume le mois affiché seulement", () => {
    expect(resumerMois(semaines)).toEqual({
      minutes: 450,
      joursTeletravail: 2,
      aRegulariser: 2,
    });
  });
});
