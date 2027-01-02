import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  RED_SECONDS,
  placeInRows,
  prepareReplay,
  raceKey,
  simulatedCars,
  trackMap,
  type ReplayCar,
  type ReplayIndex,
  type ReplayRace,
  type ReplayTrack,
  type SimulatedRace,
} from "@/lib/replay";
import { simulatePastRace } from "@/lib/simulate-core";
import { pathLength, type Track } from "@/lib/tracks";

const LENGTH = 4000;
// The first half of the lap's time covers a quarter of its distance.
const track: ReplayTrack = { start: 0, direction: 1, profile: [0, 0.25, 1], lap_from: 2024 };
const car = (code: string, grid: number, times: number[], more: Partial<ReplayCar> = {}) => ({
  code,
  name: code,
  team: code,
  color: "#000000",
  grid,
  finish: grid,
  status: "Finished",
  times,
  start: "MEDIUM",
  stops: [],
  pits: [],
  ...more,
});
const replay = (cars: ReplayCar[], events: ReplayRace["events"] = [], laps = 3) =>
  prepareReplay({ laps, track, cars, events }, LENGTH);
const of = (frame: ReturnType<ReturnType<typeof replay>["at"]>, code: string) =>
  frame.order.find((x) => x.car.code === code)!;

describe("a car's place on the lap", () => {
  const r = replay([car("AAA", 1, [100, 200, 300]), car("BBB", 2, [102, 204, 306])]);

  it("is behind the line on the grid, one slot after the other", () => {
    const { order } = r.at(0);
    expect(order.map((x) => x.car.code)).toEqual(["AAA", "BBB"]);
    expect(order[0]!.progress).toBeCloseTo(-8 / LENGTH, 10);
    expect(order[1]!.progress).toBeCloseTo(-16 / LENGTH, 10);
  });

  it("is behind the whole grid for a start from the pit lane, which has no slot", () => {
    const { order } = replay([
      car("PIT", 0, [105, 205, 305]),
      car("AAA", 1, [100, 200, 300]),
      car("BBB", 2, [102, 204, 306]),
    ]).at(0);
    expect(order.map((x) => x.car.code)).toEqual(["AAA", "BBB", "PIT"]);
    expect(order[2]!.progress).toBeCloseTo((-8 * 4) / LENGTH, 10);
  });

  it("is the line at each recorded time", () => {
    for (const [lap, t] of [100, 200, 300].entries())
      expect(of(r.at(t), "AAA").progress).toBeCloseTo(lap + 1, 10);
  });

  it("follows the circuit's profile in between", () => {
    expect(of(r.at(150), "AAA").progress).toBeCloseTo(1.25, 10);
    expect(of(r.at(125), "AAA").progress).toBeCloseTo(1.125, 10);
  });
});

describe("a pit stop", () => {
  it("over the line: slow in the lane until its exit, then the rest of the lap", () => {
    const r = replay([
      car("AAA", 1, [100, 220, 320], {
        pits: [[98, 120]],
        stops: [{ lap: 1, compound: "HARD" }],
      }),
    ]);
    expect(of(r.at(97), "AAA").state).toBe("running");
    expect(of(r.at(110), "AAA").state).toBe("pit");
    expect(of(r.at(121), "AAA").state).toBe("running");
    // 300 m of pit lane at most, from the line.
    expect(of(r.at(120), "AAA").progress).toBeCloseTo(1 + 300 / LENGTH, 10);
    expect(of(r.at(110), "AAA").progress).toBeCloseTo(1 + 150 / LENGTH, 10);
    expect(of(r.at(220), "AAA").progress).toBeCloseTo(2, 10);
    expect(of(r.at(99), "AAA").tyre).toBe("MEDIUM");
    expect(of(r.at(100), "AAA").tyre).toBe("HARD");
  });

  it("before the line, as the simulator counts it: slow up to the end of the lap", () => {
    const r = replay([car("AAA", 1, [100, 220, 320], { pits: [[200, 220]] })]);
    expect(of(r.at(200), "AAA").progress).toBeCloseTo(2 - 300 / LENGTH, 10);
    expect(of(r.at(210), "AAA").state).toBe("pit");
    expect(of(r.at(220), "AAA").progress).toBeCloseTo(2, 10);
  });

  it("without a pit lane time is placed around the end of the stop lap", () => {
    const r = replay([
      car("AAA", 1, [100, 220, 320], { stops: [{ lap: 1, compound: "HARD" }] }),
      car("BBB", 2, [101, 201, 301], { stops: [{ lap: 1, compound: "HARD" }], pits: [[99, 121]] }),
    ]);
    expect(of(r.at(90), "AAA").state).toBe("running");
    expect(of(r.at(110), "AAA").state).toBe("pit");
    expect(of(r.at(130), "AAA").state).toBe("running");
    expect(r.stops.map((s) => [s.code, s.lap, s.compound])).toEqual([
      ["AAA", 1, "HARD"],
      ["BBB", 1, "HARD"],
    ]);
  });
});

