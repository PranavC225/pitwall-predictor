import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

// scripts/weekend/ci.sh, the steps of .github/workflows/race-weekend.yml (docs/work/PRA-59-static-race-weekends.md,
// AC-20), with the real auto.sh in a clone of a repository made here and stand-ins for docker and gh. $STATE/due is
// what due.ts says; weather and news that were fetched are not due any more. $STATE/gh-fails has a line for every
// time that gh fails first, and $STATE/install-fails one for every time that bun install does.
const DOCKER = `#!/usr/bin/env bash
[[ "$1 $2 $3 $4 $5 $6 $7 $8 $9" == "compose run --rm -T dev timeout -k 60 1h" ]] ||
  { echo "unexpected: docker $*" >&2; exit 99; }
shift 9
echo "$(printenv UID):$(printenv GID) $*" >> "$LOG"
if [[ -n "\${FAIL_ON:-}" && "$*" == *"$FAIL_ON"* ]]; then exit "\${FAIL_WITH:-1}"; fi
if [[ "$*" == "bun install"* && -s "$STATE/install-fails" ]]; then
  sed -i 1d "$STATE/install-fails"
  echo 'error: Fail extracting tarball for "some-package"' >&2
  exit 1
fi
case "$*" in
  *"weekend/due.ts --late"*) ;;
  *weekend/due.ts*) cat "$STATE/due" ;;
  *weekend/weather.ts* | *weekend/news.ts*)
    [[ -n "\${UNCHANGED:-}" ]] || echo "$*" >> public/data/races.json
    name="$(basename "$2" .ts)"
    sed -i "/^$name /d" "$STATE/due" ;;
  *" quali-export "*)
    mkdir -p ../../public/data/quali && echo "{}" > ../../public/data/quali/2027-01.json
    sed -i "/^quali_laps /d" "$STATE/due" ;;
  *"run test"*) [[ -z "\${BAD_PAGES:-}" || ! -e public/data/quali ]] || exit 1 ;;
esac
`;
const GH = `#!/usr/bin/env bash
echo "gh $GH_TOKEN $*" >> "$LOG"
if [[ -s "$STATE/gh-fails" ]]; then
  sed -i 1d "$STATE/gh-fails"
  echo "HTTP 404" >&2
  exit 1
fi
if [[ "$1 $2" == "release download" ]]; then
  while [[ $# -gt 0 ]]; do
    if [[ "$1" == --output ]]; then cp "$STATE/archive.tar.gz" "$2"; fi
    shift
  done
fi
`;

let dir: string;
const at = (...parts: string[]) => path.join(dir, ...parts);
const env = () => ({
  PATH: `${at("bin")}:${process.env["PATH"]}`,
  HOME: dir,
  GIT_CONFIG_NOSYSTEM: "1",
  LOG: at("log"),
  STATE: at("state"),
  GITHUB_ACTIONS: "true",
  GITHUB_REPOSITORY_OWNER: "someone",
  GITHUB_OUTPUT: at("output"),
  RETRY_AFTER: "0",
});
const git = (repo: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-C", at(repo), "-c", "user.name=A", "-c", "user.email=a@example.com", ...args],
    { encoding: "utf8", env: env(), stdio: ["ignore", "pipe", "ignore"] },
  ).trim();
const due = (...jobs: string[]) =>
  writeFileSync(at("state/due"), jobs.map((job) => `${job}\n`).join(""));
const ghFails = (times: number) => writeFileSync(at("state/gh-fails"), "x\n".repeat(times));
const installFails = (times: number) =>
  writeFileSync(at("state/install-fails"), "x\n".repeat(times));

