import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { EXPORT_PATHS, exportFiles, type ExportPaths } from "./export-files";
import { parseSchedule, timesOf, type RoundTimes } from "./schedule";
import { readWeekendFolders, weekendDir, type WeekendFile } from "./weekends";

// Stores one race weekend's files for the static site and rebuilds its tables
// (docs/work/PRA-59-static-race-weekends.md, AC-7 to AC-9). scripts/weekend/store.ts is the command.
export type StorePaths = ExportPaths & { sim: string; schedule: string };
export const STORE_PATHS: StorePaths = {
  ...EXPORT_PATHS,
  sim: "data/sim",
  schedule: "data/schedule/2027.json",
};

export type StoreInput = {
  season: number;
  round: number;
  /** The new files: what each is, and where it was written. */
  files: Partial<Record<WeekendFile, string>>;
  /** The strategy lab's settings that go with one of the odds in `files`. */
  sim?: string;
  now: Date;
  dryRun: boolean;
  paths: StorePaths;
};

const STAMPS = ["generated_at", "fetched_at"];
/** The same content, whenever it was made. Compared as JSON keeps it: the model writes -0.0, a stored file has 0. */
const sameContent = (a: unknown, b: unknown): boolean => {
  const bare = (v: unknown) =>
    typeof v === "object" && v !== null
      ? Object.fromEntries(Object.entries(v).filter(([k]) => !STAMPS.includes(k)))
      : v;
  const kept = (v: unknown): unknown => JSON.parse(JSON.stringify(bare(v)));
  return isDeepStrictEqual(kept(a), kept(b));
};
const readText = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : undefined);
/** Replaces a file in one step, so that a run killed here leaves the old file or the new one, never half of one. */
export const replaceFile = (file: string, text: string) => {
  const dir = path.dirname(file);
  mkdirSync(dir, { recursive: true });
  // A dotfile: readWeekendFolders ignores one that a killed run left behind.
  const temporary = path.join(dir, `.${path.basename(file)}.tmp`);
  writeFileSync(temporary, text);
  renameSync(temporary, file);
};

/** From here on the weekend's files are a record: only its results can still be corrected. */
export const hasStarted = (stored: object, times: RoundTimes, now: Date): boolean =>
  "results" in stored || now.getTime() >= Date.parse(times.race);

/**
 * Checks the new files, builds the whole export with them in memory, and only then writes what changed: the weekend's
 * files, the settings and the site's tables. A file with the content already stored is no change, so the stored one
 * stays with its own time. From the race's start its odds, settings, news and weather are the record of what the site
 * said before it, and a change to them is refused; its results can still be corrected. The start is the one in the
 * schedule file; the times returned tell whether that is a published one or an estimate.
 */
export function storeWeekend(input: StoreInput): { changed: string[]; times: RoundTimes } {
  const { season, round, paths } = input;
  const dir = weekendDir(season, round);
  const times = timesOf(
    parseSchedule(JSON.parse(readFileSync(paths.schedule, "utf8"))),
    season,
    round,
  );
  const { race } = times;
  const stored = readWeekendFolders(paths.weekends).find((f) => f.dir === dir)?.files ?? {};
  const started = hasStarted(stored, times, input.now);
  const mayChange = (what: string) => {
    if (started)
      throw new Error(
        `${season} round ${round} has started (${race}): its ${what} can no longer change`,
      );
  };

  const writes: [string, string][] = [];
  const files = { ...stored };
  for (const [name, file] of Object.entries(input.files)) {
    const body: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (name in stored && sameContent(body, stored[name])) continue;
    if (name !== "results") mayChange(name);
    files[name] = body;
    writes.push([path.join(paths.weekends, dir, `${name}.json`), JSON.stringify(body) + "\n"]);
  }

  if (input.sim) {
    const text = readFileSync(input.sim, "utf8");
    const settings = JSON.parse(text) as { season: number; round: number; stage: string };
    const { stage } = settings;
    if (settings.season !== season || settings.round !== round || !(stage in input.files))
      throw new Error(
        `simulator settings for ${settings.season} round ${settings.round} ${stage} ` +
          `do not go with the odds for ${season} round ${round}`,
      );
    const file = path.join(paths.sim, `${season}-${round}-${stage}.json`);
    const old = readText(file);
    if (old === undefined || !sameContent(settings, JSON.parse(old))) {
      mayChange("simulator settings");
      // The model's own text: its numbers (0.0) would not survive a rewrite.
      writes.push([file, text]);
    }
  }

  // Always compared, so that running it again repairs a run that stopped half way.
  for (const [name, text] of exportFiles(
    paths,
    Object.keys(files).length ? { dir, files } : undefined,
  ).files) {
    const file = path.join(paths.out, name);
    if (readText(file) !== text) writes.push([file, text]);
  }

  if (!input.dryRun) for (const [file, text] of writes) replaceFile(file, text);
  return { changed: writes.map(([file]) => file), times };
}
