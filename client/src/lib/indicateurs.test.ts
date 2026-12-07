import { describe, expect, it } from "vitest";
import type { WorkSession } from "@/lib/api";
import { periodePour, periodePrecedente, statistiques } from "./indicateurs";

const s = (userId: string, workDate: string, minutes: number, workMode: "BUREAU" | "REMOTE" = "BUREAU"): WorkSession => ({
  userId,
  workDate,
  entryAt: `${workDate}T07:00:00.000Z`,
  exitAt: `${workDate}T15:00:00.000Z`,
  minutes,
  status: "COMPLETE",
  workMode,
});

describe("indicateurs", () => {
  it("calcule les périodes du filtre", () => {
    expect(periodePour("semaine", "2026-11-26")).toEqual({ from: "2026-11-23", to: "2026-11-26" });
    expect(periodePour("mois", "2026-11-26")).toEqual({ from: "2026-11-01", to: "2026-11-26" });
    expect(periodePour("4-semaines", "2026-11-26")).toEqual({ from: "2026-11-02", to: "2026-11-26" });
  });

  it("donne la période précédente de même durée", () => {
    expect(periodePrecedente({ from: "2026-11-23", to: "2026-11-26" })).toEqual({ from: "2026-11-19", to: "2026-11-22" });
  });

  it("calcule moyenne par jour, moyenne par semaine et répartition", () => {
    const sessions = [
      s("a", "2026-11-23", 480),
      s("b", "2026-11-23", 420, "REMOTE"),
      s("a", "2026-11-24", 420),
      { ...s("b", "2026-11-24", 0), status: "INCOMPLETE" as const, exitAt: null }, // exclue
    ];
    const stats = statistiques(sessions, 2, { from: "2026-11-23", to: "2026-11-29" }, new Date("2026-11-29T12:00:00Z"));
    expect(stats.moyenneJour).toBe(440); // 1320 min sur 3 jours de présence
    expect(stats.parSemaine).toEqual([{ lundi: "2026-11-23", libelle: "S48", minutesMoyennes: 660 }]);
    expect(stats.repartition).toEqual({ bureau: 68, teletravail: 32 });
  });

  it("ne renvoie rien sans données", () => {
    const stats = statistiques([], 3, { from: "2026-11-23", to: "2026-11-29" }, new Date());
    expect(stats.moyenneJour).toBeNull();
    expect(stats.repartition).toBeNull();
  });
});
