import { describe, expect, it } from "vitest";
import { calculerChallenge } from "./microsoft";

describe("PKCE", () => {
  it("calcule le code_challenge S256 de l'exemple de la RFC 7636", async () => {
    await expect(calculerChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).resolves.toBe(
      "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
    );
  });
});
