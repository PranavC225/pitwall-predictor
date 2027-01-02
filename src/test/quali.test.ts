import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  brakingZones,
  choosePair,
  distanceAt,
  lapNote,
  lapTime,
  lineColors,
  toldApart,
  openSession,
  leftOutLaps,
  raceProblem,
  stretches,
  timeGap,
  valuesAt,
  type PackedLap,
  type PackedSession,
  type QualiIndex,
} from "@/lib/quali";
import { raceKey } from "@/lib/replay";

const packedLap = (code: string, more: Partial<PackedLap> = {}): PackedLap => ({
  code,
  name: `Driver ${code}`,
  team: "Team",
  color: "#FF8000",
  number: 1,
  position: 1,
  part: "Q3",
  official: null,
  time: 5,
  sectors: [1, 2, 2],
  compound: "SOFT",
  deleted: false,
  gaps: [],
  t: [0, 100, 100, 100, 100, 100],
  d: [0, 50, 50, 50, 50, 50],
  speed: [200, 20, 10, 10, -90, 0],
  throttle: [100, 0, 0, 0, -100, 40],
  brake: [0, 0, 0, 0, 100, -100],
  ...more,
});
const session = (laps: PackedLap[]) =>
  openSession({
    season: 2024,
    round: 8,
    name: "Monaco Grand Prix",
    circuit: "monaco",
    date: "2024-05-26",
    source: "OpenF1",
    licence: "CC BY-NC-SA 4.0",
    length: 250,
    track: { start: 0, direction: 1 },
    sectors: [50, 150],
    laps,
    left_out: [{ code: "SAR", name: "Logan Sargeant", reason: "position" }],
  } satisfies PackedSession);
const lap = (more: Partial<PackedLap> = {}) => session([packedLap("LEC", more)]).laps[0]!;

describe("a packed lap", () => {
  it("opens to its samples, with the time in seconds", () => {
    const open = lap();
    expect(open.t).toEqual([0, 1, 2, 3, 4, 5]);
    expect(open.d).toEqual([0, 50, 100, 150, 200, 250]);
    expect(open.speed).toEqual([200, 220, 230, 240, 150, 150]);
    expect(open.brake).toEqual([0, 0, 0, 0, 100, 0]);
  });
  it("places the car on its own lap time and leaves it at the line", () => {
    expect(distanceAt(lap(), 0)).toBe(0);
    expect(distanceAt(lap(), 2.5)).toBe(125);
    expect(distanceAt(lap(), 9)).toBe(250);
  });
});

describe("values at a distance", () => {
  it("lie on the line between the samples", () => {
    expect(valuesAt(lap(), 25)).toEqual({ speed: 210, throttle: 100, braking: false });
    expect(valuesAt(lap(), 0)?.speed).toBe(200);
    expect(valuesAt(lap(), 250)).toEqual({ speed: 150, throttle: 40, braking: false });
  });
  it("take the brake from the nearest sample: it is on or off", () => {
    expect(valuesAt(lap(), 170)?.braking).toBe(false);
    expect(valuesAt(lap(), 180)?.braking).toBe(true);
    expect(valuesAt(lap(), 220)?.braking).toBe(true);
    expect(valuesAt(lap(), 230)?.braking).toBe(false);
  });
  it("give the braking zones, cut off where the car data is", () => {
    expect(brakingZones(lap())).toEqual([[175, 225]]);
    const twice = { brake: [100, 0, -100, 100, 0, 0] };
    expect(brakingZones(lap(twice))).toEqual([
      [0, 75],
      [125, 250],
    ]);
    expect(brakingZones(lap({ ...twice, gaps: [[4, 4]] }))).toEqual([
      [0, 75],
      [125, 150],
      [250, 250],
    ]);
    expect(brakingZones(lap({ brake: [0, 0, 0, 0, 0, 0] }))).toEqual([]);
  });
  it("are missing where the car data stands still, up to the samples either side", () => {
    const stale = lap({ gaps: [[2, 3]] });
    expect(valuesAt(stale, 50)?.speed).toBe(220);
    expect(valuesAt(stale, 51)).toBeNull();
    expect(valuesAt(stale, 100)).toBeNull();
    expect(valuesAt(stale, 199)).toBeNull();
    expect(valuesAt(stale, 200)?.speed).toBe(150);
    expect(stretches(stale)).toEqual([
      [0, 1],
      [4, 5],
    ]);
    // The position feed is another one: the car still moves.
    expect(distanceAt(stale, 2.5)).toBe(125);
  });
  it("are missing at the ends of a lap that starts or ends without data", () => {
    const stale = lap({
      gaps: [
        [0, 0],
        [5, 5],
      ],
    });
    expect(valuesAt(stale, 0)).toBeNull();
    expect(valuesAt(stale, 250)).toBeNull();
    expect(stretches(stale)).toEqual([[1, 4]]);
  });
});

