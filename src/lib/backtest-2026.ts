import type { Stage } from "@/lib/model";

/** The feature round (`reports/rounds.json`) of the model that makes the odds on the site. */
export const MODEL_ROUND = "r3";

export type Outcome = "win" | "podium";
type Score = Record<Outcome, number>;
type StageResult = {
  model: Score;
  lightgbm: Score;
  baseline: Score & { name: string };
  equal: Score;
  /** The driver the model rated highest: the average win chance it gave, in percent, and the races won. */
  favourite: { given: number; won: number };
};

export const BACKTEST_RACES = 23;

const EQUAL: Score = { win: 0.0434, podium: 0.1178 };
const CHAMPIONSHIP = { name: "Championship order", win: 0.0364, podium: 0.0876 };

/**
 * Average Brier score per race of 2026, as scored on 17 December 2026 (`reports/backtest.md`). Copied, since the
 * report is not part of the site; `backtest-2026.test.tsx` compares every number with the stored one.
 */
export const BACKTEST: Record<Stage, StageResult> = {
  pre_season: {
    model: { win: 0.0371, podium: 0.0825 },
    lightgbm: { win: 0.0359, podium: 0.0793 },
    baseline: CHAMPIONSHIP,
    equal: EQUAL,
    favourite: { given: 37, won: 8 },
  },
  race_week: {
    model: { win: 0.0369, podium: 0.0823 },
    lightgbm: { win: 0.0349, podium: 0.0802 },
    baseline: CHAMPIONSHIP,
    equal: EQUAL,
    favourite: { given: 38, won: 7 },
  },
  post_quali: {
    model: { win: 0.0252, podium: 0.0684 },
    lightgbm: { win: 0.0232, podium: 0.0636 },
    baseline: { name: "Starting grid", win: 0.0256, podium: 0.0681 },
    equal: EQUAL,
    favourite: { given: 52, won: 14 },
  },
};

/** How the model did against the baseline of the stage and against LightGBM, in one sentence. */
export function verdict(stage: Stage, outcome: Outcome): string {
  const { model, baseline, lightgbm } = BACKTEST[stage];
  const beats = (other: Score) => model[outcome] < other[outcome];
  const than = (won: boolean, name: string) => `${won ? "better" : "worse"} than ${name}`;
  const joined = beats(baseline) === beats(lightgbm) ? "and" : "but";
  return `The model did ${than(beats(baseline), `the ${baseline.name.toLowerCase()}`)} ${joined} ${than(beats(lightgbm), "LightGBM")}.`;
}
