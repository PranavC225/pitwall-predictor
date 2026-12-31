// Pure planning for runPredict: what one race's stored odds should become.
// No database access here, so the rules can be unit-tested (src/test/predict-core.test.ts).
import {
  MODEL_VERSION,
  STAGES,
  VARIANTS,
  applyNewsLogOdds,
  isModelVersion,
  newsApplies,
  newsLogOddsShift,
  predictRace,
  scoreRace,
  sumNewsAdjustments,
  type CircuitProfile,
  type DriverInput,
  type Factor,
  type RaceScore,
  type ScoreRaceInput,
  type Stage,
  type Variant,
} from "./model";
import type { NewsHelp } from "./news-gains";
import { newsForRace, type StoryItem } from "./news-stories";

export type PlanNews = StoryItem & {
  race_id: string | null;
  is_sample: boolean;
  stage: string;
  /** Who gains from bad news. Only the static site's news has it. */
  helps?: NewsHelp[] | null | undefined;
};

/** A base prediction the Python model sent. Read, never written. */
export type ModelBaseRow = {
  stage: string;
  driver_id: string;
  p_win: number;
  p_podium: number;
  model_version: string;
  generated_at: string | null;
};

export type PlannedPrediction = {
  id: string;
  stage: Stage;
  driver_id: string;
  variant: Variant;
  p_win: number;
  p_podium: number;
  model_version: string;
  generated_at: string | null;
};
export type PlannedFactor = {
  prediction_id: string;
  factor: string;
  value: number;
  weight: number;
  contribution: number;
  field_mean: number;
};
export type PlannedScore = RaceScore & { computed_at: string };

export interface RacePlanInput {
  raceId: string;
  circuit: CircuitProfile & { rain_prob_base: number };
  /** Sunday's forecast rain probability; null when no forecast is stored. */
  sundayRainProb: number | null;
  drivers: DriverInput[];
  teamOfDriver: Map<string, string>;
  /** Every stored news item; the plan picks what counts per stage. */
  news: PlanNews[];
  results: (ScoreRaceInput["results"][number] & { race_id?: string })[];
  odds: NonNullable<ScoreRaceInput["odds"]>;
  /** Championship position of each driver before this race. */
  championship?: Map<string, number>;
  /** This race's base rows from the Python model, any stage. */
  modelBase: ModelBaseRow[];
  now: string;
  newId: () => string;
}

export interface RacePlan {
  /** Rows to store. Never a base row for a stage the Python model owns. */
  predictions: PlannedPrediction[];
  factors: PlannedFactor[];
  scores: PlannedScore[];
  /** Stages whose base odds stay the Python model's. */
  modelStages: Stage[];
}

/**
 * A race the Python model has sent odds for, at any stage, gets no heuristic rows at all: its
 * model stages keep their base odds and gain a news variant derived from them (log-odds), and
 * its other stages stay empty until the model sends them. Only a race with no model odds is
 * filled by the built-in heuristic (base and news, every stage), for the strategy lab mock.
 * Only the model's stages are scored; heuristic odds never reach the scoreboard.
 */
export function planRace(input: RacePlanInput): RacePlan {
  const { circuit, drivers, teamOfDriver, now, newId } = input;
  const predictions: PlannedPrediction[] = [];
  const factors: PlannedFactor[] = [];
  const scored: ScoreRaceInput["predictions"] = [];
  const modelStages: Stage[] = [];
  const grid = new Map<string, number>();
  for (const r of input.results) if (r.grid_position) grid.set(r.driver_id, r.grid_position);

  const raceHasModel = input.modelBase.some((r) => isModelVersion(r.model_version));

  for (const stage of STAGES) {
    const stageNews = newsForRace(input.news, input.raceId, stage);
    const modelRows = input.modelBase.filter(
      (r) => r.stage === stage && isModelVersion(r.model_version),
    );
    const first = modelRows[0];
    if (first) {
      modelStages.push(stage);
      const shifts = new Map<string, number>();
      for (const r of modelRows) {
        const items = stageNews.filter((n) =>
          newsApplies(n, r.driver_id, teamOfDriver.get(r.driver_id)),
        );
        if (items.length > 0) shifts.set(r.driver_id, newsLogOddsShift(items));
      }
      for (const r of modelRows)
        scored.push({
          stage,
          variant: "base",
          driver_id: r.driver_id,
          p_win: r.p_win,
          p_podium: r.p_podium,
        });
      for (const r of applyNewsLogOdds(modelRows, shifts)) {
        scored.push({ stage, variant: "news", ...r });
        predictions.push({
          // A fresh id of its own, set explicitly: never the base row's.
          id: newId(),
          stage,
          driver_id: r.driver_id,
          variant: "news",
          p_win: r.p_win,
          p_podium: r.p_podium,
          model_version: first.model_version,
          generated_at: first.generated_at,
        });
      }
      continue;
    }
    if (raceHasModel) continue;

    const rainProb =
      stage === "pre_season" || input.sundayRainProb === null
        ? circuit.rain_prob_base
        : input.sundayRainProb;
    const adjustments = new Map<string, Partial<Record<Factor, number>>>();
    for (const d of drivers) {
      const items = stageNews.filter((n) => newsApplies(n, d.id, teamOfDriver.get(d.id)));
      if (items.length > 0) adjustments.set(d.id, sumNewsAdjustments(items));
    }
    for (const variant of VARIANTS) {
      const preds = predictRace(drivers, circuit, stage, {
        rainProb,
        ...(variant === "news" ? { adjustments } : {}),
        ...(stage === "post_quali" && grid.size > 0 ? { grid } : {}),
      });
      const fieldMean = new Map<string, number>();
      for (const p of preds)
        for (const f of p.factors)
          fieldMean.set(f.factor, (fieldMean.get(f.factor) ?? 0) + f.contribution / preds.length);
      for (const p of preds) {
        const id = newId();
        predictions.push({
          id,
          stage,
          driver_id: p.driver_id,
          variant,
          p_win: p.p_win,
          p_podium: p.p_podium,
          model_version: MODEL_VERSION,
          generated_at: now,
        });
        for (const f of p.factors)
          factors.push({
            prediction_id: id,
            factor: f.factor,
            value: f.value,
            weight: f.weight,
            contribution: f.contribution,
            field_mean: fieldMean.get(f.factor) ?? 0,
          });
      }
    }
  }

  const scores = scoreRace({
    results: input.results,
    predictions: scored,
    odds: input.odds,
    ...(input.championship ? { championship: input.championship } : {}),
  }).map((s) => ({ ...s, computed_at: now }));
  return { predictions, factors, scores, modelStages };
}
