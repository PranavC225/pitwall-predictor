import { countUpTo, interpolate, raceKey, type ReplayTrack } from "@/lib/replay";

// Qualifying laps as `python -m pitwall_model quali-export` (actors/f1-model) writes them to public/data/quali/.

/** One driver's fastest timed lap. The five series are packed: the first value, then each step from the last one. */
export interface PackedLap {
  code: string;
  name: string;
  team: string;
  color: string;
  number: number;
  position: number | null; // in the official classification
  part: "Q1" | "Q2" | "Q3" | null; // where this lap is the driver's official time; null where it is not
  official: number | null; // the driver's best official time, where this lap is not one
  time: number;
  sectors: [number, number, number];
  compound: string | null;
  deleted: boolean;
  gaps: [number, number][]; // first and last sample of each stretch without new car data
  t: number[]; // 1/100 s
  d: number[]; // m from the line
  speed: number[]; // km/h
  throttle: number[]; // %
  brake: number[]; // %, 0 or 100 in nearly every sample
}
interface LeftOut<Reason extends string> {
  name: string;
  reason: Reason;
}
export interface PackedSession {
  season: number;
  round: number;
  name: string;
  circuit: string;
  date: string;
  source: string;
  licence: string;
  length: number; // m, the lap on the outline
  track: Pick<ReplayTrack, "start" | "direction">;
  sectors: [number, number]; // m from the line to the end of sectors 1 and 2
  laps: PackedLap[];
  left_out: (LeftOut<"samples" | "position" | "length" | "sectors" | "none"> & { code: string })[];
}
export interface QualiIndex {
  source: string;
  licence: string;
  races: { season: number; round: number; name: string; circuit: string; date: string }[];
  left_out: (LeftOut<"telemetry" | "track"> & { season: number; round: number })[];
}

export type QualiLap = Omit<PackedLap, "gaps"> & { measured: boolean[] }; // t in seconds
export type QualiSession = Omit<PackedSession, "laps"> & { laps: QualiLap[] };
export interface TraceValues {
  speed: number;
  throttle: number;
  braking: boolean;
}

function unpack(steps: number[]): number[] {
  let sum = 0;
  return steps.map((step) => (sum += step));
}

function openLap({ gaps, ...lap }: PackedLap): QualiLap {
  return {
    ...lap,
    t: unpack(lap.t).map((t) => t / 100),
    d: unpack(lap.d),
    speed: unpack(lap.speed),
    throttle: unpack(lap.throttle),
    brake: unpack(lap.brake),
    measured: lap.t.map((_, i) => !gaps.some(([from, to]) => i >= from && i <= to)),
  };
}
export const openSession = (packed: PackedSession): QualiSession => ({
  ...packed,
  laps: packed.laps.map(openLap),
});

/** Metres from the line `seconds` into the lap; the ends of the lap outside it. */
export const distanceAt = (lap: QualiLap, seconds: number) => interpolate(lap.t, lap.d, seconds);

/** The car data at a distance, or null where there is none. The brake is on or off: the nearest sample's state. */
export function valuesAt(lap: QualiLap, metres: number): TraceValues | null {
  const after = Math.min(Math.max(countUpTo(lap.d, metres), 1), lap.d.length - 1);
  const before = after - 1;
  const share = (metres - lap.d[before]!) / (lap.d[after]! - lap.d[before]!);
  const needed = share <= 0 ? [before] : share >= 1 ? [after] : [before, after];
  if (!needed.every((i) => lap.measured[i])) return null;
  return {
    speed: interpolate(lap.d, lap.speed, metres),
    throttle: interpolate(lap.d, lap.throttle, metres),
    braking: lap.brake[share < 0.5 ? before : after]! > 0,
  };
}

/** The samples of each unbroken stretch of car data, as [first, last]. */
export function stretches({ measured }: QualiLap): [number, number][] {
  const out: [number, number][] = [];
  measured.forEach((ok, i) => {
    if (ok && measured[i - 1]) out.at(-1)![1] = i;
    else if (ok) out.push([i, i]);
  });
  return out;
}

