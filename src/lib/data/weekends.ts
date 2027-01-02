import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { validateIngest, type IngestBody } from "@/lib/ingest-core";
import { FACTORS, NEWS_DIRECTIONS, NEWS_SIZES, NEWS_STAGES, STORED_NEWS_TYPES } from "@/lib/model";
import { NEWS_HELPS_MAX } from "@/lib/news-gains";
import type { WeekendNewsRow } from "./weekend-news";
import { validateResults, type ResultsBody } from "@/lib/results-core";
import type { ExportTables } from "./export";

// The inputs of one race weekend for the static site: data/weekends/<season>-<round>/<file>.json, every file
// optional (docs/work/PRA-59-static-race-weekends.md, AC-1). The export reads them all and writes none.
export const WEEKEND_FILES = [
  "race_week",
  "post_quali",
  "results",
  "news",
  "weather",
  "outlook",
] as const;
export type WeekendFile = (typeof WEEKEND_FILES)[number];

export const WEATHER_SESSIONS = ["friday", "saturday", "sunday"] as const;

const time = z.iso.datetime({ offset: false });
const fraction = z.number().min(0).max(1);

export const weatherSessions = z
  .array(
    z.strictObject({
      session: z.enum(WEATHER_SESSIONS),
      rain_prob: fraction,
      air_temp_c: z.number(),
      track_temp_c: z.number().nullable(),
      wind_kph: z.number().min(0),
      humidity: fraction,
    }),
  )
  .refine(
    (s) => s.length === 3 && new Set(s.map((x) => x.session)).size === 3,
    "must be friday, saturday and sunday, once each",
  );
const weatherFile = z.strictObject({
  fetched_at: time,
  source: z.string().min(1),
  sessions: weatherSessions,
});
export type WeatherFile = z.infer<typeof weatherFile>;

const newsFile = z.strictObject({
  fetched_at: time,
  /** The stories the model did not keep, so that it is not asked about them again. The site has no use for them. */
  left_out: z.array(z.strictObject({ team_id: z.string(), source_url: z.string() })),
  rows: z.array(
    z.strictObject({
      race_id: z.string(),
      team_id: z.string(),
      driver_id: z.string().nullable(),
      type: z.enum(STORED_NEWS_TYPES),
      size: z.enum(NEWS_SIZES),
      direction: z.enum(NEWS_DIRECTIONS),
      factor: z.enum(FACTORS),
      confidence: fraction,
      headline: z.string().min(1),
      summary: z.string(),
      source_name: z.string(),
      source_url: z.url({ protocol: /^https?$/ }),
      published_at: time,
      stage: z.enum(NEWS_STAGES),
      is_sample: z.literal(false),
      /** Who gains from it, when it is bad news and the model named somebody. */
      helps: z
        .array(
          z.strictObject({
            team_id: z.string(),
            driver_id: z.string().nullable(),
            size: z.enum(NEWS_SIZES),
          }),
        )
        .min(1)
        .max(NEWS_HELPS_MAX)
        .optional(),
    }),
  ),
});
export type NewsFile = {
  fetched_at: string;
  left_out: { team_id: string; source_url: string }[];
  rows: WeekendNewsRow[];
};

// Odds for a race made after another race's result, before its own race week (docs/work/PRA-62-later-races.md):
// `results` is the mark of the results they were made from.
const outlookFile = z.strictObject({
  results: z.string().regex(/^[0-9a-f]{16}$/),
  request: z.record(z.string(), z.unknown()),
});

export type Weekend = {
  season: number;
  round: number;
  requests: IngestBody[];
  /** The race_week odds among the requests are an outlook, made before the race's own week. */
  outlook?: true;
  results?: ResultsBody;
  news?: NewsFile;
  weather?: WeatherFile;
};

export const weekendDir = (season: number, round: number): string =>
  `${season}-${String(round).padStart(2, "0")}`;

