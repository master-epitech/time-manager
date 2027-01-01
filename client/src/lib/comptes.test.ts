import { describe, expect, it } from "vitest";
import { LEA, EQUIPES } from "@/mocks";
import { dateFr, equipesAutorisees, etatCompte, peutAnonymiser } from "./comptes";

describe("comptes", () => {
  it("décrit l'état d'un compte", () => {
    expect(etatCompte(LEA)).toEqual({ texte: "Actif · Microsoft lié", ton: "actif" });
    expect(etatCompte({ ...LEA, isActive: false }).texte).toBe("Désactivé");
    expect(etatCompte({ ...LEA, invitationStatus: "PENDING" }).texte).toBe("Actif · invitation envoyée");
    expect(etatCompte({ ...LEA, authProvider: "PASSWORD", invitationStatus: "NONE" }).texte).toBe("Actif");
  });

  it("n'autorise l'anonymisation que sur un compte désactivé, par la RH ou l'admin (TM-68)", () => {
    const desactive = { ...LEA, isActive: false };
    expect(peutAnonymiser(desactive, true)).toBe(true);
    expect(peutAnonymiser(LEA, true)).toBe(false);
    expect(peutAnonymiser(desactive, false)).toBe(false);
    expect(peutAnonymiser({ ...desactive, isAnonymized: true }, true)).toBe(false);
    expect(etatCompte({ ...desactive, isAnonymized: true }).texte).toBe("Anonymisé");
  });

  it("formate une date", () => {
    expect(dateFr("2026-09-30")).toBe("30/09/2026");
  });

  it("limite le manager à ses équipes", () => {
    const karim = "55555555-5555-5555-5555-555555555505";
    expect(equipesAutorisees(EQUIPES, karim, false).map((e) => e.code)).toEqual(["CS-N1"]);
    expect(equipesAutorisees(EQUIPES, karim, true)).toHaveLength(3);
  });
});
