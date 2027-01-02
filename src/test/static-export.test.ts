import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyModelRequests,
  pgTime,
  stableId,
  type ExportTables,
  type ModelRequest,
  withClimate,
} from "@/lib/data/export";
import { parseClimate } from "@/lib/data/climate";
import { STATIC_TABLES } from "@/lib/data/static";
import { readWeekends } from "@/lib/data/weekends";
import { HIR } from "./lineup";

// The backup of the app's tables (docs/MIGRATION.md, step 1) and the model's pre-season requests (step 4).
const BACKUP = path.resolve("data/app-export/2026-12-18");
const REQUESTS = path.resolve("data/model-requests/pre_season");
const read = (dir: string, name: string) => JSON.parse(readFileSync(path.join(dir, name), "utf8"));
const backup = () =>
  Object.fromEntries(STATIC_TABLES.map((t) => [t, read(BACKUP, `${t}.json`)])) as ExportTables;

type P = ExportTables["predictions"][number];
const key = (p: P) => `${p.race_id}|${p.stage}|${p.variant}|${p.driver_id}`;

/** The backup's own pre-season base odds and factors, written back as the model's requests. */
function requestsFromBackup(t: ExportTables): ModelRequest[] {
  const code = new Map(t.drivers.map((d) => [d.id, d.code]));
  return t.races.flatMap((race) => {
    const base = t.predictions.filter(
      (p) => p.race_id === race.id && p.stage === "pre_season" && p.variant === "base",
    );
    const first = base[0];
    if (!first) return [];
    return [
      {
        season: race.season,
        round: race.round,
        stage: "pre_season",
        model_version: first.model_version,
        generated_at: first.generated_at ?? "",
        drivers: base.map((p) => ({
          driver_code: code.get(p.driver_id) ?? "",
          p_win: p.p_win,
          p_podium: p.p_podium,
          factors: t.prediction_factors
            .filter((f) => f.prediction_id === p.id)
            .map((f) => ({
              factor: f.factor,
              raw_value: f.raw_value,
              value: f.value,
              weight: f.weight,
              contribution: f.contribution,
              field_mean: f.field_mean ?? 0,
            })),
        })),
      },
    ];
  });
}

/**
 * Out has the backup's rows, by race, stage, variant and driver, and every row has the backup's base odds.
 * That holds for the news rows too: the only news stored for this stage is two made-up samples, which moved
 * the backup's news odds but no longer count (PRA-54).
 */
function expectBaseOdds(out: ExportTables, ref: ExportTables, tolerance: number) {
  const base = new Map(ref.predictions.filter((p) => p.variant === "base").map((p) => [key(p), p]));
  expect(out.predictions.map(key).sort()).toEqual(ref.predictions.map(key).sort());
  for (const q of out.predictions) {
    const p = base.get(key({ ...q, variant: "base" }));
    expect(Math.abs(q.p_win - (p?.p_win ?? NaN))).toBeLessThan(tolerance);
    expect(Math.abs(q.p_podium - (p?.p_podium ?? NaN))).toBeLessThan(tolerance);
  }
  expect(out.prediction_factors).toHaveLength(ref.prediction_factors.length);
  expect(out.scores).toEqual(ref.scores);
}

describe("stableId and pgTime", () => {
  it("hashes the same parts to the same UUID", () => {
    const id = stableId("race", "pre_season", "news", "driver");
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(stableId("race", "pre_season", "news", "driver")).toBe(id);
    expect(stableId("race", "pre_season", "base", "driver")).not.toBe(id);
  });

  it("writes UTC timestamps the way PostgREST does", () => {
    expect(pgTime("2026-12-18T10:55:59Z")).toBe("2026-12-18T10:55:59+00:00");
    expect(pgTime("2026-12-18T10:55:59.000Z")).toBe("2026-12-18T10:55:59+00:00");
    expect(pgTime("2026-12-18T10:55:59+00:00")).toBe("2026-12-18T10:55:59+00:00");
  });
});

