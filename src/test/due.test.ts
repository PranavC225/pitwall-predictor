import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  awaitedResults,
  due,
  nextLook,
  outlookRounds,
  parseRuns,
  withoutOdds,
  type DueInput,
  type Job,
} from "@/lib/data/due";
import { parseSchedule } from "@/lib/data/schedule";
import { resultsMark, weekendDir } from "@/lib/data/weekends";

// What scripts/weekend/auto.sh does at which time (docs/work/PRA-59-static-race-weekends.md, AC-12).
const { rounds } = parseSchedule(JSON.parse(readFileSync("data/schedule/2027.json", "utf8")));
const first = rounds[0]!;
const second = rounds[1]!;
const third = rounds[2]!;
const fourth = rounds[3]!;
/** What is stored once the season has enough results for new odds for the later races. */
const THREE = ["results 1", "results 2", "results 3"];
const after = (time: string, hours: number) => new Date(Date.parse(time) + hours * 3_600_000);

/** The jobs due at `now`, as "<job> <round>"; `stored` and `runs` are written the same way. */
const at = (now: Date, stored: string[] = [], runs: Record<string, Date> = {}, season = rounds) => {
  const input: DueInput = {
    rounds: season,
    stored: (job, round) => stored.includes(`${job} ${round}`),
    lastRun: (job, round) => runs[`${job} ${round}`],
    now,
  };
  return due(input).map(({ job, round }) => `${job} ${round}`);
};
const of = (job: Job, list: string[]) => list.filter((d) => d.startsWith(`${job} `));

describe("due", () => {
  it("has only the daily news to do before race week", () => {
    expect(at(after(first.race, -6 * 24 - 1))).toEqual(["news 1"]);
  });

  it("starts race week six days before the race", () => {
    expect(at(after(first.race, -6 * 24))).toEqual(["race_week 1", "weather 1", "news 1"]);
  });

  it("waits with race week until the race before has its results", () => {
    const now = after(second.race, -5 * 24);
    expect(at(now)).toContain("results 1");
    expect(of("race_week", at(now))).toEqual([]);
    expect(of("race_week", at(now, ["results 1"]))).toEqual(["race_week 2"]);
  });

  it("goes on without the result of the race before once the stewards can no longer change it", () => {
    const week = (hours: number) => at(after(first.race, hours), ["race_week 1"]);
    expect(of("race_week", week(71.9))).toEqual([]);
    expect(of("race_week", week(72))).toEqual(["race_week 2"]);
    // It stays due itself: a late one still counts for the scores and the odds after it.
    expect(of("results", week(72))).toEqual(["results 1"]);
  });

  it("does not wait for a race that was moved to after the next one", () => {
    const moved = rounds.map((r) =>
      r.round === 1
        ? {
            ...r,
            practice: after(fourth.practice, 24 * 7).toISOString(),
            qualifying: after(fourth.qualifying, 24 * 7).toISOString(),
            race: after(fourth.race, 24 * 7).toISOString(),
          }
        : r,
    );
    const now = after(second.race, -5 * 24);
    expect(of("race_week", at(now, [], {}, moved))).toEqual(["race_week 2"]);
  });

  it("does not make stored race-week odds again because time passed", () => {
    expect(of("race_week", at(after(first.race, -2.5 * 24), ["race_week 1"]))).toEqual([]);
  });

  it("makes the race-week odds again once, after the practice day", () => {
    const practice = (now: Date, runs = {}, stored = ["race_week 1"]) =>
      of("practice", at(now, stored, runs));
    const over = after(first.practice, 6);
    expect(practice(after(first.practice, 5.9))).toEqual([]);
    expect(practice(over)).toEqual(["practice 1"]);
    expect(practice(after(first.practice, 7), { "practice 1": over })).toEqual([]);
    // Without the race-week odds those come first; auto.sh then asks again.
    expect(practice(over, {}, [])).toEqual([]);
    expect(practice(after(first.qualifying, 0))).toEqual([]);
  });

  it("still makes missing race-week odds after qualifying, but not after the start", () => {
    expect(of("race_week", at(after(first.qualifying, 3)))).toEqual(["race_week 1"]);
    expect(of("race_week", at(after(first.race, 0)))).toEqual([]);
  });

  it("makes the post-qualifying odds after qualifying, and once more three hours before the race", () => {
    const quali = (when: Date, last?: Date) =>
      of("post_quali", at(when, ["post_quali 1"], last && { "post_quali 1": last }));
    const over = after(first.qualifying, 2);
    const lastLook = after(first.race, -3);
    expect(quali(after(first.qualifying, 1.9))).toEqual([]);
    expect(quali(over)).toEqual(["post_quali 1"]);
    expect(quali(after(first.race, -3.1), over)).toEqual([]);
    expect(quali(lastLook, over)).toEqual(["post_quali 1"]);
    expect(quali(after(first.race, -1), lastLook)).toEqual([]);
    expect(quali(after(first.race, 0))).toEqual([]);
  });

  it("does not take a run that started before an event for one after it", () => {
    const before = after(first.race, -3.01);
    expect(
      of("post_quali", at(after(first.race, -2), ["post_quali 1"], { "post_quali 1": before })),
    ).toEqual(["post_quali 1"]);
  });

  it("takes the results three hours after the start, and corrections for three days", () => {
    const results = (hours: number, stored: string[], runs = {}) =>
      of("results", at(after(first.race, hours), stored, runs));
    const run = { "results 1": after(first.race, 3) };
    expect(results(2.9, [])).toEqual([]);
    expect(results(3, [])).toEqual(["results 1"]);
    expect(results(14, ["results 1"], run)).toEqual([]);
    expect(results(15, ["results 1"], run)).toEqual(["results 1"]);
    expect(results(72, ["results 1"], run)).toEqual([]);
  });

  it("catches up on results that were missed, oldest first", () => {
    const now = after(rounds[2]!.race, 24 * 5);
    expect(of("results", at(now, ["results 2"]))).toEqual(["results 1", "results 3"]);
  });

  it("asks for weather and news every twelve hours until the race", () => {
    const run = after(first.race, -48);
    const runs = { "weather 1": run, "news 1": run };
    const both = (hours: number) =>
      at(
        after(first.race, hours),
        ["race_week 1", "post_quali 1", "weather 1", "news 1"],
        runs,
      ).filter((line) => /^(weather|news) /.test(line));
    expect(both(-37)).toEqual([]);
    expect(both(-36)).toEqual(["weather 1", "news 1"]);
    // From then on the daily news is for the next race.
    expect(both(0)).toEqual(["news 2"]);
  });

  it("does the round before first, and the odds in the order they are made", () => {
    const now = after(fourth.qualifying, 2);
    const jobs = ["race_week 4", "post_quali 4", "weather 4", "news 4", "outlook 3"];
    expect(at(now, THREE)).toEqual([...jobs, "quali_laps 4"]);
    expect(at(now)[0]).toBe("results 1");
  });
});

