// Pure prediction maths shared by the predict job, the simulator and the tests.

export const STAGES = ["pre_season", "race_week", "post_quali"] as const;
export type Stage = (typeof STAGES)[number];
export const VARIANTS = ["base", "news"] as const;
export type Variant = (typeof VARIANTS)[number];

export const FACTORS = [
  "team_pace",
  "driver_skill",
  "experience",
  "track_fit",
  "weather_fit",
] as const;
export type Factor = (typeof FACTORS)[number];
export const GRID_FACTOR = "grid_position";

export const MODEL_VERSION = "pitwall-linear-0.1";

export const WEIGHTS: Record<Factor, number> = {
  team_pace: 0.4,
  driver_skill: 0.25,
  experience: 0.05,
  track_fit: 0.2,
  weather_fit: 0.1,
};

/** Softmax temperature per stage: later stages are more confident. */
export const TEMPERATURE: Record<Stage, number> = {
  pre_season: 0.05,
  race_week: 0.042,
  post_quali: 0.035,
};

const GRID_WEIGHT = 0.15;

export function isStage(v: unknown): v is Stage {
  return typeof v === "string" && (STAGES as readonly string[]).includes(v);
}
export function isVariant(v: unknown): v is Variant {
  return typeof v === "string" && (VARIANTS as readonly string[]).includes(v);
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

export function softmax(scores: number[], temperature: number): number[] {
  if (scores.length === 0) return [];
  const max = Math.max(...scores);
  const exps = scores.map((s) => Math.exp((s - max) / temperature));
  const total = exps.reduce((a, b) => a + b, 0);
  return exps.map((e) => e / total);
}

/** Exact top-3 probability under a Plackett-Luce model built from win probabilities. */
export function podiumProbs(pWin: number[]): number[] {
  const n = pWin.length;
  if (n <= 3) return pWin.map(() => 1);
  const eps = 1e-12;
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    const pi = pWin[i] ?? 0;
    let total = pi;
    for (let j = 0; j < n; j++) {
      if (j === i) continue;
      const pj = pWin[j] ?? 0;
      const restJ = Math.max(eps, 1 - pj);
      total += pj * (pi / restJ);
      for (let k = 0; k < n; k++) {
        if (k === i || k === j) continue;
        const pk = pWin[k] ?? 0;
        total += pj * (pk / restJ) * (pi / Math.max(eps, 1 - pj - pk));
      }
    }
    out.push(clamp01(total));
  }
  return out;
}

export interface TeamProfile {
  team_pace: number;
  power: number;
  downforce: number;
  grip: number;
}
export interface CircuitProfile {
  power_demand: number;
  downforce_demand: number;
  grip_demand: number;
  overtaking: number;
}
export interface DriverInput {
  id: string;
  driver_skill: number;
  experience: number;
  wet_skill: number;
  team: TeamProfile;
}
export interface FactorRow {
  factor: string;
  value: number;
  weight: number;
  contribution: number;
}

export function trackFit(team: TeamProfile, circuit: CircuitProfile): number {
  const total = circuit.power_demand + circuit.downforce_demand + circuit.grip_demand;
  if (total <= 0) return (team.power + team.downforce + team.grip) / 3;
  return clamp01(
    (circuit.power_demand * team.power +
      circuit.downforce_demand * team.downforce +
      circuit.grip_demand * team.grip) /
      total,
  );
}

/** 0.5 in the dry; moves towards the driver's wet skill as rain gets likelier. */
export function weatherFit(wetSkill: number, rainProb: number): number {
  return clamp01(0.5 + clamp01(rainProb) * (wetSkill - 0.5));
}

export const NEWS_TYPES = ["upgrade", "penalty", "reliability", "driver_change", "other"] as const;
export type NewsType = (typeof NEWS_TYPES)[number];
export const NEWS_SIZES = ["small", "medium", "large"] as const;
export type NewsSize = (typeof NEWS_SIZES)[number];

