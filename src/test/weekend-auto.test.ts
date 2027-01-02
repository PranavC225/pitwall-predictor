import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

// scripts/weekend/auto.sh in a clone of a repository made here (docs/work/PRA-59-static-race-weekends.md, AC-12 and
// AC-13), with a stand-in for docker. That one writes the commands down. $STATE/due is what due.ts says; storing
// odds or results changes the files and makes $STATE/then what is due next. STOP_AT=4 kills the script at the end of
// the fourth command, which for one job is due.ts after it: due.ts, bun install, the job, due.ts, the tests.
const DOCKER = `#!/usr/bin/env bash
[[ "$1 $2 $3 $4 $5 $6 $7 $8 $9" == "compose run --rm -T dev timeout -k 60 1h" ]] ||
  { echo "unexpected: docker $*" >&2; exit 99; }
shift 9
printf '%s: %s\\n' "$(basename "$PWD")" "$*" >> "$LOG"
if [[ -n "\${FAIL_ON:-}" && "$*" == *"$FAIL_ON"* ]]; then exit "\${FAIL_WITH:-1}"; fi
if [[ -n "\${NO_GRID:-}" && "$*" == *"publish --season 2027 --stage post_quali"* ]]; then
  mkdir -p out/requests && touch out/requests/2027-1-post_quali.provisional
fi
change() {
  [[ -n "\${UNCHANGED:-}" ]] && return
  if [[ -z "\${ONLY_TABLES:-}" ]]; then
    mkdir -p "data/weekends/2027-0$1"
    echo "$2" >> "data/weekends/2027-0$1/$2.json"
  fi
  echo "$1 $2" >> public/data/races.json
}
page() {  # page FOLDER OPTIONS: the file of the round in the options, as the exporter makes it
  local round="\${2#*--round }"
  mkdir -p "$1" && echo "{}" > "$1/2027-0\${round%% *}.json"
  [[ -z "\${PAGE_FAILS:-}" ]] || exit "$PAGE_FAILS"
}
case "$*" in
  *" quali-export "*) page ../../public/data/quali "$*" ;;
  *" replay-export "*) page ../../data/replay "$*" ;;
  *"weekend/due.ts --late"*) [[ ! -f "$STATE/late" ]] || cat "$STATE/late" ;;
  *"weekend/due.ts --outlook"*) [[ ! -f "$STATE/later" ]] || cat "$STATE/later" ;;
  *weekend/due.ts*) cat "$STATE/due" ;;
  *weekend/outlook.ts*) for round in "\${@: -2}"; do change "$round" outlook; done ;;
  *weekend/store.ts*)
    job="\${*: -1}"; [[ "$job" == sim=* ]] && job="\${*: -2:1}"
    change "$4" "\${job%%=*}"
    [[ ! -f "$STATE/then" ]] || mv "$STATE/then" "$STATE/due" ;;
  *weekend/weather.ts*)
    [[ -z "\${DURING_WEATHER:-}" ]] || bash -c "$DURING_WEATHER"
    change "$4" weather ;;
  *weekend/news.ts*) change "$4" news ;;
  *"run test"*)
    [[ -z "\${DURING_TESTS:-}" ]] || bash -c "$DURING_TESTS"
    [[ -z "\${BAD_PAGES:-}" || ! -e public/data/quali ]] || exit 1 ;;
esac
if [[ "$(wc -l < "$LOG")" == "\${STOP_AT:-}" ]]; then kill -9 "$(cat "$STATE/pid")"; fi
`;

let dir: string;
const at = (...parts: string[]) => path.join(dir, ...parts);
const env = () => ({
  PATH: `${at("bin")}:${process.env["PATH"]}`,
  HOME: dir,
  GIT_CONFIG_NOSYSTEM: "1",
  LOG: at("log"),
  STATE: at("state"),
});
const git = (repo: string, ...args: string[]) =>
  execFileSync("git", ["-C", at(repo), ...args], {
    encoding: "utf8",
    env: env(),
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();
const write = (repo: string, file: string, body: string) => {
  mkdirSync(path.dirname(at(repo, file)), { recursive: true });
  writeFileSync(at(repo, file), body);
};
const commit = (repo: string, file: string, body: string, message: string) => {
  write(repo, file, body);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
};
/** Someone else's push. */
const pushed = (file: string, body: string, message: string) => {
  if (!existsSync(at("other"))) git(".", "clone", "-q", at("origin.git"), at("other"));
  commit("other", file, body, message);
  git("other", "push", "-q", "origin", "main");
};
const jobs = (name: "due" | "then" | "late", list: string[]) =>
  writeFileSync(at("state", name), list.map((job) => `${job}\n`).join(""));

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "auto-"));
  for (const d of ["bin", "state", "app"]) mkdirSync(at(d));
  writeFileSync(at("bin/docker"), DOCKER, { mode: 0o755 });
  writeFileSync(at(".gitconfig"), "[user]\n\tname = Someone\n\temail = someone@example.com\n");
  git(".", "init", "-q", "--bare", "-b", "main", at("origin.git"));
  git("app", "init", "-q", "-b", "main");
  git("app", "remote", "add", "origin", at("origin.git"));
  for (const d of ["actors/f1-model", "actors/f1-collector"]) write("app", `${d}/README.md`, "");
  cpSync("scripts/weekend", at("app/scripts/weekend"), { recursive: true });
  cpSync(".gitignore", at("app/.gitignore"));
  commit("app", "public/data/races.json", "races\n", "start");
  git("app", "push", "-q", "-u", "origin", "main");
});

