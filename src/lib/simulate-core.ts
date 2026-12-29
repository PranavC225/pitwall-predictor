// The "simulate" contract's what-ifs: the race simulator (sim-engine.ts) run twice on one race's settings file with
// the same random draws, once at the baseline and once with the user's changes, and the published odds moved by the
// ratio of the two (docs/SPEC.md, race simulator: the simulator does not replace the model's odds). With every
// control at its baseline the result is the published odds themselves.
import { raceKey, type ReplayRace, type SimulatedRace } from "./replay";
import {
  MAX_STOPS,
  runRaces,
  traceRace,
  WET_SKILL_REF,
  type RaceTrace,
  type RunSettings,
  type RunStats,
  type SimSettings,
  type Stint,
} from "./sim-engine";

export const STRATEGIES = [
  { id: "standard", label: "Standard" },
  { id: "one_stop", label: "One-stop" },
  { id: "two_stop", label: "Two-stop" },
  { id: "undercut", label: "Early undercut" },
  { id: "long_first", label: "Long first stint" },
] as const;
export type StrategyId = (typeof STRATEGIES)[number]["id"];
/** The strategies that are one plan or one change of plan; standard is a draw from past races, their reference. */
export const PRESETS = STRATEGIES.filter((s) => s.id !== "standard");

/** The most simulated races a what-if runs, whatever n_sims asks for (it runs twice this many). In the lab's Web
 * Worker 5,000 takes about 3 seconds at Monaco, the longest race. */
export const MAX_SIMS = 5000;
/** The public API's cap: its work lands on the server, per request and without sign-in. */
export const SERVER_MAX_SIMS = 1000;
/** Simulated races behind each strategy of each driver in the lab's comparison (89 runs of this many for 22 cars). */
export const BEST_SIMS = 1000;

/** A driver's published odds for the race and stage, with the code and wet skill the simulator needs. */
export interface StoredOdds {
  driver_id: string;
  code: string;
  p_win: number;
  p_podium: number;
  wet_skill: number;
}
export interface SimParams {
  strategies: Record<string, string>;
  rain_prob: number;
  sc_prob: number;
  n_sims: number;
}
/** The strategy lab's controls: the public contract's, plus the ones only the lab offers. */
export interface LabParams extends SimParams {
  stints?: Record<string, Stint[]>; // exact plans by driver code, in place of their strategies
  rain_from?: number | undefined; // first wet lap; drawn per race when unset
  rain_intensity?: number | undefined; // RAIN_INTENSITIES; 1 when unset
  sc_lap?: number | undefined; // a safety car on this lap, on top of the drawn ones
}
/** Assumed, not fitted: how far each kind of rain scales the simulator's wet effects. */
export const RAIN_INTENSITIES = [
  { value: 0.5, label: "Light" },
  { value: 1, label: "Steady" },
  { value: 1.5, label: "Heavy" },
] as const;

export interface SimResult {
  driver_id: string;
  p_win: number;
  p_podium: number;
}
/** The simulated race the lab draws, its drivers in finishing order. */
export interface LabRace {
  laps: number;
  safetyCar: number[];
  rainFrom: number | null;
  drivers: {
    code: string;
    positions: number[]; // grid slot, then the place after each completed lap
    start: string;
    stops: { lap: number; compound: string }[];
    finish: number;
    meanFinish: number; // over every simulated race
    change: number; // meanFinish less the baseline's: negative is further up
  }[];
}
export interface LabResult {
  odds: SimResult[];
  margin: number; // the change in win odds that chance alone can make, the largest of all drivers'
  race: LabRace | null; // null where no settings were exported
}
/** The controls' starting values: the weekend's rain forecast and the circuit's safety-car chance. */
export interface Baseline {
  rain_prob: number;
  sc_prob: number;
}
/** Everything a what-if needs, loaded once per race and stage; settings is null where none was exported. */
export interface SimulationInputs {
  field: StoredOdds[];
  settings: SimSettings | null;
  baseline: Baseline;
  seedKey: string;
}

export function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

const percent = (p: number) => Math.round(p * 100) / 100;
const round = (v: number) => Math.round(v * 1e5) / 1e5;

/** The chance of at least one safety car or VSC in a race, from the settings' chance per lap (none on lap 1). */
export function scChance(settings: SimSettings): number {
  return 1 - (1 - settings.params.sc_hazard) ** (settings.laps - 1);
}