describe("the two drivers", () => {
  const three = session([packedLap("LEC"), packedLap("PIA"), packedLap("SAI")]);
  const codes = (a?: string, b?: string) => {
    const pair = choosePair(three, a, b);
    return typeof pair === "string" ? pair : [pair.a.code, pair.b.code];
  };
  it("are the first two unless the address names them", () => {
    expect(codes()).toEqual(["LEC", "PIA"]);
    expect(codes("SAI", "LEC")).toEqual(["SAI", "LEC"]);
    expect(codes("PIA")).toEqual(["PIA", "LEC"]);
    expect(codes(undefined, "LEC")).toEqual(["PIA", "LEC"]);
  });
  it("are never replaced without a word", () => {
    expect(codes("XXX")).toBe("XXX has no lap in this session.");
    expect(codes("LEC", "SAR")).toBe(
      "The lap of Logan Sargeant is left out: the position data stands still or jumps.",
    );
    expect(codes("LEC", "LEC")).toBe("Pick two different drivers.");
    expect(choosePair(session([packedLap("LEC")]), undefined, undefined)).toMatch(/fewer than two/);
  });
});

describe("a race's address", () => {
  const index: QualiIndex = {
    source: "",
    licence: "",
    races: [{ season: 2024, round: 8, name: "Monaco", circuit: "monaco", date: "2024-05-26" }],
    left_out: [{ season: 2025, round: 17, name: "Azerbaijan Grand Prix", reason: "telemetry" }],
  };
  it("says why a race cannot be shown", () => {
    expect(raceProblem(index, "2024-08")).toBeNull();
    expect(raceProblem(index, "2025-17")).toBe(
      "The 2025 Azerbaijan Grand Prix is left out: there is no qualifying telemetry for it.",
    );
    expect(raceProblem(index, "2019-01")).toMatch(/no qualifying session/);
  });
});

describe("times and notes", () => {
  it("names each reason once, with the drivers it leaves out", () => {
    const out = (code: string, name: string, reason: "samples" | "sectors") => ({
      code,
      name,
      reason,
    });
    expect(
      leftOutLaps({
        left_out: [
          out("RUS", "George Russell", "samples"),
          out("PER", "Sergio Perez", "sectors"),
          out("SAI", "Carlos Sainz", "samples"),
        ],
      }),
    ).toEqual([
      "George Russell, Carlos Sainz: too many telemetry samples are missing.",
      "Sergio Perez: the position data does not match the sector times.",
    ]);
  });

  it("writes lap times and differences to the thousandth", () => {
    expect(lapTime(70.27)).toBe("1:10.270");
    expect(lapTime(59.9996)).toBe("1:00.000");
    expect(lapTime(18.4)).toBe("18.400");
    expect(timeGap(0.154)).toBe("+0.154");
    expect(timeGap(-0.02)).toBe("−0.020");
    expect(timeGap(-0.0001)).toBe("0.000");
  });
  it("marks a lap that is not the official time, with the official one", () => {
    expect(lapNote(lap())).toBeNull();
    expect(lapNote(lap({ part: null, official: 70.5, deleted: true }))).toBe(
      "This lap time was deleted. Official best: 1:10.500.",
    );
    expect(lapNote(lap({ part: null, official: 70.5 }))).toBe(
      "This lap is not in the official results. Official best: 1:10.500.",
    );
    expect(lapNote(lap({ part: null, deleted: true }))).toMatch(/deleted\. No official time/);
    expect(lapNote(lap({ part: null }))).toMatch(/No official time in the data/);
  });
});