/** Checks the files of one weekend folder, keyed by name without .json. Throws an error that names the file. */
export function checkWeekend(
  dir: string,
  files: Record<string, unknown>,
  tables: ExportTables,
): Weekend {
  const m = /^(\d{4})-(\d{2})$/.exec(dir);
  if (!m) throw new Error(`${dir}: not a <season>-<round> folder such as 2027-01`);
  const season = Number(m[1]);
  const round = Number(m[2]);
  const race = tables.races.find((r) => r.season === season && r.round === round);
  if (!race) throw new Error(`${dir}: no race for season ${season} round ${round}`);

  const refuse = (file: string, errors: string[]): never => {
    throw new Error(`${dir}/${file}.json: ${errors.join(" ")}`);
  };
  const parse = <T>(file: string, schema: z.ZodType<T>, body: unknown): T => {
    const p = schema.safeParse(body);
    if (p.success) return p.data;
    return refuse(
      file,
      p.error.issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}.`),
    );
  };
  /** Before the endpoint's rules, which would judge a file in the wrong folder by the wrong race. */
  const mustBeFor = (file: string, b: unknown, stage?: string) => {
    if (typeof b !== "object" || b === null) return;
    const has = b as Record<string, unknown>;
    if (has["season"] !== season || has["round"] !== round || has["stage"] !== stage)
      refuse(file, [`is for ${has["season"]} round ${has["round"]} ${has["stage"] ?? ""}`.trim()]);
  };
  const known: readonly string[] = WEEKEND_FILES;
  for (const file of Object.keys(files))
    if (!known.includes(file)) refuse(file, [`not one of ${WEEKEND_FILES.join(", ")}`]);

  const teamName = new Map(tables.teams.map((t) => [t.id, t.name]));
  const teamOf = new Map(tables.drivers.map((d) => [d.id, d.team_id]));
  const lineup = tables.drivers
    .filter((d) => !d.is_reserve)
    .map((d) => ({ code: d.code, team: teamName.get(d.team_id) ?? "" }));

  const weekend: Weekend = { season, round, requests: [] };
  const addOdds = (file: string, body: unknown, stage: string) => {
    mustBeFor(file, body, stage);
    const checked = validateIngest(body, { raceFound: true, lineup });
    if (!checked.ok) return refuse(file, checked.errors);
    weekend.requests.push(checked.data);
  };
  for (const stage of ["race_week", "post_quali"] as const)
    if (stage in files) addOdds(stage, files[stage], stage);
  // The race-week odds take the outlook's place.
  if ("outlook" in files && !("race_week" in files)) {
    addOdds("outlook", parse("outlook", outlookFile, files["outlook"]).request, "race_week");
    weekend.outlook = true;
  }
  if ("results" in files) {
    mustBeFor("results", files["results"]);
    const checked = validateResults(files["results"], {
      raceFound: true,
      isSprint: race.is_sprint,
      lineup,
    });
    if (!checked.ok) return refuse("results", checked.errors);
    weekend.results = checked.data;
  }
  if ("news" in files) {
    const news = parse("news", newsFile, files["news"]);
    for (const row of news.rows) {
      if (row.race_id !== race.id)
        refuse("news", [`${row.source_url} belongs to another race (${row.race_id})`]);
      if (!teamName.has(row.team_id))
        refuse("news", [`${row.source_url} names an unknown team (${row.team_id})`]);
      if (row.driver_id !== null && teamOf.get(row.driver_id) !== row.team_id)
        refuse("news", [`${row.source_url} names a driver not on that team (${row.driver_id})`]);
      for (const { team_id, driver_id } of row.helps ?? []) {
        if (!teamName.has(team_id))
          refuse("news", [`${row.source_url} helps an unknown team (${team_id})`]);
        if (driver_id !== null && teamOf.get(driver_id) !== team_id)
          refuse("news", [`${row.source_url} helps a driver not on that team (${driver_id})`]);
      }
    }
    weekend.news = news;
  }
  if ("weather" in files) weekend.weather = parse("weather", weatherFile, files["weather"]);
  return weekend;
}

/** The files of one weekend folder by name without .json, not checked yet. */
export type WeekendFolder = { dir: string; files: Record<string, unknown> };

/**
 * The weekend folders under `root` in round order. No folder at all is a season not started yet; a file the reader
 * would otherwise pass over (results.JSON, or one outside a round's folder) is an error.
 */
export function readWeekendFolders(root: string): WeekendFolder[] {
  if (!existsSync(root)) return [];
  const names = (dir: string) =>
    readdirSync(dir)
      .filter((n) => !n.startsWith("."))
      .sort();
  return names(root).map((dir) => {
    if (!statSync(path.join(root, dir)).isDirectory())
      throw new Error(`${dir}: not a <season>-<round> folder such as 2027-01`);
    const files: Record<string, unknown> = {};
    for (const name of names(path.join(root, dir))) {
      if (!name.endsWith(".json")) throw new Error(`${dir}/${name}: not a .json file`);
      try {
        files[name.slice(0, -5)] = JSON.parse(readFileSync(path.join(root, dir, name), "utf8"));
      } catch (e) {
        throw new Error(`${dir}/${name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { dir, files };
  });
}

/** The mark an outlook file carries; undefined if there is no such file or no mark in it. */
export const madeFrom = (outlook: unknown): unknown =>
  typeof outlook === "object" && outlook !== null && "results" in outlook
    ? outlook.results
    : undefined;

/** A mark of the stored results: it changes when a result is added or corrected, and with nothing else. */
export function resultsMark(folders: WeekendFolder[]): string {
  const results = folders
    .filter((f) => "results" in f.files)
    .map((f): [string, unknown] => [f.dir, f.files["results"]])
    .sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash("sha256").update(JSON.stringify(results)).digest("hex").slice(0, 16);
}

/** The weekend folders under `root`, read and checked, in round order. */
export const readWeekends = (root: string, tables: ExportTables): Weekend[] =>
  readWeekendFolders(root).map(({ dir, files }) => checkWeekend(dir, files, tables));