describe("the running order", () => {
  const r = replay([
    car("AAA", 1, [100, 205, 310]),
    car("BBB", 2, [102, 203, 304]),
    car("CCC", 3, [152, 308]),
    car("DDD", 4, [103], { status: "Retired" }),
    car("EEE", 5, [], { status: "Did not start" }),
  ]);

  it("is by distance, with the gap to the leader in seconds", () => {
    expect(r.at(102).order[0]!.car.code).toBe("AAA");
    expect(of(r.at(102), "BBB").gap).toBeCloseTo(2, 6);
    const later = r.at(205);
    expect(later.order[0]!.car.code).toBe("BBB");
    expect(of(later, "BBB").gap).toBe(0);
    expect(of(later, "AAA").gap).toBeCloseTo(2, 6);
  });

  it("counts whole laps behind the leader", () => {
    expect(of(r.at(250), "CCC").lapsDown).toBe(0);
    expect(of(r.at(304), "CCC").lapsDown).toBe(1);
    expect(of(r.at(310), "CCC").lapsDown).toBe(1);
  });

  it("drops a retired car after its last completed lap, and one without a lap from the start", () => {
    expect(of(r.at(50), "DDD").state).toBe("running");
    expect(of(r.at(104), "DDD").state).toBe("out");
    expect(of(r.at(0), "EEE").state).toBe("out");
    expect(
      r
        .at(150)
        .order.slice(-2)
        .map((x) => x.car.code),
    ).toEqual(["DDD", "EEE"]);
  });

  it("holds the finishers at the line once they have crossed it", () => {
    const end = r.at(r.duration);
    expect(r.duration).toBe(310);
    expect(end.order.map((x) => x.car.code)).toEqual(["BBB", "AAA", "CCC", "DDD", "EEE"]);
    expect(end.order.map((x) => x.state)).toEqual([
      "finished",
      "finished",
      "finished",
      "out",
      "out",
    ]);
    expect(of(end, "AAA").gap).toBeCloseTo(6, 6);
  });

  it("counts the leader's laps, up to the last", () => {
    expect([0, 99, 100, 203, 304, 310].map((t) => r.at(t).lap)).toEqual([1, 1, 2, 3, 3, 3]);
  });
});

describe("periods", () => {
  const r = replay(
    [car("AAA", 1, [100, 200, 300])],
    [
      { type: "sc", from: 50, to: 120 },
      { type: "red", from: 150, to: 150, stopped: 2392 },
    ],
  );

  it("are active from their start to their end", () => {
    expect(r.at(49).events).toEqual([]);
    expect(r.at(50).events.map((e) => e.type)).toEqual(["sc"]);
    expect(r.at(120).events).toEqual([]);
  });

  it("show a red flag for a while even where all of it was cut from the clock", () => {
    expect(r.at(151).events).toMatchObject([{ type: "red", stopped: 2392 }]);
    expect(r.at(150 + RED_SECONDS).events).toEqual([]);
  });
});

describe("marks on the timeline", () => {
  it("go in the first row where they do not touch the one before", () => {
    const marks = [{ at: 30 }, { at: 10 }, { at: 12 }, { at: 21 }];
    expect(placeInRows(marks, 10)).toEqual({
      rows: 2,
      placed: [
        { at: 10, row: 0 },
        { at: 12, row: 1 },
        { at: 21, row: 0 },
        { at: 30, row: 1 },
      ],
    });
  });

  it("share the last row when there are no more", () => {
    const { rows, placed } = placeInRows([{ at: 1 }, { at: 2 }, { at: 3 }], 10, 2);
    expect(rows).toBe(2);
    expect(placed.map((p) => p.row)).toEqual([0, 1, 1]);
  });

  it("need no row without marks", () => {
    expect(placeInRows([], 10)).toEqual({ rows: 0, placed: [] });
  });
});

