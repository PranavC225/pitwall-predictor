// What the commands that store one round's files share: store.ts, weather.ts and news.ts.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { parseSchedule, timesOf, type RoundTimes } from "../../src/lib/data/schedule";
import {
  hasStarted,
  STORE_PATHS,
  storeWeekend,
  type StoreInput,
} from "../../src/lib/data/weekend-store";
import {
  readWeekendFolders,
  weekendDir,
  type NewsFile,
  type WeatherFile,
} from "../../src/lib/data/weekends";

export const SEASON = 2027;
/** "The data is not published yet: try again later", as the race-weekend scripts and the Python jobs say it. */
export const NOT_OUT_YET = 75;
/** "A setting is missing": trying again does not help. */
export const NOT_SET_UP = 78;

export type Run = { round: number; now: Date; dryRun: boolean; files: string[] };

/** Reads the command line; what it cannot use is one line, the usage and exit 2. */
function readLine<T extends NonNullable<ParseArgsConfig["options"]>>(usage: string, options: T) {
  const refuse = (why: string): never => {
    console.error(`${why}\nusage: ${usage}`);
    process.exit(2);
  };
  const time = (value: string | undefined): Date => {
    const now = value ? new Date(value) : new Date();
    if (Number.isNaN(now.getTime())) refuse(`--now ${value} is not a time`);
    return now;
  };
  try {
    return { ...parseArgs({ allowPositionals: true, options }), refuse, time };
  } catch (e) {
    return refuse(e instanceof Error ? e.message : String(e));
  }
}

/** [--late | --outlook | --awaited | --next] [--now TIME], for due.ts, which changes nothing. */
export function readDue(usage: string): {
  now: Date;
  which?: "late" | "outlook" | "awaited" | "next";
} {
  const { values, positionals, refuse, time } = readLine(usage, {
    now: { type: "string" },
    late: { type: "boolean", default: false },
    outlook: { type: "boolean", default: false },
    awaited: { type: "boolean", default: false },
    next: { type: "boolean", default: false },
  });
  if (positionals.length > 0) refuse(`${positionals.join(" ")}: takes no files`);
  const asked = (["late", "outlook", "awaited", "next"] as const).filter((name) => values[name]);
  if (asked.length > 1) refuse(`--${asked.join(" and --")}: one at a time`);
  return { now: time(values.now), which: asked[0] };
}

/**
 * --round N [--dry-run] [--now TIME], and what else is on the line. --now is for a rehearsal. A real write refuses an
 * earlier time than the clock's: a race that has started would look as if it had not, and its files could be changed.
 */
export function readRun(usage: string): Run & { refuse: (why: string) => never } {
  const { values, positionals, refuse, time } = readLine(usage, {
    round: { type: "string" },
    now: { type: "string" },
    "dry-run": { type: "boolean", default: false },
  });
  const round = Number(values.round);
  if (!Number.isInteger(round) || round < 1) refuse("--round needs a round number");
  const now = time(values.now);
  const dryRun = values["dry-run"];
  if (values.now && !dryRun && now.getTime() < Date.now())
    refuse(`--now ${values.now} is in the past: only a --dry-run can go back`);
  return { round, now, dryRun, files: positionals, refuse };
}

/** What the round has stored: its folder's files as they are now. */
export const storedFiles = (round: number): Record<string, unknown> =>
  readWeekendFolders(STORE_PATHS.weekends).find((f) => f.dir === weekendDir(SEASON, round))
    ?.files ?? {};

/** The latest round with a result on the site, 0 before the first. */
export const latestResult = (): number =>
  Math.max(
    0,
    ...readWeekendFolders(STORE_PATHS.weekends)
      .filter(({ dir, files }) => dir.startsWith(`${SEASON}-`) && "results" in files)
      .map(({ dir }) => Number(dir.slice(-2))),
  );

/** The round's times, for a command that asks others first: storeWeekend refuses a race that has started only later. */
export function timesBeforeRace(run: Run, what: string): RoundTimes {
  const schedule = parseSchedule(JSON.parse(readFileSync(STORE_PATHS.schedule, "utf8")));
  const times = timesOf(schedule, SEASON, run.round);
  if (hasStarted(storedFiles(run.round), times, run.now))
    throw new Error(
      `round ${run.round} has started (${times.race}): its ${what} can no longer change`,
    );
  return times;
}

/** The time that decides what may still change: asking can take long enough for the race to start. */
export const storeTime = (run: Run): Date =>
  run.dryRun ? run.now : new Date(Math.max(run.now.getTime(), Date.now()));

export function sayChanged(run: Run, changed: string[]): void {
  if (changed.length === 0) console.log("no change");
  for (const file of changed) console.log(`${run.dryRun ? "would write" : "wrote"} ${file}`);
}

/** Stores the files and says what changed. */
export function storeFiles(run: Run, files: StoreInput["files"], sim?: string): void {
  const { changed, times } = storeWeekend({
    season: SEASON,
    round: run.round,
    files,
    ...(sim ? { sim } : {}),
    now: storeTime(run),
    dryRun: run.dryRun,
    paths: STORE_PATHS,
  });
  sayChanged(run, changed);
  if (times.source !== "jolpica")
    console.error(
      `warning: round ${run.round}'s start, ${times.race}, is an estimate (${times.source}); ` +
        "until Jolpica publishes it, check it: the odds can change up to that time",
    );
}

/** The same for one file made here. */
export function storeMade(run: Run, made: { weather: WeatherFile } | { news: NewsFile }): void {
  const dir = mkdtempSync(path.join(tmpdir(), "weekend-"));
  try {
    const files: StoreInput["files"] = {};
    for (const [name, body] of Object.entries(made)) {
      const file = path.join(dir, `${name}.json`);
      writeFileSync(file, JSON.stringify(body));
      files[name as "weather" | "news"] = file;
    }
    storeFiles(run, files);
  } finally {
    rmSync(dir, { recursive: true });
  }
}

/** Runs a command; what goes wrong is one line and exit 1. */
export async function main(command: () => void | Promise<void>): Promise<void> {
  try {
    await command();
  } catch (e) {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  }
}
