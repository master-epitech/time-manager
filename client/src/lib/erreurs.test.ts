import { afterEach, describe, expect, it, vi } from "vitest";
import { journaliserErreur, referenceErreur } from "./erreurs";

describe("erreurs inattendues", () => {
  afterEach(() => vi.restoreAllMocks());

  it("lit la référence (digest) d'une erreur serveur", () => {
    const erreur = Object.assign(new Error("x"), { digest: "abc123" });
    expect(referenceErreur(erreur)).toBe("abc123");
  });

  it("n'invente pas de référence pour une erreur client ou une valeur quelconque", () => {
    expect(referenceErreur(new Error("x"))).toBeNull();
    expect(referenceErreur("texte")).toBeNull();
    expect(referenceErreur(null)).toBeNull();
  });

  it("journalise une ligne courte sans le message de l'erreur", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    journaliserErreur(Object.assign(new TypeError("email de Léa invalide"), { digest: "d1" }), "app");
    const ligne = String(spy.mock.calls[0][0]);
    expect(ligne).toBe("[Time Manager] Erreur inattendue (lieu=app, type=TypeError, ref=d1)");
    expect(ligne).not.toContain("Léa");
  });
});
