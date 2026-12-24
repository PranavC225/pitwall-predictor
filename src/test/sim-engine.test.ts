import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  identity,
  presetPlan,
  resolve,
  runRaces,
  traceRace,
  type RunSettings,
  type SimSettings,
  type Stint,
} from "@/lib/sim-engine";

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

describe("the lab's own settings", () => {
  const c = fixture.cases[0]!; // a dry race on a known grid
  const base = settingsOf(c);
  const d = c.setup.drivers.length;
  const noDnf: SimSettings = {
    ...c.setup,
    drivers: c.setup.drivers.map((x) => ({ ...x, dnf_hazard: 0 })),
  };
  const traces = (settings: SimSettings, run: RunSettings, races = 40) =>
    Array.from({ length: races }, (_, race) => traceRace(settings, run, race, 5));

  it("an intensity of 1 and the race's own draws change nothing", () => {
    const wet = { ...base, rainProb: 0.6 };
    const explicit = {
      ...wet,
      rainIntensity: 1,
      stints: [],
      rainFrom: undefined,
      scLap: undefined,
    };
    expect(runRaces(c.setup, explicit, 500, 3)).toEqual(runRaces(c.setup, wet, 500, 3));
  });

  it("a set plan stops on its exact laps for its exact compounds, safety car or not", () => {
    const stints: (Stint[] | undefined)[] = [];
    stints[4] = [
      [0, "HARD"],
      [11, "SOFT"],
      [12, "MEDIUM"],
      [40, "SOFT"],
    ];
    for (const t of traces(noDnf, { ...base, rainProb: 0, scHazard: 0.05, stints })) {
      expect(t.start[4]).toBe("HARD");
      expect(t.stops[4]).toEqual([
        { lap: 11, compound: "SOFT" },
        { lap: 12, compound: "MEDIUM" },
        { lap: 40, compound: "SOFT" },
      ]);
    }
  });

  it("rain starts on the lap chosen, and heavier rain slows the race more", () => {
    for (const t of traces(noDnf, { ...base, rainProb: 1, rainFrom: 23 })) {
      expect(t.rainFrom).toBe(23);
      for (const stops of t.stops) {
        const inters = stops.filter((x) => x.compound === "INTERMEDIATE");
        expect(inters).toHaveLength(1);
        expect(inters[0]!.lap).toBeGreaterThanOrEqual(23);
        expect(inters[0]!.lap).toBeLessThanOrEqual(25);
      }
    }
    const neutral = (rainIntensity: number) =>
      runRaces(c.setup, { ...base, rainProb: 1, rainFrom: 5, rainIntensity }, 3000, 3).neutral;
    expect(neutral(0.5)).toBeLessThan(neutral(1));
    expect(neutral(1)).toBeLessThan(neutral(1.5));
  });

  it("no rain start applies in a race that stays dry", () => {
    const dry = { ...base, rainProb: 0 };
    expect(runRaces(c.setup, { ...dry, rainFrom: 10 }, 300, 3)).toEqual(
      runRaces(c.setup, dry, 300, 3),
    );
  });

  it("a safety car on the chosen lap comes out in every race, for its usual length", () => {
    const length = c.setup.params.sc_laps;
    for (const t of traces(c.setup, { ...base, scHazard: 0, scLap: 30 })) {
      expect(t.safetyCar).toEqual(Array.from({ length }, (_, k) => 30 + k));
    }
    for (const t of traces(c.setup, { ...base, scHazard: 0.1, scLap: 30 })) {
      expect(t.safetyCar).toContain(30);
    }
  });

  it("a traced race runs from the grid to the finishing order of the same race in a run", () => {
    const n = 25;
    const stats = runRaces(c.setup, base, n, 5);
    traces(c.setup, base, n).forEach((t, race) => {
      const finish = Array.from(stats.finishes.slice(race * d, (race + 1) * d));
      expect(t.finish).toEqual(finish);
      t.positions.forEach((laps, i) => {
        expect(laps[0]).toBe(c.setup.drivers[i]!.grid);
        if (laps.length === c.setup.laps + 1) expect(laps.at(-1)).toBe(finish[i]);
      });
      for (let lap = 0; lap <= c.setup.laps; lap++) {
        const running = t.positions.flatMap((laps) => laps[lap] ?? []).sort((a, b) => a - b);
        expect(running).toEqual(running.map((_, r) => r + 1));
      }
    });
    const mean = stats.meanFinish.reduce((a, b) => a + b, 0) / d;
    expect(mean).toBeCloseTo((d + 1) / 2, 10);
  });

  it("a traced race times each car at the line, in the order it runs", () => {
    for (const t of traces(c.setup, base, 10)) {
      t.times.forEach((times, i) => {
        expect(times).toHaveLength(t.positions[i]!.length);
        expect(times[0]).toBeCloseTo(
          (c.setup.drivers[i]!.grid! - 1) * c.setup.params.start_gap,
          10,
        );
        times.slice(1).forEach((x, lap) => expect(x).toBeGreaterThan(times[lap]!));
      });
      for (let lap = 1; lap <= c.setup.laps; lap++) {
        const running = t.times
          .map((times, i) => ({ time: times[lap], place: t.positions[i]![lap] }))
          .filter((x) => x.time !== undefined)
          .sort((a, b) => a.place! - b.place!);
        running
          .slice(1)
          .forEach((x, r) => expect(x.time!).toBeGreaterThanOrEqual(running[r]!.time!));
      }
    }
  });
});