/** The chance per lap that gives a race this chance of at least one safety car or VSC. */
export function scHazard(chance: number, laps: number): number {
  return 1 - (1 - Math.min(Math.max(chance, 0), 0.999)) ** (1 / (laps - 1));
}

/** The lab's starting rain chance: the race's Sunday forecast, else the circuit's base rate, in whole percent. */
export function baselineRain(
  weather: { session: string; rain_prob: number | null }[],
  circuitRainBase: number,
): number {
  const sunday = weather.find((w) => w.session === "sunday");
  return percent(sunday?.rain_prob ?? circuitRainBase);
}

/** The lab's starting safety-car chance: the circuit's, in whole percent (40% where no settings were exported). */
export function baselineSc(settings: SimSettings | null): number {
  return settings ? percent(scChance(settings)) : 0.4;
}

/** The field a what-if moves: one race and stage's published odds joined to each driver's code and wet skill,
 * ordered by code. Shared by the server's simulateRace and the static build's in-browser simulation. */
export function simulationField(
  preds: { driver_id: string; p_win: number; p_podium: number }[],
  drivers: { id: string; code: string; wet_skill: number | null }[],
): StoredOdds[] {
  const byId = new Map(drivers.map((d) => [d.id, d]));
  return preds
    .map((p) => {
      const d = byId.get(p.driver_id);
      return d
        ? {
            driver_id: p.driver_id,
            code: d.code,
            p_win: p.p_win,
            p_podium: p.p_podium,
            wet_skill: d.wet_skill ?? WET_SKILL_REF,
          }
        : null;
    })
    .filter((r): r is NonNullable<typeof r> => r !== null)
    .sort((a, b) => a.code.localeCompare(b.code));
}

/** A what-if's inputs for one race and stage, from rows the server and the lab each read their own way: the
 * stage's base-variant odds, the drivers, the race's weather and its circuit's base rain rate. */
export function simulationInputs(args: {
  raceId: string;
  stage: string;
  preds: { driver_id: string; p_win: number; p_podium: number }[];
  drivers: { id: string; code: string; wet_skill: number | null }[];
  weather: { session: string; rain_prob: number | null }[];
  circuitRainBase: number;
  settings: SimSettings | null;
}): SimulationInputs {
  return {
    field: simulationField(args.preds, args.drivers),
    settings: args.settings,
    baseline: {
      rain_prob: baselineRain(args.weather, args.circuitRainBase),
      sc_prob: baselineSc(args.settings),
    },
    seedKey: `${args.raceId}|${args.stage}`,
  };
}

const same = (a: number, b: number) => Math.abs(a - b) < 0.005;

export function isBaseline(params: LabParams, baseline: Baseline): boolean {
  return (
    Object.values(params.strategies).every((s) => !s || s === "standard") &&
    Object.keys(params.stints ?? {}).length === 0 &&
    same(params.rain_prob, baseline.rain_prob) &&
    same(params.sc_prob, baseline.sc_prob) &&
    params.rain_from === undefined &&
    (params.rain_intensity ?? 1) === 1 &&
    params.sc_lap === undefined
  );
}

/** "MEDIUM" as "Medium". */
export function compoundLabel(compound: string): string {
  return compound.charAt(0) + compound.slice(1).toLowerCase();
}

/** Where a custom plan starts from: the plan past finishers used most. */
export function startingPlan(settings: SimSettings): Stint[] {
  const common = [...settings.plans].sort((a, b) => b.count - a.count)[0];
  return common?.stints ?? [[0, "MEDIUM"]];
}

/** Why a chosen lap cannot be used in a race of this many laps, or null if it can. */
export function lapProblem(lap: number, laps: number): string | null {
  return Number.isInteger(lap) && lap >= 2 && lap <= laps - 1
    ? null
    : `Choose a lap from 2 to ${laps - 1}.`;
}

/** Why a plan cannot be run in a race of this many laps, or null if it can. */
export function planProblem(plan: Stint[], laps: number): string | null {
  const stops = plan.slice(1).map(([lap]) => lap);
  if (stops.length > MAX_STOPS) return `At most ${MAX_STOPS} stops.`;
  if (stops.some((lap) => lapProblem(lap, laps))) {
    return `Stops must be on laps 2 to ${laps - 1}.`;
  }
  if (stops.some((lap, k) => k > 0 && lap <= stops[k - 1]!)) {
    return "Each stop must come after the one before it.";
  }
  return null;
}

