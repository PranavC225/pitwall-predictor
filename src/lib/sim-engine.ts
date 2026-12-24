// The race simulator, ported from actors/f1-model/pitwall_model/simulator.py, with sim_inputs.run's draws of each
// car's strategy (from the race's pool) and, before qualifying, of the grid (from the qualifying score). It runs the
// settings files of data/sim/ (pitwall_model/sim_export.py). Same model and parameters as the Python engine but not
// the same random numbers: data/sim/fixtures/parity.json checks the two agree within Monte Carlo error. Every draw
// is made whatever the settings, in a fixed order per simulated race, so two settings run with one seed share their
// draws (common random numbers) and differ only through what was changed.

export const COMPOUNDS = ["SOFT", "MEDIUM", "HARD"] as const;
const INTER = COMPOUNDS.length;
const SC_LAP_FACTOR = 1.4;
const FREE_PASS_S = 3.0;
const WET_SLICK_PCT = 12.0;
const WET_INTER_PCT = 7.0;
export const WET_SKILL_REF = 0.8;
const WET_SKILL_PCT = 5.0;
const RAIN_SC_FACTOR = 2.0;
const RAIN_REACT = 2;
const GRID_SD_PCT = 0.3;
export const MAX_STOPS = 6; // stop-lap jitter draws per car, whatever its plan
export const UNDERCUT_LAPS = 3;
export const LONG_FIRST_LAPS = 5;

export type Stint = [number, string]; // [stop lap (0 for the start), compound fitted]

export interface SimSettings {
  season: number;
  round: number;
  stage: string;
  generated_at?: string;
  laps: number;
  params: {
    wear: Record<string, number>;
    offset: Record<string, number>;
    fuel: number;
    team_sd: number;
    driver_sd: number;
    lap_sd: number;
    pit_loss: number;
    pit_loss_sc: number;
    sc_hazard: number;
    sc_laps: number;
    sc_gap: number;
    sc_window: number;
    start_gap: number;
    lap1_sd: number;
    lap1_pass: number;
    min_gap: number;
    pass_scale: number;
    stop_jitter: number;
  };
  drivers: {
    driver_code: string;
    pace: number;
    team: number;
    grid: number | null;
    score: number | null;
    dnf_hazard: number;
  }[];
  plans: { count: number; stints: Stint[] }[];
}

/** What a run changes against the settings file: rain, safety-car chance per lap and each car's strategy id
 * (simulate-core's STRATEGIES; undefined or "standard" is a plan drawn from the pool). */
export interface RunSettings {
  rainProb: number;
  wetSkill: number[];
  scHazard: number;
  strategies: (string | undefined)[];
  /** A car's exact plan, in place of its strategy: no jitter, and no early stop under a safety car. */
  stints?: (Stint[] | undefined)[];
  /** The first wet lap of a race it rains in, in place of a drawn one. */
  rainFrom?: number | undefined;
  /** Scales every effect of rain (lost pace, wet skill, extra safety cars); 1 is the Python engine's rain. */
  rainIntensity?: number | undefined;
  /** A lap on which a safety car comes out in every race, on top of the drawn ones. */
  scLap?: number | undefined;
}

export interface RunStats {
  pWin: number[];
  pPodium: number[];
  stops: number; // per classified finisher
  neutral: number; // safety-car periods per race
  dnf: number; // retirements per race
  positionChange: number; // mean |grid slot - finish| of classified finishers
  meanFinish: number[]; // per car, retirements included
  finishes: Uint8Array; // each race's finishing positions, one row of cars per race
}

/** One simulated race lap by lap; cars in the settings' order. */
export interface RaceTrace {
  positions: number[][]; // per car: grid slot, then its place after each lap it completed
  times: number[][]; // per car: seconds at the start, then at the end of each lap it completed
  start: string[]; // compound at the start
  stops: { lap: number; compound: string }[][];
  safetyCar: number[]; // laps under a safety car
  rainFrom: number | null;
  finish: number[];
}

