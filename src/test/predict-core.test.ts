import { describe, expect, it } from "vitest";
import { pct, scoringStarts, stageArrival } from "@/lib/format";
import { defaultStage, MODEL_VERSION, previousStageWithOdds, STAGES } from "@/lib/model";
import { planRace, type ModelBaseRow, type PlanNews } from "@/lib/predict-core";

const circuit = {
  power_demand: 0.5,
  downforce_demand: 0.5,
  grip_demand: 0.5,
  overtaking: 0.5,
  rain_prob_base: 0.1,
};
const N = 22;
const drivers = Array.from({ length: N }, (_, i) => ({
  id: `d${i}`,
  driver_skill: 0.9 - i * 0.01,
  experience: 0.5,
  wet_skill: 0.7,
  team: { team_pace: 0.9 - Math.floor(i / 2) * 0.03, power: 0.7, downforce: 0.7, grip: 0.7 },
}));
const teamOfDriver = new Map(drivers.map((d, i) => [d.id, `t${Math.floor(i / 2)}`]));

const MODEL = "pitwall-model/r3@7d38484";
const GENERATED = "2026-12-18T09:31:23+00:00";
// Model base odds for pre_season only: win sums to 1, podium to 3. Each row carries the id
// of its stored row, as rows read from the database do.
const modelBase: (ModelBaseRow & { id: string })[] = drivers.map((d, i) => ({
  id: `stored-${i}`,
  stage: "pre_season",
  driver_id: d.id,
  p_win: i === 0 ? 1 - (N - 1) * 0.02 : 0.02,
  p_podium: i < 3 ? 0.62 : (3 - 3 * 0.62) / (N - 3),
  model_version: MODEL,
  generated_at: GENERATED,
}));

const newsItem = (over: Partial<PlanNews>): PlanNews => ({
  id: "n1",
  headline: "New floor brings more load in slow corners",
  summary: null,
  type: "upgrade",
  published_at: "2026-12-12T00:00:00Z",
  race_id: "race",
  is_sample: false,
  stage: "race_week",
  driver_id: null,
  team_id: "t0",
  direction: "up",
  size: "large",
  confidence: 1,
  factor: "team_pace",
  ...over,
});

function plan(news: PlanNews[]) {
  let n = 0;
  return planRace({
    raceId: "race",
    circuit,
    sundayRainProb: 0.2,
    drivers,
    teamOfDriver,
    news,
    results: [],
    odds: [],
    modelBase,
    now: "2026-12-18T09:31:26.000Z",
    newId: () => `new-${n++}`,
  });
}
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);

describe("runPredict plan after an ingest: model odds for pre_season only", () => {
  // The news of the first real ingest: real items from race week only, so none at pre_season.
  const p = plan([newsItem({})]);
  const of = (stage: string, variant: string) =>
    p.predictions.filter((r) => r.stage === stage && r.variant === variant);

  it("never writes base odds for the stage the model sent", () => {
    expect(of("pre_season", "base")).toEqual([]);
    expect(p.modelStages).toEqual(["pre_season"]);
    expect(p.predictions.some((r) => r.variant === "base" && r.model_version === MODEL)).toBe(
      false,
    );
  });

  it("gives the model's stage a news variant and writes nothing else", () => {
    const news = of("pre_season", "news");
    expect(news).toHaveLength(N);
    expect(news.every((r) => r.model_version === MODEL && r.generated_at === GENERATED)).toBe(true);
    // No news applies at pre_season, so the news variant equals the model's base odds.
    expect(news.map((r) => [r.driver_id, r.p_win, r.p_podium])).toEqual(
      modelBase.map((r) => [r.driver_id, r.p_win, r.p_podium]),
    );
    expect(p.predictions).toHaveLength(N);
  });

  it("creates no placeholder odds, at any stage, for a race the model has sent odds for", () => {
    expect(p.predictions.some((r) => r.model_version === MODEL_VERSION)).toBe(false);
    for (const stage of ["race_week", "post_quali"]) {
      expect(of(stage, "base")).toEqual([]);
      expect(of(stage, "news")).toEqual([]);
    }
    expect(p.factors).toEqual([]);
  });

  it("gives every row to store an id of its own, never a stored row's", () => {
    const ids = p.predictions.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.some((id) => id.startsWith("stored-"))).toBe(false);
  });

  it("moves the model's odds when news does apply at its stage, still summing to 1 and 3", () => {
    const moved = plan([newsItem({ stage: "pre_season" })]);
    const news = moved.predictions.filter((r) => r.stage === "pre_season" && r.variant === "news");
    expect(news.find((r) => r.driver_id === "d0")?.p_win).toBeGreaterThan(modelBase[0]?.p_win ?? 1);
    expect(sum(news.map((r) => r.p_win))).toBeCloseTo(1, 9);
    expect(sum(news.map((r) => r.p_podium))).toBeCloseTo(3, 9);
  });

  it("made-up sample news and further reports of a story do not move the odds", () => {
    const winOdds = (news: PlanNews[]) =>
      plan(news)
        .predictions.filter((r) => r.stage === "pre_season" && r.variant === "news")
        .map((r) => r.p_win);
    const report = newsItem({ stage: "pre_season", size: "small" });
    expect(winOdds([{ ...report, is_sample: true }])).toEqual(winOdds([]));
    expect(winOdds([report])).not.toEqual(winOdds([]));
    expect(winOdds([report, { ...report, id: "n2", confidence: 0.6 }])).toEqual(winOdds([report]));
  });
});

