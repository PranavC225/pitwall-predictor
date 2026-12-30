import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { due, parseRuns, withoutOdds, type DueInput, type Job } from "@/lib/data/due";
import { parseSchedule } from "@/lib/data/schedule";

// What scripts/weekend/auto.sh does at which time (docs/work/PRA-59-static-race-weekends.md, AC-12).
const { rounds } = parseSchedule(JSON.parse(readFileSync("data/schedule/2027.json", "utf8")));
const first = rounds[0]!;
const second = rounds[1]!;
const after = (time: string, hours: number) => new Date(Date.parse(time) + hours * 3_600_000);

/** The jobs due at `now`, as "<job> <round>"; `stored` and `runs` are written the same way. */
const at = (now: Date, stored: string[] = [], runs: Record<string, Date> = {}) => {
  const input: DueInput = {
    rounds,
    stored: (job, round) => stored.includes(`${job} ${round}`),
    lastRun: (job, round) => runs[`${job} ${round}`],
    now,
  };
  return due(input).map(({ job, round }) => `${job} ${round}`);
};
const of = (job: Job, list: string[]) => list.filter((d) => d.startsWith(`${job} `));

describe("due", () => {
  it("has nothing to do before race week", () => {
    expect(at(after(first.race, -6 * 24 - 1))).toEqual([]);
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
    expect(both(0)).toEqual([]);
  });

  it("does the round before first, and the odds in the order they are made", () => {
    const now = after(second.qualifying, 2);
    expect(at(now, ["results 1"])).toEqual(["race_week 2", "post_quali 2", "weather 2", "news 2"]);
    expect(at(now)[0]).toBe("results 1");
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
    expect(run(["--now", after(first.race, -30 * 24).toISOString()], {}).stderr).toBe("");
  });

  it("with --late, prints the races about to start without post_quali odds", () => {
    const now = ["--late", "--now", after(first.race, -1).toISOString()];
    const { status, stdout, stderr } = folder("jolpica")(now, {});
    expect([status, stdout, stderr]).toEqual([0, "1\n", ""]);
    const odds = { "data/weekends/2027-01/post_quali.json": "{}" };
    expect(folder("jolpica", odds)(now, {}).stdout).toBe("");
  });

  it("warns when the start of a race it works for is an estimate", () => {
    const { stdout, stderr } = folder("estimate 2025")(["--now", NOW]);
    expect(stdout).toContain("race_week 1\n");
    expect(stderr).toBe(
      `warning: round 1's start, ${first.race}, is an estimate (estimate 2025)\n`,
    );
  });

  it("refuses what it cannot read", () => {
    for (const args of [["--now", "Sunday"], ["--round", "1"], ["now"]]) {
      const { status, stdout, stderr } = folder("jolpica")(args);
      expect(status).toBe(2);
      expect(stdout).toBe("");
      expect(stderr).toContain("usage: ");
    }
  });
});