/** Chances summing to total (3, or the field size): each driver's odds (p / (1 - p)) times one shared factor, and
 * never below the driver's win chance. Scaling odds rather than chances keeps every chance under 1. */
export function fitPodium(odds: number[], floor: number[], total: number): number[] {
  if (total >= odds.length) return odds.map(() => 1);
  const at = (logFactor: number) => {
    const factor = Math.exp(logFactor);
    return odds.map((o, i) => Math.max(1 - 1 / (1 + factor * o), floor[i]!));
  };
  let [low, high] = [-30, 30];
  for (let iter = 0; iter < 60; iter++) {
    const middle = (low + high) / 2;
    if (at(middle).reduce((s, v) => s + v, 0) < total) low = middle;
    else high = middle;
  }
  return at((low + high) / 2);
}

interface Runs {
  n: number;
  seed: number;
  run: RunSettings; // the user's side
  base: RunStats;
  changed: RunStats;
}

function storedOdds(field: StoredOdds[]): SimResult[] {
  return field.map((f) => ({
    driver_id: f.driver_id,
    p_win: round(f.p_win),
    p_podium: round(f.p_podium),
  }));
}

const wetSkills = (field: StoredOdds[], settings: SimSettings): number[] => {
  const byCode = new Map(field.map((f) => [f.code, f]));
  return settings.drivers.map((d) => byCode.get(d.driver_code)?.wet_skill ?? WET_SKILL_REF);
};

/** The user's side of a what-if: the lab's settings as the engine takes them. */
function userRun(inputs: SimulationInputs, settings: SimSettings, params: LabParams): RunSettings {
  return {
    rainProb: params.rain_prob,
    wetSkill: wetSkills(inputs.field, settings),
    scHazard: same(params.sc_prob, inputs.baseline.sc_prob)
      ? settings.params.sc_hazard
      : scHazard(params.sc_prob, settings.laps),
    strategies: settings.drivers.map((d) => params.strategies[d.driver_code]),
    stints: settings.drivers.map((d) => params.stints?.[d.driver_code]),
    rainFrom: params.rain_from,
    rainIntensity: params.rain_intensity,
    scLap: params.sc_lap,
  };
}

/** Both sides of a what-if, on the same random draws; at the baseline they are one run. */
function runBoth(inputs: SimulationInputs, settings: SimSettings, params: LabParams): Runs {
  const { field, baseline } = inputs;
  const n = Math.min(Math.max(1, params.n_sims), MAX_SIMS);
  const seed = hashString(`${inputs.seedKey}|${n}`);
  const baseRun: RunSettings = {
    rainProb: baseline.rain_prob,
    wetSkill: wetSkills(field, settings),
    scHazard: settings.params.sc_hazard,
    strategies: [],
  };
  const base = runRaces(settings, baseRun, n, seed);
  if (isBaseline(params, baseline)) return { n, seed, run: baseRun, base, changed: base };
  const run = userRun(inputs, settings, params);
  return { n, seed, run, base, changed: runRaces(settings, run, n, seed) };
}

/** The published odds moved by what the settings change in the simulator: win chances by the ratio of the two
 * sides' chances, podium odds by the ratio of their odds, since a ratio of chances can push a chance past 1. */
function movedOdds(field: StoredOdds[], settings: SimSettings, runs: Runs): SimResult[] {
  const { n, base, changed } = runs;
  // One simulated race's worth of each outcome on both sides, so a driver the simulator never puts first keeps odds.
  const a = 1 / n;
  const index = new Map(settings.drivers.map((d, i) => [d.driver_code, i]));
  const ratio = (code: string, value: (stats: RunStats, i: number) => number) => {
    const i = index.get(code);
    return i === undefined ? 1 : value(changed, i) / value(base, i);
  };
  const win = field.map((f) => f.p_win * ratio(f.code, (stats, i) => stats.pWin[i]! + a));
  const winTotal = win.reduce((s, v) => s + v, 0);
  const pWin = win.map((v) => v / winTotal);
  const podiumOdds = (stats: RunStats, i: number) =>
    (stats.pPodium[i]! + a) / (1 - stats.pPodium[i]! + a);
  const podium = fitPodium(
    field.map((f) => (f.p_podium / (1 - f.p_podium)) * ratio(f.code, podiumOdds)),
    pWin,
    Math.min(3, field.length),
  );
  return field.map((f, i) => ({
    driver_id: f.driver_id,
    p_win: round(pWin[i]!),
    p_podium: round(podium[i]!),
  }));
}

