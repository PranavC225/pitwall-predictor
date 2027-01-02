import { describe, expect, it } from "vitest";
import {
  pointsFor,
  validateManualResult,
  validateResults,
  type ResultEntry,
} from "@/lib/results-core";
import { HIR, LINEUP, LINEUP_TEAMS, SWAPPED } from "./lineup";

const ctx = { raceFound: true, isSprint: false, lineup: LINEUP_TEAMS };
const sprintCtx = { ...ctx, isSprint: true };

/** A full classification: the line-up in alphabetical order, grid = finish. */
function session(kind: "race" | "sprint"): ResultEntry[] {
  return LINEUP.map((driver_code, i) => ({
    driver_code,
    grid: i + 1,
    finish_position: i + 1,
    status: "finished",
    points: pointsFor(kind, i + 1),
  }));
}
const body = () => ({ season: 2027, round: 2, race: session("race") });
const sprintBody = () => ({
  season: 2027,
  round: 1,
  race: session("race"),
  sprint: session("sprint"),
});
const errorsOf = (b: unknown, c = ctx) => {
  const r = validateResults(b, c);
  return r.ok ? [] : r.errors;
};
/** Marks a driver as retired and unclassified. */
function retire(e: ResultEntry, status: ResultEntry["status"] = "dnf") {
  e.finish_position = null;
  e.status = status;
  e.points = 0;
}

