import { describe, expect, it } from "vitest";
import {
  NEWS_CAP,
  newsAdjustment,
  newsForRace,
  sumNewsAdjustments,
  brier,
  FACTORS,
  gridBaseline,
  logLoss,
  podiumProbs,
  scoreDriver,
  scoreRace,
  softmax,
  STAGES,
  VARIANTS,
  WEIGHTS,
} from "@/lib/model";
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
    const expected =
      0.7 * WEIGHTS.team_pace +
      0.8 * WEIGHTS.driver_skill +
      0.4 * WEIGHTS.experience +
      0.6 * WEIGHTS.track_fit +
      0.5 * WEIGHTS.weather_fit;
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

  it("log loss is the mean negative log-likelihood of the outcomes", () => {
    expect(logLoss([0.5, 0.5], [1, 0])).toBeCloseTo(Math.LN2, 10);
    const expected = -(Math.log(0.8) + Math.log(0.9) + Math.log(0.9)) / 3;
    expect(logLoss([0.8, 0.1, 0.1], [1, 0, 0])).toBeCloseTo(expected, 10);
    expect(logLoss([], [])).toBeNaN();
  });

  it("log loss clamps probabilities to [1e-6, 1 - 1e-6]", () => {
    expect(logLoss([0, 1], [1, 0])).toBeCloseTo(-Math.log(1e-6), 10);
    expect(logLoss([1, 0], [1, 0])).toBeCloseTo(-Math.log(1 - 1e-6), 12);
    expect(logLoss([-0.2, 1.4], [1, 0])).toBeCloseTo(-Math.log(1e-6), 10);
    expect(Number.isFinite(logLoss([0], [1]))).toBe(true);
  });
});

