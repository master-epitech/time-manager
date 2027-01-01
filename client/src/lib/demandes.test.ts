import { describe, expect, it } from "vitest";
import { ApiError } from "@/lib/api";
import type { Absence, CorrectionRequest } from "@/lib/api/types";
import { detailAbsence, filtrerDemandes, joursOuvres, messageErreurDemande, versDemandes } from "./demandes";

const absence = (p: Partial<Absence>): Absence => ({
  id: "a",
  userId: "u",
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
  id: "c",
  userId: "u",
  workDate: "2026-11-13",
  proposedEntryAt: "2026-11-13T07:50:00.000Z",
  proposedExitAt: "2026-11-13T16:05:00.000Z",
  status: "APPROUVEE",
  ...p,
});

describe("Mes demandes", () => {
  it("décrit une absence sur plusieurs jours et sur un seul jour", () => {
    expect(detailAbsence(absence({}))).toBe("21/12 → 24/12 · 4 jours");
    expect(detailAbsence(absence({ startDate: "2026-11-23", endDate: "2026-11-23", daysCount: 1 }))).toBe("23/11 · 1 jour");
  });

  it("met les demandes en attente en premier, puis les plus récentes", () => {
    const liste = versDemandes(
      [absence({ id: "ancienne", startDate: "2026-10-01", endDate: "2026-10-01", status: "REFUSEE" }), absence({ id: "attente" })],
      [correction({ id: "corr" })],
      "Europe/Paris",
    );
    expect(liste.map((d) => d.id)).toEqual(["attente", "corr", "ancienne"]);
    expect(liste[1].detail).toBe("13/11 · entrée 08:50 · sortie 17:05");
  });

  it("ne permet d'annuler qu'une absence en attente", () => {
    const [attente, validee] = versDemandes([absence({ id: "1" }), absence({ id: "2", status: "APPROUVEE" })], []);
    expect(attente.annulable).toBe(true);
    expect(validee.annulable).toBe(false);
  });

  it("filtre par onglet", () => {
    const liste = versDemandes([absence({ id: "1" }), absence({ id: "2", status: "APPROUVEE" })], [correction({})]);
    expect(filtrerDemandes(liste, "TOUTES")).toHaveLength(3);
    expect(filtrerDemandes(liste, "EN_ATTENTE")).toHaveLength(1);
    expect(filtrerDemandes(liste, "TRAITEES")).toHaveLength(2);
  });

  it("compte les jours ouvrés, sans les week-ends", () => {
    expect(joursOuvres("2026-12-21", "2026-12-27")).toBe(5); // lundi → dimanche
    expect(joursOuvres("2026-12-26", "2026-12-27")).toBe(0); // week-end seul
    expect(joursOuvres("2026-12-24", "2026-12-21")).toBe(0); // dates inversées
  });

  it("explique les erreurs métier, avec la précision du serveur", () => {
    expect(messageErreurDemande(new ApiError(409, "ABSENCE_OVERLAP", "x"))).toBe("Vous avez déjà une absence sur cette période.");
    const solde = new ApiError(400, "VALIDATION_ERROR", "Certaines informations sont invalides.", [
      { field: "typeId", message: "restant : 2 jour(s), demandé : 4" },
    ]);
    expect(messageErreurDemande(solde)).toBe("Certaines informations sont invalides. (restant : 2 jour(s), demandé : 4)");
  });
});