const SCRIPT = "scripts/weekend/ci.sh";
const ci = (step: string, more: Record<string, string> = {}) => {
  writeFileSync(at("output"), "");
  writeFileSync(at("log"), "");
  const { status, stdout, stderr } = spawnSync("bash", [at("app", SCRIPT), step], {
    encoding: "utf8",
    env: { ...env(), ...more },
  });
  const lines = (file: string) => readFileSync(at(file), "utf8").split("\n").filter(Boolean);
  return { status, text: stdout + stderr, output: lines("output"), log: lines("log") };
};
const remote = () => git("origin.git", "log", "-1", "--format=%an|%s", "main");
const DEPLOY = "gh deploy-token workflow run pages.yml --ref main";

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "ci-"));
  for (const d of ["bin", "state", "app"]) mkdirSync(at(d));
  writeFileSync(at("bin/docker"), DOCKER, { mode: 0o755 });
  writeFileSync(at("bin/gh"), GH, { mode: 0o755 });
  git(".", "init", "-q", "--bare", "-b", "main", at("origin.git"));
  git("app", "init", "-q", "-b", "main");
  git("app", "remote", "add", "origin", at("origin.git"));
  cpSync("scripts/weekend", at("app/scripts/weekend"), { recursive: true });
  cpSync(".gitignore", at("app/.gitignore"));
  mkdirSync(at("app/actors/f1-collector"), { recursive: true });
  mkdirSync(at("app/actors/f1-model"));
  writeFileSync(at("app/actors/f1-model/README.md"), "");
  cpSync("actors/f1-collector/.gitignore", at("app/actors/f1-collector/.gitignore"));
  mkdirSync(at("app/public/data"), { recursive: true });
  writeFileSync(at("app/public/data/races.json"), "races\n");
  git("app", "add", "-A");
  git("app", "commit", "-q", "-m", "start");
  git("app", "push", "-q", "-u", "origin", "main");
  due();
});

it("runs only on GitHub, because it writes over the settings of the news", () => {
  writeFileSync(at("app/.env.local"), "mine\n");
  const { status, text, log } = ci("due", { GITHUB_ACTIONS: "", NEWS_LLM_API_KEY: "k" });
  expect(status).toBe(2);
  expect(text).toContain("auto.sh");
  expect(log).toEqual([]);
  expect(readFileSync(at("app/.env.local"), "utf8")).toBe("mine\n");
});

describe("ci.sh due", () => {
  it("installs the packages and says that nothing is due", () => {
    const { status, output, log, text } = ci("due");
    expect(status).toBe(0);
    expect(output).toEqual(["due=false"]);
    expect(text).toContain("nothing is due");
    expect(log.map((line) => line.slice(line.indexOf(" ") + 1))).toEqual([
      "bun install --frozen-lockfile",
      "bun scripts/weekend/due.ts",
    ]);
  });

  it("says when something is due", () => {
    due("weather 1", "news 1");
    const { status, output, text } = ci("due");
    expect(status).toBe(0);
    expect(output).toEqual(["due=true"]);
    expect(text).toContain("weather 1\nnews 1");
  });

  it("tells the containers who it is, so that they can write here", () => {
    const [first] = ci("due").log;
    expect(first).toMatch(new RegExp(`^${process.getuid!()}:${process.getgid!()} `));
  });

  it("installs the packages again when that breaks, which a download can do", () => {
    installFails(2);
    due("weather 1");
    const { status, output, log } = ci("due");
    expect(status).toBe(0);
    expect(output).toEqual(["due=true"]);
    expect(log.filter((line) => line.includes("bun install"))).toHaveLength(3);
  });

  it("fails when the packages cannot be installed", () => {
    installFails(9);
    const { status, output, log, text } = ci("due");
    expect(status).toBe(1);
    expect(output).toEqual([]);
    expect(text).toContain("could not install the packages");
    expect(log.some((line) => line.includes("due.ts"))).toBe(false);
  });

  it("fails when it cannot work out what is due", () => {
    const { status, output } = ci("due", { FAIL_ON: "due.ts" });
    expect(status).toBe(1);
    expect(output).toEqual([]);
  });

  it("writes the settings of the news where the commands read them, and does not print the key", () => {
    const { text, status } = ci("due", {
      NEWS_LLM_BASE_URL: "https://llm.example/v1",
      NEWS_LLM_MODEL: "some/model",
      NEWS_LLM_API_KEY: "the-key",
    });
    expect(status).toBe(0);
    expect(readFileSync(at("app/.env.local"), "utf8")).toBe(
      "NEWS_LLM_BASE_URL=https://llm.example/v1\nNEWS_LLM_MODEL=some/model\nNEWS_LLM_API_KEY=the-key\n",
    );
    expect(statSync(at("app/.env.local")).mode & 0o777).toBe(0o600);
    expect(text).not.toContain("the-key");
    expect(git("app", "status", "--porcelain")).toBe("");
  });

  it("goes on without a news key and says so", () => {
    const { status, text } = ci("due");
    expect(status).toBe(0);
    expect(text).toContain("::warning::NEWS_LLM_API_KEY is not set");
    expect(existsSync(at("app/.env.local"))).toBe(false);
  });
});