describe("the map", () => {
  // A square of 100 m sides, drawn anticlockwise from its south-west corner.
  const square: [number, number][] = [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
    [0, 0],
  ];

  it("places a car from the start line in the racing direction, north up", () => {
    const m = trackMap(square, { ...track, start: 0.25, direction: 1 });
    const corner = (x: number, y: number) => [x * m.scale, (100 - y) * m.scale];
    const near = (p: [number, number], q: number[]) =>
      p.forEach((v, i) => expect(v).toBeCloseTo(q[i]!, 6));
    near(m.place(0), corner(100, 0));
    near(m.place(0.25), corner(100, 100));
    near(m.place(3.125), corner(100, 50));
    near(m.place(-0.125), corner(50, 0));
    const back = trackMap(square, { ...track, start: 0.25, direction: -1 });
    near(back.place(0.25), corner(0, 0));
  });
});

describe("a simulated race", () => {
  const race = {
    cars: [car("AAA", 1, []), car("BBB", 2, [])],
    track,
  } as unknown as ReplayRace;
  const simulated: SimulatedRace = {
    laps: 4,
    pitLoss: 20,
    pitLossSafetyCar: 10,
    safetyCar: [2, 3],
    drivers: [
      {
        code: "AAA",
        grid: 2,
        times: [100, 220, 320, 420],
        start: "SOFT",
        stops: [{ lap: 2, compound: "HARD" }],
        finish: 1,
        meanFinish: 1.4,
      },
      {
        code: "BBB",
        grid: 1,
        times: [99, 200, 325],
        start: "MEDIUM",
        stops: [{ lap: 1, compound: "HARD" }],
        finish: 2,
        meanFinish: 1.6,
      },
    ],
  };

  it("becomes cars and periods of the same shape", () => {
    const { laps, cars, events } = simulatedCars(race, simulated);
    expect(laps).toBe(4);
    expect(cars.map((c) => [c.code, c.name, c.grid, c.finish, c.start])).toEqual([
      ["AAA", "AAA", 2, 1, "SOFT"],
      ["BBB", "BBB", 1, 2, "MEDIUM"],
    ]);
    // The stop's time lies before the line, shorter under a safety car.
    expect(cars[0]!.pits).toEqual([[210, 220]]);
    expect(cars[1]!.pits).toEqual([[79, 99]]);
    // From the leader's start of lap 2 to the leader's end of lap 3.
    expect(events).toEqual([{ type: "sc", from: 99, to: 320 }]);
  });
});

const dir = path.resolve("data/replay");
const read = <T>(file: string) => JSON.parse(readFileSync(path.resolve(file), "utf8")) as T;
const index = read<ReplayIndex>("data/replay/index.json");
const outline = (slug: string) => {
  for (const at of ["data/tracks", "data/tracks/past"])
    try {
      return read<Track>(`${at}/${slug}.json`).points;
    } catch {
      continue;
    }
  throw new Error(`no outline for ${slug}`);
};

describe("a past race simulated", () => {
  const race = read<ReplayRace>("data/replay/2024-05.json");
  const run = simulatePastRace(race, 200)!;

  it("gives every driver of the race a place, lap times and an average finish", () => {
    expect(run.drivers.map((d) => d.code).sort()).toEqual(race.cars.map((c) => c.code).sort());
    expect(run.drivers.map((d) => d.finish)).toEqual(run.drivers.map((_, i) => i + 1));
    expect(run.laps).toBe(race.sim!.laps);
    const winner = run.drivers[0]!;
    expect(winner.times).toHaveLength(run.laps);
    expect(winner.times).toEqual([...winner.times].sort((a, b) => a - b));
    expect(winner.times[0]).toBeGreaterThan(60);
    const mean = run.drivers.reduce((s, d) => s + d.meanFinish, 0) / run.drivers.length;
    expect(mean).toBeCloseTo((run.drivers.length + 1) / 2, 6);
  });

  it("uses nothing of what happened in the race", () => {
    const other = {
      ...race,
      events: [],
      cars: race.cars.map((c) => ({ ...c, finish: 1, times: [], stops: [], pits: [] })),
    };
    expect(simulatePastRace(other, 200)).toEqual(run);
  });

  it("plays in the same view", () => {
    const length = pathLength(outline(race.circuit));
    const r = prepareReplay(simulatedCars(race, run), length);
    const end = r.at(r.duration);
    expect(end.order[0]!.car.code).toBe(run.drivers[0]!.code);
    expect(end.lap).toBe(run.laps);
  });

  it("is null without a simulator setup", () => {
    const { sim: _, ...bare } = race;
    expect(simulatePastRace(bare)).toBeNull();
  });
});