const NAMED_HOLE = 200; // m; a shorter one is easy to see in the chart

/** Where the lap has no car data for a long way, as [from, to] in metres. */
export function missingStretches(lap: QualiLap): [number, number][] {
  const end = lap.d.at(-1)!;
  const known = stretches(lap).map(([first, last]) => [lap.d[first]!, lap.d[last]!] as const);
  const starts = [0, ...known.map(([, to]) => to)];
  const ends = [...known.map(([from]) => from), end];
  return starts
    .map((from, i): [number, number] => [from, ends[i]!])
    .filter(([from, to]) => to - from >= NAMED_HOLE);
}

/** Where the driver brakes, as [from, to] in metres, with the same nearest-sample rule as valuesAt. */
export function brakingZones(lap: QualiLap): [number, number][] {
  const { d, brake } = lap;
  const between = (i: number) => (d[i]! + d[i + 1]!) / 2;
  const out: [number, number][] = [];
  for (const [first, last] of stretches(lap)) {
    for (let i = first; i <= last; i++) {
      if (!brake[i]) continue;
      const from = i === first ? d[i]! : between(i - 1);
      while (i < last && brake[i + 1]) i++;
      out.push([from, i === last ? d[i]! : between(i)]);
    }
  }
  return out;
}

export interface Pair {
  a: QualiLap;
  b: QualiLap;
}

/** The time of B minus the time of A at the same places: above zero, B is behind. */
export interface GapLine {
  at: (metres: number) => number | null; // null in a sector without a line
  parts: [metres: number, seconds: number][][]; // one line for each sector that has one
  notes: string[]; // why a sector has none
}
const GAP_STEP = 10; // m between two points of the line
// Seconds by which the speeds of a lap can run late (or early) against its timing, nearest zero first.
const DELAYS = [0, 1, 2, 3, 4, 5, 6, 7, 8].flatMap((i) => (i ? [i / 20, -i / 20] : [0]));

/** When a lap was where, by its speeds: the distance they add up to, fitted to the official times at the sector ends. */
function lapClock(lap: QualiLap, ends: number[]) {
  const { t, d, speed, measured, sectors, time } = lap;
  const passed = [0, sectors[0], sectors[0] + sectors[1], time];
  const hasHole = [0, 1, 2].map((sector) =>
    t.some(
      (now, i) =>
        i > 0 &&
        !(measured[i] && measured[i - 1]) &&
        now > passed[sector]! &&
        t[i - 1]! < passed[sector + 1]!,
    ),
  );
  const withDelay = (delay: number) => {
    const speeds = t.map((now) => interpolate(t, speed, now + delay));
    let sum = 0;
    const travelled = t.map((now, i) =>
      i === 0 ? 0 : (sum += ((speeds[i]! + speeds[i - 1]!) / 7.2) * (now - t[i - 1]!)),
    );
    const fitted = passed.map((end) => interpolate(t, travelled, end));
    let off = 0;
    t.forEach((read, i) => {
      const now = Math.max(read - delay, 0);
      const sector = now <= passed[1]! ? 0 : now <= passed[2]! ? 1 : 2;
      if (hasHole[sector]) return;
      const [from, to] = [fitted[sector]!, fitted[sector + 1]!];
      const share = to > from ? (interpolate(t, travelled, now) - from) / (to - from) : 0;
      const place = ends[sector]! + share * (ends[sector + 1]! - ends[sector]!);
      off += (place - d[i]!) ** 2;
    });
    return { travelled, fitted, off };
  };
  const { travelled, fitted } = DELAYS.map(withDelay).reduce((best, next) =>
    next.off < best.off ? next : best,
  );
  return {
    hasHole,
    timeAt: (sector: number, metres: number) => {
      const share = (metres - ends[sector]!) / (ends[sector + 1]! - ends[sector]!);
      if (share <= 0) return passed[sector]!;
      if (share >= 1) return passed[sector + 1]!;
      const [from, to] = [fitted[sector]!, fitted[sector + 1]!];
      return interpolate(travelled, t, from + share * (to - from));
    },
  };
}