// The news of every day (docs/work/PRA-65-daily-news.md).
describe("the daily news", () => {
  const news = (now: string | Date, runs: Record<string, string | Date> = {}) =>
    of(
      "news",
      at(
        new Date(now),
        [],
        Object.fromEntries(Object.entries(runs).map(([run, time]) => [run, new Date(time)])),
      ),
    );

  it("is due once from 6:00 in Stockholm on, in winter", () => {
    const before = { "news 1": "2027-01-10T05:30:00Z" };
    expect(news("2027-01-11T04:59:59Z", before)).toEqual([]);
    expect(news("2027-01-11T05:00:00Z", before)).toEqual(["news 1"]);
    // GitHub can start a run hours late.
    expect(news("2027-01-11T13:10:00Z", before)).toEqual(["news 1"]);
    expect(news("2027-01-11T23:00:00Z", { "news 1": "2027-01-11T13:10:00Z" })).toEqual([]);
    // One so late that it came after midnight does not take the place of that morning's.
    const night = { "news 1": "2027-01-11T02:00:00Z" };
    expect(news("2027-01-11T04:59:59Z", night)).toEqual([]);
    expect(news("2027-01-11T05:00:00Z", night)).toEqual(["news 1"]);
  });

  it("keeps to 6:00 in Stockholm in summer, and on the days the clocks change", () => {
    // One race, far from race week on all these days.
    const race = { ...first, race: "2027-12-05T13:00:00Z", qualifying: "2027-12-04T13:00:00Z" };
    const dueAt = (now: string, run: string) =>
      due({
        rounds: [race],
        stored: () => false,
        lastRun: (job) => (job === "news" ? new Date(run) : undefined),
        now: new Date(now),
      }).map(({ job }) => job);

    expect(dueAt("2027-07-15T03:59:59Z", "2027-07-14T04:00:00Z")).toEqual([]);
    expect(dueAt("2027-07-15T04:00:00Z", "2027-07-14T04:00:00Z")).toEqual(["news"]);
    // To summer time on 28 March, and back on 31 October: both at 01:00 UTC.
    expect(dueAt("2027-03-28T03:59:59Z", "2027-03-27T05:00:00Z")).toEqual([]);
    expect(dueAt("2027-03-28T04:00:00Z", "2027-03-27T05:00:00Z")).toEqual(["news"]);
    expect(dueAt("2027-10-31T04:59:59Z", "2027-10-30T04:00:00Z")).toEqual([]);
    expect(dueAt("2027-10-31T05:00:00Z", "2027-10-30T04:00:00Z")).toEqual(["news"]);
  });

  it("is for the next race only, from the start of the one before on", () => {
    const morning = after(second.race, -6 * 24 - 2);
    expect(Date.parse(first.race)).toBeLessThan(morning.getTime());
    expect(news(morning)).toEqual(["news 2"]);
    expect(news(after(first.race, -1))).toEqual(["news 1"]);
    expect(news(after(first.race, 0))).toEqual(["news 2"]);
  });

  it("is not made twice on a race day, for that race and for the next", () => {
    const morning = after(first.race, -4);
    expect(news(after(first.race, 3), { "news 1": morning })).toEqual([]);
    expect(news(after(first.race, 24), { "news 1": morning })).toEqual(["news 2"]);
  });

  it("does not keep race week from its news every twelve hours", () => {
    const run = after(first.race, -48);
    expect(news(after(first.race, -36.1), { "news 1": run })).toEqual([]);
    expect(news(after(first.race, -36), { "news 1": run })).toEqual(["news 1"]);
  });

  it("stops with the season's last race", () => {
    expect(news(after(rounds.at(-1)!.race, 0))).toEqual([]);
  });
});