const SCRIPT = "scripts/weekend/auto.sh";
const spawn = (command: string[], more: Record<string, string>) => {
  const read = () => (existsSync(at("log")) ? readFileSync(at("log"), "utf8") : "");
  const before = read().length;
  const { status, stdout, stderr } = spawnSync(command[0]!, command.slice(1), {
    encoding: "utf8",
    env: { ...env(), ...more },
  });
  const commands = read().slice(before).split("\n").filter(Boolean);
  return { status, stdout, stderr, commands };
};
const auto = (args: string[] = [], more: Record<string, string> = {}) =>
  spawn(
    ["bash", "-c", 'echo $$ > "$STATE/pid"; exec bash "$@"', "-", at("app", SCRIPT), ...args],
    more,
  );

/** The subjects of the commits on the remote's main, newest first. */
const published = () => git("origin.git", "log", "--format=%s", "main").split("\n");
const publishedFiles = () =>
  git("origin.git", "show", "--name-only", "--format=", "main").split("\n").filter(Boolean);
/** The collector has round 1's result, in its data folder, which git ignores. */
const collected = () => {
  mkdirSync(at("app/actors/f1-collector/data/parquet/jolpica/results"), { recursive: true });
  write("app", "actors/f1-collector/.gitignore", "data\n");
  git("app", "add", "-A");
  git("app", "commit", "-q", "-m", "ignore data");
  git("app", "push", "-q", "origin", "main");
  write("app", "actors/f1-collector/data/parquet/jolpica/results/2027-01.parquet", "");
};
const changes = () => git("app", "status", "--porcelain", "--untracked-files=all");
const runs = () =>
  existsSync(at("app/.weekend-runs.local"))
    ? readFileSync(at("app/.weekend-runs.local"), "utf8").split("\n").filter(Boolean)
    : [];
const ran = (commands: string[], part: string) => commands.filter((c) => c.includes(part)).length;

const DUE = "app: bun scripts/weekend/due.ts";
const WEATHER = "app: bun scripts/weekend/weather.ts --round 1";
const NEWS = "app: bun scripts/weekend/news.ts --round 1";
const TESTS = "app: bun run test";
const INSTALL = "app: bun install --frozen-lockfile";

