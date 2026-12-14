import { describe, expect, it } from "vitest";
import type { Anomaly } from "@/lib/api/types";
import { debutPeriode, filtrerLignes, libelleType, niveauDe, versLignes } from "./anomalies";

const anomalie = (p: Partial<Anomaly>): Anomaly => ({
  id: "a1",
  userId: "u1",
  user: { id: "u1", firstName: "Léa", lastName: "Dubois", email: "l@x", matricule: "1", status: "ACTIF", isActive: true },
  anomalyDate: "2026-12-10",
  type: "SESSION_INCOMPLETE",
  status: "OUVERTE",
  ...p,
});

describe("Anomalies", () => {
  it("donne un libellé et un niveau à chaque type, même inconnu", () => {
    expect(libelleType("RETARD")).toBe("Retard");
    expect(niveauDe("RETARD")).toBe("INFORMATION");
    expect(niveauDe("SESSION_INCOMPLETE")).toBe("A_TRAITER");
    expect(libelleType("NOUVEAU_CAS")).toBe("Nouveau cas");
    expect(niveauDe("NOUVEAU_CAS")).toBe("A_TRAITER");
  });

  it("met les anomalies à traiter en premier, puis les plus récentes", () => {
    const lignes = versLignes([
      anomalie({ id: "info", type: "RETARD", anomalyDate: "2026-12-12" }),
      anomalie({ id: "vieille", anomalyDate: "2026-12-01" }),
      anomalie({ id: "recente", anomalyDate: "2026-12-11" }),
    ]);
    expect(lignes.map((l) => l.id)).toEqual(["recente", "vieille", "info"]);
    expect(lignes[0].employe).toBe("Léa Dubois");
  });

  it("calcule le début de la période", () => {
    expect(debutPeriode("SEMAINE", "2026-12-16")).toBe("2026-12-14"); // mercredi → lundi
    expect(debutPeriode("30_JOURS", "2026-12-30")).toBe("2026-12-01");
    expect(debutPeriode("TOUT", "2026-12-16")).toBeNull();
  });

  it("filtre par état, type et période", () => {
    const lignes = versLignes([
      anomalie({ id: "1" }),
      anomalie({ id: "2", status: "RESOLUE" }),
      anomalie({ id: "3", type: "RETARD", anomalyDate: "2026-11-01" }),
    ]);
    expect(filtrerLignes(lignes, { etat: "OUVERTES", type: "", depuis: null }).map((l) => l.id)).toEqual(["1", "3"]);
    expect(filtrerLignes(lignes, { etat: "TRAITEES", type: "", depuis: null }).map((l) => l.id)).toEqual(["2"]);
    expect(filtrerLignes(lignes, { etat: "OUVERTES", type: "RETARD", depuis: null }).map((l) => l.id)).toEqual(["3"]);
    expect(filtrerLignes(lignes, { etat: "OUVERTES", type: "", depuis: "2026-12-01" }).map((l) => l.id)).toEqual(["1"]);
  });
});