/**
 * The gap comes from the cars' speeds, not their positions: that is about twice as exact at the
 * sector ends. One missing sample spoils it, so a sector with a hole in either lap has no line
 * (measured in docs/work/PRA-55-replays-gap-lab-news.md).
 */
export function gapLine(
  { a, b }: Pair,
  { length, sectors }: Pick<QualiSession, "length" | "sectors">,
): GapLine {
  const ends = [0, ...sectors, length];
  const clocks = [lapClock(a, ends), lapClock(b, ends)];
  const gap = (sector: number, metres: number) =>
    clocks[1]!.timeAt(sector, metres) - clocks[0]!.timeAt(sector, metres);
  const missing = [0, 1, 2].map((sector) => [a, b].filter((_, i) => clocks[i]!.hasHole[sector]));
  const known = [0, 1, 2].filter((sector) => missing[sector]!.length === 0);
  return {
    at: (metres) => {
      const sector = known.find((k) => ends[k]! <= metres && metres <= ends[k + 1]!);
      return sector === undefined ? null : gap(sector, metres);
    },
    parts: known.map((sector) => {
      const [from, to] = [ends[sector]!, ends[sector + 1]!];
      const places = Array.from(
        { length: Math.ceil((to - from) / GAP_STEP) },
        (_, i) => from + i * GAP_STEP,
      );
      return [...places, to].map((metres) => [metres, gap(sector, metres)]);
    }),
    notes: missing.flatMap((laps, sector) =>
      laps.length
        ? [
            `No time gap in sector ${sector + 1}: some car data of ${laps.map((l) => l.name).join(" and ")} is missing.`,
          ]
        : [],
    ),
  };
}

/** The axis of the gap: zero and at most five steps, none below 0.1 s, which is how exact the gap is. */
export function gapTicks(gaps: number[]): number[] {
  const [low, high] = [Math.min(0, ...gaps), Math.max(0, ...gaps)];
  for (const step of [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50]) {
    const first = Math.floor(low / step);
    const last = Math.max(Math.ceil(high / step), first + 1);
    if (last - first <= 5)
      return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
  }
  return [low, 0, high];
}

const LAP_REASON = {
  samples: "too many telemetry samples are missing",
  position: "the position data stands still or jumps",
  length: "the position data does not add up to one lap",
  sectors: "the position data does not match the sector times",
  none: "there is no telemetry of a timed lap",
};
const RACE_REASON = {
  telemetry: "there is no qualifying telemetry for it",
  track: "its laps cannot be placed on the track outline",
};
const lapReason = (reason: keyof typeof LAP_REASON) => LAP_REASON[reason];

/** The drivers without a lap to show, one line per reason. */
export function leftOutLaps(session: Pick<QualiSession, "left_out">): string[] {
  const names = new Map<keyof typeof LAP_REASON, string[]>();
  for (const { name, reason } of session.left_out) {
    names.set(reason, [...(names.get(reason) ?? []), name]);
  }
  return [...names].map(([reason, who]) => `${who.join(", ")}: ${lapReason(reason)}.`);
}

/** Why the race asked for cannot be shown, or null where it can. */
export function raceProblem(index: QualiIndex, key: string): string | null {
  if (index.races.some((r) => raceKey(r) === key)) return null;
  const known = index.left_out.find((r) => raceKey(r) === key);
  return known
    ? `The ${known.season} ${known.name} is left out: ${RACE_REASON[known.reason]}.`
    : "There is no qualifying session with that address.";
}