describe("withoutOdds", () => {
  const without = (now: Date, stored: string[] = []) =>
    withoutOdds({ rounds, stored: (job, round) => stored.includes(`${job} ${round}`), now });

  it("names a race from 3 hours before it until its start, while it has no post_quali odds", () => {
    expect(without(after(first.race, -3.1))).toEqual([]);
    expect(without(after(first.race, -3))).toEqual([1]);
    expect(without(after(second.race, -1), ["post_quali 1"])).toEqual([2]);
    expect(without(after(first.race, 0))).toEqual([]);
  });

  it("does not name a race that has them", () => {
    expect(without(after(first.race, -1), ["post_quali 1"])).toEqual([]);
  });
});

describe("parseRuns", () => {
  const text = [
    "2027-03-10T10:00:00Z weather 1",
    "2027-03-11T10:00:00Z weather 1",
    "2027-03-10T11:00:00Z news 1",
    "2027-03-20T10:00:00Z weather 1",
    "2027-03-11T1",
    "",
  ].join("\n");
  const last = parseRuns(text, new Date("2027-03-12T00:00:00Z"));

  it("gives a job's last run, without those of a rehearsal at a later time", () => {
    expect(last("weather", 1)).toEqual(new Date("2027-03-11T10:00:00Z"));
    expect(last("news", 1)).toEqual(new Date("2027-03-10T11:00:00Z"));
  });

  it("knows no run of another round or job", () => {
    expect(last("weather", 2)).toBeUndefined();
    expect(last("results", 1)).toBeUndefined();
  });
});

