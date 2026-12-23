// The "simulate" contract's what-ifs: the race simulator (sim-engine.ts) run twice on one race's settings file with
// the same random draws, once at the baseline and once with the user's changes, and the published odds moved by the
// ratio of the two (docs/SPEC.md, race simulator: the simulator does not replace the model's odds). With every
// control at its baseline the result is the published odds themselves.
import { runRaces, WET_SKILL_REF, type SimSettings } from "./sim-engine";

export const STRATEGIES = [
  { id: "standard", label: "Standard" },
  { id: "one_stop", label: "One-stop" },
  { id: "two_stop", label: "Two-stop" },
  { id: "undercut", label: "Early undercut" },
  { id: "long_first", label: "Long first stint" },
] as const;
export type StrategyId = (typeof STRATEGIES)[number]["id"];

/** The most simulated races a what-if runs, whatever n_sims asks for (it runs twice this many). In the lab's Web
 * Worker 5,000 takes about 3 seconds at Monaco, the longest race. */
export const MAX_SIMS = 5000;
/** The public API's cap: its work lands on the server, per request and without sign-in. */
export const SERVER_MAX_SIMS = 1000;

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
export interface SimResult {
  driver_id: string;
  p_win: number;
  p_podium: number;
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

export function isBaseline(params: SimParams, baseline: Baseline): boolean {
  return (
    Object.values(params.strategies).every((s) => !s || s === "standard") &&
    same(params.rain_prob, baseline.rain_prob) &&
    same(params.sc_prob, baseline.sc_prob)
  );
}

/** Podium odds summing to total (3, or the field size), each between the driver's win odds and 1, in proportion
 * to target elsewhere. */
export function fitPodium(target: number[], floor: number[], total: number): number[] {
  let out = target.map((t, i) => Math.min(Math.max(t, floor[i]!), 1));
  for (let iter = 0; iter < 100; iter++) {
    const pinned = out.map((v, i) => v >= 1 || v <= floor[i]!);
    const fixed = out.reduce((s, v, i) => s + (pinned[i] ? v : 0), 0);
    const free = out.reduce((s, v, i) => s + (pinned[i] ? 0 : v), 0);
    if (free <= 0) break;
    const scale = (total - fixed) / free;
    const next = out.map((v, i) => (pinned[i] ? v : Math.min(Math.max(v * scale, floor[i]!), 1)));
    const done = next.every((v, i) => Math.abs(v - out[i]!) < 1e-12);
    out = next;
    if (done) break;
  }
  return out;
}

/** A what-if's odds for every driver of the field (simulate's result). */
export function whatIf(inputs: SimulationInputs, params: SimParams): SimResult[] {
  const { field, settings, baseline } = inputs;
  if (!settings || isBaseline(params, baseline)) {
    return field.map((f) => ({
      driver_id: f.driver_id,
      p_win: round(f.p_win),
      p_podium: round(f.p_podium),
    }));
  }
  const n = Math.min(Math.max(1, params.n_sims), MAX_SIMS);
  const byCode = new Map(field.map((f) => [f.code, f]));
  const wetSkill = settings.drivers.map(
    (d) => byCode.get(d.driver_code)?.wet_skill ?? WET_SKILL_REF,
  );
  const seed = hashString(`${inputs.seedKey}|${n}`);
  const hazard = settings.params.sc_hazard;
  const base = runRaces(
    settings,
    { rainProb: baseline.rain_prob, wetSkill, scHazard: hazard, strategies: [] },
    n,
    seed,
  );
  const changed = runRaces(
    settings,
    {
      rainProb: params.rain_prob,
      wetSkill,
      scHazard: same(params.sc_prob, baseline.sc_prob)
        ? hazard
        : scHazard(params.sc_prob, settings.laps),
      strategies: settings.drivers.map((d) => params.strategies[d.driver_code]),
    },
    n,
    seed,
  );
  // One simulated race's worth of each outcome on both sides, so a driver the simulator never puts first keeps odds.
  const a = 1 / n;
  const index = new Map(settings.drivers.map((d, i) => [d.driver_code, i]));
  const ratio = (code: string, ours: number[], theirs: number[]) => {
    const i = index.get(code);
    return i === undefined ? 1 : (ours[i]! + a) / (theirs[i]! + a);
  };
  const win = field.map((f) => f.p_win * ratio(f.code, changed.pWin, base.pWin));
  const winTotal = win.reduce((s, v) => s + v, 0);
  const pWin = win.map((v) => v / winTotal);
  const podium = fitPodium(
    field.map((f) => f.p_podium * ratio(f.code, changed.pPodium, base.pPodium)),
    pWin,
    Math.min(3, field.length),
  );
  return field.map((f, i) => ({
    driver_id: f.driver_id,
    p_win: round(pWin[i]!),
    p_podium: round(podium[i]!),
  }));
}
