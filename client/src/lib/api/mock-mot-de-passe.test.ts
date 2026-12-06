import { describe, expect, it } from "vitest";
import { mockClient as api } from "./mock-client";

// Fichier de test séparé : le mot de passe changé ici ne gêne pas les autres tests
const KARIM = "karim.benali@trinity-market.example";

describe("changement de mot de passe factice", () => {
  it("applique les règles puis exige le nouveau mot de passe à la connexion", async () => {
    await api.auth.login({ email: KARIM, password: "demo" });

    await expect(api.auth.changePassword("demo", "court")).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await api.auth.changePassword("demo", "NouveauMotDePasse2026");
    await expect(api.auth.changePassword("demo", "AutreMotDePasse2026")).rejects.toMatchObject({
      code: "INVALID_CURRENT_PASSWORD",
    });

    await api.auth.logout();
    await expect(api.auth.login({ email: KARIM, password: "demo" })).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await api.auth.login({ email: KARIM, password: "NouveauMotDePasse2026" });
    expect((await api.auth.me()).user.firstName).toBe("Karim");
    await api.auth.logout();
  });
});
