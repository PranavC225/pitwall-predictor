import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { outlookRounds } from "@/lib/data/due";
import { parseSchedule } from "@/lib/data/schedule";
import { sinceStage, stageName } from "@/lib/format";

// After a result every later race gets new odds; the site says after which round (docs/work/PRA-62-later-races.md, AC-4).
const read = (file: string) => JSON.parse(readFileSync(file, "utf8")) as unknown;
type Race = { id: string; season: number; round: number; start_date: string; race_date: string };
const races = (read("public/data/races.json") as Race[])
  .filter((r) => r.season === 2027)
  .sort((a, b) => a.round - b.round);
const round = (n: number) => races.find((r) => r.round === n)!;
/** The site's calendar with the results of rounds 1 to `last`, or of all of them. */
const cal = (last = 24) => ({
  races,
  scoredRaceIds: races.filter((r) => r.round <= last).map((r) => r.id),
});

describe("the name of a stage's odds", () => {
  it("is the round they were made after, before the race's own week", () => {
    // Round 3 is on 4 April, round 4 on 11 April.
    expect(stageName("race_week", round(9), "2027-04-05T09:00:00+00:00", cal())).toBe(
      "After round 3",
    );
    expect(stageName("race_week", round(9), "2027-04-11T18:00:00+00:00", cal())).toBe(
      "After round 4",
    );
  });

  it("is race week from the race's own Monday on", () => {
    expect(stageName("race_week", round(4), "2027-04-04T23:59:59+00:00", cal())).toBe(
      "After round 3",
    );
    expect(stageName("race_week", round(4), "2027-04-05T00:00:00+00:00", cal())).toBe("Race week");
  });

  it("is the stage's own name when no race has been driven or the time is unknown", () => {
    expect(stageName("race_week", round(9), "2027-03-01T09:00:00+00:00", cal())).toBe("Race week");
    expect(stageName("race_week", round(9), null, cal())).toBe("Race week");
    expect(stageName("race_week", round(9), undefined, cal())).toBe("Race week");
  });

  it("counts a race from its result on, not from its date", () => {
    // Round 5's own day, before its start, and a round whose result never came.
    const made = `${round(5).race_date}T06:00:00+00:00`;
    expect(stageName("race_week", round(9), made, cal(4))).toBe("After round 4");
    expect(stageName("race_week", round(9), made, cal(0))).toBe("Race week");
  });

  it("does not touch the other stages", () => {
    expect(stageName("pre_season", round(9), "2027-04-05T09:00:00+00:00", cal())).toBe(
      "Pre-season",
    );
    expect(stageName("post_quali", round(9), "2027-04-05T09:00:00+00:00", cal())).toBe(
      "Post-quali",
    );
    expect(stageName("other", round(9), null, cal())).toBe("other");
  });

  it("reads as a sentence after 'since'", () => {
    expect(sinceStage("After round 3")).toBe("since round 3");
    expect(sinceStage("Pre-season")).toBe("since Pre-season");
  });

  it("agrees with the automation about the day race week starts, for every round", () => {
    const { rounds } = parseSchedule(read("data/schedule/2027.json"));
    const three = (job: string, n: number) => job === "results" && n <= 3;
    for (const { round: n, race } of rounds.slice(3)) {
      // From eight to five days before the race, an hour at a time.
      for (let hours = 8 * 24; hours > 5 * 24; hours--) {
        const now = new Date(Date.parse(race) - hours * 3_600_000);
        // Too few results to work from before round 3 has been raced.
        if (now.getTime() < Date.parse(rounds[2]!.race)) continue;
        const outlook = outlookRounds({ rounds, stored: three, now }).includes(n);
        const name = stageName("race_week", round(n), now.toISOString(), cal());
        expect(name !== "Race week", `round ${n} at ${now.toISOString()}`).toBe(outlook);
      }
    }
  });
});