describe("auto.sh: what it does", () => {
  it("does what is due, runs the tests, and pushes the new files in one commit", () => {
    jobs("due", ["post_quali 1", "weather 1"]);
    const { status, commands, stderr } = auto();
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(ran(commands, "collect --season 2027 --round 1 --before-race --refresh")).toBe(1);
    expect(ran(commands, "publish --season 2027 --stage post_quali --round 1")).toBe(1);
    expect(ran(commands, WEATHER)).toBe(1);
    expect(commands.at(-1)).toBe(TESTS);
    expect(commands.lastIndexOf(INSTALL)).toBe(commands.length - 2);
    expect(published()).toEqual(["chore(data): round 1 post_quali, weather", "start"]);
    expect(publishedFiles()).toEqual([
      "data/weekends/2027-01/post_quali.json",
      "data/weekends/2027-01/weather.json",
      "public/data/races.json",
    ]);
    expect(git("origin.git", "log", "-1", "--format=%an <%ae>%n%b", "main")).toBe(
      "Someone <someone@example.com>\nMade-by: scripts/weekend/auto.sh",
    );
    expect(changes()).toBe("");
    expect(runs().map((line) => line.replace(/^\S+/, "at"))).toEqual([
      "at post_quali 1",
      "at weather 1",
    ]);
    expect(Math.abs(Date.parse(runs()[0]!.split(" ")[0]!) - Date.now())).toBeLessThan(60_000);
  });

  it("makes the race_week odds again after the practice day", () => {
    jobs("due", ["practice 1"]);
    const { status, commands } = auto();
    expect(status).toBe(0);
    expect(ran(commands, "collect --season 2027 --round 1 --after-practice --refresh")).toBe(1);
    expect(ran(commands, "publish --season 2027 --stage race_week --round 1")).toBe(1);
    expect(published()).toEqual(["chore(data): round 1 practice", "start"]);
  });

  it("notes when a job started, as a session may end while it runs", () => {
    jobs("due", ["weather 1"]);
    auto([], { DURING_WEATHER: 'sleep 1.1; date -u +%Y-%m-%dT%H:%M:%SZ > "$STATE/end"' });
    const end = readFileSync(at("state/end"), "utf8").trim();
    expect(Date.parse(runs()[0]!.split(" ")[0]!)).toBeLessThan(Date.parse(end));
  });

  it("asks only what is due when nothing is, without the network", () => {
    jobs("due", []);
    renameSync(at("origin.git"), at("gone.git"));
    const { status, commands, stdout } = auto();
    expect(commands).toEqual([DUE]);
    expect(stdout.trim()).toBe("nothing is due");
    expect(status).toBe(0);
  });

  it("makes no commit when the files stay the same", () => {
    jobs("due", ["weather 1"]);
    const { status, commands } = auto([], { UNCHANGED: "1" });
    expect(status).toBe(0);
    expect(ran(commands, WEATHER)).toBe(1);
    expect(ran(commands, TESTS)).toBe(0);
    expect(published()).toEqual(["start"]);
    expect(runs()).toHaveLength(1);
    // Nothing is left to push, so the next run stops at once.
    jobs("due", []);
    expect(auto().commands).toEqual([DUE]);
  });

  it("goes on with what became due, and does no job twice", () => {
    jobs("due", ["results 1"]);
    jobs("then", ["results 1", "race_week 2"]);
    collected();
    const { status, commands } = auto();
    expect(status).toBe(0);
    expect(ran(commands, "publish-results --season 2027 --round 1")).toBe(1);
    expect(ran(commands, "publish --season 2027 --stage race_week --round 2")).toBe(1);
    expect(published()[0]).toBe("chore(data): round 1 results; round 2 race_week");
  });

  it("makes the later races' odds again once a result is in, in the same commit", () => {
    jobs("due", ["results 1"]);
    jobs("then", ["outlook 1"]);
    writeFileSync(at("state/later"), "3\n4\n");
    collected();
    const { status, commands } = auto();
    expect(status).toBe(0);
    expect(
      ran(commands, "publish --season 2027 --stage race_week --round 3 --round 4 --dry-run"),
    ).toBe(1);
    expect(ran(commands, "outlook.ts --round 1 3 4")).toBe(1);
    expect(published()[0]).toBe("chore(data): round 1 results, outlook");
    expect(publishedFiles()).toContain("data/weekends/2027-03/outlook.json");
    expect(publishedFiles()).toContain("data/weekends/2027-04/outlook.json");
  });

  it("is done when its jobs leave nothing due", () => {
    jobs("due", ["race_week 1"]);
    jobs("then", []);
    const { status, stdout, stderr } = auto();
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(stdout.match(/^== .*$/gm)).toEqual(
      expect.arrayContaining(["== race_week for round 1", "== publish"]),
    );
    expect(published()[0]).toBe("chore(data): round 1 race_week");
  });

  it("publishes the rest when data is not out yet, exits 75, and will ask again", () => {
    jobs("due", ["post_quali 1", "news 1"]);
    const { status, commands } = auto([], { FAIL_ON: "pitwall_collect", FAIL_WITH: "75" });
    expect(status).toBe(75);
    expect(ran(commands, "pitwall_model")).toBe(0);
    expect(published()[0]).toBe("chore(data): round 1 news");
    expect(runs().map((line) => line.replace(/^\S+/, "at"))).toEqual(["at news 1"]);
  });

  it("publishes odds made without the official grid, exits 75, and will make them again", () => {
    jobs("due", ["post_quali 1"]);
    write("app", ".gitignore", "actors/f1-model/out/\n.weekend-*.local\n");
    git("app", "add", "-A");
    git("app", "commit", "-q", "-m", "ignore out");
    git("app", "push", "-q", "origin", "main");
    const { status, commands } = auto([], { NO_GRID: "1" });
    expect(status).toBe(75);
    expect(ran(commands, TESTS)).toBe(1);
    expect(published()[0]).toBe("chore(data): round 1 post_quali");
    expect(runs()).toEqual([]);
    // The same odds an hour later make no commit.
    expect(auto([], { NO_GRID: "1", UNCHANGED: "1" }).status).toBe(75);
    expect(published()).toHaveLength(3);
    // The official grid ends it.
    execFileSync("rm", [at("app/actors/f1-model/out/requests/2027-1-post_quali.provisional")]);
    expect(auto().status).toBe(0);
    expect(runs()).toHaveLength(1);
  });

  it("--no-push runs the tests on odds made without the official grid", () => {
    jobs("due", ["post_quali 1"]);
    const { status, commands } = auto(["--no-push"], { NO_GRID: "1" });
    expect(status).toBe(75);
    expect(ran(commands, TESTS)).toBe(1);
  });

  it("exits 1 when a race is about to start and its odds still wait for data", () => {
    jobs("due", ["post_quali 1"]);
    jobs("late", ["1"]);
    const { status, stderr } = auto([], { FAIL_ON: "pitwall_collect", FAIL_WITH: "75" });
    expect(status).toBe(1);
    expect(stderr).toContain("round 1 starts soon and has no post_quali odds");
  });

  it("does the other jobs when one fails, publishes them, and exits 1", () => {
    jobs("due", ["weather 1", "news 1"]);
    const { status, stderr } = auto([], { FAIL_ON: "weather.ts" });
    expect(status).toBe(1);
    expect(stderr).toContain("weather for round 1 failed");
    expect(published()[0]).toBe("chore(data): round 1 news");
    expect(runs()).toHaveLength(1);
  });

  it("does nothing when due.ts fails", () => {
    jobs("due", ["weather 1"]);
    const { status, commands } = auto([], { FAIL_ON: "due.ts" });
    expect(status).toBe(1);
    expect(commands).toEqual([DUE]);
  });
});