/** A what-if's odds for every driver of the field (simulate's result). */
export function whatIf(inputs: SimulationInputs, params: LabParams): SimResult[] {
  const { field, settings, baseline } = inputs;
  if (!settings || isBaseline(params, baseline)) return storedOdds(field);
  return movedOdds(field, settings, runBoth(inputs, settings, params));
}

/** The change in win odds that the draws alone can make at n races: 1.96 standard errors, the largest over the field.
 * Both sides share their draws, so only races won on one side and not on the other add to the error. */
function winMargin(field: StoredOdds[], settings: SimSettings, runs: Runs, odds: SimResult[]) {
  const { n, base, changed } = runs;
  const d = settings.drivers.length;
  const index = new Map(settings.drivers.map((x, i) => [x.driver_code, i]));
  const errors = field.map((f, k) => {
    const i = index.get(f.code);
    if (i === undefined) return 0;
    let [before, after, differ] = [1, 1, 0]; // movedOdds adds one race to each side
    for (let s = 0; s < n; s++) {
      const wonBefore = base.finishes[s * d + i] === 1;
      const wonAfter = changed.finishes[s * d + i] === 1;
      if (wonBefore) before++;
      if (wonAfter) after++;
      if (wonBefore !== wonAfter) differ++;
    }
    return odds[k]!.p_win * Math.sqrt(differ / (before * after));
  });
  return 1.96 * Math.max(...errors);
}

/** The race whose finishing order is closest to every car's average finish. */
function typicalRace(stats: RunStats, n: number): number {
  const d = stats.meanFinish.length;
  let best = 0;
  let least = Infinity;
  for (let s = 0; s < n; s++) {
    let sum = 0;
    for (let i = 0; i < d; i++) sum += (stats.finishes[s * d + i]! - stats.meanFinish[i]!) ** 2;
    if (sum < least) {
      least = sum;
      best = s;
    }
  }
  return best;
}

/** The lab's run: whatIf's odds, a typical race of the user's side and each driver's change in average finish. */
export function labRun(inputs: SimulationInputs, params: LabParams): LabResult {
  const { field, settings, baseline } = inputs;
  if (!settings) return { odds: storedOdds(field), margin: 0, race: null };
  const runs = runBoth(inputs, settings, params);
  const { n, seed, run, base, changed } = runs;
  const trace: RaceTrace = traceRace(settings, run, typicalRace(changed, n), seed);
  const odds = isBaseline(params, baseline) ? storedOdds(field) : movedOdds(field, settings, runs);
  return {
    odds,
    margin: winMargin(field, settings, runs, odds),
    race: {
      laps: settings.laps,
      safetyCar: trace.safetyCar,
      rainFrom: trace.rainFrom,
      drivers: settings.drivers
        .map((d, i) => ({
          code: d.driver_code,
          positions: trace.positions[i]!,
          start: trace.start[i]!,
          stops: trace.stops[i]!,
          finish: trace.finish[i]!,
          meanFinish: changed.meanFinish[i]!,
          change: changed.meanFinish[i]! - base.meanFinish[i]!,
        }))
        .sort((a, b) => a.finish - b.finish),
    },
  };
}

/** What each preset strategy does for one driver, against that driver's standard strategy. */
export interface StrategyGains {
  code: string;
  gains: {
    id: StrategyId;
    gain: number; // places gained in the average finish: positive is further up
    margin: number; // the gain that chance alone can make
  }[];
  best: StrategyId[]; // none when no gain is beyond chance, several when chance cannot tell them apart
}

/** Standard errors a gain must exceed. With four presets tried, the chance that any of them passes without a real
 * gain is at most about 5% per driver: 1.25% one-sided for each. */
const GAIN_ERRORS = 2.24;

