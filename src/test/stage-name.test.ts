import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { outlookRounds } from "@/lib/data/due";
import { parseSchedule } from "@/lib/data/schedule";
import { sinceStage, stageName } from "@/lib/format";

// After a result every later race gets new odds; the site says after which round (docs/work/PRA-62-later-races.md, AC-4).
const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as unknown;
type Race = { season: number; round: number; start_date: string; race_date: string };
const races = (read("public/data/races.json") as Race[])
  .filter((r) => r.season === 2027)
  .sort((a, b) => a.round - b.round);
const round = (n: number) => races.find((r) => r.round === n)!;

describe("the name of a stage's odds", () => {
  it("is the round they were made after, before the race's own week", () => {
    // Round 3 is on 4 April, round 4 on 11 April.
    expect(stageName("race_week", round(9), "2027-04-05T09:00:00+00:00", races)).toBe(
      "After round 3",
    );
    expect(stageName("race_week", round(9), "2027-04-11T18:00:00+00:00", races)).toBe(
      "After round 4",
    );
  });

  it("is race week from the race's own Monday on", () => {
    expect(stageName("race_week", round(4), "2027-04-04T23:59:59+00:00", races)).toBe(
      "After round 3",
    );
    expect(stageName("race_week", round(4), "2027-04-05T00:00:00+00:00", races)).toBe("Race week");
  });

  it("is the stage's own name when no race has been driven or the time is unknown", () => {
    expect(stageName("race_week", round(9), "2027-03-01T09:00:00+00:00", races)).toBe("Race week");
    expect(stageName("race_week", round(9), null, races)).toBe("Race week");
    expect(stageName("race_week", round(9), undefined, races)).toBe("Race week");
  });

  it("does not touch the other stages", () => {
    expect(stageName("pre_season", round(9), "2027-04-05T09:00:00+00:00", races)).toBe(
      "Pre-season",
    );
    expect(stageName("post_quali", round(9), "2027-04-05T09:00:00+00:00", races)).toBe(
      "Post-quali",
    );
    expect(stageName("other", round(9), null, races)).toBe("other");
  });

  it("reads as a sentence after 'since'", () => {
    expect(sinceStage("After round 3")).toBe("since round 3");
    expect(sinceStage("Pre-season")).toBe("since Pre-season");
  });

  it("agrees with the automation about the day race week starts, for every round", () => {
    const { rounds } = parseSchedule(read("data/schedule/2027.json"));
    const only1 = (job: string, n: number) => job === "results" && n === 1;
    for (const { round: n, race } of rounds.slice(1)) {
      // From eight to five days before the race, an hour at a time.
      for (let hours = 8 * 24; hours > 5 * 24; hours--) {
        const now = new Date(Date.parse(race) - hours * 3_600_000);
        // No result to work from before round 1 has been raced.
        if (now.getTime() < Date.parse(rounds[0]!.race)) continue;
        const outlook = outlookRounds({ rounds, stored: only1, now }).includes(n);
        const name = stageName("race_week", round(n), now.toISOString(), races);
        expect(name !== "Race week", `round ${n} at ${now.toISOString()}`).toBe(outlook);
      }
    }
  });
});
