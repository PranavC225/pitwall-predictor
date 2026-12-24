import type { SimSettings } from "./sim-engine";

/** How a circuit's outline is driven, fitted to a qualifying lap (actors/f1-model, replay_export.py). */
export interface ReplayTrack {
  start: number; // the start line, as a fraction of the outline's length
  direction: 1 | -1; // with or against the order of its points
  profile: number[]; // the share of a lap's distance covered at even moments of its time, from 0 to 1
  lap_from: number; // the season of that lap: the race's own, or the nearest one with telemetry
}
export interface ReplayCar {
  code: string;
  name: string;
  team: string;
  color: string;
  grid: number;
  finish: number;
  status: string;
  times: number[]; // seconds from the start to the end of each completed lap
  start: string; // the compound it started on
  stops: { lap: number; compound: string }[]; // fitted after that lap
  pits: [number, number][]; // seconds from the start: into and out of the pit lane
}
export interface ReplayEvent {
  type: "sc" | "vsc" | "red";
  from: number;
  to: number;
  stopped?: number; // seconds the race stood still, cut from the clock
}
export interface ReplayRace {
  season: number;
  round: number;
  name: string;
  date: string;
  circuit: string;
  laps: number;
  source: string;
  licence: string;
  track: ReplayTrack;
  cars: ReplayCar[];
  events: ReplayEvent[];
  sim?: Pick<SimSettings, "laps" | "params" | "drivers" | "plans">;
}
/** What the view plays: a past race, or a simulated one in its shape. */
export type ReplayRun = Pick<ReplayRace, "laps" | "track" | "cars" | "events">;
export interface ReplayEntry {
  season: number;
  round: number;
  name: string;
  circuit: string;
  date: string;
  laps: number;
  sim: boolean;
}
export interface ReplayIndex {
  source: string;
  licence: string;
  races: ReplayEntry[];
  left_out: { season: number; round: number; name: string; reason: string }[];
}
/** One simulated race from a past race's settings. */
export interface SimulatedRace {
  laps: number;
  pitLoss: number;
  pitLossSafetyCar: number;
  safetyCar: number[]; // laps under a safety car
  drivers: {
    code: string;
    grid: number;
    times: number[];
    start: string;
    stops: { lap: number; compound: string }[];
    finish: number;
    meanFinish: number; // over every simulated race
  }[];
}

export type CarState = "running" | "pit" | "finished" | "out";
export interface FrameCar {
  car: ReplayCar;
  progress: number; // laps from the start line; below 0 on the grid
  state: CarState;
  gap: number | null; // seconds behind the leader at the same place; null on the grid and once out
  lapsDown: number; // whole laps behind the leader
  tyre: string;
}
export interface Frame {
  lap: number;
  order: FrameCar[];
  events: ReplayEvent[];
}
export interface ReplayStop {
  code: string;
  color: string;
  lap: number;
  compound: string;
  at: number;
}
export interface Replay {
  duration: number;
  stops: ReplayStop[];
  at: (t: number) => Frame;
}

/** A red flag stays named this long on the race clock: the stoppage itself is cut from it. */
export const RED_SECONDS = 20;
const GRID_SLOT_M = 8;
// The pit lane is drawn along the track: how far from the line a car in it can be, and its speed (m/s).
const LANE_M = 300;
const LANE_SPEED = 25;
// Where only the stop lap is known: seconds in the lane before the end of that lap, and after it.
const LANE_IN = 2;
const LANE_OUT = 21;
// No F1 lap averages more (m/s). Time in the pit lane that leaves the rest of the lap less than this allows was spent
// standing there under a red flag.
const FASTEST = 75;

/** The file name and `?race=` value of a race: "2024-05". */
export const raceKey = (r: { season: number; round: number }) =>
  `${r.season}-${String(r.round).padStart(2, "0")}`;

