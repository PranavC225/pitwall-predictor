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

// The commands the race-weekend scripts run, with a stand-in for docker that only writes them down
// (docs/work/PRA-59-static-race-weekends.md, AC-7). What the commands do is tested where they live.
// A command that contains FAIL_ON fails with FAIL_WITH; a ";" in it is the command's end. LATER is the rounds that
// need new odds after a result, AWAITED those whose missing result the next race's odds still wait for.
const DOCKER = `#!/usr/bin/env bash
[[ "$1 $2 $3 $4 $5 $6 $7 $8 $9" == "compose run --rm -T dev timeout -k 60 1h" ]] ||
  { echo "unexpected: docker $*" >&2; exit 99; }
shift 9
printf '%s: %s\\n' "$(basename "$PWD")" "$*" >> "$LOG"
if [[ -n "\${FAIL_ON:-}" && "$*;" == *"$FAIL_ON"* ]]; then exit "$FAIL_WITH"; fi
if [[ -n "\${NO_GRID:-}" && "$*" == *"publish --season 2027 --stage post_quali --round 2"* ]]; then
  mkdir -p out/requests && touch out/requests/2027-2-post_quali.provisional
fi
if [[ "$*" == *"due.ts --outlook"* ]]; then printf '%s\\n' \${LATER:-}; fi
if [[ "$*" == *"due.ts --awaited"* ]]; then printf '%s\\n' \${AWAITED:-}; fi
`;