/** The mean of before - after over races run on the same draws, and the size that chance alone can give it. */
function pairedGain(before: number[], after: number[]): { gain: number; margin: number } {
  const n = before.length;
  let [sum, squares] = [0, 0];
  for (let s = 0; s < n; s++) {
    const diff = before[s]! - after[s]!;
    sum += diff;
    squares += diff * diff;
  }
  const gain = sum / n;
  return { gain, margin: GAIN_ERRORS * Math.sqrt(Math.max(0, squares / n - gain * gain) / n) };
}

/** Which plans to name as best, given one driver's finish in every race under standard and under each plan. */
export function namedBest(standard: number[], plans: number[][]): number[] {
  const gains = plans.map((p) => pairedGain(standard, p));
  const clear = gains.flatMap((g, i) => (g.gain > g.margin ? [i] : []));
  if (clear.length === 0) return [];
  const top = clear.reduce((best, i) => (gains[i]!.gain > gains[best]!.gain ? i : best));
  return clear.filter((i) => {
    const behind = pairedGain(plans[i]!, plans[top]!);
    return behind.gain <= behind.margin;
  });
}

/** Every preset strategy tried by each of these drivers alone: rivals and conditions stay as the lab has them, and
 * the driver's own strategy or plan there is left out. All runs share their draws, so any split of the drivers
 * gives the same rows. */
export function strategyGains(
  inputs: SimulationInputs,
  params: LabParams,
  codes: string[],
): StrategyGains[] {
  const { settings } = inputs;
  if (!settings) return [];
  const seed = hashString(`${inputs.seedKey}|${BEST_SIMS}`);
  const d = settings.drivers.length;
  const run = userRun(inputs, settings, params);
  let labStats: RunStats | null = null;
  return codes.flatMap((code) => {
    const car = settings.drivers.findIndex((x) => x.driver_code === code);
    if (car < 0) return [];
    const finishes = (strategy: StrategyId): number[] => {
      // The lab's own settings are one of the cases for every driver without a custom plan: run once for all.
      const asSet = !run.stints?.[car] && (run.strategies[car] ?? "standard") === strategy;
      const stats = asSet
        ? (labStats ??= runRaces(settings, run, BEST_SIMS, seed))
        : runRaces(
            settings,
            {
              ...run,
              strategies: run.strategies.map((s, i) => (i === car ? strategy : s)),
              stints: (run.stints ?? []).map((s, i) => (i === car ? undefined : s)),
            },
            BEST_SIMS,
            seed,
          );
      return Array.from({ length: BEST_SIMS }, (_, s) => stats.finishes[s * d + car]!);
    };
    const standard = finishes("standard");
    const plans = PRESETS.map((p) => finishes(p.id));
    return [
      {
        code,
        gains: PRESETS.map((p, i) => ({ id: p.id, ...pairedGain(standard, plans[i]!) })),
        best: namedBest(standard, plans).map((i) => PRESETS[i]!.id),
      },
    ];
  });
}

/** A typical race simulated from a past race's settings, for the replay to set beside the real one. Those settings
 * hold only what was known after that race's qualifying, so it is dry; null where the race has none. */
export function simulatePastRace(race: ReplayRace, n = 2000): SimulatedRace | null {
  if (!race.sim) return null;
  const { season, round } = race;
  const settings: SimSettings = { season, round, stage: "post_quali", ...race.sim };
  const { params, drivers, laps } = settings;
  const seed = hashString(`${raceKey(race)}|${n}`);
  const run: RunSettings = {
    rainProb: 0,
    wetSkill: drivers.map(() => WET_SKILL_REF),
    scHazard: params.sc_hazard,
    strategies: [],
  };
  const stats = runRaces(settings, run, n, seed);
  const trace = traceRace(settings, run, typicalRace(stats, n), seed);
  return {
    laps,
    pitLoss: params.pit_loss,
    pitLossSafetyCar: params.pit_loss_sc,
    safetyCar: trace.safetyCar,
    drivers: drivers
      .map((d, i) => ({
        code: d.driver_code,
        grid: trace.positions[i]![0]!,
        times: trace.times[i]!.slice(1),
        start: trace.start[i]!,
        stops: trace.stops[i]!,
        finish: trace.finish[i]!,
        meanFinish: stats.meanFinish[i]!,
      }))
      .sort((a, b) => a.finish - b.finish),
  };
}
