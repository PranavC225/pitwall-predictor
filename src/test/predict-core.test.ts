import { describe, expect, it } from "vitest";
import { pct } from "@/lib/format";
import { defaultStage, MODEL_VERSION, STAGES } from "@/lib/model";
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

  it("gives every stage with base odds a news variant", () => {
    for (const stage of STAGES) expect(of(stage, "news")).toHaveLength(N);
    const news = of("pre_season", "news");
    expect(news.every((r) => r.model_version === MODEL && r.generated_at === GENERATED)).toBe(true);
    // No news applies at pre_season, so the news variant equals the model's base odds.
    expect(news.map((r) => [r.driver_id, r.p_win, r.p_podium])).toEqual(
      modelBase.map((r) => [r.driver_id, r.p_win, r.p_podium]),
    );
  });

  it("fills the stages the model has not sent with heuristic base and news odds", () => {
    for (const stage of ["race_week", "post_quali"]) {
      for (const variant of ["base", "news"]) {
        const rows = of(stage, variant);
        expect(rows).toHaveLength(N);
        expect(rows.every((r) => r.model_version === MODEL_VERSION)).toBe(true);
        expect(sum(rows.map((r) => r.p_win))).toBeCloseTo(1, 9);
      }
    }
  });

  it("gives every row to store an id of its own, never a stored row's", () => {
    const ids = p.predictions.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.some((id) => id.startsWith("stored-"))).toBe(false);
    expect(ids).toHaveLength(N * 5);
    // Factors only hang off rows in the plan.
    expect(p.factors.every((f) => ids.includes(f.prediction_id))).toBe(true);
  });

  it("moves the model's odds when news does apply at its stage, still summing to 1 and 3", () => {
    const moved = plan([newsItem({ stage: "pre_season" })]);
    const news = moved.predictions.filter((r) => r.stage === "pre_season" && r.variant === "news");
    expect(news.find((r) => r.driver_id === "d0")?.p_win).toBeGreaterThan(modelBase[0]?.p_win ?? 1);
    expect(sum(news.map((r) => r.p_win))).toBeCloseTo(1, 9);
    expect(sum(news.map((r) => r.p_podium))).toBeCloseTo(3, 9);
  });
});

describe("the stage a race page opens on", () => {
  it("is the latest reached stage that has odds", () => {
    const all = new Set<string>(STAGES);
    expect(defaultStage(all, true)).toBe("post_quali");
    expect(defaultStage(all, false)).toBe("race_week");
    expect(defaultStage(new Set(["pre_season"]), true)).toBe("pre_season");
    expect(defaultStage(new Set(["pre_season", "race_week"]), true)).toBe("race_week");
    expect(defaultStage(new Set(["post_quali"]), false)).toBe("post_quali");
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
