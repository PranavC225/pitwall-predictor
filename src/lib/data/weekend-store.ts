import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { EXPORT_PATHS, exportFiles, type ExportPaths } from "./export-files";
import { raceWeekMonday } from "./due";
import { parseSchedule, timesOf, type RoundTimes } from "./schedule";
import {
  madeFrom,
  readWeekendFolders,
  resultsMark,
  weekendDir,
  type WeekendFile,
  type WeekendFolder,
} from "./weekends";

// Stores one race weekend's files for the static site and rebuilds its tables
// (docs/work/PRA-59-static-race-weekends.md, AC-7 to AC-9). scripts/weekend/store.ts is the command.
export type StorePaths = ExportPaths & { sim: string; schedule: string };
export const STORE_PATHS: StorePaths = {
  ...EXPORT_PATHS,
  sim: "data/sim",
  schedule: "data/schedule/2027.json",
};

/** An outlook has its own store: it belongs to the results of all races before it. */
export type StoredFile = Exclude<WeekendFile, "outlook">;

export type StoreInput = {
  season: number;
  round: number;
  /** The new files: what each is, and where it was written. */
  files: Partial<Record<StoredFile, string>>;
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

/** A file to write and its text. */
type Write = [string, string];

/** The simulator settings in `file`, which must be this race's, and the write they need if they are new. */
function newSettings(
  paths: StorePaths,
  file: string,
  season: number,
  round: number,
): { stage: string; write?: Write } {
  const text = readFileSync(file, "utf8");
  const settings = JSON.parse(text) as { season: number; round: number; stage: string };
  const { stage } = settings;
  if (settings.season !== season || settings.round !== round)
    throw new Error(
      `simulator settings for ${settings.season} round ${settings.round} ${stage} ` +
        `do not go with the odds for ${season} round ${round}`,
    );
  const target = path.join(paths.sim, `${season}-${round}-${stage}.json`);
  const old = readText(target);
  if (old !== undefined && sameContent(settings, JSON.parse(old))) return { stage };
  // The model's own text: its numbers (0.0) would not survive a rewrite.
  return { stage, write: [target, text] };
}

/** The site's tables that change with these folders. Always compared, so that a second run repairs a half-done one. */
const tableWrites = (paths: StorePaths, replace: WeekendFolder[]): Write[] =>
  exportFiles(paths, replace)
    .files.map(([name, text]): Write => [path.join(paths.out, name), text])
    .filter(([file, text]) => readText(file) !== text);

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

  const writes: Write[] = [];
  const files = { ...stored };
  for (const [name, file] of Object.entries(input.files)) {
    const body: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (name in stored && sameContent(body, stored[name])) continue;
    if (name !== "results") mayChange(name);
    files[name] = body;
    writes.push([path.join(paths.weekends, dir, `${name}.json`), JSON.stringify(body) + "\n"]);
  }

  if (input.sim) {
    const { stage, write } = newSettings(paths, input.sim, season, round);
    if (!(stage in input.files))
      throw new Error(`simulator settings for ${stage}, but no odds for it`);
    if (write) {
      mayChange("simulator settings");
      writes.push(write);
    }
  }

  writes.push(...tableWrites(paths, Object.keys(files).length ? [{ dir, files }] : []));
  if (!input.dryRun) for (const [file, text] of writes) replaceFile(file, text);
  return { changed: writes.map(([file]) => file), times };
}

export type OutlooksInput = {
  season: number;
  /** Per race its odds (an ordinary race_week request) and the simulator settings that go with them. */
  outlooks: { round: number; request: string; sim: string }[];
  now: Date;
  dryRun: boolean;
  paths: StorePaths;
};

/**
 * Stores new odds for later races, all or none, made from the results stored now (docs/work/PRA-62-later-races.md).
 * The same odds from other results do count as a change: the file's mark says which results it is up to date with.
 * `tooLate` has the races left out because their odds were made in their own race week: the race-week odds are due there.
 */
export function storeOutlooks(input: OutlooksInput): { changed: string[]; tooLate: number[] } {
  const { season, paths } = input;
  const schedule = parseSchedule(JSON.parse(readFileSync(paths.schedule, "utf8")));
  const folders = readWeekendFolders(paths.weekends);
  if (!folders.some(({ files }) => "results" in files))
    throw new Error(`no results of ${season} are stored: later races keep their season-start odds`);
  const results = resultsMark(folders);

  const writes: Write[] = [];
  // These say that a race is done, so they are written last: a run that broke off is due again.
  const marks: Write[] = [];
  const tooLate: number[] = [];
  const replace: WeekendFolder[] = [];
  for (const { round, request, sim } of input.outlooks) {
    const dir = weekendDir(season, round);
    const stored = folders.find((f) => f.dir === dir)?.files ?? {};
    const times = timesOf(schedule, season, round);
    if (hasStarted(stored, times, input.now))
      throw new Error(
        `${season} round ${round} has started (${times.race}): too late for new odds`,
      );
    if ("race_week" in stored)
      throw new Error(`${season} round ${round} has its race-week odds already`);

    const body = JSON.parse(readFileSync(request, "utf8")) as { generated_at: string };
    if (Date.parse(body.generated_at) >= raceWeekMonday(times.race)) {
      tooLate.push(round);
      continue;
    }
    const outlook = { results, request: body };
    const old = stored["outlook"] as { request: unknown } | undefined;
    if (madeFrom(old) !== results || !sameContent(outlook.request, old?.request)) {
      replace.push({ dir, files: { ...stored, outlook } });
      marks.push([path.join(paths.weekends, dir, "outlook.json"), JSON.stringify(outlook) + "\n"]);
    }
    const { stage, write } = newSettings(paths, sim, season, round);
    if (stage !== "race_week")
      throw new Error(`simulator settings for ${season} round ${round}: ${stage}, not race_week`);
    if (write) writes.push(write);
  }

  writes.push(...tableWrites(paths, replace), ...marks);
  if (!input.dryRun) for (const [file, text] of writes) replaceFile(file, text);
  return { changed: writes.map(([file]) => file), tooLate };
}
