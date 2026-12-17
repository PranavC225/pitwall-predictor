import { describe, expect, it } from "vitest";
import { factorLabel, isKnownFactor } from "@/lib/format";
import { bearerToken, validateIngest } from "@/lib/ingest-core";

const LINEUP =
  "ALB ALO ANT BEA BOR BOT CAM COL GAS HAD HAM HUL LAW LEC LIN NOR PER PIA RUS SAI STR VER".split(
    " ",
  );
const ctx = { raceFound: true, lineup: LINEUP };

/** A valid request: 22 drivers, win sums to 1, podium to 3. */
function body() {
  const n = LINEUP.length;
  return {
    season: 2027,
    round: 1,
    stage: "pre_season",
    model_version: "pitwall-model/r3@7d38484",
    generated_at: "2027-03-09T06:00:00Z",
    drivers: LINEUP.map((driver_code) => ({
      driver_code,
      p_win: 1 / n,
      p_podium: 3 / n,
      factors: [
        {
          factor: "champ_points_share",
          raw_value: 0.094 as number | null,
          value: 2.85,
          weight: 0.41,
          contribution: 2.85 * 0.41,
          field_mean: 0.05,
        },
      ],
    })),
  };
}
const errorsOf = (b: unknown, c = ctx) => {
  const r = validateIngest(b, c);
  return r.ok ? [] : r.errors;
};

describe("prediction ingest validation", () => {
  it("accepts a valid request, including a null raw_value and a missing: flag", () => {
    const b = body();
    b.drivers[0]!.factors[0]!.raw_value = null;
    b.drivers[1]!.factors[0]!.factor = "missing:quali_gap_pct";
    const r = validateIngest(b, ctx);
    expect(r).toEqual({ ok: true, data: b });
  });

  it("rule 1: rejects bodies that break the schema", () => {
    expect(errorsOf("nope").join()).toMatch(/Rule 1/);
    const extra = { ...body(), surprise: 1 };
    expect(errorsOf(extra).join()).toMatch(/Rule 1/);
    const version = { ...body(), model_version: "pitwall-linear-0.1" };
    expect(errorsOf(version).join()).toMatch(/Rule 1.*model_version/);
    const time = { ...body(), generated_at: "2027-03-09T06:00:00+01:00" };
    expect(errorsOf(time).join()).toMatch(/Rule 1.*generated_at/);
    const notATime = { ...body(), generated_at: "yesterdayZ" };
    expect(errorsOf(notATime).join()).toMatch(/Rule 1.*generated_at/);
    const stage = { ...body(), stage: "history" };
    expect(errorsOf(stage).join()).toMatch(/Rule 1.*stage/);
    const noFactors = body();
    noFactors.drivers[0]!.factors = [];
    expect(errorsOf(noFactors).join()).toMatch(/Rule 1/);
  });

  it("rule 2: the race must exist", () => {
    expect(errorsOf(body(), { ...ctx, raceFound: false })).toEqual([
      "Rule 2 (race): no race for season 2027, round 1.",
    ]);
  });

  it("rule 3: every line-up driver exactly once", () => {
    const b = body();
    b.drivers[0]!.driver_code = "OCO"; // replaces ALB
    b.drivers[1]!.driver_code = "ANT"; // replaces ALO, repeats ANT
    const e = errorsOf(b);
    expect(e).toContain("Rule 3 (line-up): repeated: ANT.");
    expect(e).toContain("Rule 3 (line-up): missing: ALB, ALO.");
    expect(e).toContain("Rule 3 (line-up): not on the line-up: OCO.");
  });

  it("rules 4 to 6: probabilities strictly inside (0, 1), sums of 1 and 3", () => {
    const b = body();
    b.drivers[0]!.p_win = 0;
    b.drivers[1]!.p_podium = 1;
    const e = errorsOf(b).join("\n");
    expect(e).toMatch(/Rule 4 .*ALB p_win 0 /);
    expect(e).toMatch(/Rule 4 .*ALO p_podium 1 /);
    expect(e).toMatch(/Rule 5 /);
    expect(e).toMatch(/Rule 6 /);

    const off = body();
    off.drivers[0]!.p_win += 2e-6;
    off.drivers[0]!.p_podium += 2e-6;
    expect(errorsOf(off).map((x) => x.slice(0, 6))).toEqual(["Rule 5", "Rule 6"]);
    const within = body();
    within.drivers[0]!.p_win += 5e-7;
    within.drivers[0]!.p_podium += 5e-7;
    expect(errorsOf(within)).toEqual([]);
  });

  it("rule 7: podium is at least win", () => {
    const b = body();
    // Keep both sums intact: swap probability between two drivers.
    b.drivers[0]!.p_win += 0.2;
    b.drivers[1]!.p_win -= 0.04;
    b.drivers[2]!.p_win -= 0.04;
    b.drivers[3]!.p_win -= 0.04;
    b.drivers[4]!.p_win -= 0.04;
    b.drivers[5]!.p_win -= 0.04;
    const e = errorsOf(b);
    expect(e).toHaveLength(1);
    expect(e[0]).toMatch(/^Rule 7 .*ALB/);
  });

  it("rule 8: contribution is value × weight and factor names are unique per driver", () => {
    const b = body();
    b.drivers[0]!.factors[0]!.contribution += 1e-5;
    b.drivers[1]!.factors.push({ ...b.drivers[1]!.factors[0]! });
    const e = errorsOf(b);
    expect(e).toHaveLength(2);
    expect(e[0]).toMatch(/^Rule 8 .*ALB champ_points_share contribution/);
    expect(e[1]).toBe("Rule 8 (factors): ALO repeats factor champ_points_share.");
  });

  it("returns every failed rule at once", () => {
    const b = body();
    b.drivers[0]!.driver_code = "OCO";
    b.drivers[1]!.p_win = 1.5;
    b.drivers[2]!.factors[0]!.contribution = 9;
    const rules = new Set(errorsOf(b, { ...ctx, raceFound: false }).map((x) => x.slice(0, 6)));
    expect([...rules].sort()).toEqual([
      "Rule 1",
      "Rule 2",
      "Rule 3",
      "Rule 4",
      "Rule 5",
      "Rule 7",
      "Rule 8",
    ]);
  });

  it("reads only a well-formed bearer token", () => {
    expect(bearerToken("Bearer abc123")).toBe("abc123");
    expect(bearerToken("abc123")).toBeNull();
    expect(bearerToken("Basic abc123")).toBeNull();
    expect(bearerToken(null)).toBeNull();
  });
});

describe("factor labels", () => {
  it("labels model factors, missing flags, and shows unknown names raw", () => {
    expect(factorLabel("team_quali_gap_pct")).toBe("Team qualifying gap");
    expect(factorLabel("missing:quali_gap_pct")).toBe("Qualifying gap to pole unknown");
    expect(factorLabel("brand_new_feature")).toBe("brand_new_feature");
    expect(isKnownFactor("grid_x_overtake")).toBe(true);
    expect(isKnownFactor("missing:nope")).toBe(false);
  });
});