/** The key of a race as an address may write it: "2025-8" is "2025-08". */
export const cleanRaceKey = (key: string) => key.replace(/^(\d{4})-(\d)$/, "$1-0$2");

/** When a period stops being shown. */
export const shownTo = (e: ReplayEvent) =>
  e.type === "red" ? Math.max(e.to, e.from + RED_SECONDS) : e.to;

/** Puts marks in rows: each goes in the first row where it starts more than `gap` after the one before. */
export function placeInRows<T extends { at: number }>(
  marks: T[],
  gap: number,
  maxRows = Infinity,
): { rows: number; placed: (T & { row: number })[] } {
  const last: number[] = [];
  const placed = [...marks]
    .sort((a, b) => a.at - b.at)
    .map((mark) => {
      let row = last.findIndex((at) => mark.at - at > gap);
      if (row < 0) row = Math.min(last.length, maxRows - 1);
      last[row] = mark.at;
      return { ...mark, row };
    });
  return { rows: last.length, placed };
}

/** How many of the ascending values are at or below x. */
export function countUpTo(values: number[], x: number): number {
  let [lo, hi] = [0, values.length];
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid]! <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** y at x on the straight lines through the points (xs, ys), xs ascending; the end values outside them. */
export function interpolate(xs: number[], ys: number[], x: number): number {
  const i = countUpTo(xs, x);
  if (i === 0) return ys[0]!;
  if (i === xs.length) return ys[i - 1]!;
  const [x0, x1] = [xs[i - 1]!, xs[i]!];
  return ys[i - 1]! + ((ys[i]! - ys[i - 1]!) * (x - x0)) / (x1 - x0);
}

/** The pit lane visit of a stop after this lap: the one between the ends of the laps either side of it. */
const laneOf = (car: ReplayCar, lap: number, pits: [number, number][]) =>
  pits.find(([a, b]) => a < (car.times[lap] ?? Infinity) && b > (car.times[lap - 2] ?? 0));

/** A car's visits to the pit lane: the recorded ones, and one for each stop that has none. */
function lanes(car: ReplayCar): [number, number][] {
  const missing = car.stops.flatMap(({ lap }): [number, number][] => {
    const end = car.times[lap - 1];
    return end === undefined || laneOf(car, lap, car.pits) ? [] : [[end - LANE_IN, end + LANE_OUT]];
  });
  return [...car.pits, ...missing].sort((x, y) => x[0] - y[0]);
}

/** A car's place on the grid. A start from the pit lane is listed as grid 0: behind every slot. */
export const gridSlot = (car: ReplayCar, run: ReplayRun) => car.grid || run.cars.length + 1;