// docs/work/PRA-72-replay-after-race.md, AC-4.
describe("auto.sh: the files of the replay and qualifying pages", () => {
  const QUALI = "f1-model: python -m pitwall_model quali-export --season 2027 --round 1";
  const REPLAY = "f1-model: python -m pitwall_model replay-export --season 2027 --round 1";
  const ODDS = "chore(data): round 1 post_quali, weather";

  it("makes them when everything else is on the site, and pushes them in a second commit", () => {
    jobs("due", ["quali_laps 1", "post_quali 1", "weather 1"]);
    const { status, commands, stderr } = auto();
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(ran(commands, QUALI)).toBe(1);
    expect(ran(commands, TESTS)).toBe(2);
    expect(commands.indexOf(TESTS)).toBeGreaterThan(commands.indexOf(WEATHER));
    expect(commands.findIndex((c) => c.startsWith(QUALI))).toBeGreaterThan(commands.indexOf(TESTS));
    expect(published()).toEqual(["chore(data): round 1 quali_laps", ODDS, "start"]);
    expect(publishedFiles()).toEqual(["public/data/quali/2027-01.json"]);
    expect(changes()).toBe("");
    expect(runs().map((line) => line.split(" ").slice(1).join(" "))).toEqual([
      "post_quali 1",
      "weather 1",
      "quali_laps 1",
    ]);
  });

  it("makes the replay in the run that stored the result", () => {
    jobs("due", ["results 1"]);
    jobs("then", ["replay 1"]);
    collected();
    const { status, commands } = auto();
    expect(status).toBe(0);
    expect(ran(commands, REPLAY)).toBe(1);
    expect(published()).toEqual([
      "chore(data): round 1 replay",
      "chore(data): round 1 results",
      "ignore data",
      "start",
    ]);
    expect(publishedFiles()).toEqual(["data/replay/2027-01.json"]);
  });

  it("makes one commit when nothing else is due", () => {
    jobs("due", ["quali_laps 1"]);
    const { status, commands } = auto();
    expect(status).toBe(0);
    expect(ran(commands, TESTS)).toBe(1);
    expect(published()).toEqual(["chore(data): round 1 quali_laps", "start"]);
  });

  it.each([
    ["fails", "1", 1],
    ["has to wait for its data", "75", 75],
  ])("leaves the rest on the site when one %s", (_, code, exit) => {
    jobs("due", ["post_quali 1", "weather 1", "quali_laps 1"]);
    const { status } = auto([], { FAIL_ON: "quali-export", FAIL_WITH: code });
    expect(status).toBe(exit);
    expect(published()).toEqual([ODDS, "start"]);
    expect(runs().join()).not.toContain("quali_laps");
    expect(changes()).toBe("");
  });

  it.each([
    ["fails", "1", 1],
    ["ends without all of its data", "75", 75],
  ])("publishes nothing of one that %s halfway", (_, code, exit) => {
    commit("app", "public/data/quali/index.json", "[]\n", "the page");
    git("app", "push", "-q");
    jobs("due", ["weather 1", "quali_laps 1"]);
    const { status } = auto([], { PAGE_FAILS: code });
    expect(status).toBe(exit);
    expect(published()).toEqual(["chore(data): round 1 weather", "the page", "start"]);
    expect(changes()).toBe("");
  });

  it("leaves what a person changed in the page's folder when one fails", () => {
    write("app", "public/data/quali/mine.json", "mine\n");
    jobs("due", ["quali_laps 1"]);
    const { status } = auto(["--no-push"], { PAGE_FAILS: "1" });
    expect(status).toBe(1);
    expect(changes()).toContain("public/data/quali/mine.json");
  });

  it("drops them when the tests fail with them, so that they do not keep the next odds back", () => {
    jobs("due", ["weather 1", "quali_laps 1"]);
    const first = auto([], { BAD_PAGES: "1" });
    expect(first.status).toBe(1);
    expect(first.stderr).toContain("the tests fail");
    expect(first.stderr).toContain("a later run makes them again");
    expect(published()).toEqual(["chore(data): round 1 weather", "start"]);
    expect(changes()).toBe("");
    expect(git("app", "rev-parse", "HEAD")).toBe(git("app", "rev-parse", "origin/main"));
    expect(runs().join()).toMatch(/^\S+ weather 1$/);

    jobs("due", ["post_quali 1", "quali_laps 1"]);
    const second = auto([], { BAD_PAGES: "1" });
    expect(second.status).toBe(1);
    expect(published()).toEqual([
      "chore(data): round 1 post_quali",
      "chore(data): round 1 weather",
      "start",
    ]);
  });

  it("drops no commit that a person made meanwhile", () => {
    jobs("due", ["weather 1", "quali_laps 1"]);
    const { status } = auto([], {
      BAD_PAGES: "1",
      DURING_TESTS:
        "[[ ! -e public/data/quali ]] || { echo mine > mine.txt; git add mine.txt; git commit -q -m mine; }",
    });
    expect(status).toBe(1);
    expect(git("app", "log", "--format=%s", "origin/main..HEAD").split("\n")).toEqual([
      "mine",
      "chore(data): round 1 quali_laps",
    ]);
  });

  it("stops one that takes too long, and only these", () => {
    writeFileSync(
      at("bin/timeout"),
      '#!/usr/bin/env bash\n[[ "$*" != *.sh* ]] || exit 124\nexec "${@:3}"\n',
      {
        mode: 0o755,
      },
    );
    jobs("due", ["post_quali 1", "weather 1", "quali_laps 1"]);
    const { status, stderr } = auto();
    expect(status).toBe(1);
    expect(stderr).toContain("quali_laps for round 1 failed (exit 124)");
    expect(published()).toEqual([ODDS, "start"]);
  });

  it("does not start on them when the rest could not be published", () => {
    jobs("due", ["post_quali 1", "weather 1", "quali_laps 1"]);
    const { status, commands } = auto([], { FAIL_ON: "run test" });
    expect(status).toBe(1);
    expect(ran(commands, QUALI)).toBe(0);
    expect(published()).toEqual(["start"]);
  });

  it("--no-push makes them too, and runs the tests once at the end", () => {
    jobs("due", ["quali_laps 1", "weather 1"]);
    const { status, commands } = auto(["--no-push"]);
    expect(status).toBe(0);
    expect(ran(commands, QUALI)).toBe(1);
    expect(ran(commands, TESTS)).toBe(1);
    expect(commands.at(-1)).toBe(TESTS);
    expect(changes()).toContain("public/data/quali/2027-01.json");
  });
});