// The seasons whose files were all looked at by hand. A later race comes in by itself after its weekend: a flaw in its
// source data must not keep the whole site from being built, so only what would break the page is checked for it.
const LOOKED_AT = [2023, 2024, 2025, 2026];
// Metres in one second. The fastest cars reach about 103 m/s (370 km/h); the profile's noise adds up to 12 for a second.
const TOP_SPEED = 120;
// The stopped time is cut from the clock at one moment for all cars, which makes a few laps beside a cut too short.
// In 2026-06 lapped cars drove a lap of their own while the race stood still. In 2026-12 it is the source instead: its
// start times of Lindblad's laps 4 and 5 do not fit its lap times.
const SHORT_LAPS: Record<string, string[]> = {
  "2023-03": ["BOT lap 55", "DEV lap 55", "SAR lap 55"],
  "2024-21": ["ZHO lap 32"],
  "2026-06": ["ALB lap 68", "HUL lap 68", "LIN lap 68", "OCO lap 68", "SAI lap 68"],
  "2026-12": ["LIN lap 4", "LIN lap 5"],
  "2026-19": ["HIR lap 45", "PER lap 45"],
};

describe("the races in data/replay", () => {
  it("are the ones in the index, from 2023 on, with the source and its licence", () => {
    const files = readdirSync(dir).filter((f) => f !== "index.json");
    expect(files.sort()).toEqual(index.races.map((r) => `${raceKey(r)}.json`).sort());
    expect([...new Set(index.races.map((r) => r.season))]).toEqual(
      expect.arrayContaining(LOOKED_AT),
    );
    expect(index.licence).toBe("CC BY-NC-SA 4.0");
    for (const f of files) {
      const race = read<ReplayRace>(`data/replay/${f}`);
      expect(race.source).toContain("OpenF1");
      expect(race.licence).toBe("CC BY-NC-SA 4.0");
    }
  });

  it("are in the order they were driven, so the page opens with the latest, and all of 2026", () => {
    const keys = index.races.map(raceKey);
    expect(keys).toEqual([...keys].sort());
    expect(index.races.filter((r) => r.season === 2026).map((r) => r.round)).toEqual(
      Array.from({ length: 23 }, (_, i) => i + 1),
    );
  });

  it.each(index.races.map((r) => [raceKey(r), r] as const))("%s plays", (key, entry) => {
    const race = read<ReplayRace>(`data/replay/${key}.json`);
    const length = pathLength(outline(race.circuit));
    const r = prepareReplay(race, length);
    expect(entry.sim).toBe(Boolean(race.sim));
    const seen = new Map<string, number>();
    const tooFast = new Set<string>();
    for (let t = 0; t <= r.duration; t++) {
      const { order } = r.at(t);
      expect(order).toHaveLength(race.cars.length);
      // Never backwards and no gap below zero: one check a second, as an expect for each car takes minutes.
      expect(order.filter((x) => x.progress < (seen.get(x.car.code) ?? x.progress) - 1e-9)).toEqual(
        [],
      );
      expect(order.filter((x) => x.gap !== null && x.gap < -1e-6)).toEqual([]);
      for (const { car, progress } of order) {
        const from = seen.get(car.code) ?? progress;
        if ((progress - from) * length > TOP_SPEED)
          tooFast.add(`${car.code} lap ${Math.floor((from + progress) / 2) + 1}`);
        seen.set(car.code, progress);
      }
    }
    if (!LOOKED_AT.includes(race.season)) return;
    expect([...tooFast].sort()).toEqual(SHORT_LAPS[key] ?? []);
    // The front of the grid leads the start, not a car in the pit lane (listed as grid 0).
    const started = race.cars.filter((c) => c.times.length > 0 && c.grid > 0);
    expect(r.at(0).order[0]!.car.grid).toBe(Math.min(...started.map((c) => c.grid)));
    // At the flag the order is by laps, then by time, of the cars that took it.
    const flagged = r.at(r.duration).order.filter((x) => x.state === "finished");
    expect(flagged.length).toBeGreaterThan(5);
    const keys = flagged.map((x) => x.car.times.length * 1e6 - x.car.times.at(-1)!);
    expect(keys).toEqual([...keys].sort((a, b) => b - a));
    expect(r.at(r.duration).order.some((x) => x.state === "running")).toBe(false);
  });
});
