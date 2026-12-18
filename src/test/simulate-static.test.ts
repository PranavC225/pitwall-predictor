import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { simulateFromTables, type LoadTable, type TableName } from "@/lib/data/static";
import { simulationField } from "@/lib/simulate-core";
import { simulateInput } from "@/lib/simulate-input";
import { simulateRace } from "@/lib/simulate.server";

// The backup of the app's tables (docs/MIGRATION.md, step 1), read the way public/data/ will be.
const BACKUP = path.resolve("data/app-export/2026-12-18");
const backup = (name: string): Record<string, unknown>[] =>
  JSON.parse(readFileSync(path.join(BACKUP, `${name}.json`), "utf8"));

// The server's simulateRace reads the same backup through a stand-in client that applies its eq() filters.
vi.mock("@/integrations/supabase/client", async () => {
  const fs = await import("node:fs");
  const p = await import("node:path");
  const read = (t: string): Record<string, unknown>[] =>
    JSON.parse(fs.readFileSync(p.resolve("data/app-export/2026-12-18", `${t}.json`), "utf8"));
  const query = (rows: Record<string, unknown>[]) => {
    const filters: [string, unknown][] = [];
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => {
        filters.push([k, v]);
        return q;
      },
      then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
        Promise.resolve({
          data: rows.filter((r) => filters.every(([k, v]) => r[k] === v)),
          error: null,
        }).then(ok, fail),
    };
    return q;
  };
  return { supabase: { from: (t: string) => query(read(t)) } };
});

describe("simulationField", () => {
  it("joins odds to drivers, drops unknown drivers and orders by code", () => {
    const field = simulationField(
      [
        { driver_id: "b", p_win: 0.2 },
        { driver_id: "x", p_win: 0.1 },
        { driver_id: "a", p_win: 0.7 },
      ],
      [
        { id: "a", code: "VER", wet_skill: 0.9 },
        { id: "b", code: "HAM", wet_skill: 0.8 },
      ],
    );
    expect(field).toEqual([
      { driver_id: "b", code: "HAM", p_win: 0.2, wet_skill: 0.8 },
      { driver_id: "a", code: "VER", p_win: 0.7, wet_skill: 0.9 },
    ]);
  });
});

describe.skipIf(!existsSync(BACKUP))("in-browser simulation on the 18 December 2026 backup", () => {
  const load = (async (table: TableName) => backup(table)) as LoadTable;
  const races = () => backup("races") as { id: string; round: number; season: number }[];
  const raceId = (round: number) =>
    races().find((r) => r.season === 2027 && r.round === round)?.id ?? "";

  it.each([1, 7, 24])("gives the server's result for round %i", async (round) => {
    const input = simulateInput.parse({
      race_id: raceId(round),
      stage: "pre_season",
      strategies: { VER: "undercut", HAM: "long_first" },
      rain_prob: 0.3,
      sc_prob: 0.4,
      n_sims: 2000,
    });
    const inBrowser = await simulateFromTables(load, input);
    expect(inBrowser).toHaveLength(22);
    expect(inBrowser).toEqual(await simulateRace(input));
    // perturb rounds each driver's odds to 5 decimals.
    expect(inBrowser.reduce((s, r) => s + r.p_win, 0)).toBeCloseTo(1, 4);
  });

  it("checks its input like the server function", () => {
    expect(() =>
      simulateInput.parse({
        race_id: raceId(1),
        stage: "pre_season",
        rain_prob: 2,
        sc_prob: 0,
        n_sims: 10,
      }),
    ).toThrow();
  });
});