/** One car's race: where it is at a time, and when it was at a place. */
function carLine(car: ReplayCar, slot: number, profile: number[], length: number) {
  const { times } = car;
  const pits = lanes(car);
  const last = times.at(-1) ?? 0;
  const grid = (-GRID_SLOT_M * slot) / length;
  const moments = profile.map((_, i) => i / (profile.length - 1));

  /** A lap as points in time and share of the lap: the circuit's profile stretched to the lap's time, with the
   * part in the pit lane at either end driven at the lane's speed. */
  function drawLap(lap: number): { t: number[]; share: number[] } {
    const [from, to] = [times[lap - 1] ?? 0, times[lap]!];
    if (lap === 0)
      return { t: moments.map((m) => m * to), share: profile.map((p) => grid + (1 - grid) * p) };
    let [out, into] = [0, 0]; // seconds in the lane from the line on, and up to the line
    for (const [a, b] of pits) {
      if (a <= from && from < b && b < to) out = b - from;
      if (from < a && a < to && to <= b) into = to - a;
    }
    const inLane = (seconds: number) => Math.min(LANE_M, LANE_SPEED * seconds) / length;
    const rest = (1 - inLane(out) - inLane(into)) * length;
    if (rest > FASTEST * (to - from - out - into)) [out, into] = [0, 0];
    const [first, end] = [inLane(out), 1 - inLane(into)];
    const [a, b] = [interpolate(profile, moments, first), interpolate(profile, moments, end)];
    const between = moments.flatMap((m, i) => (a < m && m < b ? [i] : []));
    const timeOf = (m: number) => from + out + ((m - a) / (b - a)) * (to - into - from - out);
    return {
      t: [
        ...(out > 0 ? [from] : []),
        from + out,
        ...between.map((i) => timeOf(moments[i]!)),
        to - into,
        ...(into > 0 ? [to] : []),
      ],
      share: [
        ...(out > 0 ? [0] : []),
        first,
        ...between.map((i) => profile[i]!),
        end,
        ...(into > 0 ? [1] : []),
      ],
    };
  }
  const drawn: ReturnType<typeof drawLap>[] = [];
  const lapLine = (lap: number) => (drawn[lap] ??= drawLap(lap));
  const completed = (t: number) => countUpTo(times, t);

  return {
    car,
    pits,
    last,
    completed,
    progress(t: number): number {
      const lap = completed(t);
      if (times.length === 0) return grid;
      if (lap === times.length) return lap;
      const line = lapLine(lap);
      return lap + interpolate(line.t, line.share, t);
    },
    /** When the car was at this progress; null for a place behind its grid slot. */
    timeAt(progress: number): number | null {
      if (progress < grid) return null;
      const lap = Math.max(0, Math.floor(progress));
      if (lap >= times.length) return last;
      const line = lapLine(lap);
      return interpolate(line.share, line.t, progress - lap);
    },
    inPit: (t: number) => pits.some(([a, b]) => a <= t && t < b),
  };
}

/** Where every car is at any moment of a race, in what order they run and what is going on. */
export function prepareReplay(race: ReplayRun, lengthM: number): Replay {
  const lines = race.cars.map((c) => carLine(c, gridSlot(c, race), race.track.profile, lengthM));
  // The flag falls when the first car completes the last lap; whoever crosses the line from then on has finished.
  const most = Math.max(...race.cars.map((c) => c.times.length));
  const flag = Math.min(...lines.filter((l) => l.car.times.length === most).map((l) => l.last));
  const finished = (l: (typeof lines)[number]) => l.car.times.length > 0 && l.last >= flag;

  const at = (t: number): Frame => {
    const rows = lines
      .map((line) => {
        const { car } = line;
        const done = line.completed(t);
        const state: CarState =
          done === car.times.length
            ? finished(line)
              ? "finished"
              : "out"
            : line.inPit(t)
              ? "pit"
              : "running";
        const tyre = car.stops.filter((s) => s.lap <= done).at(-1)?.compound ?? car.start;
        return { line, state, tyre, progress: line.progress(t) };
      })
      .sort(
        (a, b) =>
          Number(a.state === "out") - Number(b.state === "out") ||
          b.progress - a.progress ||
          a.line.last - b.line.last,
      );
    const leader = rows[0]!;
    return {
      lap: Math.min(race.laps, leader.line.completed(t) + 1),
      order: rows.map((row) => {
        const { line, state, tyre, progress } = row;
        const then = state === "out" ? null : leader.line.timeAt(progress);
        return {
          car: line.car,
          progress,
          state,
          gap: row === leader ? 0 : then === null ? null : Math.min(t, line.last) - then,
          lapsDown: Math.max(0, Math.floor(leader.progress - progress)),
          tyre,
        };
      }),
      events: race.events.filter((e) => e.from <= t && t < shownTo(e)),
    };
  };

  return {
    duration: Math.max(...lines.filter(finished).map((l) => l.last)),
    stops: lines.flatMap(({ car, pits }) =>
      car.stops.flatMap(({ lap, compound }) => {
        const lane = laneOf(car, lap, pits);
        return lane ? [{ code: car.code, color: car.color, lap, compound, at: lane[0] }] : [];
      }),
    ),
    at,
  };
}

