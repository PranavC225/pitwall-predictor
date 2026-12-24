import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  gapLine,
  gapTicks,
  openSession,
  timeGap,
  type PackedLap,
  type PackedSession,
  type QualiIndex,
} from "@/lib/quali";
import { interpolate, raceKey } from "@/lib/replay";

// A lap of 250 m with sector ends at 50 m and 150 m, at a steady 50 m/s unless a test says otherwise.
const course = { length: 250, sectors: [50, 150] as [number, number] };
const steps = (values: number[]) => values.map((v, i) => v - (values[i - 1] ?? 0));
function lap(
  code: string,
  { speed = [180, 180, 180, 180, 180, 180], t = [0, 100, 200, 300, 400, 500], ...more } = {},
  gaps: PackedLap["gaps"] = [],
) {
  const packed = {
    code,
    name: `Driver ${code}`,
    time: 5,
    sectors: [1, 2, 2],
    d: steps([0, 50, 100, 150, 200, 250]),
    throttle: [0, 0, 0, 0, 0, 0],
    brake: [0, 0, 0, 0, 0, 0],
    ...more,
    t: steps(t),
    speed: steps(speed),
    gaps,
  } as unknown as PackedLap;
  return openSession({ ...course, laps: [packed] } as unknown as PackedSession).laps[0]!;
}
const slowStart = lap("LAT", { t: [0, 150, 250, 350, 450, 550], ...{ time: 5.5 } });
slowStart.sectors = [1.5, 2, 2];

describe("the time gap along the lap", () => {
  it("is the second driver's time minus the first one's at the same place", () => {
    const { at } = gapLine({ a: lap("FST"), b: slowStart }, course);
    expect([0, 25, 50, 200, 250].map((m) => +at(m)!.toFixed(3))).toEqual([0, 0.25, 0.5, 0.5, 0.5]);
    const swapped = gapLine({ a: slowStart, b: lap("FST") }, course);
    expect(swapped.at(25)).toBeCloseTo(-0.25);
  });

  describe("on a lap with a slow corner", () => {
    // 60 m/s with a dip to 15 m/s around 8 s, four samples a second, 16 s.
    const SAMPLES = Array.from({ length: 65 }, (_, i) => i / 4);
    const speedAt = (s: number) => 60 - 45 * Math.exp(-(((s - 8) / 1.5) ** 2));
    const placeAt = (s: number) => {
      let sum = 0;
      for (let x = 0; x < s - 1e-9; x += 0.01) sum += speedAt(x + 0.005) * 0.01;
      return sum;
    };
    const track = {
      length: placeAt(16),
      sectors: [placeAt(5), placeAt(11)] as [number, number],
    };
    const corner = placeAt(8);
    const drive = (code: string, { late = 0, shaken = 0 } = {}) => {
      const seen = SAMPLES.map((s) => Math.max(0, s - late));
      return {
        ...lap(code),
        time: 16,
        sectors: [5, 6, 5] as [number, number, number],
        t: SAMPLES,
        d: seen.map((s, i) => placeAt(s) + (i % 2 ? shaken : -shaken)),
        speed: seen.map((s) => speedAt(s) * 3.6),
        measured: SAMPLES.map(() => true),
      };
    };
    const inCorner = (b: ReturnType<typeof drive>) => gapLine({ a: drive("FST"), b }, track);

    it("follows the speeds, not the positions", () => {
      const { at } = inCorner(drive("SHK", { shaken: 8 }));
      for (const metres of [corner - 40, corner, corner + 40])
        expect(Math.abs(at(metres)!)).toBeLessThan(0.05);
    });

    it("finds out that the car data of a lap runs late", () => {
      const { at } = inCorner(drive("LAT", { late: 0.3 }));
      for (const metres of [corner - 40, corner, corner + 40])
        expect(Math.abs(at(metres)!)).toBeLessThan(0.1);
    });
  });

  it("is missing in a sector where one of the laps has no car data, and says whose", () => {
    const b = lap("GAP", {}, [[2, 2]]);
    const { at, parts, notes } = gapLine({ a: lap("FST"), b }, course);
    expect(at(100)).toBeNull();
    expect([at(50), at(150), at(200)].every((v) => v !== null)).toBe(true);
    expect(parts.map((part) => [part[0]![0], part.at(-1)![0]])).toEqual([
      [0, 50],
      [150, 250],
    ]);
    expect(notes).toEqual(["No time gap in sector 2: some car data of Driver GAP is missing."]);
  });

  it("counts a hole that touches a sector's end in both sectors, and names both drivers", () => {
    const { parts, notes } = gapLine(
      { a: lap("ONE", {}, [[3, 3]]), b: lap("TWO", {}, [[4, 4]]) },
      course,
    );
    expect(parts).toHaveLength(1);
    expect(notes).toEqual([
      "No time gap in sector 2: some car data of Driver ONE is missing.",
      "No time gap in sector 3: some car data of Driver ONE and Driver TWO is missing.",
    ]);
  });

  it("has round ticks around zero that never zoom in on differences below the accuracy", () => {
    const ticks = (...values: number[]) => gapTicks(values).map((v) => +v.toFixed(3));
    expect(ticks(0, 0.03)).toEqual([0, 0.1]);
    expect(ticks(0)).toEqual([0, 0.1]);
    expect(ticks(-0.05, 0.27)).toEqual([-0.1, 0, 0.1, 0.2, 0.3]);
    expect(ticks(-1.2, 0)).toEqual([-1.5, -1, -0.5, 0]);
    expect(ticks(0, 33)).toEqual([0, 10, 20, 30, 40]);
  });

  it("is written to the hundredth", () => {
    expect(timeGap(0.154, 2)).toBe("+0.15");
    expect(timeGap(-0.004, 2)).toBe("0.00");
    expect(timeGap(-0.02)).toBe("−0.020");
  });
});

describe("the time gap in the exported sessions", () => {
  const read = <T>(file: string) =>
    JSON.parse(readFileSync(`public/data/quali/${file}`, "utf8")) as T;
  const sessions = read<QualiIndex>("index.json").races.map((r) =>
    openSession(read<PackedSession>(`${raceKey(r)}.json`)),
  );

  // Every pair of all sessions takes a few seconds.
  it(
    "is the official one at the sector ends, and close to the car positions between them",
    { timeout: 30000 },
    () => {
      const off: number[] = [];
      let drawn = 0;
      for (const s of sessions) {
        const [a, ...rest] = s.laps;
        for (const b of rest) {
          const { at, parts } = gapLine({ a: a!, b }, s);
          const [one, two] = [b.sectors[0] - a!.sectors[0], b.sectors[1] - a!.sectors[1]];
          const official = [0, one, one + two, b.time - a!.time];
          [0, ...s.sectors, s.length].forEach((end, i) => {
            const gap = at(end);
            if (gap !== null) expect(Math.abs(gap - official[i]!)).toBeLessThan(0.001);
          });
          drawn += parts.length;
          for (const [metres, gap] of parts.flat())
            off.push(
              Math.abs(gap - (interpolate(b.d, b.t, metres) - interpolate(a!.d, a!.t, metres))),
            );
        }
      }
      expect(drawn).toBeGreaterThan(4000);
      off.sort((x, y) => x - y);
      expect(off[Math.floor(off.length * 0.5)]).toBeLessThan(0.08);
      expect(off[Math.floor(off.length * 0.95)]).toBeLessThan(0.25);
    },
  );
});