describe("results ingest validation", () => {
  it("accepts a race weekend, and a sprint weekend with both lists", () => {
    const b = body();
    expect(validateResults(b, ctx)).toEqual({ ok: true, data: b });
    const s = sprintBody();
    expect(validateResults(s, sprintCtx)).toEqual({ ok: true, data: s });
  });

  it("rule 1: rejects bodies that break the schema", () => {
    expect(errorsOf("nope").join()).toMatch(/Rule 1/);
    expect(errorsOf({ ...body(), surprise: 1 }).join()).toMatch(/Rule 1/);
    const status = body();
    (status.race[21] as { status: string }).status = "retired";
    expect(errorsOf(status).join()).toMatch(/Rule 1.*race\/21\/status/);
    const points = body();
    points.race[0]!.points = 26;
    expect(errorsOf(points).join()).toMatch(/Rule 1.*race\/0\/points/);
  });

  it("rule 2: the race must exist", () => {
    expect(errorsOf(body(), { ...ctx, raceFound: false })).toEqual([
      "Rule 2 (race): no race for season 2027, round 2.",
    ]);
  });

  it("rule 3: a sprint list if and only if it is a sprint weekend", () => {
    expect(errorsOf(body(), sprintCtx)).toEqual([
      "Rule 3 (sprint): this is a sprint weekend, but the request has no sprint list.",
    ]);
    expect(errorsOf(sprintBody(), ctx)).toEqual([
      "Rule 3 (sprint): this is not a sprint weekend, but the request has a sprint list.",
    ]);
  });

  it("rule 4: two drivers per team in each list, each on the line-up or a named reserve", () => {
    const b = sprintBody();
    b.sprint.find((e) => e.driver_code === "CAM")!.driver_code = "HIR";
    expect(errorsOf(b, sprintCtx)).toEqual([
      "Rule 4 (line-up, sprint): not on the line-up or in reserves: HIR.",
      "Rule 4 (line-up, sprint): Haas F1 Team has 1 driver (BEA), not two; missing: CAM.",
    ]);
    // Named as a reserve, he may drive the sprint only: the race list keeps the line-up.
    const ok = { ...b, reserves: [HIR] };
    expect(validateResults(ok, sprintCtx)).toEqual({ ok: true, data: ok });
    // A reserve nobody drove with is refused.
    expect(errorsOf({ ...body(), reserves: [HIR] })).toEqual([
      "Rule 4 (line-up): reserve HIR is not in race or sprint.",
    ]);
    const twice = body();
    twice.race[1]!.driver_code = twice.race[0]!.driver_code;
    expect(errorsOf(twice)[0]).toBe("Rule 4 (line-up, race): repeated: ALB.");
  });

  it("rule 4: a line-up driver named for another team counts for it in both lists", () => {
    const swap = { ...sprintBody(), reserves: SWAPPED };
    expect(validateResults(swap, sprintCtx)).toEqual({ ok: true, data: swap });
    // Only one of the two named: his new team has three drivers and his old one has one.
    expect(errorsOf({ ...body(), reserves: SWAPPED.slice(0, 1) })).toEqual([
      "Rule 4 (line-up, race): Racing Bulls has 3 drivers (HAD, LAW, LIN), not two.",
      "Rule 4 (line-up, race): Red Bull Racing has 1 driver (VER), not two.",
    ]);
    expect(errorsOf({ ...body(), reserves: [{ ...SWAPPED[0], team: "Red Bull Racing" }] })).toEqual(
      ["Rule 4 (line-up): reserve HAD is on the season line-up."],
    );
  });

  it("rule 5: classified positions are unique and start at 1; a gap is allowed", () => {
    const gap = body();
    // The driver classified 16th is disqualified afterwards: 1-15, 17-22 remain.
    retire(gap.race[15]!, "dsq");
    expect(errorsOf(gap)).toEqual([]);
    const dup = body();
    dup.race[21]!.finish_position = 21;
    expect(errorsOf(dup)).toEqual([
      "Rule 5 (classified positions, race): position 21 is given more than once.",
    ]);
    const noWinner = body();
    retire(noWinner.race[0]!);
    expect(errorsOf(noWinner)).toEqual([
      "Rule 5 (classified positions, race): the best position is 2, not 1.",
    ]);
  });

  it("rule 6: grid slots are unique, pit-lane starters share null", () => {
    const pit = body();
    pit.race[20]!.grid = null;
    pit.race[21]!.grid = null;
    expect(errorsOf(pit)).toEqual([]);
    const dup = body();
    dup.race[21]!.grid = 1;
    expect(errorsOf(dup)).toEqual(["Rule 6 (grid, race): slot 1 is given more than once."]);
  });

  it("rule 7: points follow the 2025+ tables, 0 when not classified", () => {
    expect(
      session("race")
        .slice(0, 11)
        .map((e) => e.points),
    ).toEqual([25, 18, 15, 12, 10, 8, 6, 4, 2, 1, 0]);
    expect(
      session("sprint")
        .slice(0, 9)
        .map((e) => e.points),
    ).toEqual([8, 7, 6, 5, 4, 3, 2, 1, 0]);
    const fastestLap = body();
    fastestLap.race[0]!.points = 24;
    expect(errorsOf(fastestLap)).toEqual([
      "Rule 7 (points, race): ALB has 24 points; position 1 scores 25.",
    ]);
    const half = sprintBody();
    half.sprint[0]!.points = 4;
    expect(errorsOf(half, sprintCtx)).toEqual([
      "Rule 7 (points, sprint): ALB has 4 points; position 1 scores 8.",
    ]);
    const retired = body();
    retire(retired.race[21]!);
    retired.race[21]!.points = 1;
    expect(errorsOf(retired)).toEqual([
      "Rule 7 (points, race): VER has 1 points; an unclassified driver scores 0.",
    ]);
  });

  describe("rule 7 in a race stopped early", () => {
    // FIA 2027 Formula 1 Regulations, Section A, Article A2.2.1.
    const scales: [string, number[]][] = [
      ["under 25 %", [6, 4, 3, 2, 1]],
      ["25 to under 50 %", [13, 10, 8, 6, 5, 4, 3, 2, 1]],
      ["50 to under 75 %", [19, 14, 12, 10, 8, 6, 4, 3, 2, 1]],
    ];
    const scored = (b: { race: ResultEntry[] }, scale: number[]) => {
      for (const e of b.race) e.points = scale[(e.finish_position ?? 99) - 1] ?? 0;
    };

    it.each(scales)("accepts the official scale for %s of the distance", (_, scale) => {
      const b = body();
      retire(b.race[21]!);
      scored(b, scale);
      expect(validateResults(b, ctx)).toEqual({ ok: true, data: b });
      // The sprint of the same weekend keeps its own full table.
      const s = sprintBody();
      scored(s, scale);
      expect(errorsOf(s, sprintCtx)).toEqual([]);
    });

    it.each(scales)("refuses one wrong value on the scale for %s", (_, scale) => {
      const b = body();
      scored(b, scale);
      b.race[1]!.points += 1;
      expect(errorsOf(b).join()).toMatch(/Rule 7 \(points, race\): ALO has \d+ points/);
    });

    it("refuses points for a driver who is not classified", () => {
      const b = body();
      retire(b.race[21]!);
      scored(b, scales[0]![1]);
      b.race[21]!.points = 1;
      expect(errorsOf(b).join()).toMatch(/VER has 1 points; an unclassified driver scores 0/);
    });

    it("refuses half points, a mix of two scales and a race in which nobody scored", () => {
      const half = body();
      for (const e of half.race) e.points /= 2; // the rule of 2021 Belgium
      expect(errorsOf(half)).toHaveLength(10);
      const mixed = body();
      scored(mixed, [19, 14, 12, 6, 5, 4, 3, 2, 1]);
      expect(errorsOf(mixed).join()).toMatch(/Rule 7/);
      const none = body();
      scored(none, []);
      expect(errorsOf(none)).toHaveLength(10);
    });

    it("holds a sprint to its full table", () => {
      const s = sprintBody();
      for (const e of s.sprint) e.points = scales[0]![1][e.finish_position! - 1] ?? 0;
      expect(errorsOf(s, sprintCtx)).toHaveLength(8);
    });
  });

  it("rule 8: status agrees with position", () => {
    const b = body();
    b.race[21]!.finish_position = null; // still "finished"
    b.race[20]!.status = "dsq"; // still classified 21st
    b.race[19]!.status = "dnf"; // a classified retirement is fine
    expect(errorsOf(b)).toEqual([
      "Rule 8 (status, race): STR is dsq but has a finish_position.",
      "Rule 8 (status, race): VER is finished without a finish_position.",
    ]);
  });

  it("returns every failed rule at once", () => {
    const b = sprintBody();
    b.race[0]!.driver_code = "OCO";
    b.race[21]!.finish_position = 21;
    b.race[21]!.grid = 1;
    b.race[2]!.points = 3;
    b.sprint[5]!.status = "dns";
    (b.sprint[6] as { status: string }).status = "retired";
    const rules = new Set(errorsOf(b, { ...ctx, raceFound: false }).map((x) => x.slice(0, 6)));
    expect([...rules].sort()).toEqual([
      "Rule 1",
      "Rule 2",
      "Rule 4",
      "Rule 5",
      "Rule 6",
      "Rule 7",
      "Rule 8",
    ]);
  });
});

