import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Track } from "@/lib/tracks";
import { parseClimate } from "./climate";
import {
  applyModelRequests,
  withClimate,
  withRaceLaps,
  withTracks,
  type ExportTables,
  type ModelRequest,
} from "./export";
import { parseCalendar } from "./schedule";
import { STATIC_TABLES } from "./static";
import { checkWeekend, readWeekendFolders, type Weekend, type WeekendFolder } from "./weekends";

/** Where the static site's data comes from and goes to, relative to the repo's root. */
export type ExportPaths = {
  /** The app's tables from Lovable (docs/MIGRATION.md, step 1). */
  backup: string;
  /** One publish run's request files, and the stage to take from them. */
  requests: string;
  stage: string;
  weekends: string;
  tracks: string;
  /** The season's races, for the laps each one runs over. */
  calendar: string;
  /** The usual weather of each race, for as long as it has no forecast. */
  climate: string;
  out: string;
};
export const EXPORT_PATHS: ExportPaths = {
  backup: "data/app-export/2026-12-18",
  requests: "data/model-requests/pre_season",
  stage: "pre_season",
  weekends: "data/weekends",
  tracks: "data/tracks",
  calendar: "actors/f1-model/calendar_2027.csv",
  climate: "data/climate/2027.json",
  out: "public/data",
};

const read = (dir: string, name: string) => JSON.parse(readFileSync(path.join(dir, name), "utf8"));

/**
 * The static site's table files as text, built from the tracked inputs; nothing is written. `replace` stands in for
 * those weekends' folders on disk, so a change can be tried before it is stored.
 */
export function exportFiles(paths: Omit<ExportPaths, "out">, replace: WeekendFolder[] = []) {
  const backup = withClimate(
    Object.fromEntries(
      STATIC_TABLES.map((t) => [t, read(paths.backup, `${t}.json`)]),
    ) as ExportTables,
    parseClimate(JSON.parse(readFileSync(paths.climate, "utf8"))),
  );
  const requests: ModelRequest[] = [];
  const skipped: string[] = [];
  for (const name of readdirSync(paths.requests)
    .filter((n) => n.endsWith(".json"))
    .sort()) {
    const request = read(paths.requests, name) as ModelRequest;
    if (request.stage === paths.stage) requests.push(request);
    else skipped.push(`${name}: stage ${request.stage}`);
  }

  const replaced = new Set(replace.map((f) => f.dir));
  const weekends: Weekend[] = readWeekendFolders(paths.weekends)
    .filter((f) => !replaced.has(f.dir))
    .concat(replace)
    .sort((a, b) => (a.dir < b.dir ? -1 : 1))
    .map(({ dir, files }) => checkWeekend(dir, files, backup));

  const tables = applyModelRequests(backup, read(paths.backup, "odds.json"), requests, weekends);
  const tracks = new Map(
    tables.circuits.map((c) => [c.slug, read(paths.tracks, `${c.slug}.json`) as Track]),
  );
  const calendar = parseCalendar(readFileSync(paths.calendar, "utf8"));
  tables.circuits = withRaceLaps(withTracks(tables.circuits, tracks), calendar);
  const files = STATIC_TABLES.map((t): [string, string] => [
    `${t}.json`,
    JSON.stringify(tables[t]) + "\n",
  ]);
  return { files, tables, requests, weekends, skipped };
}