describe("a race the model has not sent odds for", () => {
  const results = drivers.map((d, i) => ({
    driver_id: d.id,
    grid_position: i + 1,
    finish_position: i + 1,
  }));
  const p = planRace({
    raceId: "race",
    circuit,
    sundayRainProb: 0.2,
    drivers,
    teamOfDriver,
    news: [],
    results,
    odds: drivers.map((d) => ({ driver_id: d.id, p_win: 1 / N, p_podium: 3 / N })),
    modelBase: [],
    now: "2026-12-18T09:31:26.000Z",
    newId: (() => {
      let n = 0;
      return () => `new-${n++}`;
    })(),
  });

  it("keeps the placeholder odds for the strategy lab: base and news at every stage", () => {
    expect(p.predictions).toHaveLength(N * 6);
    expect(p.predictions.every((r) => r.model_version === MODEL_VERSION)).toBe(true);
    expect(p.modelStages).toEqual([]);
  });

  it("never scores placeholder odds: only the grid and bookmaker baselines are scored", () => {
    expect(p.scores.map((s) => `${s.stage}/${s.source}`).sort()).toEqual([
      "post_quali/bookmaker",
      "post_quali/grid",
    ]);
  });
});

describe("the stage a page opens on and what its arrows compare", () => {
  it("opens on the latest stage that has odds", () => {
    expect(defaultStage(new Set<string>(STAGES), false)).toBe("post_quali");
    expect(defaultStage(new Set(["pre_season"]), true)).toBe("pre_season");
    expect(defaultStage(new Set(["pre_season", "race_week"]), true)).toBe("race_week");
    expect(defaultStage(new Set(), true)).toBe("post_quali");
    expect(defaultStage(new Set(), false)).toBe("race_week");
  });

  it("compares a stage only with the nearest earlier stage that has odds", () => {
    expect(previousStageWithOdds(new Set(["pre_season"]), "pre_season")).toBeUndefined();
    expect(previousStageWithOdds(new Set(["pre_season"]), "race_week")).toBe("pre_season");
    // Race week missing: post-quali is compared with pre-season, not with nothing stored.
    expect(previousStageWithOdds(new Set(["pre_season", "post_quali"]), "post_quali")).toBe(
      "pre_season",
    );
    expect(previousStageWithOdds(new Set(["post_quali"]), "post_quali")).toBeUndefined();
  });
});

describe("what a stage shows before its odds arrive", () => {
  const bahrain = { start_date: "2027-03-12", race_date: "2027-03-14" };
  it("names the Monday of race week and the day of qualifying", () => {
    expect(stageArrival("race_week", bahrain)).toBe("Race-week odds arrive on Monday 8 March 2027");
    expect(stageArrival("post_quali", bahrain)).toBe(
      "Post-qualifying odds arrive after qualifying on Saturday 13 March 2027",
    );
  });
});

describe("the scoreboard before the first real result", () => {
  it("names the season's first race and its date", () => {
    expect(scoringStarts({ name: "Bahrain Grand Prix", race_date: "2027-03-14" })).toBe(
      "Scoring starts after the Bahrain Grand Prix on Sunday 14 March 2027",
    );
  });
});

describe("percentages", () => {
  it('shows odds under 0.1% as "<0.1%"', () => {
    expect(pct(0.00013830910052638627)).toBe("<0.1%");
    expect(pct(0.0009)).toBe("<0.1%");
    expect(pct(0.001)).toBe("0.1%");
    expect(pct(0)).toBe("0.0%");
    expect(pct(0.253)).toBe("25.3%");
  });
});
