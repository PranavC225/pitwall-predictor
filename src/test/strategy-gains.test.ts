import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { SimSettings } from "@/lib/sim-engine";
import {
  baselineSc,
  BEST_SIMS,
  labRun,
  namedBest,
  PRESETS,
  strategyGains,
  type LabParams,
  type SimulationInputs,
} from "@/lib/simulate-core";

const settings = JSON.parse(
  readFileSync(path.resolve("data/sim/2027-14-pre_season.json"), "utf8"),
) as SimSettings;
const codes = settings.drivers.map((d) => d.driver_code);
const [A, B, C] = codes as [string, string, string];
const inputs: SimulationInputs = {
  field: codes.map((code) => ({
    driver_id: code,
    code,
    p_win: 1 / codes.length,
    p_podium: 3 / codes.length,
    wet_skill: 0.8,
  })),
  settings,
  baseline: { rain_prob: 0.1, sc_prob: baselineSc(settings) },
  seedKey: "monza|pre_season",
};
const params = (over: Partial<LabParams> = {}): LabParams => ({
  strategies: {},
  rain_prob: inputs.baseline.rain_prob,
  sc_prob: inputs.baseline.sc_prob,
  n_sims: 2000,
  ...over,
});

// Thousands of simulated races per test: over the default 5 seconds when the whole suite shares the machine.
describe("strategyGains", { timeout: 60_000 }, () => {
  it("gives the change in average finish that the lab gives for the same strategy", () => {
    const [row] = strategyGains(inputs, params(), [A]);
    expect(row!.gains.map((g) => g.id)).toEqual(PRESETS.map((p) => p.id));
    for (const { id, gain } of row!.gains) {
      const lab = labRun(inputs, params({ strategies: { [A]: id }, n_sims: BEST_SIMS }));
      expect(gain).toBeCloseTo(-lab.race!.drivers.find((d) => d.code === A)!.change, 10);
    }
  });

  it("ignores the driver's own strategy and plan, but not a rival's", () => {
    const plain = strategyGains(inputs, params(), [A]);
    const own = { stints: { [A]: [[0, "SOFT"]] as [number, string][] } };
    expect(strategyGains(inputs, params(own), [A])).toEqual(plain);
    expect(strategyGains(inputs, params({ strategies: { [A]: "undercut" } }), [A])).toEqual(plain);
    const rival = { stints: { [B]: [[0, "SOFT"]] as [number, string][] } };
    expect(strategyGains(inputs, params(rival), [A])).not.toEqual(plain);
  });

  it("does not depend on the number of races set in the lab or on how drivers are split", () => {
    const together = strategyGains(inputs, params(), [A, C]);
    const apart = [A, C].flatMap((c) => strategyGains(inputs, params({ n_sims: 500 }), [c]));
    expect(apart).toEqual(together);
  });

  it("names a one-stop as best at Monza, where it clearly gains", () => {
    expect(strategyGains(inputs, params(), [A])[0]!.best).toEqual(["one_stop"]);
  });

  it("has no rows without settings, or for a driver the settings do not hold", () => {
    expect(strategyGains({ ...inputs, settings: null }, params(), [A])).toEqual([]);
    expect(strategyGains(inputs, params(), ["XXX"])).toEqual([]);
  });
});

describe("namedBest", () => {
  // Finishes per race: under standard, then under each plan.
  const always = (place: number) => Array.from({ length: 100 }, () => place);
  const even = Array.from({ length: 100 }, (_, i) => (i % 2 ? 4 : 6));

  it("names nothing when no plan changes a race", () => {
    expect(namedBest(always(5), [always(5), always(5)])).toEqual([]);
  });
  it("names nothing when the best plan's gain can be chance", () => {
    expect(namedBest(always(5), [even, always(7)])).toEqual([]);
  });
  it("names one plan that is clearly best", () => {
    expect(namedBest(always(5), [always(4), always(3)])).toEqual([1]);
  });
  it("names plans together that chance cannot separate", () => {
    const four = even.map((f) => f - 1);
    expect(namedBest(always(9), [always(4), four, always(8)])).toEqual([0, 1]);
  });
  it("leaves out a plan whose own gain can be chance, although chance cannot separate it from the best", () => {
    const steady = Array.from({ length: 100 }, (_, i) => (i < 60 ? 4 : 5));
    const wild = Array.from({ length: 100 }, (_, i) => (i % 2 ? 1 : 9));
    expect(namedBest(always(5), [steady, wild])).toEqual([0]);
    const wildAhead = wild.map((f, i) => (i % 25 === 0 ? 1 : f)); // a higher gain than steady only by its spread
    expect(namedBest(always(5), [steady, wildAhead])).toEqual([0]);
  });

  it("asks more of a gain than one lone try would need, since the best of four is picked", () => {
    const ahead = (races: number) => always(5).map((f, s) => (s < races ? f - 1 : f));
    expect(namedBest(always(5), [ahead(4)])).toEqual([]); // 2.04 standard errors
    expect(namedBest(always(5), [ahead(6)])).toEqual([0]); // 2.53
  });
});
