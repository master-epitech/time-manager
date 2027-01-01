import { describe, expect, it } from "vitest";
import type { TeleworkPlan } from "@/lib/api/types";
import { versDemandes } from "./demandes";
import { construireGrille } from "./planning";
import { couvre, detailTeletravail, statutTeletravail, verifierJourTeletravail } from "./teletravail";

const plan = (extra: Partial<TeleworkPlan>): TeleworkPlan => ({
  id: "t1",
  userId: "u1",
  isoWeekday: 3,
  startDate: "2026-09-02",
  endDate: null,
  validatedBy: "m1",
  validatedAt: "2026-08-28T09:00:00Z",
  ...extra,
});

// 23/12/2026 est un mercredi, 25/12 un vendredi, 26/12 un samedi
const regulier = plan({});
const ponctuel = plan({ id: "t2", isoWeekday: 5, startDate: "2027-01-08", endDate: "2027-01-08", validatedAt: null });

describe("télétravail", () => {
  it("décrit un jour régulier et un jour ponctuel", () => {
    expect(detailTeletravail(regulier)).toBe("Tous les mercredis depuis le 02/09");
    expect(detailTeletravail(ponctuel)).toBe("08/01 · ponctuel");
    expect(statutTeletravail(regulier)).toBe("APPROUVEE");
    expect(statutTeletravail(ponctuel)).toBe("EN_ATTENTE");
  });

  it("ne couvre que le jour de la semaine, dans la période", () => {
    expect(couvre(regulier, "2026-12-23")).toBe(true);
    expect(couvre(regulier, "2026-12-24")).toBe(false);
    expect(couvre(ponctuel, "2027-01-08")).toBe(true);
    expect(couvre(ponctuel, "2027-01-15")).toBe(false);
  });

  it("refuse un jour passé, un week-end ou un jour déjà demandé", () => {
    const plans = [regulier, ponctuel];
    expect(verifierJourTeletravail("2026-12-18", "2026-12-21", plans)).toMatch(/plus tard/);
    expect(verifierJourTeletravail("2026-12-26", "2026-12-21", plans)).toMatch(/ouvré/);
    expect(verifierJourTeletravail("2026-12-23", "2026-12-21", plans)).toMatch(/déjà en télétravail/);
    expect(verifierJourTeletravail("2027-01-08", "2026-12-21", plans)).toMatch(/en attente/);
    expect(verifierJourTeletravail("2026-12-22", "2026-12-21", plans)).toBeNull();
  });

  it("suit le statut du back : une demande refusée garde son motif et ne bloque plus le jour (TM-127)", () => {
    const refuse = plan({ id: "t3", isoWeekday: 2, startDate: "2026-12-22", endDate: "2026-12-22", validatedAt: null, status: "REFUSEE", decisionReason: "Réunion d'équipe" });
    expect(statutTeletravail(refuse)).toBe("REFUSEE");
    expect(verifierJourTeletravail("2026-12-22", "2026-12-21", [refuse])).toBeNull();
    expect(versDemandes([], [], undefined, [refuse])[0]).toMatchObject({ statut: "REFUSEE", commentaire: "Réunion d'équipe" });
    const semaines = construireGrille("2026-12-01", [], [], "2026-12-21", [refuse]);
    expect(semaines.flat().some((c) => c.teletravailEnAttente)).toBe(false);
  });

  it("apparaît dans Mes demandes et, en attente, dans le planning", () => {
    const demandes = versDemandes([], [], undefined, [regulier, ponctuel]);
    expect(demandes[0]).toMatchObject({ nature: "TELETRAVAIL", statut: "EN_ATTENTE", annulable: false });

    const semaines = construireGrille("2027-01-01", [], [], "2026-12-21", [ponctuel]);
    const cases = semaines.flat();
    expect(cases.find((c) => c.jour === "2027-01-08")?.teletravailEnAttente).toBe(true);
    expect(cases.filter((c) => c.teletravailEnAttente)).toHaveLength(1);
  });
});