export const NEWS_SIZE_VALUE: Record<NewsSize, number> = { small: 0.02, medium: 0.05, large: 0.08 };
/** The most that all news together may move one driver's rating on one factor, up or down. */
export const NEWS_CAP = 0.1;

export const NEWS_DIRECTIONS = ["up", "down", "none"] as const;
export type NewsDirection = (typeof NEWS_DIRECTIONS)[number];

export interface NewsItem {
  /** up, down or none. Stored per item for every type; anything else counts as none. */
  direction: string | null;
  size: string;
  confidence: number;
  factor: string;
}

export function isFactor(v: unknown): v is Factor {
  return typeof v === "string" && (FACTORS as readonly string[]).includes(v);
}

/** +1 for up, -1 for down, 0 for none. */
export function newsSign(direction: string | null): number {
  return direction === "up" ? 1 : direction === "down" ? -1 : 0;
}

/** One news item's adjustment to a 0-1 rating: size value x direction x confidence. */
export function newsAdjustment(item: Pick<NewsItem, "direction" | "size" | "confidence">): number {
  const size = (NEWS_SIZES as readonly string[]).includes(item.size)
    ? NEWS_SIZE_VALUE[item.size as NewsSize]
    : 0;
  const confidence = Number.isFinite(item.confidence) ? clamp01(item.confidence) : 0;
  return size * newsSign(item.direction) * confidence || 0;
}

export function capNews(total: number): number {
  return Math.min(NEWS_CAP, Math.max(-NEWS_CAP, total));
}

/** Sums one driver's news per factor, then clamps each factor's total to +/-NEWS_CAP. */
export function sumNewsAdjustments(items: NewsItem[]): Partial<Record<Factor, number>> {
  const out: Partial<Record<Factor, number>> = {};
  for (const item of items) {
    if (!isFactor(item.factor)) continue;
    out[item.factor] = (out[item.factor] ?? 0) + newsAdjustment(item);
  }
  for (const f of FACTORS) {
    const v = out[f];
    if (v !== undefined) out[f] = capNews(v);
  }
  return out;
}

/** A driver-level item hits that driver; a team-level item hits both of the team's drivers. */
export function newsApplies(
  item: { driver_id: string | null; team_id: string | null },
  driverId: string,
  teamId: string | undefined,
): boolean {
  if (item.driver_id) return item.driver_id === driverId;
  return item.team_id !== null && item.team_id === teamId;
}

/**
 * The news that counts for one race at one stage. Items for other races or for later stages
 * are dropped; once a real item (the race's own or a season-wide one) applies at that stage,
 * every sample item is dropped too. Before that, the samples still count.
 */
export function newsForRace<
  T extends { race_id: string | null; is_sample: boolean; stage: string },
>(items: T[], raceId: string, stage: Stage): T[] {
  const stageIdx = STAGES.indexOf(stage);
  const applies = items.filter(
    (n) =>
      (!n.race_id || n.race_id === raceId) &&
      (isStage(n.stage) ? STAGES.indexOf(n.stage) : 1) <= stageIdx,
  );
  return applies.some((n) => !n.is_sample) ? applies.filter((n) => !n.is_sample) : applies;
}

/**
 * The stage a page opens on: the latest stage that has odds. With none at all, the stage the
 * weekend has reached (post-quali once there is a grid, race week before).
 */
export function defaultStage(withOdds: ReadonlySet<string>, hasGrid: boolean): Stage {
  return (
    [...STAGES].reverse().find((s) => withOdds.has(s)) ?? (hasGrid ? "post_quali" : "race_week")
  );
}

/** The nearest earlier stage that has odds: what the change arrows compare against. */
export function previousStageWithOdds(
  withOdds: ReadonlySet<string>,
  stage: Stage,
): Stage | undefined {
  for (let i = STAGES.indexOf(stage) - 1; i >= 0; i--) {
    const s = STAGES[i];
    if (s && withOdds.has(s)) return s;
  }
  return undefined;
}

