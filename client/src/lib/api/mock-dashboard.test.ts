import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mockClient as api, resetMockData } from "./mock-client";

const EQUIPE_N1 = "44444444-4444-4444-4444-444444444443";
const EQUIPE_N2 = "44444444-4444-4444-4444-444444444444";

beforeEach(async () => {
  resetMockData();
  await api.auth.login({ email: "karim.benali@trinity-market.example", password: "demo" });
});

afterEach(() => api.auth.logout());

describe("indicateurs d'équipe factices", () => {
  it("recalcule les KPI selon la période", async () => {
    const kpis = await api.dashboard.team(EQUIPE_N1, { from: "2026-11-09", to: "2026-11-13" });
    expect(kpis).toMatchObject({ scope: "TEAM", headcount: 5, anonymized: false, lateCount: 0 });
    expect(kpis.presenceRate).toBeGreaterThan(0);
    expect(kpis.anomalyCount).toBe(2);
  });

  it("interdit au manager les équipes qu'il ne dirige pas", async () => {
    await expect(api.dashboard.team(EQUIPE_N2, { from: "2026-11-09", to: "2026-11-13" })).rejects.toMatchObject({ status: 403 });
  });

  it("masque les moyennes sous 3 personnes (RGPD)", async () => {
    await api.auth.login({ email: "claire.fontaine@trinity-market.example", password: "demo" });
    const kpis = await api.dashboard.team(EQUIPE_N2, { from: "2026-11-09", to: "2026-11-13" });
    expect(kpis).toMatchObject({ headcount: 1, anonymized: true });
  });
});