// The later races after each result, from the third on (docs/work/PRA-62-later-races.md, AC-1 and AC-2).
describe("the odds of the later races", () => {
  const later = (now: Date, stored: string[] = []) =>
    outlookRounds({ rounds, stored: (job, round) => stored.includes(`${job} ${round}`), now });
  const from = (round: number) => rounds.map((r) => r.round).filter((r) => r >= round);
  const made = (list: number[]) => list.map((round) => `outlook ${round}`);
  const evening = after(third.race, 5);

  it("are due from the third result of the season on", () => {
    for (const n of [0, 1, 2]) {
      const now = after(rounds[Math.max(n, 1) - 1]!.race, 5);
      expect(later(now, THREE.slice(0, n)), `${n} results`).toEqual([]);
      expect(of("outlook", at(now, THREE.slice(0, n))), `${n} results`).toEqual([]);
    }
    expect(later(evening, THREE)).toEqual(from(4));
    expect(of("outlook", at(evening, THREE))).toEqual(["outlook 3"]);
  });

  it("count the races with a result, not the round's number", () => {
    const now = after(fourth.race, 5);
    expect(later(now, ["results 1", "results 4"])).toEqual([]);
    expect(later(now, ["results 1", "results 2", "results 4"])).toEqual(from(5));
  });

  it("are due until every one of them is made from the results stored now", () => {
    const all = [...THREE, ...made(from(4))];
    expect(later(evening, all)).toEqual([]);
    const today = { "results 3": evening, "news 3": after(third.race, -1) };
    expect(at(evening, all, today)).toEqual(["quali_laps 3", "replay 3"]);
    const without = all.filter((s) => s !== "outlook 5");
    expect(later(evening, without)).toEqual([5]);
    expect(of("outlook", at(evening, without))).toEqual(["outlook 3"]);
  });

  it("belong to the latest race with a result, also when one before it has none", () => {
    const now = after(rounds[4]!.race, 5);
    const stored = ["results 1", "results 2", "results 3", "results 5"];
    expect(later(now, stored)).toEqual(from(6));
    expect(of("outlook", at(now, stored))).toEqual(["outlook 5"]);
  });

  it("leave out a race whose race week has begun, from its Monday on", () => {
    const monday = Date.parse(`${fourth.race.slice(0, 10)}T00:00:00Z`) - 6 * 24 * 3_600_000;
    expect(new Date(monday).getUTCDay()).toBe(1);
    expect(later(new Date(monday - 1), THREE)).toEqual(from(4));
    expect(later(new Date(monday), THREE)).toEqual(from(5));
  });

  it("leave out a race that has its race-week odds", () => {
    expect(later(evening, [...THREE, "race_week 4"])).toEqual(from(5));
  });

  it("do not stand in for the race-week odds", () => {
    const stored = [...THREE, ...made(from(4))];
    const now = after(fourth.race, -5 * 24);
    expect(of("race_week", at(now, stored))).toEqual(["race_week 4"]);
    expect(of("practice", at(after(fourth.practice, 6), stored))).toEqual([]);
  });

  it("come after every other job but the pages' files", () => {
    const jobs = at(after(fourth.race, -5 * 24), THREE);
    expect(jobs).toContain("race_week 4");
    expect(jobs.filter((job) => !/^(quali_laps|replay) /.test(job)).at(-1)).toBe("outlook 3");
    expect(at(evening, THREE).slice(-3)).toEqual(["outlook 3", "quali_laps 3", "replay 3"]);
  });

  it("are not due after the last race", () => {
    const last = rounds.at(-1)!;
    expect(later(after(last.race, 5), [...THREE, `results ${last.round}`])).toEqual([]);
  });
});

// docs/work/PRA-72-replay-after-race.md, AC-1 to AC-3.
describe("the files of the qualifying and the replay page", () => {
  const laps = (now: Date, stored: string[] = []) => of("quali_laps", at(now, stored));
  const replay = (now: Date, stored: string[] = [], runs: Record<string, Date> = {}) =>
    of("replay", at(now, stored, runs));

  it("have the qualifying laps due two hours after qualifying, until the page has the round", () => {
    expect(laps(after(first.qualifying, 1.9))).toEqual([]);
    expect(laps(after(first.qualifying, 2))).toEqual(["quali_laps 1"]);
    expect(laps(after(first.race, 5), ["results 1"])).toEqual(["quali_laps 1"]);
    expect(laps(after(first.qualifying, 2), ["quali_laps 1"])).toEqual([]);
  });

  it("have the replay due once the result is stored, until the page has the round", () => {
    expect(replay(after(first.race, 5))).toEqual([]);
    expect(replay(after(first.race, 5), ["results 1"])).toEqual(["replay 1"]);
    expect(replay(after(first.race, 5), ["results 1", "replay 1"])).toEqual([]);
  });

  it("have the replay due again after each later look at the result", () => {
    const stored = ["results 1", "replay 1"];
    const runs = { "results 1": after(first.race, 5), "replay 1": after(first.race, 5.5) };
    expect(replay(after(first.race, 20), stored, runs)).toEqual([]);
    const again = { ...runs, "results 1": after(first.race, 19) };
    expect(replay(after(first.race, 20), stored, again)).toEqual(["replay 1"]);
  });

  it("are not due any more once the last look at the result is over", () => {
    const pages = (hours: number) => {
      const now = after(first.race, hours);
      return [...laps(now, ["results 1"]), ...replay(now, ["results 1"])];
    };
    expect(pages(83.9)).toEqual(["quali_laps 1", "replay 1"]);
    expect(pages(84)).toEqual([]);
  });

  it("come after every other job, oldest round first", () => {
    // Two races a day apart, as no season has them: round 1's files are still due at round 2's qualifying.
    const season = [first, { ...second, race: after(first.race, 24).toISOString() }];
    const stored = ["results 1", "results 2"];
    const jobs = at(after(first.race, 30), stored, {}, season);
    const pages = ["quali_laps 1", "replay 1", "replay 2"];
    expect(jobs.slice(-3)).toEqual(pages);
    expect(jobs.filter((job) => /^(quali_laps|replay) /.test(job))).toEqual(pages);
  });
});