export interface StageOdds {
  race_id: string;
  stage: string;
  driver_id: string;
  p_win: number;
  p_podium: number;
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Each race's odds at the latest stage that has any, most likely winner first (ties by driver id). */
export function latestStageOdds<T extends StageOdds>(
  rows: readonly T[],
): Map<string, { stage: Stage; odds: T[] }> {
  const byRace = new Map<string, Map<Stage, T[]>>();
  for (const row of rows) {
    if (!isStage(row.stage)) continue;
    const stages = byRace.get(row.race_id) ?? new Map<Stage, T[]>();
    byRace.set(row.race_id, stages);
    stages.set(row.stage, [...(stages.get(row.stage) ?? []), row]);
  }
  const out = new Map<string, { stage: Stage; odds: T[] }>();
  for (const [raceId, stages] of byRace) {
    const stage = [...STAGES].reverse().find((s) => stages.has(s));
    if (!stage) continue;
    const odds = [...(stages.get(stage) ?? [])].sort(
      (a, b) => b.p_win - a.p_win || byId(a.driver_id, b.driver_id),
    );
    out.set(raceId, { stage, odds });
  }
  return out;
}

export interface ExpectedTotals {
  driver_id: string;
  wins: number;
  podiums: number;
}

/**
 * Expected wins and podiums per driver: the sum of each race's win (podium) chance at its latest stage. Most
 * expected wins first, then podiums, then driver id.
 */
export function expectedTotals(
  latest: ReadonlyMap<string, { odds: readonly StageOdds[] }>,
): ExpectedTotals[] {
  const totals = new Map<string, ExpectedTotals>();
  for (const { odds } of latest.values())
    for (const o of odds) {
      const t = totals.get(o.driver_id) ?? { driver_id: o.driver_id, wins: 0, podiums: 0 };
      t.wins += o.p_win;
      t.podiums += o.p_podium;
      totals.set(o.driver_id, t);
    }
  return [...totals.values()].sort(
    (a, b) => b.wins - a.wins || b.podiums - a.podiums || byId(a.driver_id, b.driver_id),
  );
}

export interface ScoreOptions {
  rainProb: number;
  adjustments?: Partial<Record<Factor, number>> | undefined;
  grid?: { position: number; fieldSize: number } | undefined;
}

export function scoreDriver(
  driver: DriverInput,
  circuit: CircuitProfile,
  opts: ScoreOptions,
): { score: number; factors: FactorRow[] } {
  const raw: Record<Factor, number> = {
    team_pace: driver.team.team_pace,
    driver_skill: driver.driver_skill,
    experience: driver.experience,
    track_fit: trackFit(driver.team, circuit),
    weather_fit: weatherFit(driver.wet_skill, opts.rainProb),
  };
  const factors: FactorRow[] = FACTORS.map((factor) => {
    const value = clamp01(raw[factor] + capNews(opts.adjustments?.[factor] ?? 0));
    const weight = WEIGHTS[factor];
    return { factor, value, weight, contribution: value * weight };
  });
  if (opts.grid && opts.grid.fieldSize > 1) {
    const value = clamp01(1 - (opts.grid.position - 1) / (opts.grid.fieldSize - 1));
    const weight = GRID_WEIGHT * (1 - 0.6 * clamp01(circuit.overtaking));
    factors.push({ factor: GRID_FACTOR, value, weight, contribution: value * weight });
  }
  const score = factors.reduce((a, f) => a + f.contribution, 0);
  return { score, factors };
}

export interface RacePrediction {
  driver_id: string;
  p_win: number;
  p_podium: number;
  factors: FactorRow[];
}

export function predictRace(
  drivers: DriverInput[],
  circuit: CircuitProfile,
  stage: Stage,
  opts: {
    rainProb: number;
    adjustments?: Map<string, Partial<Record<Factor, number>>>;
    grid?: Map<string, number>;
  },
): RacePrediction[] {
  const hasGrid = !!opts.grid && opts.grid.size > 0;
  const scored = drivers.map((d) => {
    const pos = opts.grid?.get(d.id);
    return scoreDriver(d, circuit, {
      rainProb: opts.rainProb,
      adjustments: opts.adjustments?.get(d.id),
      grid: hasGrid ? { position: pos ?? drivers.length, fieldSize: drivers.length } : undefined,
    });
  });
  const pWin = softmax(
    scored.map((s) => s.score),
    TEMPERATURE[stage],
  );
  const pPodium = podiumProbs(pWin);
  return drivers.map((d, i) => ({
    driver_id: d.id,
    p_win: pWin[i] ?? 0,
    p_podium: pPodium[i] ?? 0,
    factors: scored[i]?.factors ?? [],
  }));
}

/** Brier score for one race: mean squared error between probabilities and 0/1 outcomes. */
export function brier(probs: number[], outcomes: number[]): number {
  if (probs.length === 0 || probs.length !== outcomes.length) return NaN;
  let sum = 0;
  for (let i = 0; i < probs.length; i++) {
    const d = (probs[i] ?? 0) - (outcomes[i] ?? 0);
    sum += d * d;
  }
  return sum / probs.length;
}

const LOG_LOSS_MIN = 1e-6;

/**
 * Log loss for one race: mean of -[y ln p + (1 - y) ln(1 - p)] over the field.
 * Probabilities are clamped to [1e-6, 1 - 1e-6] so a confident miss stays finite.
 */
export function logLoss(probs: number[], outcomes: number[]): number {
  if (probs.length === 0 || probs.length !== outcomes.length) return NaN;
  let sum = 0;
  for (let i = 0; i < probs.length; i++) {
    const p = Math.min(1 - LOG_LOSS_MIN, Math.max(LOG_LOSS_MIN, probs[i] ?? 0));
    const y = (outcomes[i] ?? 0) > 0 ? 1 : 0;
    sum -= y * Math.log(p) + (1 - y) * Math.log(1 - p);
  }
  return sum / probs.length;
}

const GRID_WIN = [0.4, 0.22, 0.12, 0.08, 0.05, 0.035, 0.025, 0.02, 0.015, 0.01];
const GRID_PODIUM = [0.72, 0.6, 0.48, 0.36, 0.26, 0.18, 0.13, 0.09, 0.06, 0.04];

/** Naive baseline: probabilities depend on grid slot only. */
export function gridBaseline(gridPositions: (number | null)[]): {
  p_win: number[];
  p_podium: number[];
} {
  const win = gridPositions.map((g) => (g ? (GRID_WIN[g - 1] ?? 0.005) : 0.005));
  const pod = gridPositions.map((g) => (g ? (GRID_PODIUM[g - 1] ?? 0.02) : 0.02));
  const ws = win.reduce((a, b) => a + b, 0) || 1;
  const ps = pod.reduce((a, b) => a + b, 0) || 1;
  const podTarget = Math.min(3, gridPositions.length);
  return {
    p_win: win.map((v) => v / ws),
    p_podium: pod.map((v) => Math.min(1, (v / ps) * podTarget)),
  };
}

/**
 * The championship order before a race, as position 1..n among the entrants. Points are the
 * stored points of the season's earlier races and sprints; ties go to more race wins, then more
 * second places and so on, then to last season's final order. Before the season's first result,
 * the order is last season's. Drivers with no points and no last season go to the back.
 */
export function championshipOrder(
  entrants: { id: string; last_season_position: number | null }[],
  earlierRaces: { driver_id: string; finish_position: number | null; points: number }[],
  earlierSprints: { driver_id: string; points: number }[] = [],
): Map<string, number> {
  const points = new Map<string, number>();
  const finishes = new Map<string, number[]>();
  for (const r of [...earlierRaces, ...earlierSprints])
    points.set(r.driver_id, (points.get(r.driver_id) ?? 0) + r.points);
  for (const r of earlierRaces) {
    const pos = r.finish_position;
    if (pos === null || pos < 1) continue;
    const list = finishes.get(r.driver_id) ?? [];
    list[pos] = (list[pos] ?? 0) + 1;
    finishes.set(r.driver_id, list);
  }
  const last = (d: { last_season_position: number | null }) =>
    d.last_season_position ?? Number.POSITIVE_INFINITY;
  const sorted = [...entrants].sort((a, b) => {
    const byPoints = (points.get(b.id) ?? 0) - (points.get(a.id) ?? 0);
    if (byPoints !== 0) return byPoints;
    const fa = finishes.get(a.id) ?? [];
    const fb = finishes.get(b.id) ?? [];
    for (let pos = 1; pos < Math.max(fa.length, fb.length); pos++) {
      const diff = (fb[pos] ?? 0) - (fa[pos] ?? 0);
      if (diff !== 0) return diff;
    }
    if (last(a) !== last(b)) return last(a) < last(b) ? -1 : 1;
    return a.id.localeCompare(b.id);
  });
  return new Map(sorted.map((d, i) => [d.id, i + 1]));
}

export const SCORE_SOURCES = ["model", "news", "grid", "bookmaker", "championship"] as const;
export type ScoreSource = (typeof SCORE_SOURCES)[number];
/** Which model variant each scored model source reads. */
const VARIANT_SOURCE: Record<Variant, ScoreSource> = { base: "model", news: "news" };

export interface RaceScore {
  stage: Stage;
  source: ScoreSource;
  brier_win: number;
  brier_podium: number;
  log_loss_win: number;
  n_drivers: number;
}

export interface ScoreRaceInput {
  results: { driver_id: string; grid_position: number | null; finish_position: number | null }[];
  predictions: {
    stage: Stage;
    variant: Variant;
    driver_id: string;
    p_win: number;
    p_podium: number;
  }[];
  odds?: { driver_id: string; p_win: number; p_podium: number }[];
  /** Championship position of each driver before the race (see championshipOrder). */
  championship?: Map<string, number>;
}

/**
 * Scores one finished race. Every stage gets "model" (base variant) and "news" (news variant).
 * The grid and bookmaker baselines only exist after qualifying, so they appear under post_quali only.
 * Before qualifying the baseline is the championship order, turned into odds the same way as the
 * grid: it is scored under pre_season and race_week.
 * Returns nothing until the race has a winner.
 */
export function scoreRace(input: ScoreRaceInput): RaceScore[] {
  const { results } = input;
  if (!results.some((r) => r.finish_position === 1)) return [];
  const ids = results.map((r) => r.driver_id);
  const won = results.map((r) => (r.finish_position === 1 ? 1 : 0));
  const podium = results.map((r) => (r.finish_position !== null && r.finish_position <= 3 ? 1 : 0));
  const out: RaceScore[] = [];
  const push = (stage: Stage, source: ScoreSource, pWin: number[], pPodium: number[]) =>
    out.push({
      stage,
      source,
      brier_win: brier(pWin, won),
      brier_podium: brier(pPodium, podium),
      log_loss_win: logLoss(pWin, won),
      n_drivers: ids.length,
    });
  const pushRows = (
    stage: Stage,
    source: ScoreSource,
    rows: { driver_id: string; p_win: number; p_podium: number }[],
  ) => {
    if (rows.length === 0) return;
    const byDriver = new Map(rows.map((r) => [r.driver_id, r]));
    push(
      stage,
      source,
      ids.map((id) => byDriver.get(id)?.p_win ?? 0),
      ids.map((id) => byDriver.get(id)?.p_podium ?? 0),
    );
  };

  for (const stage of STAGES) {
    for (const variant of VARIANTS) {
      pushRows(
        stage,
        VARIANT_SOURCE[variant],
        input.predictions.filter((p) => p.stage === stage && p.variant === variant),
      );
    }
  }
  if (results.some((r) => r.grid_position !== null)) {
    const gb = gridBaseline(results.map((r) => r.grid_position));
    push("post_quali", "grid", gb.p_win, gb.p_podium);
  }
  pushRows("post_quali", "bookmaker", input.odds ?? []);
  if (input.championship && input.championship.size > 0) {
    const cb = gridBaseline(ids.map((id) => input.championship?.get(id) ?? null));
    push("pre_season", "championship", cb.p_win, cb.p_podium);
    push("race_week", "championship", cb.p_win, cb.p_podium);
  }
  return out;
}

/** Predictions sent by the Python model carry a model_version with this prefix. */
export const MODEL_VERSION_PREFIX = "pitwall-model/";
export function isModelVersion(v: string | null | undefined): boolean {
  return typeof v === "string" && v.startsWith(MODEL_VERSION_PREFIX);
}

const PROB_MIN = 1e-12;
const logit = (p: number) => {
  const c = Math.min(1 - PROB_MIN, Math.max(PROB_MIN, p));
  return Math.log(c / (1 - c));
};
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/**
 * Renormalises in log-odds: adds the same constant to every log-odds so the probabilities
 * sum to `target`. Every result stays strictly between 0 and 1.
 */
export function shiftLogOddsToSum(logOdds: number[], target: number): number[] {
  if (logOdds.length === 0) return [];
  if (target >= logOdds.length) return logOdds.map(() => 1);
  let lo = -80;
  let hi = 80;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    const sum = logOdds.reduce((a, l) => a + sigmoid(l + mid), 0);
    if (sum < target) lo = mid;
    else hi = mid;
  }
  const c = (lo + hi) / 2;
  return logOdds.map((l) => sigmoid(l + c));
}