describe("auto.sh: what it pushes", () => {
  it("pushes nothing when the tests fail, and tries again at the next run", () => {
    jobs("due", ["weather 1"]);
    const first = auto([], { FAIL_ON: "run test" });
    expect(first.status).toBe(1);
    expect(first.stderr).toContain("the tests fail");
    expect(published()).toEqual(["start"]);
    expect(changes()).toBe("");

    jobs("due", []);
    const second = auto();
    expect(second.status).toBe(0);
    expect(ran(second.commands, "weather.ts")).toBe(0);
    expect(ran(second.commands, TESTS)).toBe(1);
    expect(published()).toEqual(["chore(data): round 1 weather", "start"]);
    expect(auto().commands).toEqual([DUE]);
  });

  it("names in a second commit only what that one holds", () => {
    jobs("due", ["weather 1"]);
    auto([], { FAIL_ON: "run test" });
    jobs("due", ["news 1"]);
    expect(auto().status).toBe(0);
    expect(published()).toEqual([
      "chore(data): round 1 news",
      "chore(data): round 1 weather",
      "start",
    ]);
  });

  it("puts its commit on top of what others pushed", () => {
    jobs("due", ["weather 1"]);
    pushed("README.md", "new\n", "docs: readme");
    expect(auto().status).toBe(0);
    expect(published()).toEqual(["chore(data): round 1 weather", "docs: readme", "start"]);
  });

  it("pushes later when someone else pushes during the tests", () => {
    jobs("due", ["weather 1"]);
    pushed("README.md", "1\n", "docs: one");
    const other = `cd "${at("other")}" && git commit -q --allow-empty -m "docs: two" && git push -q origin main`;
    const first = auto([], { DURING_TESTS: other });
    expect(first.status).toBe(1);
    expect(published()[0]).toBe("docs: two");

    jobs("due", []);
    expect(auto().status).toBe(0);
    expect(published().slice(0, 2)).toEqual(["chore(data): round 1 weather", "docs: two"]);
  });

  it.each([
    ["on main", ""],
    ["on another branch", "git checkout -q -b mine && "],
  ])("does not push what someone commits here %s during the tests", (_where, first) => {
    jobs("due", ["weather 1"]);
    const mine = `${first}echo x > mine.txt && git add mine.txt && git commit -q -m "feat: mine"`;
    expect(auto([], { DURING_TESTS: mine }).status).toBe(0);
    expect(published()).toEqual(["chore(data): round 1 weather", "start"]);
    expect(git("app", "log", "-1", "--format=%s")).toBe("feat: mine");
  });

  it("leaves both sides alone when they changed the same lines", () => {
    jobs("due", ["weather 1"]);
    auto([], { FAIL_ON: "run test" });
    pushed("public/data/races.json", "other races\n", "chore(data): other");
    jobs("due", []);
    const { status, stderr } = auto();
    expect(status).toBe(1);
    expect(stderr).toContain("the same lines");
    expect(published()).toEqual(["chore(data): other", "start"]);
    expect(git("app", "log", "-1", "--format=%s")).toBe("chore(data): round 1 weather");
    expect(git("app", "symbolic-ref", "--short", "HEAD")).toBe("main");
  });

  it("finishes what a stopped run left behind", () => {
    jobs("due", ["weather 1"]);
    expect(auto([], { STOP_AT: "4" }).status).toBeNull();
    expect(runs()).toHaveLength(1);
    expect(published()).toEqual(["start"]);
    jobs("due", ["post_quali 1"]);
    const { status, stderr } = auto();
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(published()).toEqual(["chore(data): round 1 weather, post_quali", "start"]);
    expect(publishedFiles()).toContain("data/weekends/2027-01/weather.json");
  });

  it("commits what a stopped run left when that is only the site's tables", () => {
    jobs("due", ["weather 1"]);
    expect(auto([], { STOP_AT: "4", ONLY_TABLES: "1" }).status).toBeNull();
    write("app", "data/weekends/2027-01/.weather.json.tmp", "half");
    jobs("due", []);
    const { status, stderr } = auto();
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(publishedFiles()).toEqual(["public/data/races.json"]);
  });

  it("commits the files at the next run when the commit itself failed", () => {
    jobs("due", ["weather 1"]);
    const hook = at("app/.git/hooks/pre-commit");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    expect(auto().status).toBe(1);
    expect(git("app", "diff", "--cached", "--name-only")).toContain("weather.json");
    expect(published()).toEqual(["start"]);
    rmSync(hook);
    jobs("due", []);
    const { status, stderr } = auto();
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(published()).toEqual(["chore(data): round 1 weather", "start"]);
  });

  it.each([
    ["merged", "--no-rebase"],
    ["rebased", "--rebase"],
  ])("pushes a waiting commit that a pull has %s", (_how, option) => {
    jobs("due", ["weather 1"]);
    auto([], { FAIL_ON: "run test" });
    pushed("README.md", "new\n", "docs: readme");
    git("app", "pull", "-q", "--no-edit", option, "origin", "main");
    jobs("due", []);
    const { status, stderr } = auto();
    expect(stderr).toBe("");
    expect(status).toBe(0);
    expect(published()).toEqual(["chore(data): round 1 weather", "docs: readme", "start"]);
  });

  it("takes up the work after a run that was stopped in the middle of a rebase", () => {
    jobs("due", ["weather 1"]);
    auto([], { FAIL_ON: "run test" });
    pushed("public/data/races.json", "other races\n", "chore(data): other");
    jobs("due", []);
    const real = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const stop = `#!/usr/bin/env bash\n"${real}" "$@"\n[[ "$1" != rebase ]] || kill -9 $PPID\n`;
    writeFileSync(at("bin/git"), stop, { mode: 0o755 });
    expect(auto().status).toBeNull();
    renameSync(at("bin/git"), at("git-that-stops"));
    expect(git("app", "status")).toContain("rebase in progress");

    const { status, stderr } = auto();
    expect(status).toBe(1);
    expect(stderr).toContain("the same lines");
    expect(git("app", "log", "-1", "--format=%s")).toBe("chore(data): round 1 weather");
    expect(git("app", "symbolic-ref", "--short", "HEAD")).toBe("main");
  });

  it("does not start when it cannot reach the remote", () => {
    jobs("due", ["weather 1"]);
    renameSync(at("origin.git"), at("gone.git"));
    const { status, commands } = auto();
    expect(status).toBe(1);
    expect(commands).toEqual([DUE]);
    renameSync(at("gone.git"), at("origin.git"));
    expect(auto().status).toBe(0);
  });

  it("commits no half-written file", () => {
    jobs("due", ["weather 1"]);
    write("app", "public/data/.races.json.tmp", "half");
    expect(auto().status).toBe(0);
    expect(publishedFiles()).not.toContain("public/data/.races.json.tmp");
  });
});

