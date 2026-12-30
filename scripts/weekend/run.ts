// What the commands that store one round's files share: store.ts, weather.ts and news.ts.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { STORE_PATHS, storeWeekend, type StoreInput } from "../../src/lib/data/weekend-store";
import type { NewsFile, WeatherFile } from "../../src/lib/data/weekends";

export const SEASON = 2027;
/** "The data is not published yet: try again later", as the race-weekend scripts and the Python jobs say it. */
export const NOT_OUT_YET = 75;
/** "A setting is missing": trying again does not help. */
export const NOT_SET_UP = 78;

export type Run = { round: number; now: Date; dryRun: boolean; files: string[] };

/**
 * --round N [--dry-run] [--now TIME], and what else is on the line. --now is for a rehearsal. A real write refuses an
 * earlier time than the clock's: a race that has started would look as if it had not, and its files could be changed.
 */
export function readRun(usage: string): Run & { refuse: (why: string) => never } {
  const refuse = (why: string): never => {
    console.error(`${why}\nusage: ${usage}`);
    process.exit(2);
  };
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      round: { type: "string" },
      now: { type: "string" },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const round = Number(values.round);
  if (!Number.isInteger(round) || round < 1) refuse("--round needs a round number");
  const now = values.now ? new Date(values.now) : new Date();
  if (Number.isNaN(now.getTime())) refuse(`--now ${values.now} is not a time`);
  const dryRun = values["dry-run"];
  if (values.now && !dryRun && now.getTime() < Date.now())
    refuse(`--now ${values.now} is in the past: only a --dry-run can go back`);
  return { round, now, dryRun, files: positionals, refuse };
}

/** Stores the files and says what changed. */
export function storeFiles(run: Run, files: StoreInput["files"], sim?: string): void {
  const { changed, times } = storeWeekend({
    season: SEASON,
    round: run.round,
    files,
    ...(sim ? { sim } : {}),
    now: run.now,
    dryRun: run.dryRun,
    paths: STORE_PATHS,
  });
  if (changed.length === 0) console.log("no change");
  for (const file of changed) console.log(`${run.dryRun ? "would write" : "wrote"} ${file}`);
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