describe("the one-stop and two-stop presets", () => {
  const settings = (plans: SimSettings["plans"]): SimSettings => ({
    ...fixture.cases[0]!.setup,
    laps: 60,
    plans,
  });
  const one = (lap: number, count: number, from = "MEDIUM", to = "HARD") => ({
    count,
    stints: [[0, from] as Stint, [lap, to] as Stint],
  });

  it("take the most common tyre order and its middle stop lap, not the single most used plan", () => {
    const pool = settings([
      one(3, 5),
      one(19, 4),
      one(20, 4),
      one(25, 3),
      one(30, 6, "HARD", "SOFT"),
    ]);
    expect(presetPlan(pool, 1)).toEqual([
      [0, "MEDIUM"],
      [19, "HARD"],
    ]);
  });

  it("leave out plans on one compound, which the rules do not allow in the dry", () => {
    const pool = settings([one(17, 9, "MEDIUM", "MEDIUM"), one(22, 2)]);
    expect(presetPlan(pool, 1)).toEqual([
      [0, "MEDIUM"],
      [22, "HARD"],
    ]);
  });

  it("split the race evenly when the pool has no such plan", () => {
    const pool = settings([one(22, 2)]);
    expect(presetPlan(pool, 2)).toEqual([
      [0, "MEDIUM"],
      [20, "HARD"],
      [40, "HARD"],
    ]);
    expect(presetPlan(settings([]), 1)).toEqual([
      [0, "MEDIUM"],
      [30, "HARD"],
    ]);
  });

  it("make every car on the preset stop that often", () => {
    const { setup } = fixture.cases[0]!;
    const two: SimSettings["plans"] = [
      {
        count: 1,
        stints: [
          [0, "SOFT"],
          [15, "HARD"],
          [35, "HARD"],
        ],
      },
    ];
    const run = { ...settingsOf(fixture.cases[0]!), scHazard: 0 };
    const noDnf = {
      ...setup,
      plans: two,
      drivers: setup.drivers.map((x) => ({ ...x, dnf_hazard: 0 })),
    };
    const strategies = setup.drivers.map(() => "one_stop");
    expect(runRaces(noDnf, run, 50, 3).stops).toBe(2);
    expect(runRaces(noDnf, { ...run, strategies }, 50, 3).stops).toBe(1);
  });
});