describe("ci.sh news", () => {
  it("asks the news model once, in the check of a new key", () => {
    const { status, log } = ci("news", { NEWS_LLM_API_KEY: "the-key" });
    expect(status).toBe(0);
    expect(log).toEqual([expect.stringContaining("bun scripts/weekend/news-check.ts")]);
  });

  it("fails and says which settings to look at when the answer cannot be used", () => {
    const { status, text } = ci("news", { NEWS_LLM_API_KEY: "the-key", FAIL_ON: "news-check.ts" });
    expect(status).toBe(1);
    expect(text).toContain("::error::the news model did not answer as it should");
    expect(text).not.toContain("the-key");
  });

  it("only warns when there is no key, because the odds do without news", () => {
    const { status, text, log } = ci("news");
    expect(status).toBe(0);
    expect(text).toContain("::warning::NEWS_LLM_API_KEY is not set");
    expect(log).toEqual([]);
  });
});

describe("ci.sh history", () => {
  const token = { PITWALL_DATA_TOKEN: "data-token" };
  const DATA = "app/actors/f1-collector/data/parquet/results.parquet";

  beforeEach(() => {
    mkdirSync(at("made/data/parquet"), { recursive: true });
    writeFileSync(at("made/data/parquet/results.parquet"), "2018-2026");
    execFileSync("tar", ["-czf", at("state/archive.tar.gz"), "-C", at("made"), "data"]);
    const sum = createHash("sha256")
      .update(readFileSync(at("state/archive.tar.gz")))
      .digest("hex");
    const script = readFileSync(at("app", SCRIPT), "utf8");
    writeFileSync(
      at("app", SCRIPT),
      script.replace(/^HISTORY_SHA256=.*$/m, `HISTORY_SHA256=${sum}`),
    );
  });

  it("puts the archive where the collector keeps its data", () => {
    const { status, log, text } = ci("history", token);
    expect(status).toBe(0);
    expect(log).toHaveLength(1);
    expect(log[0]).toMatch(
      /^gh data-token release download data-\S+ --repo someone\/pitwall-data /,
    );
    expect(readFileSync(at(DATA), "utf8")).toBe("2018-2026");
    expect(git("app", "status", "--porcelain", "--", "actors")).toBe("");
    expect(text).not.toContain("data-token");
  });

  it("says which secret is missing", () => {
    const { status, log, text } = ci("history");
    expect(status).toBe(1);
    expect(log).toEqual([]);
    expect(text).toContain("::error::PITWALL_DATA_TOKEN is not set");
  });

  it("says that the token may have expired", () => {
    ghFails(9);
    const { status, text } = ci("history", token);
    expect(status).toBe(1);
    expect(text).toMatch(/::error::.*PITWALL_DATA_TOKEN.*expired/);
  });

  it("tries again after a failed download", () => {
    ghFails(1);
    expect(ci("history", token).status).toBe(0);
    expect(existsSync(at(DATA))).toBe(true);
  });

  it("does not unpack another file than the one it knows", () => {
    appendFileSync(at("state/archive.tar.gz"), "x");
    const { status, text } = ci("history", token);
    expect(status).toBe(1);
    expect(text).toContain("::error::");
    expect(existsSync(at(DATA))).toBe(false);
  });
});