export interface TrackMap {
  width: number;
  height: number;
  scale: number; // units a metre
  path: string; // the outline, as an SVG path
  place: (progress: number) => [number, number];
}

/** An outline as a drawing, north up and 1000 units on its longer side, and where on it a car's progress is. */
export function trackMap(
  points: [number, number][],
  track: Pick<ReplayTrack, "start" | "direction">,
): TrackMap {
  const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
  const [left, top] = [Math.min(...xs), Math.max(...ys)];
  const [width, height] = [Math.max(...xs) - left, top - Math.min(...ys)];
  const scale = 1000 / Math.max(width, height);
  const [px, py] = [xs.map((x) => (x - left) * scale), ys.map((y) => (top - y) * scale)];
  const along = [0];
  for (let i = 1; i < px.length; i++)
    along.push(along[i - 1]! + Math.hypot(px[i]! - px[i - 1]!, py[i]! - py[i - 1]!));
  return {
    width: width * scale,
    height: height * scale,
    scale,
    path: `M${px.map((x, i) => `${x.toFixed(1)},${py[i]!.toFixed(1)}`).join("L")}Z`,
    place: (progress) => {
      const turns = track.start + track.direction * progress;
      const s = (turns - Math.floor(turns)) * along.at(-1)!;
      return [interpolate(along, px, s), interpolate(along, py, s)];
    },
  };
}

export interface StartMark {
  x: number;
  y: number;
  angle: number; // the racing direction, in degrees
  marks: [number, number][]; // points of the line and of the arrow beside it, which nothing should cover
}

/** The start line of a map, as TrackDrawing draws it. */
export function startMark(map: TrackMap): StartMark {
  const [x, y] = map.place(0);
  const [ahead, behind] = [map.place(0.004), map.place(-0.004)];
  const turn = Math.atan2(ahead[1] - behind[1], ahead[0] - behind[0]);
  const [cos, sin] = [Math.cos(turn), Math.sin(turn)];
  const drawn: [number, number][] = [
    [0, -18],
    [0, 18],
    [4, 34],
    [13, 34],
    [22, 34],
    [31, 34],
    [40, 34],
    [30, 26],
    [30, 42],
  ];
  return {
    x,
    y,
    angle: (turn * 180) / Math.PI,
    marks: drawn.map(([dx, dy]) => [x + dx * cos - dy * sin, y + dx * sin + dy * cos]),
  };
}

/** A simulated race in the shape of the past one it is set up from, so the same view plays both. */
export function simulatedCars(race: ReplayRace, simulated: SimulatedRace): ReplayRun {
  const known = new Map(race.cars.map((c) => [c.code, c]));
  const underSafetyCar = new Set(simulated.safetyCar);
  const cars = simulated.drivers.flatMap(({ code, grid, times, start, stops, finish }) => {
    const car = known.get(code);
    if (!car) return [];
    // The simulator adds a stop's time to the stop lap itself, so it is spent before the line.
    const pits = stops.flatMap(({ lap }): [number, number][] => {
      const end = times[lap - 1];
      const loss = underSafetyCar.has(lap) ? simulated.pitLossSafetyCar : simulated.pitLoss;
      return end === undefined ? [] : [[end - loss, end]];
    });
    return [{ ...car, status: "Simulated", grid, times, start, stops, finish, pits }];
  });
  const leaderAtEndOf = (lap: number) =>
    lap === 0 ? 0 : Math.min(...cars.map((c) => c.times[lap - 1] ?? Infinity));
  const events = simulated.safetyCar
    .filter((lap) => !underSafetyCar.has(lap - 1))
    .map((first): ReplayEvent => {
      let last = first;
      while (underSafetyCar.has(last + 1)) last++;
      return { type: "sc", from: leaderAtEndOf(first - 1), to: leaderAtEndOf(last) };
    });
  return { laps: simulated.laps, track: race.track, cars, events };
}
