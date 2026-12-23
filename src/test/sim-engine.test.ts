import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { identity, resolve, runRaces, type RunSettings, type SimSettings } from "@/lib/sim-engine";

// Written by `python -m pitwall_model sim-export --parity` from the Python engine (actors/f1-model).
interface ParityCase {
  name: string;
  setup: SimSettings;
  rain_prob: number;
  wet_skill: number[];
  sims: number;
  expected: {
    p_win: number[];
    p_podium: number[];
    stops: number;
    neutral: number;
    dnf: number;
    position_change: number;
  };
}
const fixture = JSON.parse(readFileSync(path.resolve("data/sim/fixtures/parity.json"), "utf8")) as {
  cases: ParityCase[];
};

const SIMS = 20000;
const settingsOf = (c: ParityCase): RunSettings => ({
  rainProb: c.rain_prob,
  wetSkill: c.wet_skill,
  scHazard: c.setup.params.sc_hazard,
  strategies: [],
});

describe("the TypeScript port agrees with the Python engine", () => {
  for (const c of fixture.cases) {
    it(
      `${c.name}: odds within Monte Carlo error, race statistics within 5%`,
      { timeout: 60000 },
      () => {
        const got = runRaces(c.setup, settingsOf(c), SIMS, 11);
        const check = (ours: number[], theirs: number[]) =>
          theirs.forEach((p, i) => {
            // Four standard errors of the difference, plus a little for the Python run's batches of shared grids.
            const se = Math.sqrt(Math.max(p * (1 - p), 1e-4) * (1 / SIMS + 1 / c.sims));
            expect(Math.abs(ours[i]! - p), `${c.setup.drivers[i]!.driver_code}`).toBeLessThan(
              4 * se + 0.005,
            );
          });
        check(got.pWin, c.expected.p_win);
        check(got.pPodium, c.expected.p_podium);
        for (const [ours, theirs] of [
          [got.stops, c.expected.stops],
          [got.neutral, c.expected.neutral],
          [got.dnf, c.expected.dnf],
          [got.positionChange, c.expected.position_change],
        ] as const) {
          expect(Math.abs(ours - theirs) / theirs).toBeLessThan(0.05);
        }
      },
    );
  }
});

describe("the port's lap resolution matches simulator.py exactly", () => {
  const params = fixture.cases[0]!.setup.params;
  const zero = () => 0;
  const run = (before: number[], tentative: number[], sc: boolean) => {
    const d = before.length;
    const order = identity(d);
    const out = new Float64Array(d);
    resolve(
      Float64Array.from(before),
      Float64Array.from(tentative),
      new Float64Array(d).fill(90),
      sc,
      false,
      d,
      params,
      zero,
      order,
      new Float64Array(d),
      new Float64Array(d),
      out,
      identity(d),
    );
    const total = new Array<number>(d);
    order.forEach((car, r) => (total[car] = out[r]!));
    return total;
  };

  it("a safety car closes the field up in running order", () => {
    const got = run([0, 5, 12, Infinity], [130, 135, 142, Infinity], true);
    expect(got.slice(0, 3)).toEqual([130, 130 + params.sc_gap, 130 + 2 * params.sc_gap]);
    expect(got[3]).toBe(Infinity);
  });

  it("a car behind one in the pits still queues behind the car ahead of it", () => {
    const got = run([100, 100.5, 101], [212, 190.5, 190.2], false);
    expect(got).toEqual([212, 190.5, 190.5 + params.min_gap]);
  });
});

describe("settings share their random draws", () => {
  const c = fixture.cases[0]!;
  it("wet skill changes nothing in a dry race, and the same seed repeats a run", () => {
    const base = runRaces(c.setup, settingsOf(c), 500, 3);
    const skilled = runRaces(
      c.setup,
      { ...settingsOf(c), wetSkill: c.wet_skill.map(() => 0.97) },
      500,
      3,
    );
    expect(skilled).toEqual(base);
    expect(runRaces(c.setup, settingsOf(c), 500, 4)).not.toEqual(base);
  });
});