describe("auto.sh: when it refuses", () => {
  const refused = (why: string) => {
    jobs("due", ["weather 1"]);
    const { status, commands, stderr } = auto();
    expect(stderr).toContain(why);
    expect(status).toBe(1);
    expect(commands.filter((c) => c !== DUE)).toEqual([]);
    expect(published()).toEqual(["start"]);
  };

  it("needs the main branch", () => {
    git("app", "checkout", "-q", "-b", "feat/x");
    refused("feat/x");
  });

  it("needs a branch at all", () => {
    git("app", "checkout", "-q", "--detach");
    refused("no branch");
  });

  it("leaves a rebase alone that it did not start", () => {
    commit("app", "public/data/races.json", "mine\n", "chore(data): mine");
    git("app", "checkout", "-q", "-b", "other", "HEAD~");
    commit("app", "public/data/races.json", "theirs\n", "chore(data): theirs");
    git("app", "checkout", "-q", "main");
    expect(() => git("app", "rebase", "other")).toThrow();
    // Left by a run that was stopped before its rebase, which would have started somewhere else.
    writeFileSync(at("app/.weekend-rebase.local"), `${git("app", "rev-parse", "other")}\n`);
    refused("git rebase --abort");
    expect(git("app", "status")).toContain("rebase in progress");
  });

  it("does not mix with work in progress, changed or new", () => {
    write("app", "notes.txt", "mine");
    refused("notes.txt");
  });

  it("does not publish race-weekend files that it did not make", () => {
    write("app", "public/data/races.json", "by hand\n");
    refused("public/data/races.json");
  });

  it("does not publish what a rehearsal left after a run whose push failed", () => {
    jobs("due", ["weather 1"]);
    expect(auto([], { FAIL_ON: "run test" }).status).toBe(1);
    jobs("due", ["news 1"]);
    expect(auto(["--no-push", "--now", "2027-03-13T18:00:00Z"]).status).toBe(0);
    refused("data/weekends/2027-01/news.json");
  });

  it("does not rehearse on top of what a stopped run left", () => {
    jobs("due", ["weather 1"]);
    auto([], { STOP_AT: "4" });
    const { status, stderr, commands } = auto(["--no-push"]);
    expect(status).toBe(1);
    expect(stderr).toContain("without --no-push");
    expect(commands).toEqual([DUE]);
  });

  it("does not take a rehearsal's files for those of a run that was stopped after its commit", () => {
    writeFileSync(at("app/.weekend-unfinished.local"), "post_quali 1\n");
    jobs("due", ["news 1"]);
    expect(auto(["--no-push"]).status).toBe(0);
    refused("data/weekends/2027-01/news.json");
  });

  it("does not publish what was changed by hand after a run that was stopped", () => {
    jobs("due", ["weather 1"]);
    auto([], { STOP_AT: "4" });
    appendFileSync(at("app/public/data/races.json"), "by hand\n");
    refused("public/data/races.json");
    refused("not made by this script");
  });

  it("does not publish what a job had made when it was stopped halfway", () => {
    jobs("due", ["weather 1"]);
    auto([], { STOP_AT: "3" });
    refused("data/weekends/2027-01/weather.json");
    execFileSync("git", ["-C", at("app"), "stash", "-q", "-u"], { env: env() });
    expect(auto().status).toBe(0);
    expect(published()).toEqual(["chore(data): round 1 weather", "start"]);
  });

  it("does not publish what someone changes after the last job", () => {
    jobs("due", ["weather 1"]);
    const docker = `${DOCKER}[[ "$(wc -l < "$LOG")" != 4 ]] || echo mine >> public/data/races.json\n`;
    writeFileSync(at("bin/docker"), docker);
    const { status, stderr } = auto();
    expect(status).toBe(1);
    expect(stderr).toContain("not made by this script");
    expect(published()).toEqual(["start"]);
  });

  it("does not publish other commits, also when they hold only race-weekend files", () => {
    commit("app", "src/x.ts", "x\n", "feat: x");
    refused("feat: x");
    git("app", "reset", "-q", "--hard", "HEAD~");
    commit("app", "public/data/races.json", "by hand\n", "chore(data): by hand");
    refused("chore(data): by hand");
  });

  it("does not publish other files that were added to its commit", () => {
    jobs("due", ["weather 1"]);
    auto([], { FAIL_ON: "run test" });
    write("app", "src/x.ts", "x\n");
    git("app", "add", "-A");
    git("app", "commit", "-q", "--amend", "--no-edit");
    refused("chore(data): round 1 weather");
  });

  it("does not drop what someone changed while merging", () => {
    jobs("due", ["weather 1"]);
    auto([], { FAIL_ON: "run test" });
    pushed("public/data/races.json", "other races\n", "chore(data): other");
    expect(() => git("app", "pull", "-q", "--no-rebase", "origin", "main")).toThrow();
    commit("app", "public/data/races.json", "both\n", "merge");
    const { status, stderr } = auto();
    expect(status).toBe(1);
    expect(stderr).toContain("public/data/races.json");
    expect(published()).toEqual(["chore(data): other", "start"]);
    expect(git("app", "log", "-1", "--format=%s")).toBe("merge");
  });

  it("stops before the commit when the branch changed under it", () => {
    jobs("due", ["weather 1"]);
    write("app", "scripts/weekend/x", "");
    commit("app", ".gitignore", `${readFileSync(".gitignore", "utf8")}`, "x");
    git("app", "push", "-q", "origin", "main");
    const docker = `${DOCKER}[[ "$*" != *weather.ts* ]] || git checkout -q -b mine\n`;
    writeFileSync(at("bin/docker"), docker);
    const { status, stderr } = auto();
    expect(status).toBe(1);
    expect(stderr).toContain("mine");
    expect(changes()).toContain("data/weekends/2027-01/weather.json");
    expect(published()).toEqual(["x", "start"]);
  });
});