/** The two laps the address asks for, or why they cannot be shown. A driver it does not name is the first other one. */
export function choosePair(
  session: QualiSession,
  a: string | undefined,
  b: string | undefined,
): Pair | string {
  const problem = (code: string | undefined) => {
    if (code === undefined || session.laps.some((l) => l.code === code)) return null;
    const known = session.left_out.find((l) => l.code === code);
    return known
      ? `The lap of ${known.name} is left out: ${lapReason(known.reason)}.`
      : `${code} has no lap in this session.`;
  };
  const problems = [problem(a), problem(b)].filter((p) => p !== null);
  if (problems.length) return problems.join(" ");
  if (a !== undefined && a === b) return "Pick two different drivers.";
  const lapA = session.laps.find((l) => (a === undefined ? l.code !== b : l.code === a));
  const lapB = session.laps.find((l) => (b === undefined ? l !== lapA : l.code === b));
  return lapA && lapB ? { a: lapA, b: lapB } : "This session has fewer than two laps to compare.";
}

/** 70.27 -> "1:10.270". */
export function lapTime(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const rest = ((ms % 60_000) / 1000).toFixed(3);
  return ms < 60_000 ? rest : `${Math.floor(ms / 60_000)}:${rest.padStart(6, "0")}`;
}
/** A time difference with its sign: "+0.154", "−0.020", "0.000". */
export function timeGap(seconds: number, digits = 3): string {
  const rounded = +seconds.toFixed(digits);
  return `${rounded > 0 ? "+" : rounded < 0 ? "−" : ""}${Math.abs(rounded).toFixed(digits)}`;
}

/** What to say about a lap that is not the driver's official time, or null where it is. */
export function lapNote({ part, official, deleted }: QualiLap): string | null {
  if (part) return null;
  const kind = deleted ? "This lap time was deleted" : "This lap is not in the official results";
  if (official !== null) return `${kind}. Official best: ${lapTime(official)}.`;
  return deleted
    ? `${kind}. No official time.`
    : "No official time in the data to check it against.";
}

/** Why the faster of two laps can belong to the lower place, or null where the laps are from the same part. */
export function partsNote({ a, b }: Pair): string | null {
  if (!a.part || !b.part || a.part === b.part) return null;
  return `These laps are from different parts of qualifying: ${a.code} in ${a.part}, ${b.code} in ${b.part}. The last part a driver reached sets the grid, so the faster lap here can belong to the lower place.`;
}

// Lines on the dark card. B gives up its team colour when A's is too close to it.
const NEUTRAL = ["#e6e8eb", "#7f858d"];

// How linear RGB is seen in full colour, without red cones and without green cones (Machado and
// others, 2009), and the OKLab distance two thin lines need in each to be told apart.
const SIGHT = [
  { least: 0.15, red: [1, 0, 0], green: [0, 1, 0], blue: [0, 0, 1] },
  {
    least: 0.08,
    red: [0.152286, 1.052583, -0.204868],
    green: [0.114503, 0.786281, 0.099216],
    blue: [-0.003882, -0.048116, 1.051998],
  },
  {
    least: 0.08,
    red: [0.367322, 0.860646, -0.227968],
    green: [0.280085, 0.672501, 0.047413],
    blue: [-0.01182, 0.04294, 0.968881],
  },
];

function oklab(hex: string, sight: (typeof SIGHT)[number]): [number, number, number] {
  const linear = [1, 3, 5].map((i) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  const [r, g, b] = [sight.red, sight.green, sight.blue].map((row) =>
    Math.min(Math.max(row[0]! * linear[0]! + row[1]! * linear[1]! + row[2]! * linear[2]!, 0), 1),
  ) as [number, number, number];
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Whether two line colours can be told apart, with and without red or green cones. */
export function toldApart(one: string, other: string): boolean {
  return SIGHT.every((sight) => {
    const [p, q] = [oklab(one, sight), oklab(other, sight)];
    return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) >= sight.least;
  });
}

/** The colours of the two laps: A's team colour, and B's or the first grey that is far enough from A's. */
export function lineColors({ a, b }: Pair): [string, string] {
  const far = [b.color, ...NEUTRAL].find((color) => toldApart(a.color, color));
  return [a.color, far ?? NEUTRAL[0]!];
}