describe("ci.sh run", () => {
  const token = { GH_TOKEN: "deploy-token" };

  it("pushes what is due as the bot, starts the site's deployment and keeps the notes", () => {
    due("weather 1");
    const { status, output, log } = ci("run", token);
    expect(status).toBe(0);
    expect(remote()).toBe("github-actions[bot]|chore(data): round 1 weather");
    expect(log.at(-1)).toBe(DEPLOY);
    expect(output).toEqual(["keep_notes=true"]);
    expect(readFileSync(at("app/.weekend-runs.local"), "utf8")).toMatch(/^2\S+Z weather 1\n$/);
  });

  it("deploys nothing when no file changed, but keeps the notes", () => {
    due("weather 1");
    const { status, output, log } = ci("run", { ...token, UNCHANGED: "1" });
    expect(status).toBe(0);
    expect(log).not.toContain(DEPLOY);
    expect(output).toEqual(["keep_notes=true"]);
  });

  it("deploys what was pushed although another job failed", () => {
    due("weather 1", "news 1");
    const { status, output, log } = ci("run", { ...token, FAIL_ON: "news.ts" });
    expect(status).toBe(1);
    expect(remote()).toBe("github-actions[bot]|chore(data): round 1 weather");
    expect(log.at(-1)).toBe(DEPLOY);
    expect(output).toEqual(["keep_notes=true"]);
  });

  it("does not call it a failure when a session's data is not out yet", () => {
    due("weather 1", "news 1");
    const { status, output, text } = ci("run", { ...token, FAIL_ON: "news.ts", FAIL_WITH: "75" });
    expect(status).toBe(0);
    expect(text).toContain("::notice::");
    expect(output).toEqual(["keep_notes=true"]);
  });

  it("keeps no notes of files that were not pushed", () => {
    due("weather 1");
    const { status, output, log } = ci("run", { ...token, FAIL_ON: "run test" });
    expect(status).toBe(1);
    expect(remote()).toBe("A|start");
    expect(log).not.toContain(DEPLOY);
    expect(output).toEqual([]);
  });

  it("puts the odds on the site before it makes the files of the qualifying page", () => {
    due("weather 1", "quali_laps 1");
    const { status, output, log } = ci("run", token);
    expect(status).toBe(0);
    const pages = log.findIndex((line) => line.includes(" quali-export "));
    expect(log.indexOf(DEPLOY)).toBeGreaterThan(-1);
    expect(log.indexOf(DEPLOY)).toBeLessThan(pages);
    expect(log.slice(pages).filter((line) => line === DEPLOY)).toHaveLength(1);
    expect(output).toEqual(["keep_notes=true"]);
  });

  it("keeps the notes of what is on the site when the page's files cannot follow", () => {
    due("weather 1", "quali_laps 1");
    const { status, output, log } = ci("run", { ...token, BAD_PAGES: "1" });
    expect(status).toBe(1);
    expect(remote()).toBe("github-actions[bot]|chore(data): round 1 weather");
    expect(log.filter((line) => line === DEPLOY)).toHaveLength(1);
    expect(output).toEqual(["keep_notes=true"]);
    expect(readFileSync(at("app/.weekend-runs.local"), "utf8")).toMatch(/^2\S+Z weather 1\n$/);
  });

  it("starts the deployment again when that fails", () => {
    due("weather 1");
    ghFails(1);
    const { status, log } = ci("run", token);
    expect(status).toBe(0);
    expect(log.filter((line) => line === DEPLOY)).toHaveLength(2);
  });

  it("says so when the deployment cannot be started", () => {
    due("weather 1");
    ghFails(9);
    const { status, text, output } = ci("run", token);
    expect(status).toBe(1);
    expect(text).toMatch(/::error::.*Pages/);
    expect(output).toEqual(["keep_notes=true"]);
  });
});
