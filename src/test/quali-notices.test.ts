import { describe, expect, it } from "vitest";
import {
  missingStretches,
  openSession,
  partsNote,
  type PackedLap,
  type QualiLap,
} from "@/lib/quali";

const lap = (code: string, more: Partial<PackedLap> = {}): QualiLap =>
  openSession({
    season: 2026,
    round: 3,
    name: "Japanese Grand Prix",
    circuit: "suzuka",
    date: "2026-03-29",
    source: "OpenF1",
    licence: "CC BY-NC-SA 4.0",
    length: 1000,
    track: { start: 0, direction: 1 },
    sectors: [300, 600],
    left_out: [],
    laps: [
      {
        code,
        name: `Driver ${code}`,
        team: "Team",
        color: "#FF8000",
        number: 1,
        position: 1,
        part: "Q3",
        official: null,
        time: 10,
        sectors: [3, 3, 4],
        compound: "SOFT",
        deleted: false,
        gaps: [],
        t: [0, 200, 200, 200, 200, 200],
        d: [0, 200, 200, 200, 200, 200],
        speed: [200, 0, 0, 0, 0, 0],
        throttle: [100, 0, 0, 0, 0, 0],
        brake: [0, 0, 0, 0, 0, 0],
        ...more,
      },
    ],
  }).laps[0]!;

describe("missingStretches", () => {
  it("finds nothing in a complete lap", () => {
    expect(missingStretches(lap("ANT"))).toEqual([]);
  });

  it("gives the metres between the last sample before a hole and the first after it", () => {
    expect(missingStretches(lap("ANT", { gaps: [[2, 3]] }))).toEqual([[200, 800]]);
  });

  it("finds a hole at the start and at the end of the lap", () => {
    expect(missingStretches(lap("ANT", { gaps: [[0, 1]] }))).toEqual([[0, 400]]);
    expect(missingStretches(lap("ANT", { gaps: [[4, 5]] }))).toEqual([[600, 1000]]);
  });

  it("does not name a short hole", () => {
    const short = lap("ANT", { d: [0, 200, 90, 90, 300, 320], gaps: [[2, 2]] });
    expect(missingStretches(short)).toEqual([]);
  });

  it("covers the whole lap when nothing was measured", () => {
    expect(missingStretches(lap("ANT", { gaps: [[0, 5]] }))).toEqual([[0, 1000]]);
  });
});

describe("partsNote", () => {
  it("says so when the laps are from different parts of qualifying", () => {
    const note = partsNote({ a: lap("LEC", { part: "Q2" }), b: lap("PIA") });
    expect(note).toBe(
      "These laps are from different parts of qualifying: LEC in Q2, PIA in Q3. The last part a driver reached sets the grid, so the faster lap here can belong to the lower place.",
    );
  });

  it("is silent when the parts are the same or not known", () => {
    expect(partsNote({ a: lap("LEC"), b: lap("PIA") })).toBeNull();
    expect(partsNote({ a: lap("LEC", { part: null }), b: lap("PIA") })).toBeNull();
  });
});
