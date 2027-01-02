import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { ModelRequest } from "@/lib/data/export";
import { pointsFor } from "@/lib/results-core";

// docs/work/PRA-62-later-races.md, AC-1 and AC-2, with the commands as after-result.sh runs them and the site's own
// season: the third stored result makes the later races due, storing their odds ends that, and a corrected result starts
// it again. Rounds 1 to 3 have been raced, whenever this test runs; rounds 4 to 24 are far away.
const LATER = Array.from({ length: 21 }, (_, i) => i + 4);
const MODEL = "actors/f1-model/out";

let cwd: string;
const at = (file: string) => path.join(cwd, file);
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const write = (file: string, body: unknown) => {
  mkdirSync(path.dirname(at(file)), { recursive: true });
  writeFileSync(at(file), JSON.stringify(body));
  return file;
};
const run = (script: string, ...args: string[]) =>
  spawnSync("bun", [path.resolve("scripts/weekend", script), ...args], {
    cwd,
    encoding: "utf8",
    env: { PATH: process.env["PATH"] },
  });
const lines = (text: string) => text.split("\n").filter(Boolean);
const preSeason = (round: number): ModelRequest =>
  json(`data/model-requests/pre_season/2027-${round}-pre_season.json`);

/** A round's result, with its sprint if it has one: the drivers in the order of its request, the last of them out if so asked. */
const storeResult = (round = 1, lastIsOut = false) => {
  const finish = (session: "race" | "sprint") =>
    preSeason(round).drivers.map((d, i, { length }) => {
      const out = lastIsOut && i === length - 1;
      return {
        driver_code: d.driver_code,
        grid: i + 1,
        finish_position: out ? null : i + 1,
        status: out ? "dnf" : "finished",
        points: pointsFor(session, i + 1),
      };
    });
  const races = json("public/data/races.json") as { round: number; is_sprint: boolean }[];
  const file = write("in/results.json", {
    season: 2027,
    round,
    race: finish("race"),
    ...(races.find((r) => r.round === round)!.is_sprint && { sprint: finish("sprint") }),
  });
  const { status, stderr } = run("store.ts", "--round", `${round}`, `results=${file}`);
  expect(stderr).toBe("");
  expect(status).toBe(0);
};
/** What the model leaves behind after `publish` and `sim-export` for these rounds. */
const model = (rounds: number[]) => {
  const generated_at = new Date().toISOString();
  for (const round of rounds) {
    const name = `2027-${round}-race_week.json`;
    write(`${MODEL}/requests/${name}`, { ...preSeason(round), stage: "race_week", generated_at });
    const settings = json(`data/sim/2027-${round}-pre_season.json`);
    write(`${MODEL}/sim/${name}`, { ...settings, stage: "race_week", generated_at });
  }
};
const outlookAfter = (round: number, ...args: (string | number)[]) =>
  run("outlook.ts", "--round", `${round}`, ...args.map(String));
const outlook = (...args: (string | number)[]) => outlookAfter(1, ...args);
const dueJobs = () => lines(run("due.ts").stdout);
const dueRounds = () => lines(run("due.ts", "--outlook").stdout).map(Number);

beforeEach(() => {
  cwd = mkdtempSync(path.join(tmpdir(), "outlook-"));
  for (const dir of ["data", "actors/f1-model"]) mkdirSync(at(dir), { recursive: true });
  for (const dir of [
    "data/app-export",
    "data/climate",
    "data/model-requests",
    "data/tracks",
    "actors/f1-model/calendar_2027.csv",
  ])
    symlinkSync(path.resolve(dir), at(dir));
  for (const dir of ["public/data", "data/sim"]) cpSync(dir, at(dir), { recursive: true });
  const { season, rounds } = json("data/schedule/2027.json") as {
    season: number;
    rounds: { round: number; practice: string; qualifying: string; race: string }[];
  };
  const year = (time: string, round: number) => time.replace("2027", round <= 3 ? "2026" : "2099");
  write("data/schedule/2027.json", {
    season,
    rounds: rounds.map((r) => ({
      ...r,
      practice: year(r.practice, r.round),
      qualifying: year(r.qualifying, r.round),
      race: year(r.race, r.round),
      source: "jolpica",
    })),
  });
});

describe("outlook.ts", () => {
  it("ends what the third stored result makes due, until a result is corrected", () => {
    for (const round of [1, 2]) {
      storeResult(round);
      expect(dueRounds(), `after round ${round}`).toEqual([]);
    }
    storeResult(3);
    expect(dueJobs()).toContain("outlook 3");
    expect(dueRounds()).toEqual(LATER);

    model(LATER);
    const before = dueJobs();
    const first = outlookAfter(3, ...LATER);
    expect(first.stderr).toBe("");
    expect(first.status).toBe(0);
    expect(first.stdout).toContain("wrote data/weekends/2027-24/outlook.json\n");
    expect(dueRounds()).toEqual([]);
    expect(dueJobs()).toEqual(before.filter((job) => job !== "outlook 3"));
    const odds = json(at("public/data/predictions.json")) as { race_id: string; stage: string }[];
    const races = new Set(odds.filter((p) => p.stage === "race_week").map((p) => p.race_id));
    expect(races.size).toBe(LATER.length);
    expect(outlookAfter(3, ...LATER).stdout).toBe("no change\n");

    storeResult(3, true);
    expect(dueRounds()).toEqual(LATER);
  }, 60_000);

  it("is refused for a round that is not the latest one with a result", () => {
    storeResult();
    write("data/weekends/2027-02/results.json", json(at("data/weekends/2027-01/results.json")));
    model([4]);
    const { status, stderr } = outlook(4);
    expect(status).toBe(1);
    expect(stderr).toMatch(/round 2 has a result too/);
    expect(existsSync(at("data/weekends/2027-04"))).toBe(false);
  });

  it("--dry-run writes nothing", () => {
    storeResult();
    model([4, 5]);
    const { status, stdout } = outlook("--dry-run", 4, 5);
    expect(status).toBe(0);
    expect(stdout).toContain("would write data/weekends/2027-04/outlook.json\n");
    expect(existsSync(at("data/weekends/2027-04"))).toBe(false);
  });

  it("needs the result, the rounds after it, and all their files", () => {
    model([4]);
    const early = outlook(4);
    expect(early.status).toBe(1);
    expect(early.stderr).toMatch(/round 1 has no result on the site/);
    storeResult();
    for (const rounds of [[], [1], [4, 1], ["two"]]) {
      const { status, stderr } = outlook(...rounds);
      expect(status).toBe(2);
      expect(stderr).toMatch(/needs the rounds after 1 to store odds for/);
    }
    const missing = outlook(4, 5);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/2027-5-race_week\.json/);
    expect(existsSync(at("data/weekends/2027-04"))).toBe(false);
  });
});
