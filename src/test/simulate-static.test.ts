import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createStaticBackend, type LoadTable, type TableName } from "@/lib/data/static";
import { loadSimSettings } from "@/lib/sim-settings";
import { simulationField, whatIf } from "@/lib/simulate-core";
import { simulateInput } from "@/lib/simulate-input";
import { simulateRace } from "@/lib/simulate.server";
import { raceSimulationInputs } from "@/lib/use-simulate";

// The backup of the app's tables (docs/MIGRATION.md, step 1), read the way public/data/ will be.
const BACKUP = path.resolve("data/app-export/2026-12-18");
const backup = (name: string): Record<string, unknown>[] =>
  JSON.parse(readFileSync(path.join(BACKUP, `${name}.json`), "utf8"));

// The server's simulateRace reads the same backup through a stand-in client that applies its eq() filters and
// embeds a race's circuit.
vi.mock("@/integrations/supabase/client", async () => {
  const fs = await import("node:fs");
  const p = await import("node:path");
  const read = (t: string): Record<string, unknown>[] =>
    JSON.parse(fs.readFileSync(p.resolve("data/app-export/2026-12-18", `${t}.json`), "utf8"));
  const circuits = new Map(read("circuits").map((c) => [c["id"], c]));
  const query = (rows: Record<string, unknown>[]) => {
    const filters: [string, unknown][] = [];
    const found = () => rows.filter((r) => filters.every(([k, v]) => r[k] === v));
    const q = {
      select: () => q,
      eq: (k: string, v: unknown) => {
        filters.push([k, v]);
        return q;
      },
      maybeSingle: () => Promise.resolve({ data: found()[0] ?? null, error: null }),
      then: (ok: (v: unknown) => unknown, fail?: (e: unknown) => unknown) =>
        Promise.resolve({ data: found(), error: null }).then(ok, fail),
    };
    return q;
  };
  const table = (t: string) =>
    t === "races"
      ? read(t).map((r) => ({ ...r, circuit: circuits.get(r["circuit_id"]) }))
      : read(t);
  return { supabase: { from: (t: string) => query(table(t)) } };
});

describe("simulationField", () => {
  it("joins odds to drivers, drops unknown drivers and orders by code", () => {
    const field = simulationField(
      [
        { driver_id: "b", p_win: 0.2, p_podium: 0.5 },
        { driver_id: "x", p_win: 0.1, p_podium: 0.4 },
        { driver_id: "a", p_win: 0.7, p_podium: 0.9 },
      ],
      [
        { id: "a", code: "VER", wet_skill: 0.9 },
        { id: "b", code: "HAM", wet_skill: 0.8 },
      ],
    );
    expect(field).toEqual([
      { driver_id: "b", code: "HAM", p_win: 0.2, p_podium: 0.5, wet_skill: 0.8 },
      { driver_id: "a", code: "VER", p_win: 0.7, p_podium: 0.9, wet_skill: 0.9 },
    ]);
  });
});

describe.skipIf(!existsSync(BACKUP))("the lab's simulation on the 18 December 2026 backup", () => {
  const load = (async (table: TableName) => backup(table)) as LoadTable;
  const site = createStaticBackend(load);
  // What the lab runs in its Web Worker: inputs from the race page's data and the race's settings file.
  const inLab = async (round: number, input: ReturnType<typeof simulateInput.parse>) => {
    const inputs = raceSimulationInputs(
      await site.race(round),
      await site.drivers(),
      input.stage,
      await loadSimSettings(2027, round, input.stage),
    );
    return { inputs, result: whatIf(inputs, input) };
  };
  const races = () => backup("races") as { id: string; round: number; season: number }[];
  const raceId = (round: number) =>
    races().find((r) => r.season === 2027 && r.round === round)?.id ?? "";

  it.each([1, 7, 24])(
    "gives the public API's result for round %i",
    { timeout: 30000 },
    async (round) => {
      const input = simulateInput.parse({
        race_id: raceId(round),
        stage: "pre_season",
        strategies: { VER: "undercut", HAM: "long_first" },
        rain_prob: 0.3,
        sc_prob: 0.4,
        n_sims: 1000,
      });
      const { result } = await inLab(round, input);
      expect(result).toHaveLength(22);
      expect(result).toEqual(await simulateRace(input));
      // whatIf rounds each driver's odds to 5 decimals.
      expect(result.reduce((s, r) => s + r.p_win, 0)).toBeCloseTo(1, 4);
      expect(result.reduce((s, r) => s + r.p_podium, 0)).toBeCloseTo(3, 4);
    },
  );

  it("gives the stored odds at the lab's starting controls", async () => {
    const preds = backup("predictions") as {
      race_id: string;
      stage: string;
      variant: string;
      driver_id: string;
      p_win: number;
      p_podium: number;
    }[];
    const id = raceId(7);
    const { inputs } = await inLab(
      7,
      simulateInput.parse({
        race_id: id,
        stage: "pre_season",
        rain_prob: 0,
        sc_prob: 0,
        n_sims: 1000,
      }),
    );
    expect(inputs.settings).not.toBeNull();
    // The lab's sliders hold whole percents.
    const result = whatIf(inputs, {
      strategies: {},
      rain_prob: Math.round(inputs.baseline.rain_prob * 100) / 100,
      sc_prob: Math.round(inputs.baseline.sc_prob * 100) / 100,
      n_sims: 2000,
    });
    const stored = new Map(
      preds
        .filter((p) => p.race_id === id && p.stage === "pre_season" && p.variant === "base")
        .map((p) => [p.driver_id, p]),
    );
    for (const r of result) {
      expect(r.p_win).toBeCloseTo(stored.get(r.driver_id)!.p_win, 5);
      expect(r.p_podium).toBeCloseTo(stored.get(r.driver_id)!.p_podium, 5);
    }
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
