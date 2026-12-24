import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { teamSlug } from "@/lib/format";
import {
  frequentFactors,
  NEWS_CAP,
  newsAdjustment,
  newsForRace,
  sumNewsAdjustments,
  brier,
  expectedTotals,
  FACTORS,
  latestStageOdds,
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
import type { SimSettings, Stint } from "@/lib/sim-engine";
import {
  baselineSc,
  labRun,
  planProblem,
  scChance,
  scHazard,
  whatIf,
  type LabParams,
} from "@/lib/simulate-core";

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

describe("what-ifs on the race simulator", () => {
  // The parity fixture's dry race: 20 drivers on a known grid, with its Python odds standing in as stored ones.
  const parity = JSON.parse(
    readFileSync(path.resolve("data/sim/fixtures/parity.json"), "utf8"),
  ) as { cases: { setup: SimSettings; expected: { p_win: number[]; p_podium: number[] } }[] };
  const { setup: settings, expected } = parity.cases[0]!;
  // Stored odds are never 0, though the back of this field never wins a simulated race.
  const n = settings.drivers.length;
  const field = settings.drivers.map((d, i) => ({
    driver_id: d.driver_code,
    code: d.driver_code,
    p_win: (expected.p_win[i]! + 0.001) / (1 + 0.001 * n),
    p_podium: (expected.p_podium[i]! + 0.003) / (1 + 0.001 * n),
    wet_skill: 0.8,
  }));
  const inputs = {
    field,
    settings,
    baseline: { rain_prob: 0.1, sc_prob: baselineSc(settings) },
    seedKey: "test",
  };
  const params = { strategies: {}, rain_prob: 0.1, sc_prob: baselineSc(settings), n_sims: 2000 };
  const round5 = (v: number) => Math.round(v * 1e5) / 1e5;

  it("gives the stored odds at the baseline, or with no settings", () => {
    const stored = field.map((f) => ({
      driver_id: f.driver_id,
      p_win: round5(f.p_win),
      p_podium: round5(f.p_podium),
    }));
    expect(whatIf(inputs, params)).toEqual(stored);
    expect(whatIf({ ...inputs, settings: null }, { ...params, rain_prob: 0.9 })).toEqual(stored);
  });

  it("keeps win odds summing to 1 and podium odds to 3, each between the win odds and 1", () => {
    const out = whatIf(inputs, {
      ...params,
      rain_prob: 0.8,
      strategies: { [field[0]!.code]: "two_stop", [field[5]!.code]: "undercut" },
    });
    expect(out.map((o) => o.driver_id)).toEqual(field.map((f) => f.driver_id));
    expect(out.reduce((a, o) => a + o.p_win, 0)).toBeCloseTo(1, 4);
    expect(out.reduce((a, o) => a + o.p_podium, 0)).toBeCloseTo(3, 4);
    for (const o of out) {
      expect(o.p_win).toBeGreaterThan(0);
      expect(o.p_podium).toBeGreaterThanOrEqual(o.p_win);
      expect(o.p_podium).toBeLessThanOrEqual(1);
    }
  });

  it("a driver the simulator now puts on the podium more often is not certain of one", () => {
    // The stored odds rate this driver well above the simulator, which gives them few podiums in the dry.
    const code = field[6]!.code;
    const spread = (3 - 0.6) / field.reduce((s, f) => s + (f.code === code ? 0 : f.p_podium), 0);
    const rated = field.map((f) =>
      f.code === code
        ? { ...f, p_podium: 0.6, wet_skill: 1 }
        : { ...f, p_podium: f.p_podium * spread, wet_skill: 0.6 },
    );
    const wet = { ...params, rain_prob: 1, rain_from: 2, rain_intensity: 1.5 };
    const odds = whatIf({ ...inputs, field: rated }, wet).find((o) => o.driver_id === code)!;
    expect(odds.p_podium).toBeGreaterThan(0.6);
    expect(odds.p_podium).toBeLessThan(0.99);
  });

  it("a safety car on most laps shrinks the favourite's win odds", () => {
    const chaos = whatIf(inputs, { ...params, sc_prob: 1 });
    expect(chaos[0]!.p_win).toBeLessThan(field[0]!.p_win);
  });

  it("each of the lab's own controls moves the odds; none of them leaves them as stored", () => {
    const stored = whatIf(inputs, params);
    const favourite = field[0]!.code;
    const changes: Partial<LabParams>[] = [
      {
        stints: {
          [favourite]: [
            [0, "SOFT"],
            [5, "SOFT"],
            [10, "SOFT"],
            [15, "HARD"],
          ],
        },
      },
      { rain_from: 10 },
      { rain_intensity: 1.5 },
      { sc_lap: 30 },
    ];
    for (const change of changes) {
      expect(whatIf(inputs, { ...params, ...change }), JSON.stringify(change)).not.toEqual(stored);
    }
    expect(whatIf(inputs, { ...params, stints: {}, rain_intensity: 1 })).toEqual(stored);
  });

  it("a lab run gives whatIf's odds, a race, and each driver's change in average finish", () => {
    const base = labRun(inputs, params);
    expect(base.odds).toEqual(whatIf(inputs, params));
    expect(base.race!.drivers.map((x) => x.code).sort()).toEqual(field.map((f) => f.code).sort());
    expect(base.race!.drivers.every((x) => x.change === 0)).toBe(true);

    const code = field[0]!.code;
    const change = { ...params, stints: { [code]: [[0, "SOFT"] as Stint, [2, "SOFT"] as Stint] } };
    const run = labRun(inputs, change);
    expect(run.odds).toEqual(whatIf(inputs, change));
    const driver = run.race!.drivers.find((x) => x.code === code)!;
    expect(driver.change).toBeGreaterThan(0); // finishes further back on 50 laps of softs
    expect(run.race!.drivers.reduce((a, x) => a + x.change, 0)).toBeCloseTo(0, 6);

    expect(labRun({ ...inputs, settings: null }, params).race).toBeNull();
  });

  it("a lab run says how much of a change in win odds is chance", () => {
    expect(labRun(inputs, params).margin).toBe(0);
    expect(labRun({ ...inputs, settings: null }, params).margin).toBe(0);

    const code = field[0]!.code;
    const change = { ...params, strategies: { [code]: "two_stop" as const } };
    const win = (run: ReturnType<typeof labRun>) => run.odds.map((o) => o.p_win);
    const few = labRun(inputs, { ...change, n_sims: 500 });
    const many = labRun(inputs, { ...change, n_sims: 5000 });
    expect(many.margin).toBeGreaterThan(0);
    expect(many.margin).toBeLessThan(few.margin / 2);

    // Other draws of the same races land within the margins.
    const other = labRun({ ...inputs, seedKey: "other draws" }, { ...change, n_sims: 500 });
    win(other).forEach((p, i) => {
      expect(Math.abs(p - win(many)[i]!)).toBeLessThan(1.5 * (other.margin + many.margin));
    });
  });

  it("explains a plan that cannot be run", () => {
    expect(planProblem([[0, "HARD"]], 57)).toBeNull();
    expect(
      planProblem(
        [
          [0, "HARD"],
          [2, "SOFT"],
          [56, "SOFT"],
        ],
        57,
      ),
    ).toBeNull();
    for (const laps of [[1], [57], [20, 20], [30, 20], [NaN], [10.5], [2, 3, 4, 5, 6, 7, 8]]) {
      const plan: Stint[] = [[0, "HARD"], ...laps.map((lap): Stint => [lap, "SOFT"])];
      expect(planProblem(plan, 57), String(laps)).toEqual(expect.any(String));
    }
  });

  it("reads a race's chance of a safety car from its chance per lap and back", () => {
    expect(scHazard(scChance(settings), settings.laps)).toBeCloseTo(settings.params.sc_hazard, 10);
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
  const row = (id: string, race_id: string | null, is_sample: boolean, stage = "race_week") => ({
    id,
    race_id,
    is_sample,
    stage,
    direction: "up",
    size: "large",
    confidence: 1,
    factor: "team_pace",
  });
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

  it("counts sample items while the race has no real news", () => {
    const rows = [row("s1", "r1", true), row("season", null, true), row("real-r2", "r2", false)];
    expect(ids(newsForRace(rows, "r1", "race_week"))).toEqual(["s1", "season"]);
  });

  it("drops every sample item once the race has one real item", () => {
    const rows = [
      row("s1", "r1", true),
      row("season", null, true),
      row("real", "r1", false),
      row("s-r2", "r2", true),
    ];
    expect(ids(newsForRace(rows, "r1", "race_week"))).toEqual(["real"]);
    // Another race with no real news of its own still uses its samples.
    expect(ids(newsForRace(rows, "r2", "race_week"))).toEqual(["season", "s-r2"]);
  });

  it("keeps samples counting at a stage the real news has not reached yet", () => {
    const rows = [
      row("season", null, true, "pre_season"),
      row("s1", "r1", true, "race_week"),
      row("real", "r1", false, "race_week"),
    ];
    // Pre-season: the real item is from race week, so it is not listed and the sample counts.
    expect(ids(newsForRace(rows, "r1", "pre_season"))).toEqual(["season"]);
    expect(ids(newsForRace(rows, "r1", "race_week"))).toEqual(["real"]);
    expect(ids(newsForRace(rows, "r1", "post_quali"))).toEqual(["real"]);
  });

  it("the excluded sample items stop moving the rating", () => {
    const sample = { ...row("s1", "r1", true), size: "medium" };
    const real = { ...row("real", "r1", false), size: "small" };
    const pace = (rows: (typeof sample)[]) =>
      sumNewsAdjustments(newsForRace(rows, "r1", "race_week")).team_pace;
    expect(pace([sample])).toBeCloseTo(0.05, 10);
    expect(pace([sample, real])).toBeCloseTo(0.02, 10);
  });
});

import { championshipOrder } from "@/lib/model";

describe("championship-order baseline", () => {
  const entrants = [
    { id: "a", last_season_position: 1 },
    { id: "b", last_season_position: 2 },
    { id: "c", last_season_position: 7 },
    { id: "rookie", last_season_position: null },
  ];
  const order = (m: Map<string, number>) =>
    [...m.entries()].sort((x, y) => x[1] - y[1]).map(([id]) => id);

  it("uses last season's final order before the season's first race, rookies at the back", () => {
    const m = championshipOrder(entrants, []);
    expect(order(m)).toEqual(["a", "b", "c", "rookie"]);
    // Positions are 1..n among the entrants, not last season's raw positions.
    expect(m.get("c")).toBe(3);
  });

  const PTS = [25, 18, 15, 12, 10, 8, 6, 4, 2, 1];
  const race = (driver_id: string, finish_position: number | null) => ({
    driver_id,
    finish_position,
    points: finish_position === null ? 0 : (PTS[finish_position - 1] ?? 0),
  });

  it("orders by points from the season's earlier races, then wins, then last season", () => {
    // Race 1: c wins, rookie second, a third. Race 2: rookie wins, c second.
    const earlier = [
      race("c", 1),
      race("rookie", 2),
      race("a", 3),
      race("b", null),
      race("rookie", 1),
      race("c", 2),
    ];
    // c and rookie both have 43 points and one win each: last season's order decides.
    expect(order(championshipOrder(entrants, earlier))).toEqual(["c", "rookie", "a", "b"]);
    const tie = [race("b", 1), race("a", 2), race("a", 8), race("a", 9), race("a", 10)];
    // 25 points each: b has the win.
    expect(order(championshipOrder(entrants, tie)).slice(0, 2)).toEqual(["b", "a"]);
  });

  it("counts sprint points as well as race points, from the stored points", () => {
    // Race: a wins (25), b second (18). Sprint: b wins (8), a scores nothing: b leads 26 to 25.
    const races = [race("a", 1), race("b", 2)];
    expect(order(championshipOrder(entrants, races)).slice(0, 2)).toEqual(["a", "b"]);
    const sprints = [
      { driver_id: "b", points: 8 },
      { driver_id: "a", points: 0 },
    ];
    expect(order(championshipOrder(entrants, races, sprints)).slice(0, 2)).toEqual(["b", "a"]);
    // The stored points count, not the position: a race stopped early scored half points.
    const half = [
      { driver_id: "a", finish_position: 1, points: 12.5 },
      { driver_id: "c", finish_position: 2, points: 9 },
    ];
    const cSprint = [{ driver_id: "c", points: 4 }];
    expect(order(championshipOrder(entrants, half, cSprint)).slice(0, 2)).toEqual(["c", "a"]);
    // A sprint win is not a race win: level on points, the race winner stays ahead.
    const level = [race("a", 1), race("b", 2)];
    const bSprint = [{ driver_id: "b", points: 7 }];
    expect(order(championshipOrder(entrants, level, bSprint)).slice(0, 2)).toEqual(["a", "b"]);
  });

  it("is scored at pre_season and race_week only, with odds made like the grid baseline", () => {
    const ids = ["a", "b", "c", "rookie"];
    const results = ids.map((driver_id, i) => ({
      driver_id,
      grid_position: null,
      finish_position: i + 1,
    }));
    const championship = championshipOrder(entrants, []);
    const scores = scoreRace({ results, predictions: [], championship });
    expect(scores.map((s) => `${s.stage}:${s.source}`)).toEqual([
      "pre_season:championship",
      "race_week:championship",
    ]);
    const expected = gridBaseline([1, 2, 3, 4]);
    expect(scores[0]?.brier_win).toBeCloseTo(brier(expected.p_win, [1, 0, 0, 0]), 12);
    expect(scores[0]?.brier_podium).toBeCloseTo(brier(expected.p_podium, [1, 1, 1, 0]), 12);
    // Without a championship order nothing is scored for it.
    expect(scoreRace({ results, predictions: [] })).toEqual([]);
  });
});

import { applyNewsLogOdds, isModelVersion, newsLogOddsShift, shiftLogOddsToSum } from "@/lib/model";

describe("news on the Python model's odds (log-odds)", () => {
  const base = [
    { driver_id: "a", p_win: 0.4, p_podium: 0.85 },
    { driver_id: "b", p_win: 0.3, p_podium: 0.8 },
    { driver_id: "c", p_win: 0.15, p_podium: 0.6 },
    { driver_id: "d", p_win: 0.1, p_podium: 0.45 },
    { driver_id: "e", p_win: 0.05, p_podium: 0.3 },
  ];
  const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
  const item = (direction: string, size = "large", factor = "team_pace") => ({
    direction,
    size,
    confidence: 1,
    factor,
  });

  it("returns the base odds unchanged when no driver has news", () => {
    expect(applyNewsLogOdds(base, new Map())).toEqual(base);
    expect(applyNewsLogOdds(base, new Map([["a", 0]]))).toEqual(base);
    // Whatever else a stored row carries (its id above all) is not copied.
    const stored = base.map((b, i) => ({ ...b, id: `row-${i}` }));
    expect(applyNewsLogOdds(stored, new Map())).toEqual(base);
  });

  it("renormalises each race: win sums to 1, podium to 3", () => {
    const out = applyNewsLogOdds(
      base,
      new Map([
        ["c", 0.1],
        ["a", -0.1],
      ]),
    );
    expect(sum(out.map((o) => o.p_win))).toBeCloseTo(1, 9);
    expect(sum(out.map((o) => o.p_podium))).toBeCloseTo(3, 9);
    for (const o of out) {
      expect(o.p_win).toBeGreaterThan(0);
      expect(o.p_podium).toBeLessThan(1);
    }
    const [a, b, c] = out;
    expect(c!.p_win).toBeGreaterThan(0.15);
    expect(c!.p_podium).toBeGreaterThan(0.6);
    expect(a!.p_win).toBeLessThan(0.4);
    // A driver with no news keeps their odds ratio to another driver with no news.
    const ratio = (x: { p_win: number }) => x.p_win / (1 - x.p_win);
    expect(ratio(b!) / ratio(out[3]!)).toBeCloseTo(0.3 / 0.7 / (0.1 / 0.9), 9);
  });

  it("adds the shift to the log-odds before renormalising", () => {
    const out = applyNewsLogOdds(base, new Map([["e", 0.1]]));
    const odds = (p: number) => p / (1 - p);
    // Relative to an untouched driver, e's win odds grow by exactly exp(0.1).
    const before = odds(0.05) / odds(0.3);
    const after = odds(out[4]!.p_win) / odds(out[1]!.p_win);
    expect(after / before).toBeCloseTo(Math.exp(0.1), 9);
  });

  it("the shift is the capped per-factor news sum, so the cap still holds", () => {
    const many = Array.from({ length: 6 }, () => item("up"));
    expect(newsLogOddsShift(many)).toBeCloseTo(NEWS_CAP, 12);
    expect(newsLogOddsShift(many.map(() => item("down")))).toBeCloseTo(-NEWS_CAP, 12);
    expect(newsLogOddsShift([item("up", "small"), item("none", "large")])).toBeCloseTo(0.02, 12);
    expect(
      newsLogOddsShift([...many, ...many.map(() => item("up", "large", "driver_skill"))]),
    ).toBeCloseTo(2 * NEWS_CAP, 12);
    expect(newsLogOddsShift([item("up", "large", "not_a_factor")])).toBe(0);
  });

  it("shiftLogOddsToSum hits the target and keeps the order", () => {
    const out = shiftLogOddsToSum([2, 0, -1, -3], 1);
    expect(sum(out)).toBeCloseTo(1, 9);
    expect(out[0]!).toBeGreaterThan(out[1]!);
  });

  it("recognises predictions the Python model sent", () => {
    expect(isModelVersion("pitwall-model/r3@7d38484")).toBe(true);
    expect(isModelVersion("pitwall-linear-0.1")).toBe(false);
    expect(isModelVersion(null)).toBe(false);
  });
});

describe("driver and team pages", () => {
  it("ranks a driver's top factors by how often they appear and averages their contribution", () => {
    const rows = [
      { factor: "team_quali_gap_pct", contribution: 0.4 },
      { factor: "team_quali_gap_pct", contribution: 0.2 },
      { factor: "team_quali_gap_pct", contribution: 0.3 },
      { factor: "is_rookie", contribution: -0.5 },
      { factor: "is_rookie", contribution: -0.1 },
      { factor: "champ_position", contribution: 0.1 },
      { factor: "track_sc_rate", contribution: -0.6 },
    ];
    const out = frequentFactors(rows, 3);
    expect(out.map((f) => [f.factor, f.count])).toEqual([
      ["team_quali_gap_pct", 3],
      ["is_rookie", 2],
      // One appearance each: the larger effect comes first.
      ["track_sc_rate", 1],
    ]);
    expect(out[0]?.mean).toBeCloseTo(0.3, 10);
    expect(out[1]?.mean).toBeCloseTo(-0.3, 10);
    expect(frequentFactors([])).toEqual([]);
  });

  it("builds a team's address from its name", () => {
    expect(teamSlug("Red Bull Racing")).toBe("red-bull-racing");
    expect(teamSlug("Haas F1 Team")).toBe("haas-f1-team");
    expect(teamSlug("McLaren")).toBe("mclaren");
  });
});

describe("season outlook", () => {
  const o = (
    race_id: string,
    stage: string,
    driver_id: string,
    p_win: number,
    p_podium: number,
  ) => ({
    race_id,
    stage,
    driver_id,
    p_win,
    p_podium,
  });
  const rows = [
    o("r1", "pre_season", "a", 0.6, 0.9),
    o("r1", "pre_season", "b", 0.4, 0.8),
    o("r1", "post_quali", "a", 0.3, 0.7),
    o("r1", "post_quali", "c", 0.3, 0.6),
    o("r1", "post_quali", "b", 0.4, 0.9),
    o("r2", "race_week", "a", 0.5, 0.8),
    o("r2", "race_week", "b", 0.5, 0.8),
    o("r3", "unknown", "a", 1, 1),
  ];

  it("uses each race's latest stage with odds, most likely winner first, ties by driver id", () => {
    const latest = latestStageOdds(rows);
    expect([...latest.keys()]).toEqual(["r1", "r2"]);
    expect(latest.get("r1")?.stage).toBe("post_quali");
    expect(latest.get("r1")?.odds.map((x) => x.driver_id)).toEqual(["b", "a", "c"]);
    expect(latest.get("r2")?.odds.map((x) => x.driver_id)).toEqual(["a", "b"]);
  });

  it("sums each driver's win and podium chances over the races, once per race", () => {
    const totals = expectedTotals(latestStageOdds(rows));
    expect(totals.map((t) => t.driver_id)).toEqual(["b", "a", "c"]);
    expect(totals[0]?.wins).toBeCloseTo(0.9, 12);
    expect(totals[0]?.podiums).toBeCloseTo(1.7, 12);
    expect(totals[1]?.wins).toBeCloseTo(0.8, 12);
    expect(totals.reduce((s, t) => s + t.wins, 0)).toBeCloseTo(2, 12);
  });
});