describe.skipIf(!existsSync(BACKUP))("export on the 18 December 2026 backup", () => {
  it("keeps the base odds and gives news odds without the made-up samples", () => {
    const ref = backup();
    const out = applyModelRequests(ref, read(BACKUP, "odds.json"), requestsFromBackup(ref));
    expect(out.predictions.filter((p) => p.variant === "base")).toHaveLength(528);
    expect(out.predictions.filter((p) => p.variant === "news")).toHaveLength(528);
    expect(out.prediction_factors).toHaveLength(2640);
    const early = ref.news_events.filter((n) => n.stage === "pre_season");
    expect(early.map((n) => n.is_sample)).toEqual([true, true]);
    expectBaseOdds(out, ref, 1e-12);
    // News rows take the base rows' version and time, and have no factors of their own.
    const ids = new Set(out.predictions.filter((p) => p.variant === "news").map((p) => p.id));
    expect(out.prediction_factors.some((f) => ids.has(f.prediction_id))).toBe(false);
    for (const p of out.predictions) expect(p.created_at).toBe(p.generated_at);
  });

  it.skipIf(!existsSync(REQUESTS))(
    "is what public/data/ holds: the export of the model's tracked requests and race weekends",
    () => {
      // The pre-season rebuild workflow (step 6) replaces the requests and public/data/ together, so the odds may
      // move away from the backup's; the files must still be the export of the requests. (On 18 December 2026 the
      // requests gave the backup's base odds within 1e-12: docs/MIGRATION.md, step 4.)
      const requests = readdirSync(REQUESTS)
        .filter((n) => n.endsWith(".json"))
        .map((n) => read(REQUESTS, n) as ModelRequest);
      expect(requests).toHaveLength(24);
      const climate = parseClimate(read(path.resolve("data/climate"), "2027.json"));
      const ref = withClimate(backup(), climate);
      const weekends = readWeekends(path.resolve("data/weekends"), ref);
      const out = applyModelRequests(ref, read(BACKUP, "odds.json"), requests, weekends);
      const published = path.resolve("public/data");
      // The export runs on Bun and this test on Node, whose Math.exp and Math.log can differ in the last bit:
      // numbers within 1e-12, everything else exact.
      // Circuits get their outlines from data/tracks/ on top (withTracks).
      for (const t of STATIC_TABLES.filter((name) => name !== "circuits")) {
        const file = read(published, `${t}.json`) as Record<string, unknown>[];
        const rows = out[t] as unknown as Record<string, unknown>[];
        expect(file).toHaveLength(rows.length);
        file.forEach((row, i) => {
          const want = rows[i] ?? {};
          expect(Object.keys(row).sort()).toEqual(Object.keys(want).sort());
          for (const [k, v] of Object.entries(row)) {
            const w = want[k];
            if (typeof v === "number" && typeof w === "number")
              expect(Math.abs(v - w)).toBeLessThanOrEqual(1e-12);
            else expect(v).toEqual(w);
          }
        });
      }
    },
  );

  // docs/work/PRA-69-real-climate.md, AC-2 and AC-5.
  it("puts the usual weather in place of the made-up rows and leaves out the sample news", () => {
    const ref = backup();
    const day = (session: "friday" | "saturday" | "sunday", rain_prob: number) => ({
      session,
      rain_prob,
      air_temp_c: 21.5,
      track_temp_c: null,
      wind_kph: 16,
      humidity: 0.5,
    });
    const sessions = [day("friday", 0.1), day("saturday", 0.2), day("sunday", 0.3)];
    const out = withClimate(ref, {
      season: 2027,
      source: "open-meteo",
      fetched_at: "2027-01-02T12:00:00Z",
      from: 2017,
      to: 2026,
      days: 7,
      circuits: { bahrain: sessions },
    });
    const circuit = (t: typeof ref, slug: string) => t.circuits.find((c) => c.slug === slug);
    const race = ref.races.find((r) => r.circuit_id === circuit(ref, "bahrain")?.id);
    if (!race) throw new Error("no race at bahrain");
    // A circuit that the file does not have shows no weather, not the made-up one.
    expect(out.weather).toHaveLength(3);
    expect(out.weather).toContainEqual({
      ...day("sunday", 0.3),
      id: stableId(race.id, "weather", "sunday"),
      race_id: race.id,
      is_sample: false,
      is_climate: true,
      updated_at: "2027-01-02T12:00:00+00:00",
    });
    expect(circuit(out, "bahrain")?.rain_prob_base).toBe(0.3);
    expect(circuit(out, "spa")).toEqual(circuit(ref, "spa"));
    expect(ref.news_events.some((n) => n.is_sample)).toBe(true);
    expect(out.news_events).toEqual(ref.news_events.filter((n) => !n.is_sample));
  });

  it("publishes no made-up row", () => {
    for (const t of STATIC_TABLES) {
      const rows = read(path.resolve("public/data"), `${t}.json`) as { is_sample?: boolean }[];
      expect(
        rows.filter((r) => r.is_sample),
        t,
      ).toEqual([]);
    }
  });

  it("gives the same rows and ids on every run", () => {
    const ref = backup();
    const requests = requestsFromBackup(ref);
    expect(applyModelRequests(backup(), [], requests)).toEqual(
      applyModelRequests(ref, [], requests),
    );
  });

  describe("refuses requests it cannot store", () => {
    const one = (): ModelRequest => {
      const [first] = requestsFromBackup(backup());
      if (!first) throw new Error("no request");
      return first;
    };
    it.each([
      [
        "an unknown round",
        (r: ModelRequest) => ({ ...r, round: 99 }),
        /no race for season 2027 round 99/,
      ],
      [
        "an unknown driver",
        (r: ModelRequest) => ({
          ...r,
          drivers: r.drivers.map((d) => ({ ...d, driver_code: "ZZZ" })),
        }),
        /unknown driver code ZZZ/,
      ],
      [
        "a reserve for a team that does not exist",
        (r: ModelRequest) => ({ ...r, reserves: [{ ...HIR, team: "Lotus" }] }),
        /reserve HIR: no team named Lotus/,
      ],
      [
        "a reserve who is on the line-up",
        (r: ModelRequest) => ({ ...r, reserves: [{ ...HIR, driver_code: "BEA" }] }),
        /reserve BEA is on the season line-up/,
      ],
      [
        "a non-model version",
        (r: ModelRequest) => ({ ...r, model_version: "x" }),
        /not a pitwall-model/,
      ],
    ])("%s", (_, change, error) => {
      expect(() => applyModelRequests(backup(), [], [change(one())])).toThrow(error);
    });

    it("two versions or two requests for one race", () => {
      const r = one();
      const other = { ...r, round: 2, model_version: "pitwall-model/r4@x" };
      expect(() => applyModelRequests(backup(), [], [r, other])).toThrow(/mixed model versions/);
      expect(() => applyModelRequests(backup(), [], [r, r])).toThrow(
        new RegExp(`two requests for round ${r.round} pre_season`),
      );
      expect(() => applyModelRequests(backup(), [], [])).toThrow(/no model requests/);
    });
  });
});
