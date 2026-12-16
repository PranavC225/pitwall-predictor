import { describe, expect, it } from "vitest";
import { brier, FACTORS, podiumProbs, scoreDriver, softmax, WEIGHTS } from "@/lib/model";
import { perturb } from "@/lib/simulate-core";

const circuit = { power_demand: 0.5, downforce_demand: 0.5, grip_demand: 0.5, overtaking: 0.5 };
const driver = {
  id: "d1",
  driver_skill: 0.8,
  experience: 0.4,
  wet_skill: 0.9,
  team: { team_pace: 0.7, power: 0.6, downforce: 0.6, grip: 0.6 },
};

describe("prediction model", () => {
  it("scores a driver as the weighted sum of the five factors", () => {
    const { score, factors } = scoreDriver(driver, circuit, { rainProb: 0 });
    expect(factors.map((f) => f.factor)).toEqual([...FACTORS]);
    const expected = 0.7 * WEIGHTS.team_pace + 0.8 * WEIGHTS.driver_skill + 0.4 * WEIGHTS.experience + 0.6 * WEIGHTS.track_fit + 0.5 * WEIGHTS.weather_fit;
    expect(score).toBeCloseTo(expected, 10);
    expect(factors.reduce((a, f) => a + f.contribution, 0)).toBeCloseTo(score, 10);
  });

  it("softmax gives probabilities that sum to 1 and rank by score", () => {
    const p = softmax([0.9, 0.8, 0.5], 0.05);
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(p[0]!).toBeGreaterThan(p[1]!);
    expect(p[1]!).toBeGreaterThan(p[2]!);
    expect(softmax([0.4, 0.4], 0.05)).toEqual([0.5, 0.5]);
  });

  it("podium probabilities sum to 3 across the field", () => {
    const p = softmax([0.9, 0.85, 0.8, 0.7, 0.6, 0.5], 0.05);
    expect(podiumProbs(p).reduce((a, b) => a + b, 0)).toBeCloseTo(3, 6);
  });

  it("Brier score is the mean squared error against outcomes", () => {
    expect(brier([1, 0], [1, 0])).toBe(0);
    expect(brier([0.5, 0.5], [1, 0])).toBeCloseTo(0.25, 10);
    expect(brier([0, 1], [1, 0])).toBe(1);
  });
});

describe("mock simulator", () => {
  const field = [
    { driver_id: "a", code: "AAA", p_win: 0.6, wet_skill: 0.8 },
    { driver_id: "b", code: "BBB", p_win: 0.3, wet_skill: 0.8 },
    { driver_id: "c", code: "CCC", p_win: 0.07, wet_skill: 0.8 },
    { driver_id: "d", code: "DDD", p_win: 0.03, wet_skill: 0.8 },
  ];
  it("returns one row per driver with win odds summing to 1", () => {
    const out = perturb(field, { strategies: {}, rain_prob: 0.2, sc_prob: 0.5, n_sims: 5000 });
    expect(out.map((o) => o.driver_id)).toEqual(["a", "b", "c", "d"]);
    expect(out.reduce((a, o) => a + o.p_win, 0)).toBeCloseTo(1, 3);
  });
  it("a high safety-car chance shrinks the favourite's win odds", () => {
    const p = { strategies: {}, rain_prob: 0, n_sims: 100000 };
    const calm = perturb(field, { ...p, sc_prob: 0 });
    const chaos = perturb(field, { ...p, sc_prob: 1 });
    expect(chaos[0]!.p_win).toBeLessThan(calm[0]!.p_win);
  });
});