describe("auto.sh: options", () => {
  it("--dry-run only says what is due", () => {
    jobs("due", ["post_quali 1", "weather 1"]);
    git("app", "checkout", "-q", "-b", "feat/x");
    const { status, commands, stdout } = auto(["--dry-run", "--now", "2027-03-13T18:00:00Z"]);
    expect(status).toBe(0);
    expect(commands).toEqual([`${DUE} --now 2027-03-13T18:00:00Z`]);
    expect(stdout).toContain("post_quali 1\nweather 1\n");
    expect(runs()).toEqual([]);
  });

  it("--no-push does the jobs and the tests, and leaves git alone", () => {
    jobs("due", ["weather 1"]);
    git("app", "checkout", "-q", "-b", "feat/x");
    write("app", "notes.txt", "mine");
    renameSync(at("origin.git"), at("gone.git"));
    const now = "2027-03-13T18:00:00Z";
    const { status, commands } = auto(["--no-push", "--now", now]);
    expect(status).toBe(0);
    expect(commands).toEqual([
      `${DUE} --now ${now}`,
      `${WEATHER} --now ${now}`,
      `${DUE} --now ${now}`,
      TESTS,
    ]);
    expect(changes().split("\n")).toHaveLength(3);
    expect(git("app", "log", "--format=%s")).toBe("start");
    // A rehearsal's time would count once the clock gets there.
    expect(runs()).toEqual([]);
    // What it left is for the user to commit: a run that pushes refuses it.
    renameSync(at("gone.git"), at("origin.git"));
    git("app", "checkout", "-q", "main");
    execFileSync("rm", [at("app/notes.txt")]);
    expect(auto().stderr).toContain("data/weekends/2027-01/weather.json");
  });

  it("--no-push exits 1 when the tests fail", () => {
    jobs("due", ["weather 1"]);
    expect(auto(["--no-push"], { FAIL_ON: "run test" }).status).toBe(1);
  });

  it.each([[["--now", "2027-03-13T18:00:00Z"]], [["--nwo"]], [["--no-push", "--now"]]])(
    "refuses %j",
    (args) => {
      jobs("due", ["weather 1"]);
      const { status, stderr, commands } = auto(args);
      expect(status).toBe(2);
      expect(stderr).toContain("usage: auto.sh");
      expect(commands).toEqual([]);
    },
  );

  it("leaves the work to a run that is already going", () => {
    jobs("due", ["weather 1"]);
    appendFileSync(at("app/.weekend-lock.local"), "");
    const { status, stdout, commands } = spawn(
      ["flock", at("app/.weekend-lock.local"), "bash", at("app", SCRIPT)],
      {},
    );
    expect(status).toBe(0);
    expect(stdout).toContain("another run");
    expect(commands).toEqual([]);
  });
});