function hash32(x: number): number {
  let h = x >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

interface Rng {
  u: () => number; // uniform on [0, 1)
  n: () => number; // standard normal
}

/** mulberry32, one stream per simulated race; normals by Box-Muller, two from each pair of uniforms. */
function stream(seed: number, race: number): Rng {
  let a = hash32(seed ^ Math.imul(race + 1, 0x9e3779b1));
  let spare = NaN;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const n = () => {
    if (!Number.isNaN(spare)) {
      const s = spare;
      spare = NaN;
      return s;
    }
    const r = Math.sqrt(-2 * Math.log(Math.max(u(), 1e-12)));
    const theta = 2 * Math.PI * u();
    spare = r * Math.sin(theta);
    return r * Math.cos(theta);
  };
  return { u, n };
}

function compoundValues(values: Record<string, number>): number[] {
  const known = COMPOUNDS.map((c) => values[c]).filter((v): v is number => Number.isFinite(v));
  const fallback = known.length ? known.reduce((a, b) => a + b, 0) / known.length : 0;
  return [
    ...COMPOUNDS.map((c) => {
      const v = values[c];
      return v !== undefined && Number.isFinite(v) ? v : fallback;
    }),
    0, // intermediates: rain only, their pace is set apart
  ];
}

function compoundIndex(c: string): number {
  const i = (COMPOUNDS as readonly string[]).indexOf(c);
  return i < 0 ? 1 : i;
}

function median(values: number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

function shifted(stints: Stint[], by: number): Stint[] {
  return stints.map(([lap, c], k) => (k === 0 ? [0, c] : [lap + by, c]));
}

/** The stop laps in the middle of these plans, which share a tyre order, weighted by how often each was used. */
function middleStops(plans: SimSettings["plans"]): Stint[] {
  const half = plans.reduce((s, p) => s + p.count, 0) / 2;
  return plans[0]!.stints.map(([, compound], k) => {
    const byLap = plans
      .map((p) => ({ lap: p.stints[k]![0], count: p.count }))
      .sort((x, y) => x.lap - y.lap);
    let seen = 0;
    const middle = byLap.find((p) => (seen += p.count) >= half)!;
    return [middle.lap, compound];
  });
}

/** The one-stop or two-stop preset: the pool's most common tyre order with this many stops and at least two
 * compounds, stopping on its middle laps. A pool without one gets medium and then hard tyres in even stints. */
export function presetPlan(settings: SimSettings, stops: number): Stint[] {
  const orders = new Map<string, SimSettings["plans"]>();
  for (const plan of settings.plans) {
    const compounds = plan.stints.map(([, compound]) => compound);
    if (compounds.length !== stops + 1 || new Set(compounds).size < 2) continue;
    const key = compounds.join();
    orders.set(key, [...(orders.get(key) ?? []), plan]);
  }
  const uses = (plans: SimSettings["plans"]) => plans.reduce((s, p) => s + p.count, 0);
  const [common] = [...orders.values()].sort((x, y) => uses(y) - uses(x));
  if (common) return middleStops(common);
  return Array.from({ length: stops + 1 }, (_, k) => [
    Math.round((k * settings.laps) / (stops + 1)),
    k === 0 ? "MEDIUM" : "HARD",
  ]);
}

/** Presets that run the same plan in every race. */
function presetPlans(settings: SimSettings): Record<string, Stint[]> {
  return { one_stop: presetPlan(settings, 1), two_stop: presetPlan(settings, 2) };
}

/** A car's plan under a strategy id, given the plan drawn for it from the pool. */
function planFor(
  strategy: string | undefined,
  drawn: Stint[],
  presets: Record<string, Stint[]>,
): Stint[] {
  switch (strategy) {
    case "one_stop":
    case "two_stop":
      return presets[strategy]!;
    case "undercut":
      return shifted(drawn, -UNDERCUT_LAPS);
    case "long_first":
      return shifted(drawn, LONG_FIRST_LAPS);
    default:
      return drawn;
  }
}

/** Reorders idx, which must hold a permutation of 0..d-1, by value and then index. An insertion sort: the last
 * lap's running order, left in idx, is nearly sorted already. */
function sortedIndex(values: Float64Array, d: number, idx: Int32Array): void {
  for (let i = 1; i < d; i++) {
    const cur = idx[i]!;
    const v = values[cur]!;
    let j = i - 1;
    while (j >= 0) {
      const o = idx[j]!;
      const w = values[o]!;
      if (w > v || (w === v && o > cur)) {
        idx[j + 1] = o;
        j--;
      } else break;
    }
    idx[j + 1] = cur;
  }
}

export const identity = (d: number): Int32Array => Int32Array.from({ length: d }, (_, i) => i);

const compoundName = (c: number): string => COMPOUNDS[c] ?? "INTERMEDIATE";

/** n simulated races of one settings file. */
export function runRaces(
  settings: SimSettings,
  run: RunSettings,
  n: number,
  seed: number,
): RunStats {
  return simulate(settings, run, 0, n, seed);
}

/** Race number `race` of runRaces with the same settings and seed, lap by lap. */
export function traceRace(
  settings: SimSettings,
  run: RunSettings,
  race: number,
  seed: number,
): RaceTrace {
  const trace: RaceTrace = {
    positions: settings.drivers.map(() => []),
    times: settings.drivers.map(() => []),
    start: [],
    stops: settings.drivers.map(() => []),
    safetyCar: [],
    rainFrom: null,
    finish: [],
  };
  trace.finish = Array.from(simulate(settings, run, race, 1, seed, trace).finishes);
  return trace;
}

/** Races first to first + n - 1; a trace, if given, records them (meant for n = 1). */
function simulate(
  settings: SimSettings,
  run: RunSettings,
  first: number,
  n: number,
  seed: number,
  trace?: RaceTrace,
): RunStats {
  const p = settings.params;
  const laps = settings.laps;
  const drivers = settings.drivers;
  const d = drivers.length;
  const nTeams = Math.max(...drivers.map((x) => x.team)) + 1;
  const wear = compoundValues(p.wear);
  const offset = compoundValues(p.offset);
  const pace = drivers.map((x) => x.pace);
  const scLap = SC_LAP_FACTOR * median(pace);
  const knownGrid = drivers.every((x) => x.grid !== null);
  const intensity = run.rainIntensity ?? 1;
  const wetGain = drivers.map(
    (_, i) =>
      (intensity * ((run.wetSkill[i] ?? WET_SKILL_REF) - WET_SKILL_REF) * WET_SKILL_PCT) / 100,
  );
  const pool = settings.plans;
  const poolTotal = pool.reduce((a, b) => a + b.count, 0);
  const rainHi = Math.max(laps - 4, 3);
  const wetPct = (c: number) => intensity * (c === INTER ? WET_INTER_PCT : WET_SLICK_PCT);
  const wetHazard = 1 + (RAIN_SC_FACTOR - 1) * intensity;

  const teamDraw = new Float64Array(nTeams);
  const day = new Float64Array(d);
  const grid = new Int32Array(d);
  const gridKey = new Float64Array(d);
  const picks = new Float64Array(d);
  const jitter = new Float64Array(d * MAX_STOPS);
  const stopLap = new Int32Array(d * MAX_STOPS);
  const nextCompound = new Int32Array(d * MAX_STOPS);
  const nStops = new Int32Array(d);
  const react = new Int32Array(d);
  const total = new Float64Array(d);
  const compound = new Int32Array(d);
  const age = new Float64Array(d);
  const stops = new Int32Array(d);
  const alive = new Uint8Array(d);
  const lapsDone = new Int32Array(d);
  const speed = new Float64Array(d);
  const before = new Float64Array(d);
  const tentative = new Float64Array(d);
  const pit = new Uint8Array(d);
  const toInter = new Uint8Array(d);
  const order = identity(d);
  const lapR = new Float64Array(d);
  const spdR = new Float64Array(d);
  const outR = new Float64Array(d);
  const rankIdx = identity(d);
  const finishKey = new Float64Array(d);
  const position = new Int32Array(d);

  const wins = new Float64Array(d);
  const podiums = new Float64Array(d);
  const finishes = new Uint8Array(n * d);
  const finishSum = new Float64Array(d);
  let stopSum = 0;
  let classifiedSum = 0;
  let neutralSum = 0;
  let dnfSum = 0;
  let moveSum = 0;

  const presets = presetPlans(settings);
  for (let s = 0; s < n; s++) {
    // Per-race draws, in a fixed order.
    const rng = stream(seed, first + s);
    const rand = rng.u;
    for (let t = 0; t < nTeams; t++) teamDraw[t] = rng.n();
    for (let i = 0; i < d; i++) day[i] = pace[i]! + p.driver_sd * rng.n();
    for (let i = 0; i < d; i++) day[i]! += p.team_sd * teamDraw[drivers[i]!.team]!;
    for (let i = 0; i < d; i++) picks[i] = rand();
    for (let i = 0; i < d; i++) gridKey[i] = (drivers[i]!.score ?? 0) + GRID_SD_PCT * rng.n();
    for (let k = 0; k < d * MAX_STOPS; k++) jitter[k] = rand();
    const rains = rand() < run.rainProb;
    const drawnRain = 2 + Math.floor(rand() * (rainHi - 2));
    const rainFrom = run.rainFrom ?? drawnRain;
    for (let i = 0; i < d; i++) react[i] = Math.floor(rand() * (RAIN_REACT + 1));

    if (knownGrid) {
      for (let i = 0; i < d; i++) grid[i] = drivers[i]!.grid!;
    } else {
      sortedIndex(gridKey, d, order);
      for (let r = 0; r < d; r++) grid[order[r]!] = r + 1;
    }

    for (let i = 0; i < d; i++) {
      let u = picks[i]! * poolTotal;
      let drawn = pool[pool.length - 1]!.stints;
      for (const plan of pool) {
        if (u < plan.count) {
          drawn = plan.stints;
          break;
        }
        u -= plan.count;
      }
      const exact = run.stints?.[i];
      const plan = exact ?? planFor(run.strategies[i], drawn, presets);
      compound[i] = compoundIndex(plan[0]![1]);
      nStops[i] = Math.min(plan.length - 1, MAX_STOPS);
      for (let k = 0; k < nStops[i]!; k++) {
        const [at, c] = plan[k + 1]!;
        const j =
          p.stop_jitter && !exact
            ? -p.stop_jitter + Math.floor(jitter[i * MAX_STOPS + k]! * (2 * p.stop_jitter + 1))
            : 0;
        stopLap[i * MAX_STOPS + k] = Math.min(Math.max(at + j, 2), laps - 1);
        nextCompound[i * MAX_STOPS + k] = compoundIndex(c);
      }
      total[i] = (grid[i]! - 1) * p.start_gap;
      age[i] = 0;
      stops[i] = 0;
      alive[i] = 1;
      lapsDone[i] = 0;
    }

    if (trace) {
      trace.rainFrom = rains ? rainFrom : null;
      for (let i = 0; i < d; i++) {
        trace.start[i] = compoundName(compound[i]!);
        trace.positions[i]!.push(grid[i]!);
        trace.times[i]!.push(total[i]!);
      }
    }

    let scLeft = 0;
    let neutral = 0;
    for (let lap = 1; lap <= laps; lap++) {
      const wet = rains && lap >= rainFrom;
      const scU = rand();
      if (lap >= 2 && scLeft === 0 && scU < run.scHazard * (wet ? wetHazard : 1)) {
        scLeft = p.sc_laps;
        neutral += 1;
      }
      if (lap === run.scLap) {
        if (scLeft === 0) neutral += 1;
        scLeft = p.sc_laps;
      }
      const sc = scLeft > 0;
      for (let i = 0; i < d; i++) {
        const k = stops[i]!;
        const planned = k < nStops[i]! ? stopLap[i * MAX_STOPS + k]! : Number.MAX_SAFE_INTEGER;
        const due =
          alive[i] === 1 &&
          k < nStops[i]! &&
          (lap >= planned || (sc && !run.stints?.[i] && planned - lap <= p.sc_window));
        toInter[i] =
          alive[i] === 1 && wet && compound[i] !== INTER && lap >= rainFrom + react[i]! ? 1 : 0;
        pit[i] = lap > 1 && ((due && !wet) || toInter[i] === 1) ? 1 : 0;
        const c = compound[i]!;
        speed[i] = wet
          ? day[i]! * (1 + wetPct(c) / 100 - wetGain[i]!) + p.fuel * lap
          : day[i]! + p.fuel * lap + wear[c]! * age[i]! + offset[c]!;
      }
      for (let i = 0; i < d; i++) {
        const noise = rng.n();
        tentative[i] = sc ? scLap : speed[i]! + p.lap_sd * noise;
      }
      if (lap === 1) for (let i = 0; i < d; i++) tentative[i]! += p.lap1_sd * rng.n();
      const loss = sc ? p.pit_loss_sc : p.pit_loss;
      for (let i = 0; i < d; i++) {
        const u = rand();
        before[i] = alive[i] === 1 ? total[i]! : Infinity;
        if (alive[i] === 1 && u < drivers[i]!.dnf_hazard) alive[i] = 0;
        tentative[i] = alive[i] === 1 ? total[i]! + tentative[i]! + (pit[i] ? loss : 0) : Infinity;
      }
      resolve(
        before,
        tentative,
        speed,
        sc,
        lap === 1,
        d,
        p,
        rand,
        order,
        lapR,
        spdR,
        outR,
        rankIdx,
      );
      for (let r = 0; r < d; r++) total[order[r]!] = outR[r]!;
      for (let i = 0; i < d; i++) {
        if (pit[i]) {
          age[i] = 0;
          compound[i] = toInter[i] ? INTER : nextCompound[i * MAX_STOPS + stops[i]!]!;
          stops[i]! += 1;
        } else {
          age[i]! += 1;
        }
        lapsDone[i]! += alive[i]!;
        if (trace && pit[i] && alive[i]) {
          trace.stops[i]!.push({ lap, compound: compoundName(compound[i]!) });
        }
      }
      if (trace) {
        if (sc) trace.safetyCar.push(lap);
        Array.from({ length: d }, (_, i) => i)
          .filter((i) => alive[i])
          .sort((a, b) => total[a]! - total[b]! || a - b)
          .forEach((i, r) => {
            trace.positions[i]!.push(r + 1);
            trace.times[i]!.push(total[i]!);
          });
      }
      scLeft = Math.max(scLeft - 1, 0);
    }

    // Finishing order: laps completed, then total time.
    for (let i = 0; i < d; i++) finishKey[i] = Number.isFinite(total[i]!) ? total[i]! : 0;
    const byFinish = Array.from({ length: d }, (_, i) => i);
    byFinish.sort(
      (a, b) =>
        lapsDone[b]! - lapsDone[a]! ||
        (finishKey[a]! === finishKey[b]! ? a - b : finishKey[a]! < finishKey[b]! ? -1 : 1),
    );
    byFinish.forEach((i, r) => (position[i] = r + 1));
    for (let i = 0; i < d; i++) {
      const pos = position[i]!;
      finishes[s * d + i] = pos;
      finishSum[i]! += pos;
      if (pos === 1) wins[i]! += 1;
      if (pos <= 3) podiums[i]! += 1;
      if (alive[i]) {
        stopSum += stops[i]!;
        classifiedSum += 1;
        moveSum += Math.abs(grid[i]! - pos);
      } else {
        dnfSum += 1;
      }
    }
    neutralSum += neutral;
  }

  return {
    pWin: Array.from(wins, (w) => w / n),
    pPodium: Array.from(podiums, (w) => w / n),
    stops: classifiedSum ? stopSum / classifiedSum : 0,
    neutral: neutralSum / n,
    dnf: dnfSum / n,
    positionChange: classifiedSum ? moveSum / classifiedSum : 0,
    meanFinish: Array.from(finishSum, (v) => v / n),
    finishes,
  };
}

/** One lap's total times (simulator.py's _resolve): before is the running order at the lap's start (Infinity for
 * a car already out), tentative each car's own total after the lap, speed its underlying lap time. Leaves the
 * running order in `order` and the resolved totals, in that order, in `outR`. */
export function resolve(
  before: Float64Array,
  tentative: Float64Array,
  speed: Float64Array,
  sc: boolean,
  first: boolean,
  d: number,
  p: SimSettings["params"],
  rand: () => number,
  order: Int32Array,
  lapR: Float64Array,
  spdR: Float64Array,
  outR: Float64Array,
  rankIdx: Int32Array,
): void {
  sortedIndex(before, d, order);
  for (let r = 0; r < d; r++) {
    lapR[r] = tentative[order[r]!]!;
    spdR[r] = speed[order[r]!]!;
    outR[r] = lapR[r]!;
  }
  for (let i = 1; i < d; i++) {
    const u = rand();
    const cur = lapR[i]!;
    if (!Number.isFinite(cur)) continue;
    // The car to pass or queue behind: the last of the cars ahead at the lap's start still within FREE_PASS_S.
    let j = -1;
    let front = -Infinity;
    for (let k = 0; k < i; k++) {
      const v = outR[k]!;
      if (Number.isFinite(v) && v < cur + FREE_PASS_S && v > front) {
        front = v;
        j = k;
      }
    }
    if (j < 0) continue;
    const chance = first
      ? cur < front
        ? p.lap1_pass
        : 0
      : 1 - Math.exp(-Math.max(spdR[j]! - spdR[i]!, 0) / p.pass_scale);
    if (cur < front + p.min_gap && u >= chance) outR[i] = front + p.min_gap;
  }
  if (sc) {
    // Every car laps alike, so the order holds except for stops, and the field closes up.
    sortedIndex(lapR, d, rankIdx);
    let leader = Infinity;
    for (let r = 0; r < d; r++) leader = Math.min(leader, lapR[r]!);
    if (!Number.isFinite(leader)) leader = 0;
    for (let rank = 0; rank < d; rank++) {
      const r = rankIdx[rank]!;
      outR[r] = Number.isFinite(lapR[r]!) ? leader + rank * p.sc_gap : Infinity;
    }
  }
}