describe("manual result entry", () => {
  const manual = (over: Partial<Parameters<typeof validateManualResult>[0]>, c = sprintCtx) =>
    validateManualResult(
      {
        season: 2027,
        round: 1,
        session: "race",
        entries: session("race"),
        reducedPoints: false,
        ...over,
      },
      c,
    );
  const errors = (r: ReturnType<typeof manual>) => (r.ok ? [] : r.errors);

  it("saves one session at a time through the endpoint's rules", () => {
    // A race on a sprint weekend without the sprint, and the sprint on its own, both pass.
    expect(manual({}).ok).toBe(true);
    expect(manual({ session: "sprint", entries: session("sprint") }).ok).toBe(true);
    // A sprint on a weekend without one is refused.
    expect(errors(manual({ session: "sprint", entries: session("sprint") }, ctx))).toEqual([
      "Rule 3 (sprint): this is not a sprint weekend, so it has no sprint result.",
    ]);
    // The same line-up, position, grid and status rules apply.
    const bad = session("race");
    bad[21]!.finish_position = 21;
    bad[0]!.driver_code = "OCO";
    expect(errors(manual({ entries: bad })).map((e) => e.slice(0, 6))).toEqual([
      "Rule 4",
      "Rule 4",
      "Rule 5",
    ]);
    // A sprint's schema errors are reported under "sprint".
    const typo = session("sprint");
    (typo[3] as { status: string }).status = "retired";
    expect(errors(manual({ session: "sprint", entries: typo })).join()).toMatch(
      /Rule 1 \(schema\): sprint\/3\/status/,
    );
  });

  it("holds points to the full scale unless reduced points is ticked", () => {
    // 2021 Belgium: half points for the top ten.
    const half = session("race").map((e) => ({ ...e, points: e.points / 2 }));
    expect(errors(manual({ entries: half }))).toHaveLength(10);
    expect(errors(manual({ entries: half }))[0]).toBe(
      "Rule 7 (points, race): ALB has 12.5 points; position 1 scores 25.",
    );
    expect(manual({ entries: half, reducedPoints: true }).ok).toBe(true);
  });

  it("accepts an official reduced scale without the tick", () => {
    const early = session("race").map((e) => ({
      ...e,
      points: [6, 4, 3, 2, 1][(e.finish_position ?? 99) - 1] ?? 0,
    }));
    expect(manual({ entries: early }).ok).toBe(true);
    early[0]!.points = 7;
    expect(errors(manual({ entries: early })).join()).toMatch(/Rule 7/);
  });

  it("with reduced points, still refuses more than the full scale or points off the classification", () => {
    const over = session("race");
    over[10]!.points = 1; // 11th scores nothing on any scale
    over[1]!.points = 20; // 2nd scores at most 18
    expect(errors(manual({ entries: over, reducedPoints: true }))).toEqual([
      "Rule 7 (points, reduced scale, race): ALO has 20 points; position 2 scores at most 18.",
      "Rule 7 (points, reduced scale, race): HAM has 1 points; position 11 scores at most 0.",
    ]);
  });

  it("lets a stored reserve stand in for a line-up driver of his team", () => {
    const e = session("race");
    e.find((x) => x.driver_code === "CAM")!.driver_code = "HIR";
    expect(errors(manual({ entries: e }))[0]).toBe(
      "Rule 4 (line-up, race): not on the line-up or in reserves: HIR.",
    );
    const r = manual({ entries: e, reserves: [HIR] });
    expect(r).toEqual({ ok: true, entries: e, reserves: [HIR] });
  });
});