let root: string;
beforeEach(() => {
  root = path.join(mkdtempSync(path.join(tmpdir(), "scripts-")), "app");
  for (const dir of ["bin", "actors/f1-model", "actors/f1-collector"])
    mkdirSync(path.join(root, dir), { recursive: true });
  cpSync("scripts/weekend", path.join(root, "scripts/weekend"), { recursive: true });
  writeFileSync(path.join(root, "bin/docker"), DOCKER, { mode: 0o755 });
});
/** The collector holds round N's result. */
const collected = (round: string) => {
  const dir = path.join(root, "actors/f1-collector/data/parquet/jolpica/results");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, `2027-${round}.parquet`), "");
};
/** The site has round N's result. */
const onTheSite = (round: string) => {
  const dir = path.join(root, `data/weekends/2027-${round}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "results.json"), "{}");
};
const withEnv = () => writeFileSync(path.join(root, "actors/f1-model/.env"), "INGEST_URL=x\n");
const run = (script: string, args: string[], env: Record<string, string> = {}) => {
  const log = path.join(root, "log");
  const { status, stderr, stdout } = spawnSync(
    "bash",
    [path.join(root, "scripts/weekend", script), ...args],
    {
      encoding: "utf8",
      env: { PATH: `${path.join(root, "bin")}:${process.env["PATH"]}`, LOG: log, ...env },
    },
  );
  const commands = existsSync(log) ? readFileSync(log, "utf8").trimEnd().split("\n") : [];
  return { status, stderr, stdout, commands };
};

const COLLECT = "f1-collector: python -m pitwall_collect collect --season 2027";
const MODEL = "f1-model: python -m pitwall_model";
const STORE = "app: bun scripts/weekend/store.ts";
const TIMES = "app: bun scripts/weekend/schedule.ts";
const OUT = "actors/f1-model/out";

describe("race-week.sh", () => {
  it("collects up to the race before, then stores the odds and the simulator's settings", () => {
    collected("01");
    const { status, commands } = run("race-week.sh", ["--round", "2"]);
    expect(commands).toEqual([
      COLLECT,
      `${COLLECT} --round 1 --refresh`,
      TIMES,
      `${MODEL} publish --season 2027 --stage race_week --round 2 --dry-run`,
      `${MODEL} sim-export --season 2027 --stage race_week --round 2 --out out/sim`,
      `${STORE} --round 2 race_week=${OUT}/requests/2027-2-race_week.json ` +
        `sim=${OUT}/sim/2027-2-race_week.json`,
    ]);
    expect(status).toBe(0);
  });

  it("collects nothing before round 1", () => {
    const { commands } = run("race-week.sh", ["--round", "1"]);
    expect(commands.map((c) => c.split(" ")[0])).toEqual([
      "app:",
      "f1-model:",
      "f1-model:",
      "app:",
    ]);
  });

  const AWAITED = "app: bun scripts/weekend/due.ts --awaited";
  const AGAIN = `${COLLECT} --round 1 --refresh`;
  // The collector says so itself, or it has the race without a result.
  const NO_RESULT = {
    "not out yet": { FAIL_ON: "--round 1 --refresh;", FAIL_WITH: "75" },
    none: {},
  };

  it.each(Object.entries(NO_RESULT))(
    "exits 75 while the result of the race before is awaited (%s)",
    (_, env) => {
      const args = ["--round", "2", "--now", "2027-03-16T12:00:00Z"];
      // Round 12 must not count as round 1, nor 1 as 11.
      const { status, stderr, commands } = run("race-week.sh", args, { ...env, AWAITED: "1 12" });
      expect(status).toBe(75);
      expect(stderr).toMatch(/round 1 has no result/);
      expect(commands.slice(1)).toEqual([AGAIN, `${AWAITED} --now 2027-03-16T12:00:00Z`]);
    },
  );

  it.each(Object.entries(NO_RESULT))(
    "goes on with a warning once the result of the race before is not awaited any more (%s)",
    (_, env) => {
      const { status, stderr, commands } = run("race-week.sh", ["--round", "2"], {
        ...env,
        AWAITED: "2 11 12",
      });
      expect(stderr).toMatch(/warning: round 1 has no result/);
      expect(commands.slice(1, 5)).toEqual([
        AGAIN,
        AWAITED,
        TIMES,
        `${MODEL} publish --season 2027 --stage race_week --round 2 --dry-run`,
      ]);
      expect(status).toBe(0);
    },
  );

  it("uses the result it has when the race before cannot be collected again yet", () => {
    collected("01");
    const { status, commands } = run("race-week.sh", ["--round", "2"], NO_RESULT["not out yet"]);
    expect(commands).not.toContain(AWAITED);
    expect(status).toBe(0);
  });

  it("stops when collecting the race before fails for another reason", () => {
    collected("01");
    const env = { FAIL_ON: "--round 1 --refresh;", FAIL_WITH: "1" };
    const { status, commands } = run("race-week.sh", ["--round", "2"], env);
    expect(status).toBe(1);
    expect(commands.at(-1)).toBe(AGAIN);
  });

  it("goes on without an earlier race that has no result, with a warning", () => {
    collected("02");
    const env = { FAIL_ON: "--season 2027;", FAIL_WITH: "75" };
    const { status, stderr, commands } = run("race-week.sh", ["--round", "3"], env);
    expect(status).toBe(0);
    expect(stderr).toMatch(/warning: a finished race has no data yet/);
    expect(commands).toContain(
      `${MODEL} publish --season 2027 --stage race_week --round 3 --dry-run`,
    );
  });

  it("stops when the races before cannot be collected", () => {
    collected("01");
    const env = { FAIL_ON: "--season 2027;", FAIL_WITH: "1" };
    const { status, commands } = run("race-week.sh", ["--round", "2"], env);
    expect(status).toBe(1);
    expect(commands).toEqual([COLLECT]);
  });
});

describe("after-result.sh", () => {
  const DUE = "app: bun scripts/weekend/due.ts --outlook";
  const STORE_ALL = "app: bun scripts/weekend/outlook.ts";
  const LATER = { LATER: "3 4" };
  beforeEach(() => {
    collected("01");
    onTheSite("01");
  });

  it("collects up to the race itself, then stores new odds for every later race at once", () => {
    const { status, commands } = run("after-result.sh", ["--round", "1"], LATER);
    expect(commands).toEqual([
      COLLECT,
      DUE,
      `${MODEL} publish --season 2027 --stage race_week --round 3 --round 4 --dry-run`,
      `${MODEL} sim-export --season 2027 --stage race_week --round 3 --round 4 --out out/sim`,
      `${STORE_ALL} --round 1 3 4`,
    ]);
    expect(status).toBe(0);
  });

  it("passes on --now and --dry-run", () => {
    const now = "2027-03-08T06:00:00Z";
    const { commands } = run("after-result.sh", ["--round", "1", "--now", now, "--dry-run"], LATER);
    expect(commands[0]).toBe(`${COLLECT} --today 2027-03-08`);
    expect(commands[1]).toBe(`${DUE} --now ${now}`);
    expect(commands.at(-1)).toBe(`${STORE_ALL} --round 1 --now ${now} --dry-run 3 4`);
  });

  it("makes nothing when no later race needs new odds", () => {
    const { status, stdout, commands } = run("after-result.sh", ["--round", "1"]);
    expect(commands).toEqual([COLLECT, DUE]);
    expect(stdout).toMatch(/no later race needs new odds/);
    expect(status).toBe(0);
  });

  it("leaves it to the latest round's own run once a later round has a result", () => {
    onTheSite("02");
    const { status, stdout, commands } = run("after-result.sh", ["--round", "1"], LATER);
    expect(stdout).toMatch(/round 2 has a result too/);
    expect(commands).toEqual([]);
    // auto.sh can come here right after round 2's result: nothing went wrong.
    expect(status).toBe(0);
  });

  it("exits 75 while the site or the collector has no result of the race", () => {
    const site = run("after-result.sh", ["--round", "2"], LATER);
    expect(site.status).toBe(75);
    expect(site.stderr).toMatch(/the site has no result of round 2/);
    onTheSite("02");
    const collector = run("after-result.sh", ["--round", "2"], LATER);
    expect(collector.status).toBe(75);
    expect(collector.stderr).toMatch(/nothing is made without round 2/);
    expect(collector.commands).toEqual([COLLECT]);
  });

  it.each([
    ["due.ts", 2],
    ["publish", 3],
    ["sim-export", 4],
    ["outlook.ts", 5],
  ])("stops when %s fails", (command, steps) => {
    const env = { ...LATER, FAIL_ON: command, FAIL_WITH: "1" };
    const { status, commands } = run("after-result.sh", ["--round", "1"], env);
    expect(status).toBe(1);
    expect(commands).toHaveLength(steps);
  });

  it("is not for the Lovable app", () => {
    withEnv();
    const { status, commands } = run("after-result.sh", ["--round", "1", "--lovable"], LATER);
    expect(status).toBe(2);
    expect(commands).toEqual([]);
  });
});

describe("quali-laps.sh", () => {
  const LAPS = "f1-collector: python -m pitwall_collect telemetry --season 2027";
  const EXPORT = `${MODEL} quali-export --season 2027`;

  it("collects the round before its race and the laps, then makes the qualifying page's file", () => {
    const { status, commands } = run("quali-laps.sh", ["--round", "2"]);
    expect(commands).toEqual([
      `${COLLECT} --round 2 --before-race --refresh`,
      `${LAPS} --round 2 --refresh`,
      `${EXPORT} --round 2`,
    ]);
    expect(status).toBe(0);
  });

  it.each([
    ["the site", onTheSite],
    ["the collector", collected],
  ])("keeps the result that %s has", (_, hold) => {
    hold("02");
    const { commands } = run("quali-laps.sh", ["--round", "2"]);
    expect(commands[0]).toBe(`${COLLECT} --round 2 --refresh`);
    expect(commands).toHaveLength(3);
  });

  it("passes the day of --now on", () => {
    const { commands } = run("quali-laps.sh", ["--round", "2", "--now", "2027-03-20T20:00:00Z"]);
    expect(commands.at(-1)).toBe(`${EXPORT} --round 2 --today 2027-03-20`);
  });

  it.each([
    ["--before-race", 1],
    ["quali-export", 3],
  ])("exits 75 while %s says that not all is out yet", (command, steps) => {
    const { status, commands } = run("quali-laps.sh", ["--round", "2"], {
      FAIL_ON: command,
      FAIL_WITH: "75",
    });
    expect(status).toBe(75);
    expect(commands).toHaveLength(steps);
  });

  it("stops when the laps cannot be collected", () => {
    const { status, commands } = run("quali-laps.sh", ["--round", "2"], {
      FAIL_ON: "telemetry",
      FAIL_WITH: "1",
    });
    expect(status).toBe(1);
    expect(commands).toHaveLength(2);
  });
});

describe("replay.sh", () => {
  const EXPORT = `${MODEL} replay-export --season 2027`;

  it("collects the race again and those before it, then makes the replay page's file", () => {
    collected("01");
    onTheSite("01");
    const { status, commands } = run("replay.sh", ["--round", "1"]);
    expect(commands).toEqual([`${COLLECT} --round 1 --refresh`, COLLECT, `${EXPORT} --round 1`]);
    expect(status).toBe(0);
  });

  it("passes the day of --now on", () => {
    collected("01");
    onTheSite("01");
    const { commands } = run("replay.sh", ["--round", "1", "--now", "2027-03-15T06:00:00Z"]);
    expect(commands.slice(1)).toEqual([
      `${COLLECT} --today 2027-03-15`,
      `${EXPORT} --round 1 --today 2027-03-15`,
    ]);
  });

  it("exits 75 while the site has no result of the race", () => {
    const { status, stderr, commands } = run("replay.sh", ["--round", "1"]);
    expect(status).toBe(75);
    expect(stderr).toMatch(/the site has no result of round 1/);
    expect(commands).toEqual([]);
  });

  it("exits 75 while the race has no laps yet", () => {
    collected("01");
    onTheSite("01");
    const env = { FAIL_ON: "replay-export", FAIL_WITH: "75" };
    const { status, commands } = run("replay.sh", ["--round", "1"], env);
    expect(status).toBe(75);
    expect(commands).toHaveLength(3);
  });
});

describe.each([
  ["quali-laps.sh", "public/data/quali/2027-01.json"],
  ["replay.sh", "data/replay/2027-01.json"],
])("%s", (script, file) => {
  beforeEach(() => {
    collected("01");
    onTheSite("01");
  });

  it("makes no file on a dry run, and says which one it would make", () => {
    const { status, stdout, commands } = run(script, ["--round", "1", "--dry-run"]);
    expect(stdout).toContain(file);
    expect(commands.filter((c) => c.startsWith("f1-model"))).toEqual([]);
    expect(commands).not.toEqual([]);
    expect(status).toBe(0);
  });

  it("is not for the Lovable app", () => {
    withEnv();
    const { status, commands } = run(script, ["--round", "1", "--lovable"]);
    expect(status).toBe(2);
    expect(commands).toEqual([]);
  });
});

describe("after-practice.sh", () => {
  it("collects up to the practice day, then makes the race_week odds again", () => {
    collected("01");
    const { status, commands } = run("after-practice.sh", ["--round", "2"]);
    expect(commands).toEqual([
      COLLECT,
      `${COLLECT} --round 2 --after-practice --refresh`,
      TIMES,
      `${MODEL} publish --season 2027 --stage race_week --round 2 --dry-run`,
      `${MODEL} sim-export --season 2027 --stage race_week --round 2 --out out/sim`,
      `${STORE} --round 2 race_week=${OUT}/requests/2027-2-race_week.json ` +
        `sim=${OUT}/sim/2027-2-race_week.json`,
    ]);
    expect(status).toBe(0);
  });

  it("starts with the practice day in round 1", () => {
    const { commands } = run("after-practice.sh", ["--round", "1"]);
    expect(commands[0]).toBe(`${COLLECT} --round 1 --after-practice --refresh`);
  });

  it("does not wait for the result of a cancelled race", () => {
    const env = { FAIL_ON: "--season 2027;", FAIL_WITH: "75" };
    const { status, stderr, commands } = run("after-practice.sh", ["--round", "2"], env);
    expect(status).toBe(0);
    expect(stderr).toMatch(/warning: a finished race has no data yet/);
    expect(commands.at(-1)).toContain(`${STORE} --round 2 race_week=`);
  });

  it("exits 75 while OpenF1 does not have the drivers yet", () => {
    const env = { FAIL_ON: "--after-practice", FAIL_WITH: "75" };
    const { status, commands } = run("after-practice.sh", ["--round", "1"], env);
    expect(status).toBe(75);
    expect(commands).toHaveLength(1);
  });
});

describe("a race that the site has and the collector does not", () => {
  it.each(["race-week.sh", "after-practice.sh", "after-quali.sh"])(
    "%s makes no odds without it, and exits 75",
    (script) => {
      for (const round of ["01", "02"]) onTheSite(round);
      collected("02");
      const { status, stderr, commands } = run(script, ["--round", "3"]);
      expect(status).toBe(75);
      expect(stderr).toMatch(/nothing is made without round 1: the site has its result/);
      expect(commands).toEqual([COLLECT]);
    },
  );
});

describe("after-quali.sh and after-race.sh", () => {
  it("collects the round before its race and stores the post_quali odds", () => {
    const { status, commands } = run("after-quali.sh", ["--round", "2"]);
    expect(commands).toEqual([
      COLLECT,
      `${COLLECT} --round 2 --before-race --refresh`,
      TIMES,
      `${MODEL} publish --season 2027 --stage post_quali --round 2 --dry-run`,
      `${MODEL} sim-export --season 2027 --stage post_quali --round 2 --out out/sim`,
      `${STORE} --round 2 post_quali=${OUT}/requests/2027-2-post_quali.json ` +
        `sim=${OUT}/sim/2027-2-post_quali.json`,
    ]);
    expect(status).toBe(0);
  });

  it("stores odds made without the official grid too, and exits 75 so that they are made again", () => {
    const { status, stderr, commands } = run("after-quali.sh", ["--round", "2"], { NO_GRID: "1" });
    expect(status).toBe(75);
    expect(commands.at(-1)).toContain("post_quali=");
    expect(stderr).toMatch(/round 2 .*grid penalties/);
  });

  it.each(["--dry-run", "--lovable"])("%s does not ask for another run", (option) => {
    withEnv();
    const { status } = run("after-quali.sh", ["--round", "2", option], { NO_GRID: "1" });
    expect(status).toBe(0);
  });

  it("collects the round and stores its results", () => {
    const { status, commands } = run("after-race.sh", ["--round", "2"]);
    expect(commands).toEqual([
      `${COLLECT} --round 2 --refresh`,
      `${MODEL} publish-results --season 2027 --round 2 --dry-run`,
      `${STORE} --round 2 results=${OUT}/results/2027-2.json`,
    ]);
    expect(status).toBe(0);
  });

  it.each([
    ["the collector", "--before-race", 2],
    ["the model", "publish", 4],
  ])("passes on that the data is not out yet, from %s", (_, failing, ran) => {
    const env = { FAIL_ON: failing, FAIL_WITH: "75" };
    const { status, commands } = run("after-quali.sh", ["--round", "2"], env);
    expect(status).toBe(75);
    expect(commands).toHaveLength(ran);
  });

  it("stops at a failure", () => {
    const { status } = run("after-race.sh", ["--round", "2"], { FAIL_ON: "store", FAIL_WITH: "1" });
    expect(status).toBe(1);
  });
});

describe("the session times", () => {
  it("are the stored ones, with a warning, when they cannot be refreshed", () => {
    const env = { FAIL_ON: "schedule.ts", FAIL_WITH: "1" };
    const { status, stderr, commands } = run("after-quali.sh", ["--round", "2"], env);
    expect(status).toBe(0);
    expect(stderr).toMatch(/session times could not be refreshed/);
    expect(commands).toHaveLength(6);
  });

  it("are left alone on a dry run", () => {
    const { commands } = run("after-quali.sh", ["--round", "2", "--dry-run"]);
    expect(commands).not.toContain(TIMES);
  });
});

describe("options", () => {
  it("--now also decides which races before it are finished", () => {
    const now = "2027-03-20T19:30:00Z";
    const { commands } = run("after-quali.sh", ["--round", "2", "--dry-run", "--now", now]);
    expect(commands).toContain(`${COLLECT} --today 2027-03-20`);
  });

  it("--dry-run and --now go on to the store", () => {
    const now = "2027-03-20T19:00:00Z";
    const { commands } = run("after-race.sh", ["--round", "2", "--dry-run", "--now", now]);
    expect(commands.at(-1)).toBe(
      `${STORE} --round 2 --dry-run --now ${now} results=${OUT}/results/2027-2.json`,
    );
  });

  it("--lovable sends to the app instead, and needs the .env", () => {
    const missing = run("after-quali.sh", ["--round", "2", "--lovable"]);
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/\.env is missing/);
    withEnv();
    const { status, commands } = run("after-quali.sh", ["--round", "2", "--lovable"]);
    expect(commands).toEqual([
      COLLECT,
      `${COLLECT} --round 2 --before-race --refresh`,
      `${MODEL} publish --season 2027 --stage post_quali --round 2`,
      `${MODEL} sim-export --season 2027 --stage post_quali --round 2`,
    ]);
    expect(status).toBe(0);
  });

  it("--lovable --dry-run sends nothing, stores nothing and needs no .env", () => {
    const { status, commands } = run("after-quali.sh", ["--round", "2", "--lovable", "--dry-run"]);
    expect(commands).toEqual([
      COLLECT,
      `${COLLECT} --round 2 --before-race --refresh`,
      `${MODEL} publish --season 2027 --stage post_quali --round 2 --dry-run`,
      `${MODEL} sim-export --season 2027 --stage post_quali --round 2 --out out/sim`,
    ]);
    expect(status).toBe(0);
  });

  it.each([[[]], [["--round", "25"]], [["--round"]], [["--round", "2", "--what"]]])(
    "refuses %j",
    (args) => {
      const { status, commands } = run("race-week.sh", args);
      expect(status).toBe(2);
      expect(commands).toEqual([]);
    },
  );
});

describe("store.ts", () => {
  /** The command itself, in a folder with its own copy of what it can write and links to what it only reads. */
  const command = (args: string[], times: object = {}) => {
    const cwd = mkdtempSync(path.join(tmpdir(), "store-"));
    for (const dir of ["data/schedule", "in", "actors/f1-model"])
      mkdirSync(path.join(cwd, dir), { recursive: true });
    for (const dir of [
      "data/app-export",
      "data/climate",
      "data/model-requests",
      "data/tracks",
      "actors/f1-model/calendar_2027.csv",
    ])
      symlinkSync(path.resolve(dir), path.join(cwd, dir));
    cpSync("public/data", path.join(cwd, "public/data"), { recursive: true });
    const schedule = JSON.parse(readFileSync("data/schedule/2027.json", "utf8"));
    Object.assign(schedule.rounds[1], times);
    writeFileSync(path.join(cwd, "data/schedule/2027.json"), JSON.stringify(schedule));
    const odds = readFileSync("data/model-requests/pre_season/2027-2-pre_season.json", "utf8");
    writeFileSync(
      path.join(cwd, "in/odds.json"),
      JSON.stringify({ ...JSON.parse(odds), stage: "race_week" }),
    );
    return spawnSync("bun", [path.resolve("scripts/weekend/store.ts"), ...args], {
      cwd,
      encoding: "utf8",
    });
  };
  const DRY = ["--round", "2", "--dry-run", "--now", "2027-03-16T09:00:00Z"];

  it("says what it would write, and warns that the start is an estimate", () => {
    const { status, stdout, stderr } = command([...DRY, "race_week=in/odds.json"], {
      source: "estimate 2025",
    });
    expect(status).toBe(0);
    expect(stdout).toContain("would write data/weekends/2027-02/race_week.json\n");
    expect(stdout).toContain("would write public/data/predictions.json\n");
    expect(stderr).toMatch(/round 2's start, .*, is an estimate/);
  });

  it("does not warn about a published start", () => {
    const { stderr } = command([...DRY, "race_week=in/odds.json"], { source: "jolpica" });
    expect(stderr).toBe("");
  });

  it("exits 1 when the file is refused", () => {
    const { status, stderr } = command([...DRY, "post_quali=in/odds.json"]);
    expect(status).toBe(1);
    expect(stderr).toMatch(/race_week/);
  });

  it.each([
    ["an unknown name", [...DRY, "odds=in/odds.json"]],
    ["no file", DRY],
    ["no round", ["race_week=in/odds.json"]],
    ["a time that is none", ["--round", "2", "--now", "monday", "race_week=in/odds.json"]],
    // Else a real run after the start could change the odds.
    ["an earlier time than now", ["--round", "2", "--now", "2020-01-01", "race_week=in/odds.json"]],
  ])("exits 2 on %s", (_, args) => {
    expect(command(args).status).toBe(2);
  });
});
