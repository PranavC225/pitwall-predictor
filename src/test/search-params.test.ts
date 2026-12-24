import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { Route as LabRoute } from "@/routes/lab";
import { Route as RaceRoute } from "@/routes/race.$round";
import { Route as ScoreboardRoute } from "@/routes/scoreboard";

const parse = (route: { options: { validateSearch?: unknown } }, search: unknown) =>
  (route.options.validateSearch as z.ZodType).parse(search);

describe("address parameters", () => {
  it("ignores a lab round or stage of the wrong type", () => {
    expect(parse(LabRoute, { round: "abc", stage: 1 })).toEqual({});
    expect(parse(LabRoute, { round: "" })).toEqual({});
    expect(parse(LabRoute, { round: [1, 2], stage: "race_week" })).toEqual({ stage: "race_week" });
  });

  it("ignores a race stage or variant of the wrong type", () => {
    expect(parse(RaceRoute, { stage: 1, variant: null })).toEqual({});
  });

  it("ignores a scoreboard metric or stage of the wrong type", () => {
    expect(parse(ScoreboardRoute, { metric: null, stage: ["a", "b"] })).toEqual({});
  });

  it("keeps valid values", () => {
    expect(parse(LabRoute, { round: 5, stage: "pre_season" })).toEqual({
      round: 5,
      stage: "pre_season",
    });
    expect(parse(RaceRoute, { variant: "news" })).toEqual({ variant: "news" });
  });
});