describe("awaitedResults", () => {
  const awaited = (now: Date, stored: string[] = []) =>
    awaitedResults({ rounds, stored: (job, round) => stored.includes(`${job} ${round}`), now });
  const last = rounds.at(-1)!;

  it("is every race before the last one that has no result and can still get one in time", () => {
    const all = rounds.slice(0, -1).map(({ round }) => round);
    expect(awaited(after(first.race, 71.9))).toEqual(all);
    expect(awaited(after(first.race, 72))).toEqual(all.slice(1));
    expect(awaited(after(first.race, 5), ["results 1"])).toEqual(all.slice(1));
    expect(awaited(after(last.race, 5), THREE)).toEqual([]);
  });
});

describe("nextLook", () => {
  // Not the calendar's own times, which change when it is refreshed.
  const weekend = {
    ...first,
    practice: "2027-05-07T11:30:00Z",
    qualifying: "2027-05-08T14:00:00Z",
    race: "2027-05-09T13:00:00Z",
  };
  const week = ["race_week 1"];
  const PRACTICE = after(weekend.practice, 6);
  const QUALIFYING = after(weekend.qualifying, 2);
  const LAST_LOOK = after(weekend.race, -3);
  const RESULT = after(weekend.race, 3);
  const next = (
    now: Date,
    stored: string[] = week,
    runs: Record<string, Date> = {},
    season = [weekend],
  ) =>
    nextLook({
      rounds: season,
      stored: (job, round) => stored.includes(`${job} ${round}`),
      lastRun: (job, round) => runs[`${job} ${round}`],
      now,
    });
  const minutes = (from: Date, n: number) => after(from.toISOString(), n / 60);

  it("is the time at which a session's data is next due, in the day before it", () => {
    expect(next(after(weekend.practice, 6 - 25))).toBeUndefined();
    expect(next(after(weekend.practice, 6 - 23))).toEqual(PRACTICE);
    const practised = { "practice 1": PRACTICE };
    expect(next(minutes(PRACTICE, 60), week, practised)).toEqual(QUALIFYING);
    const qualified = { ...practised, "post_quali 1": QUALIFYING };
    expect(next(minutes(QUALIFYING, 20), week, qualified)).toEqual(LAST_LOOK);
    const looked = { ...practised, "post_quali 1": LAST_LOOK };
    expect(next(minutes(LAST_LOOK, 20), week, looked)).toEqual(RESULT);
  });

  it("is half an hour later when a session's data was not out, or its job failed", () => {
    expect(next(QUALIFYING)).toEqual(minutes(QUALIFYING, 30));
    expect(next(minutes(QUALIFYING, 42))).toEqual(minutes(QUALIFYING, 72));
    expect(next(RESULT)).toEqual(minutes(RESULT, 30));
  });

  it("is never for the news, the weather, the race-week odds or a later look at the result", () => {
    const now = after(weekend.race, -6 * 24);
    expect(at(now, [], {}, [weekend])).toEqual(["race_week 1", "weather 1", "news 1"]);
    expect(next(now, [])).toBeUndefined();
    const done = [...week, "results 1"];
    const fetched = { "results 1": RESULT };
    expect(at(minutes(RESULT, 60 * 13), done, fetched, [weekend])).toContain("results 1");
    expect(next(minutes(RESULT, 1), done, fetched)).toBeUndefined();
    expect(next(minutes(RESULT, 60 * 13), done, fetched)).toBeUndefined();
  });

  it("does not look again at a result that is stored, also when nobody knows since when", () => {
    expect(next(minutes(RESULT, 60), [...week, "results 1"])).toBeUndefined();
  });

  it("is the practice's time also while the race-week odds are missing, which it needs", () => {
    expect(next(after(weekend.practice, 6 - 23), [])).toEqual(PRACTICE);
    expect(at(PRACTICE, [], {}, [weekend])).not.toContain("practice 1");
    expect(next(PRACTICE, [])).toEqual(minutes(PRACTICE, 30));
  });

  it("is nothing between race weekends", () => {
    expect(next(new Date("2027-01-11T12:00:00Z"), [], {}, rounds)).toBeUndefined();
  });

  it("follows a session that was moved", () => {
    const earlier = { ...weekend, qualifying: "2027-05-08T10:00:00Z" };
    const now = after(weekend.race, -40);
    const practised = { "practice 1": PRACTICE };
    expect(next(now, week, practised)).toEqual(QUALIFYING);
    expect(next(now, week, practised, [earlier])).toEqual(new Date("2027-05-08T12:00:00Z"));
  });

  it("stops twelve hours after the race starts, as a cancelled race never gets a result", () => {
    const looked = { "post_quali 1": LAST_LOOK };
    expect(next(after(weekend.race, 11.4), week, looked)).toEqual(after(weekend.race, 11.9));
    expect(next(after(weekend.race, 11.5), week, looked)).toBeUndefined();
    expect(next(after(weekend.race, 100), week, looked)).toBeUndefined();
  });

  it("does not stop for the next race when the one before got no result", () => {
    const later = {
      ...second,
      practice: "2027-05-14T11:30:00Z",
      qualifying: "2027-05-15T14:00:00Z",
      race: "2027-05-16T13:00:00Z",
    };
    const now = after(later.qualifying, 1);
    expect(at(now, [...week, "race_week 2"], {}, [weekend, later])).toContain("results 1");
    expect(next(now, [...week, "race_week 2"], {}, [weekend, later])).toEqual(
      after(later.qualifying, 2),
    );
  });

  // Together with the workflow: a run takes ten minutes, and its wait ends after five hours at the latest or when a
  // newer one begins (.github/workflows/race-weekend.yml).
  describe("with a run only every nine hours", () => {
    const HOUR = 3_600_000;
    const RUN = HOUR / 6;
    /** When each session job is started first, and how many runs there are, in the week of the race and after it. */
    const simulate = (offset: number, { waits = true, out = {} as Record<string, Date> } = {}) => {
      const start = Date.parse(weekend.race) - 6 * 24 * HOUR;
      const end = start + 9 * 24 * HOUR;
      const runs: Record<string, Date> = {};
      const stored = new Set<string>();
      const log: [string, number][] = [];
      let scheduled = start + offset * HOUR;
      let woken = Infinity;
      let free = start;
      let count = 0;
      while (Math.min(scheduled, woken) < end) {
        const now = Math.max(Math.min(scheduled, woken), free);
        if (scheduled <= now) scheduled += 9 * HOUR;
        if (woken <= now) woken = Infinity;
        count += 1;
        for (const job of at(new Date(now), [...stored], runs, [weekend])) {
          const isOut = now >= (out[job]?.getTime() ?? 0);
          log.push([job, now]);
          if (!isOut) continue;
          runs[job] = new Date(now);
          stored.add(job);
        }
        free = now + RUN;
        const wake = next(new Date(free), [...stored], runs);
        woken = wake && waits ? Math.min(wake.getTime(), free + 5 * HOUR) : Infinity;
      }
      /** Minutes from `time` to the first start of the job from then on. */
      const late = (job: string, time: Date) =>
        (log.find(([j, t]) => j === job && t >= time.getTime())![1] - time.getTime()) / 60_000;
      return { late, log, count };
    };
    const offsets = Array.from({ length: 18 }, (_, i) => i / 2);

    it("starts every session's job within the hour", () => {
      for (const offset of offsets) {
        const { late, count } = simulate(offset);
        const of = [
          late("practice 1", PRACTICE),
          late("post_quali 1", QUALIFYING),
          late("post_quali 1", LAST_LOOK),
          late("results 1", RESULT),
        ];
        // 40: a run was going, had not seen the job due, and looks again half an hour after its end.
        expect(Math.max(...of), `offset ${offset}: ${of}`).toBeLessThanOrEqual(40);
        expect(of.filter((m) => m === 0).length, `offset ${offset}: ${of}`).toBeGreaterThan(2);
        expect(count).toBeLessThan(60);
      }
    });

    it("would miss the last look before the race if no run waited", () => {
      const missed = offsets.filter((offset) => {
        const { log } = simulate(offset, { waits: false });
        return !log.some(([job, t]) => job === "post_quali 1" && t >= LAST_LOOK.getTime());
      });
      expect(missed.length).toBeGreaterThan(offsets.length / 2);
    });

    it("gets data that is published late within half an hour and a run", () => {
      const results = after(weekend.race, 7.2);
      for (const offset of offsets)
        expect(
          simulate(offset, { out: { "results 1": results } }).late("results 1", results),
        ).toBeLessThanOrEqual(40);
    });

    it("comes to an end when the race is cancelled", () => {
      const never = { out: { "results 1": new Date("2028-01-01") } };
      for (const offset of offsets) {
        const { log } = simulate(offset, never);
        const end = after(weekend.race, 12).getTime();
        const later = log.filter(([, t]) => t > end).map(([, t]) => t);
        expect(new Set(later).size).toBeLessThanOrEqual(7);
      }
    });
  });
});