/**
 * One driver's news shift for the Python model, in log-odds: the per-factor sums,
 * each already capped at +/-NEWS_CAP by sumNewsAdjustments, added together.
 */
export function newsLogOddsShift(items: NewsItem[]): number {
  let total = 0;
  for (const v of Object.values(sumNewsAdjustments(items))) total += v ?? 0;
  return total;
}

export interface OddsRowLite {
  driver_id: string;
  p_win: number;
  p_podium: number;
}

/**
 * News variant of a model prediction: each driver's shift is added to the log-odds of their
 * base win and podium odds, then the race is renormalised so win sums to 1 and podium to 3.
 * With no shift at all, the base odds come back unchanged. Only driver_id, p_win and p_podium
 * are returned, whatever else the base rows carry (a stored row's id must never be copied).
 */
export function applyNewsLogOdds(base: OddsRowLite[], shifts: Map<string, number>): OddsRowLite[] {
  const shift = base.map((b) => shifts.get(b.driver_id) ?? 0);
  if (shift.every((s) => s === 0))
    return base.map((b) => ({ driver_id: b.driver_id, p_win: b.p_win, p_podium: b.p_podium }));
  const win = shiftLogOddsToSum(
    base.map((b, i) => logit(b.p_win) + (shift[i] ?? 0)),
    1,
  );
  const podium = shiftLogOddsToSum(
    base.map((b, i) => logit(b.p_podium) + (shift[i] ?? 0)),
    3,
  );
  return base.map((b, i) => ({
    driver_id: b.driver_id,
    p_win: win[i] ?? 0,
    p_podium: podium[i] ?? 0,
  }));
}

export interface FrequentFactor {
  factor: string;
  /** In how many predictions the factor was among the stored top factors. */
  count: number;
  /** Mean contribution over those predictions. */
  mean: number;
}
/**
 * A driver's most frequent top factors. Only each prediction's top factors are stored, so a
 * factor is counted and averaged over the predictions that list it; ties go to the larger effect.
 */
export function frequentFactors(
  rows: { factor: string; contribution: number }[],
  limit = 5,
): FrequentFactor[] {
  const seen = new Map<string, { count: number; sum: number }>();
  for (const r of rows) {
    const s = seen.get(r.factor) ?? { count: 0, sum: 0 };
    s.count += 1;
    s.sum += r.contribution;
    seen.set(r.factor, s);
  }
  return [...seen]
    .map(([factor, s]) => ({ factor, count: s.count, mean: s.sum / s.count }))
    .sort(
      (a, b) =>
        b.count - a.count ||
        Math.abs(b.mean) - Math.abs(a.mean) ||
        (a.factor < b.factor ? -1 : a.factor > b.factor ? 1 : 0),
    )
    .slice(0, limit);
}
