import { describe, expect, it } from "vitest";
import type { Absence, WorkSession } from "@/lib/api";
import { statutMaintenant } from "./equipe";

const session = (partiel: Partial<WorkSession>): WorkSession => ({
  userId: "u",
  workDate: "2026-11-27",
  entryAt: "2026-11-27T07:30:00.000Z",
  exitAt: null,
  minutes: 0,
  status: "OPEN",
  workMode: "BUREAU",
  ...partiel,
});

const conge: Absence = {
  id: "a",
  userId: "u",
  typeId: 1,
  typeCode: "CP",
  typeLabel: "Congés payés",
  startDate: "2026-11-27",
  endDate: "2026-11-30",
  status: "APPROUVEE",
  daysCount: 2,
};

describe("statut maintenant", () => {
  it("affiche présent ou télétravail avec l'heure d'arrivée (heure de Paris)", () => {
    expect(statutMaintenant([session({})], [], "2026-11-27")).toMatchObject({ code: "present", detail: "depuis 08:30" });
    expect(statutMaintenant([session({ workMode: "REMOTE" })], [], "2026-11-27").code).toBe("teletravail");
  });

  it("donne la priorité au congé validé", () => {
    expect(statutMaintenant([], [conge], "2026-11-27")).toMatchObject({ code: "conge", detail: "Congés payés · jusqu'au 30/11" });
    expect(statutMaintenant([], [{ ...conge, status: "EN_ATTENTE" }], "2026-11-27").code).toBe("absent");
  });

  it("distingue journée terminée, absence et week-end", () => {
    const finie = session({ exitAt: "2026-11-27T15:05:00.000Z", status: "COMPLETE", minutes: 455 });
    expect(statutMaintenant([finie], [], "2026-11-27")).toMatchObject({ code: "parti", detail: "sortie à 16:05" });
    expect(statutMaintenant([], [], "2026-11-27").code).toBe("absent");
    expect(statutMaintenant([], [], "2026-11-28").code).toBe("repos");
  });
});