describe("due.ts", () => {
  const NOW = after(first.race, -5 * 24).toISOString();
  const NEWS = {
    NEWS_LLM_BASE_URL: "https://llm.example/v1",
    NEWS_LLM_MODEL: "some-model",
    NEWS_LLM_API_KEY: "secret-key",
  };
  const folder = (source: string, files: Record<string, string> = {}) => {
    const cwd = mkdtempSync(path.join(tmpdir(), "due-"));
    const schedule = { season: 2027, rounds: rounds.map((r) => ({ ...r, source })) };
    const all = { "data/schedule/2027.json": JSON.stringify(schedule), ...files };
    for (const [file, body] of Object.entries(all)) {
      mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
      writeFileSync(path.join(cwd, file), body);
    }
    return (args: string[], env: Record<string, string> = NEWS) =>
      spawnSync("bun", [path.resolve("scripts/weekend/due.ts"), ...args], {
        cwd,
        encoding: "utf8",
        env: { PATH: process.env["PATH"], ...env },
      });
  };

  it("prints one job per line, and nothing else", () => {
    const { status, stdout, stderr } = folder("jolpica")(["--now", NOW]);
    expect(stdout).toBe("race_week 1\nweather 1\nnews 1\n");
    expect(stderr).toBe("");
    expect(status).toBe(0);
  });

  it("reads what is stored and what auto.sh wrote down", () => {
    const run = folder("jolpica", {
      "data/weekends/2027-01/race_week.json": "{}",
      ".weekend-runs.local": `${NOW} race_week 1\n${NOW} weather 1\n`,
    });
    expect(run(["--now", NOW]).stdout).toBe("news 1\n");
  });

  it("leaves news out without a key, and says so only when news is due", () => {
    const run = folder("jolpica");
    const { status, stdout, stderr } = run(["--now", NOW], {});
    expect(stdout).toBe("race_week 1\nweather 1\n");
    expect(stderr).toContain("no news: ");
    expect(status).toBe(0);
    const quiet = folder("jolpica")(["--now", "2027-01-11T12:00:00Z"], {});
    expect([quiet.status, quiet.stdout]).toEqual([0, ""]);
    expect(quiet.stderr).toContain("no news: ");
    const made = folder("jolpica", { ".weekend-runs.local": "2027-01-11T05:10:00Z news 1\n" });
    expect(made(["--now", "2027-01-11T12:00:00Z"], {}).stderr).toBe("");
  });

  it("with --late, prints the races about to start without post_quali odds", () => {
    const now = ["--late", "--now", after(first.race, -1).toISOString()];
    const { status, stdout, stderr } = folder("jolpica")(now, {});
    expect([status, stdout, stderr]).toEqual([0, "1\n", ""]);
    const odds = { "data/weekends/2027-01/post_quali.json": "{}" };
    expect(folder("jolpica", odds)(now, {}).stdout).toBe("");
  });

  it("with --next, prints when the next session's data is due", () => {
    const practice = after(first.practice, 6);
    const files = { "data/weekends/2027-01/race_week.json": "{}" };
    const next = (hours: number, more = {}) => {
      const now = ["--next", "--now", after(first.practice, hours).toISOString()];
      const { status, stdout, stderr } = folder("jolpica", { ...files, ...more })(now, {});
      expect([status, stderr]).toEqual([0, ""]);
      return stdout;
    };
    expect(next(0)).toBe(`${practice.toISOString()}\n`);
    expect(next(-60)).toBe("");
    const done = { ".weekend-runs.local": `${practice.toISOString()} practice 1\n` };
    expect(next(6.5)).toBe(`${after(first.practice, 7).toISOString()}\n`);
    expect(next(6.5, done)).not.toContain(after(first.practice, 7).toISOString());
  });

  it("with --awaited, prints the races whose result the next race's odds still wait for", () => {
    const waits = (hours: number, files = {}) => {
      const now = ["--awaited", "--now", after(first.race, hours).toISOString()];
      const { status, stdout, stderr } = folder("jolpica", files)(now, {});
      expect([status, stderr]).toEqual([0, ""]);
      return stdout.split("\n").includes("1");
    };
    expect(waits(50)).toBe(true);
    expect(waits(50, { "data/weekends/2027-01/results.json": "{}" })).toBe(false);
    expect(waits(72)).toBe(false);
  });

  it("with --outlook, prints the later races that need new odds, until they are made from these results", () => {
    const now = ["--now", after(third.race, 5).toISOString()];
    const raced = [1, 2, 3].map((round) => ({
      dir: weekendDir(2027, round),
      files: { results: { round, race: [] } },
    }));
    const results = Object.fromEntries(
      raced.map(({ dir, files }) => [
        `data/weekends/${dir}/results.json`,
        JSON.stringify(files.results),
      ]),
    );
    const mark = resultsMark(raced);
    const made = (of: string) =>
      Object.fromEntries(
        rounds
          .slice(3)
          .map((r) => [
            `data/weekends/${weekendDir(2027, r.round)}/outlook.json`,
            JSON.stringify({ results: of, request: {} }),
          ]),
      );
    const later = rounds
      .slice(3)
      .map((r) => `${r.round}\n`)
      .join("");
    const { status, stdout, stderr } = folder("jolpica", results)(["--outlook", ...now], {});
    expect([status, stdout, stderr]).toEqual([0, later, ""]);
    const upToDate = folder("jolpica", { ...results, ...made(mark) });
    expect(upToDate(["--outlook", ...now], {}).stdout).toBe("");
    expect(upToDate(now, {}).stdout).toBe("results 3\nquali_laps 3\nreplay 3\n");
    const corrected = folder("jolpica", { ...results, ...made("0123456789abcdef") });
    expect(corrected(["--outlook", ...now], {}).stdout).toBe(later);
    expect(corrected(now, {}).stdout).toBe("results 3\noutlook 3\nquali_laps 3\nreplay 3\n");
  });

  it("asks for a page's file until this season's round is in the page's index, shown or left out", () => {
    const index = (races: object[], left_out: object[] = []) => JSON.stringify({ races, left_out });
    const pages = (quali: string, replay: string) => {
      const run = folder("jolpica", {
        "data/weekends/2027-01/results.json": "{}",
        "public/data/quali/index.json": quali,
        "data/replay/index.json": replay,
      });
      const { status, stdout } = run(["--now", after(first.race, 5).toISOString()], {});
      expect(status).toBe(0);
      return stdout.split("\n").filter((line) => /^(quali_laps|replay) /.test(line));
    };
    const ours = { season: 2027, round: 1 };
    const others = [
      { season: 2026, round: 1 },
      { season: 2027, round: 2 },
    ];
    expect(pages(index(others), index(others))).toEqual(["quali_laps 1", "replay 1"]);
    expect(pages(index([ours]), index(others))).toEqual(["replay 1"]);
    expect(pages(index(others), index(others, [ours]))).toEqual(["quali_laps 1"]);
  });

  it("warns when the start of a race it works for is an estimate", () => {
    const { stdout, stderr } = folder("estimate 2025")(["--now", NOW]);
    expect(stdout).toContain("race_week 1\n");
    expect(stderr).toBe(
      `warning: round 1's start, ${first.race}, is an estimate (estimate 2025)\n`,
    );
  });

  it("refuses what it cannot read", () => {
    for (const args of [["--now", "Sunday"], ["--round", "1"], ["now"], ["--late", "--next"]]) {
      const { status, stdout, stderr } = folder("jolpica")(args);
      expect(status).toBe(2);
      expect(stdout).toBe("");
      expect(stderr).toContain("usage: ");
    }
  });
});