describe("race scoring", () => {
  const ids = ["a", "b", "c", "d"];
  const results = [
    { driver_id: "a", grid_position: 2, finish_position: 1 },
    { driver_id: "b", grid_position: 1, finish_position: 2 },
    { driver_id: "c", grid_position: 3, finish_position: 3 },
    { driver_id: "d", grid_position: 4, finish_position: null },
  ];
  // Win odds per stage and variant, in driver order a-d.
  const win = {
    pre_season: { base: [0.25, 0.25, 0.25, 0.25], news: [0.3, 0.3, 0.2, 0.2] },
    race_week: { base: [0.4, 0.3, 0.2, 0.1], news: [0.5, 0.2, 0.2, 0.1] },
    post_quali: { base: [0.6, 0.2, 0.15, 0.05], news: [0.7, 0.15, 0.1, 0.05] },
  };
  const predictions = STAGES.flatMap((stage) =>
    VARIANTS.flatMap((variant) =>
      ids.map((driver_id, i) => ({
        stage,
        variant,
        driver_id,
        p_win: win[stage][variant][i] ?? 0,
        p_podium: 0.75,
      })),
    ),
  );
  const odds = ids.map((driver_id, i) => ({
    driver_id,
    p_win: [0.5, 0.3, 0.15, 0.05][i] ?? 0,
    p_podium: 0.75,
  }));
  const won = [1, 0, 0, 0];

  it("scores model and news at every stage, grid and bookmaker only after qualifying", () => {
    const scores = scoreRace({ results, predictions, odds });
    expect(scores.map((s) => `${s.stage}:${s.source}`)).toEqual([
      "pre_season:model",
      "pre_season:news",
      "race_week:model",
      "race_week:news",
      "post_quali:model",
      "post_quali:news",
      "post_quali:grid",
      "post_quali:bookmaker",
    ]);
    for (const stage of STAGES) {
      const model = scores.find((s) => s.stage === stage && s.source === "model")!;
      const news = scores.find((s) => s.stage === stage && s.source === "news")!;
      expect(model.brier_win).toBeCloseTo(brier(win[stage].base, won), 10);
      expect(model.log_loss_win).toBeCloseTo(logLoss(win[stage].base, won), 10);
      expect(news.brier_win).toBeCloseTo(brier(win[stage].news, won), 10);
      expect(news.log_loss_win).toBeCloseTo(logLoss(win[stage].news, won), 10);
      expect(model.brier_podium).toBeCloseTo(brier([0.75, 0.75, 0.75, 0.75], [1, 1, 1, 0]), 10);
      expect(model.n_drivers).toBe(4);
    }
    const grid = scores.find((s) => s.source === "grid")!;
    expect(grid.brier_win).toBeCloseTo(brier(gridBaseline([2, 1, 3, 4]).p_win, won), 10);
    const book = scores.find((s) => s.source === "bookmaker")!;
    expect(book.brier_win).toBeCloseTo(brier([0.5, 0.3, 0.15, 0.05], won), 10);
  });

  it("leaves out the baselines when there is no grid or odds, and scores nothing without a winner", () => {
    const noGrid = results.map((r) => ({ ...r, grid_position: null }));
    const scores = scoreRace({ results: noGrid, predictions });
    expect(scores).toHaveLength(6);
    expect(scores.every((s) => s.source === "model" || s.source === "news")).toBe(true);
    const unfinished = results.map((r) => ({ ...r, finish_position: null }));
    expect(scoreRace({ results: unfinished, predictions, odds })).toEqual([]);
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

describe("news adjustments", () => {
  const item = (direction: string, size: string, confidence: number, factor = "team_pace") => ({
    direction,
    size,
    confidence,
    factor,
  });

  it("one item moves a rating by size value x direction x confidence", () => {
    expect(newsAdjustment(item("up", "small", 1))).toBeCloseTo(0.02, 10);
    expect(newsAdjustment(item("up", "medium", 1))).toBeCloseTo(0.05, 10);
    expect(newsAdjustment(item("up", "large", 1))).toBeCloseTo(0.08, 10);
    expect(newsAdjustment(item("up", "large", 0.5))).toBeCloseTo(0.04, 10);
    expect(newsAdjustment(item("down", "medium", 1))).toBeCloseTo(-0.05, 10);
    expect(newsAdjustment(item("down", "large", 0.25))).toBeCloseTo(-0.02, 10);
    expect(newsAdjustment(item("up", "large", 0))).toBe(0);
  });

  it("direction none never moves a rating", () => {
    expect(newsAdjustment(item("none", "large", 1))).toBe(0);
    expect(
      sumNewsAdjustments([item("none", "large", 1), item("up", "small", 1)]).team_pace,
    ).toBeCloseTo(0.02, 10);
  });

  it("the stored direction decides the sign, whatever the type", () => {
    const upgradeGoneWrong = { type: "upgrade", ...item("down", "medium", 1) };
    const strongReplacement = { type: "driver_change", ...item("up", "medium", 1) };
    const rookieStandIn = { type: "driver_change", ...item("down", "medium", 1) };
    expect(newsAdjustment(upgradeGoneWrong)).toBeCloseTo(-0.05, 10);
    expect(newsAdjustment(strongReplacement)).toBeCloseTo(0.05, 10);
    expect(newsAdjustment(rookieStandIn)).toBeCloseTo(-0.05, 10);
  });

  it("the cap is 0.10", () => {
    expect(NEWS_CAP).toBe(0.1);
  });

  it("the summed adjustment per factor never passes the cap, up or down", () => {
    const ups = Array.from({ length: 5 }, () => item("up", "large", 1));
    expect(sumNewsAdjustments(ups).team_pace).toBe(NEWS_CAP);
    const downs = [
      ...Array.from({ length: 4 }, () => item("down", "large", 1, "driver_skill")),
      ...Array.from({ length: 4 }, () => item("down", "large", 1, "driver_skill")),
    ];
    expect(sumNewsAdjustments(downs).driver_skill).toBe(-NEWS_CAP);
  });

  it("caps each factor on its own and leaves totals inside the cap alone", () => {
    const out = sumNewsAdjustments([
      item("up", "large", 1, "team_pace"),
      item("up", "large", 1, "team_pace"),
      item("up", "medium", 1, "track_fit"),
      item("down", "small", 1, "track_fit"),
    ]);
    expect(out.team_pace).toBe(NEWS_CAP);
    expect(out.track_fit).toBeCloseTo(0.03, 10);
  });

  it("a driver's rating cannot move more than the cap even if a larger adjustment is passed in", () => {
    const base = scoreDriver(driver, circuit, { rainProb: 0 });
    const up = scoreDriver(driver, circuit, { rainProb: 0, adjustments: { team_pace: 0.4 } });
    const down = scoreDriver(driver, circuit, { rainProb: 0, adjustments: { team_pace: -0.4 } });
    const pace = (r: typeof base) => r.factors.find((f) => f.factor === "team_pace")!.value;
    expect(pace(up) - pace(base)).toBeCloseTo(NEWS_CAP, 10);
    expect(pace(down) - pace(base)).toBeCloseTo(-NEWS_CAP, 10);
  });
});

describe("sample news gives way to real news", () => {
  const row = (id: string, race_id: string | null, is_sample: boolean) => ({
    id,
    race_id,
    is_sample,
    direction: "up",
    size: "large",
    confidence: 1,
    factor: "team_pace",
  });
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

  it("counts sample items while the race has no real news", () => {
    const rows = [row("s1", "r1", true), row("season", null, true), row("real-r2", "r2", false)];
    expect(ids(newsForRace(rows, "r1"))).toEqual(["s1", "season"]);
  });

  it("drops every sample item once the race has one real item", () => {
    const rows = [
      row("s1", "r1", true),
      row("season", null, true),
      row("real", "r1", false),
      row("s-r2", "r2", true),
    ];
    expect(ids(newsForRace(rows, "r1"))).toEqual(["real"]);
    // Another race with no real news of its own still uses its samples.
    expect(ids(newsForRace(rows, "r2"))).toEqual(["season", "s-r2"]);
  });

  it("the excluded sample items stop moving the rating", () => {
    const sample = { ...row("s1", "r1", true), size: "medium" };
    const real = { ...row("real", "r1", false), size: "small" };
    expect(sumNewsAdjustments(newsForRace([sample], "r1")).team_pace).toBeCloseTo(0.05, 10);
    expect(sumNewsAdjustments(newsForRace([sample, real], "r1")).team_pace).toBeCloseTo(0.02, 10);
  });
});
