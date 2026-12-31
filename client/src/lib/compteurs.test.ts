import { describe, expect, it, vi } from "vitest";
import type { FiltresPerimetre } from "@/lib/api/client";
import type { Feature, ListResponse } from "@/lib/api/types";
import { compterNav, totalDe, type SourceCompteurs } from "./compteurs";

const droit = (code: string, scope: Feature["scope"]): Feature => ({ code, label: code, scope, module: "TEST" });

/** Liste dont le total dépend du statut demandé */
const liste = (totaux: Record<string, number>) =>
  vi.fn(async (f: FiltresPerimetre): Promise<ListResponse<unknown>> => ({
    data: [],
    meta: { page: 1, pageSize: 1, total: totaux[f.status ?? ""] ?? 0, totalPages: 1 },
  }));

describe("totalDe", () => {
  it("lit le total de la pagination, sinon le nombre de lignes", () => {
    expect(totalDe({ data: [1], meta: { page: 1, pageSize: 1, total: 12, totalPages: 12 } })).toBe(12);
    expect(totalDe({ data: [1, 2, 3] })).toBe(3);
  });
});

describe("compterNav", () => {
  it("additionne absences et corrections en attente, et les anomalies ouvertes ou à justifier", async () => {
    const source: SourceCompteurs = {
      absences: liste({ EN_ATTENTE: 3 }),
      corrections: liste({ EN_ATTENTE: 2 }),
      anomalies: liste({ OUVERTE: 4, A_JUSTIFIER: 1, RESOLUE: 9 }),
      teletravail: liste({ EN_ATTENTE: 1 }),
    };
    const features = [
      droit("ABSENCE_APPROVE_TEAM", "TEAM"),
      droit("POINTAGE_CORRECT_TEAM", "TEAM"),
      droit("ANOMALY_MANAGE_DEPARTMENT", "DEPARTMENT"),
      droit("TELEWORK_VALIDATE_TEAM", "TEAM"),
    ];
    // 3 absences + 2 corrections + 1 jour de télétravail (TM-101)
    expect(await compterNav(features, source)).toEqual({ aValider: 6, anomalies: 5 });
    // Une seule ligne demandée : seul le total compte
    expect(source.absences).toHaveBeenCalledWith({ scope: "TEAM", status: "EN_ATTENTE", page: 1, pageSize: 1 });
    expect(source.anomalies).toHaveBeenCalledWith(expect.objectContaining({ scope: "DEPARTMENT", status: "A_JUSTIFIER" }));
  });

  it("n'appelle pas l'API sans le droit correspondant", async () => {
    const source: SourceCompteurs = {
      absences: liste({}),
      corrections: liste({}),
      anomalies: liste({}),
      teletravail: liste({}),
    };
    expect(await compterNav([droit("ABSENCE_APPROVE_TEAM", "TEAM")], source)).toEqual({ aValider: 0, anomalies: 0 });
    expect(source.corrections).not.toHaveBeenCalled();
    expect(source.anomalies).not.toHaveBeenCalled();
  });

  it("compte 0 pour une liste en échec sans bloquer les autres", async () => {
    const source: SourceCompteurs = {
      absences: vi.fn().mockRejectedValue(new Error("réseau")),
      corrections: liste({ EN_ATTENTE: 2 }),
      anomalies: liste({ OUVERTE: 1 }),
      teletravail: liste({}),
    };
    const features = [
      droit("ABSENCE_APPROVE_TEAM", "TEAM"),
      droit("POINTAGE_CORRECT_TEAM", "TEAM"),
      droit("ANOMALY_MANAGE_TEAM", "TEAM"),
    ];
    expect(await compterNav(features, source)).toEqual({ aValider: 2, anomalies: 1 });
  });
});