describe("line colours", () => {
  const pair = (one: string, other: string) => ({
    a: lap({ color: one }),
    b: lap({ color: other }),
  });
  it("are the team colours where they differ", () => {
    expect(lineColors(pair("#FF8000", "#27F4D2"))).toEqual(["#FF8000", "#27F4D2"]);
  });
  it("make the second line grey for teammates and similar teams", () => {
    expect(lineColors(pair("#FF8000", "#FF8000"))[1]).toBe("#e6e8eb");
    expect(lineColors(pair("#E80020", "#F50537"))[1]).toBe("#e6e8eb");
    // A light grey team against white would be as hard to tell apart.
    expect(lineColors(pair("#B6BABD", "#B6BABD"))[1]).toBe("#7f858d");
  });
  it("make the second line grey for colours that look alike without red or green cones", () => {
    expect(lineColors(pair("#F47600", "#01C00E"))[1]).toBe("#e6e8eb");
    expect(lineColors(pair("#27F4D2", "#27F4D2"))[1]).toBe("#7f858d");
  });
});

describe("the exported sessions", () => {
  const dir = "public/data/quali";
  const read = <T>(file: string) => JSON.parse(readFileSync(`${dir}/${file}`, "utf8")) as T;
  const index = read<QualiIndex>("index.json");
  const packed = index.races.map((r) => read<PackedSession>(`${raceKey(r)}.json`));
  const sessions = packed.map(openSession);

  it("are the ones in the index, each with its source and licence", () => {
    const files = readdirSync(dir).filter((f) => f !== "index.json");
    expect(files.sort()).toEqual(index.races.map((r) => `${raceKey(r)}.json`).sort());
    for (const s of [index, ...packed]) {
      expect(s.source).toMatch(/openf1\.org/);
      expect(s.licence).toBe("CC BY-NC-SA 4.0");
    }
  });
  it("run from the line to the line in the lap's own time", () => {
    for (const s of sessions)
      for (const l of s.laps) {
        const where = `${raceKey(s)} ${l.code}`;
        expect([l.d[0], l.d.at(-1)], where).toEqual([0, s.length]);
        expect(l.t[0], where).toBe(0);
        expect(Math.abs(l.t.at(-1)! - l.time), where).toBeLessThan(0.02);
        expect(
          l.d.every((d, i) => i === 0 || d >= l.d[i - 1]!),
          where,
        ).toBe(true);
        // The sample next to the line can fall in the same hundredth.
        expect(
          l.t.every((t, i) => i === 0 || t >= l.t[i - 1]!),
          where,
        ).toBe(true);
        expect(
          new Set([l.t, l.d, l.speed, l.throttle, l.brake, l.measured].map((x) => x.length)).size,
        ).toBe(1);
        expect(Math.abs(l.sectors[0] + l.sectors[1] + l.sectors[2] - l.time), where).toBeLessThan(
          0.005,
        );
      }
  });
  // A later season's session comes in by itself: new team colours must not keep the whole site from being built.
  it("always give two lines that can be told apart, 2023 to 2026", () => {
    const pairs = new Map(
      sessions
        .filter((s) => s.season <= 2026)
        .flatMap(({ laps }) =>
          laps.flatMap((a) =>
            laps.filter((b) => b !== a).map((b) => [`${a.color}${b.color}`, { a, b }]),
          ),
        ),
    );
    for (const [key, pair] of pairs) {
      const [one, other] = lineColors(pair);
      expect(toldApart(one, other), key).toBe(true);
    }
  });
});
