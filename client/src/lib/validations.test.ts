import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import type { Absence, CorrectionRequest, Feature } from "@/lib/api/types";
import { deciderEnLot, filtrerAValider, porteeDe, versDemandesAValider } from "./validations";

const f = (code: string, scope: Feature["scope"]): Feature => ({ code, label: code, scope, module: "X" });

const lea = { id: "u1", firstName: "Léa", lastName: "Dubois", email: "l@x", matricule: "1", status: "ACTIF", isActive: true } as const;

const absence = (p: Partial<Absence>): Absence => ({
  id: "a1",
  userId: "u1",
  user: lea,
  typeId: 1,
  typeCode: "CP",
  typeLabel: "Congés payés",
  startDate: "2026-12-21",
  endDate: "2026-12-24",
  status: "EN_ATTENTE",
  daysCount: 4,
  ...p,
});

const correction = (p: Partial<CorrectionRequest>): CorrectionRequest => ({
  id: "c1",
  userId: "u1",
  user: lea,
  workDate: "2026-12-10",
  proposedExitAt: "2026-12-10T16:30:00.000Z",
  reason: "Oubli",
  status: "EN_ATTENTE",
  ...p,
});

describe("À valider", () => {
  it("déduit le périmètre le plus large d'une famille de droits", () => {
    expect(porteeDe([f("ABSENCE_APPROVE_TEAM", "TEAM")], "ABSENCE_APPROVE")).toBe("TEAM");
    expect(porteeDe([f("ABSENCE_APPROVE_TEAM", "TEAM"), f("ABSENCE_APPROVE_ALL", "ALL")], "ABSENCE_APPROVE")).toBe("ALL");
    expect(porteeDe([f("ABSENCE_REQUEST", "SELF")], "ABSENCE_APPROVE")).toBeNull();
  });

  it("ajoute les jours de télétravail en attente, validables en lot (TM-101)", () => {
    const teletravail = [
      { id: "t1", userId: "u1", user: lea, isoWeekday: 2, startDate: "2026-12-22", endDate: "2026-12-22", status: "EN_ATTENTE" as const },
      { id: "t2", userId: "u1", user: lea, isoWeekday: 3, startDate: "2026-09-02", endDate: null, status: "APPROUVEE" as const },
    ];
    const demandes = versDemandesAValider([], [], undefined, teletravail);
    expect(demandes).toHaveLength(1);
    expect(demandes[0]).toMatchObject({ nature: "TELETRAVAIL", demandeur: "Léa Dubois", detail: "22/12 · ponctuel", groupable: true });
    expect(filtrerAValider(demandes, "TELETRAVAIL")).toHaveLength(1);
    expect(filtrerAValider(demandes, "ABSENCE")).toHaveLength(0);
  });

  it("ne garde que les demandes en attente, les plus anciennes d'abord", () => {
    const liste = versDemandesAValider(
      [absence({}), absence({ id: "a2", status: "APPROUVEE" })],
      [correction({})],
      "Europe/Paris",
    );
    expect(liste.map((d) => d.id)).toEqual(["c1", "a1"]);
    expect(liste[0]).toMatchObject({ demandeur: "Léa Dubois", groupable: false, detail: "10/12 · sortie 17:30" });
    expect(liste[1].groupable).toBe(true);
  });

  it("filtre par nature", () => {
    const liste = versDemandesAValider([absence({})], [correction({})]);
    expect(filtrerAValider(liste, "ABSENCE")).toHaveLength(1);
    expect(filtrerAValider(liste, "TOUS")).toHaveLength(2);
  });

  it("valide en lot et rend le résultat ligne par ligne", async () => {
    const liste = versDemandesAValider([absence({ id: "ok" }), absence({ id: "ko", startDate: "2026-12-28", endDate: "2026-12-28" })], []);
    const resultats = await deciderEnLot(liste, async (d) => {
      if (d.id === "ko") throw new ApiError(409, "INVALID_STATE", "x");
    });
    expect(resultats.map((r) => [r.demande.id, r.ok])).toEqual([
      ["ok", true],
      ["ko", false],
    ]);
    expect(resultats[1].message).toContain("déjà été traitée");
  });
});
