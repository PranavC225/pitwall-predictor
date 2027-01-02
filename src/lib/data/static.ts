import { notFound } from "@tanstack/react-router";
import type { Tables } from "@/integrations/supabase/types";
import { sideLoader } from "@/lib/loading";
import { latestStageOdds, MODEL_VERSION_PREFIX } from "@/lib/model";
import type { NewsHelp } from "@/lib/news-gains";
import type {
  Calendar,
  CircuitLite,
  DriverLite,
  FactorLite,
  Favourite,
  NewsFeedRow,
  NewsRow,
  PredictionRow,
  RaceDetail,
  RaceLite,
  ScoreRow,
  SeasonOdds,
  StageOddsRow,
  StoredResult,
  WeatherRow,
} from "@/lib/queries";
import type { Backend } from "./backend";
import { fail } from "./util";

/**
 * The static build's backend: public/data/<table>.json, one array of table rows per file, with the same columns as
 * the app's tables (docs/MIGRATION.md). Joins, filters and orders reproduce the Supabase backend's queries.
 * Never imports the Supabase client, so the static bundle can leave it out.
 */
export type StaticTables = {
  circuits: Tables<"circuits">;
  drivers: Tables<"drivers">;
  news_events: Tables<"news_events"> & { helps?: NewsHelp[] | undefined };
  prediction_factors: Tables<"prediction_factors">;
  predictions: Tables<"predictions">;
  races: Tables<"races">;
  results: Tables<"results">;
  scores: Tables<"scores">;
  sprint_results: Tables<"sprint_results">;
  teams: Tables<"teams">;
  weather: Omit<Tables<"weather">, "track_temp_c"> &
    Pick<WeatherRow, "track_temp_c" | "is_climate">;
};
export type TableName = keyof StaticTables;
export type LoadTable = <T extends TableName>(table: T) => Promise<StaticTables[T][]>;

export const STATIC_TABLES: TableName[] = [
  "circuits",
  "drivers",
  "news_events",
  "prediction_factors",
  "predictions",
  "races",
  "results",
  "scores",
  "sprint_results",
  "teams",
  "weather",
];
const SEASON = 2027;

/** Fetches public/data/<table>.json under the site's base path, once per table. */
export function fetchTables(base: string = import.meta.env.BASE_URL ?? "/"): LoadTable {
  const cache = new Map<TableName, Promise<unknown[]>>();
  return <T extends TableName>(table: T) => {
    let rows = cache.get(table);
    if (!rows) {
      rows = fetch(`${base}data/${table}.json`).then(async (res) => {
        if (!res.ok) throw new Error(`${res.status} for data/${table}.json`);
        return (await res.json()) as unknown[];
      });
      rows.catch(() => cache.delete(table));
      cache.set(table, rows);
    }
    return rows as Promise<StaticTables[T][]>;
  };
}

function pick<T, K extends keyof T>(row: T, keys: K[]): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const k of keys) out[k] = row[k];
  return out;
}
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const CIRCUIT_KEYS: (keyof Tables<"circuits">)[] = [
  "id",
  "name",
  "location",
  "country",
  "length_km",
  "laps",
  "turns",
  "rain_prob_base",
  "overtaking",
  "outline_points",
];

export function createStaticBackend(load: LoadTable): Backend {
  async function tables<T extends TableName[]>(
    what: string,
    ...names: T
  ): Promise<{ [I in keyof T]: StaticTables[T[I] & TableName][] }> {
    try {
      return (await Promise.all(names.map((n) => load(n)))) as {
        [I in keyof T]: StaticTables[T[I] & TableName][];
      };
    } catch (error) {
      fail(what, error instanceof Error ? error.message : String(error));
    }
  }

  function raceLite(
    r: Tables<"races">,
    circuits: Map<string, Tables<"circuits">>,
  ): RaceLite | null {
    const circuit = circuits.get(r.circuit_id);
    if (!circuit) return null;
    return {
      id: r.id,
      round: r.round,
      name: r.name,
      start_date: r.start_date,
      race_date: r.race_date,
      is_sprint: r.is_sprint,
      news_fetched_at: r.news_fetched_at,
      circuit: pick(circuit, CIRCUIT_KEYS) as CircuitLite,
    };
  }

  return {
    async news(): Promise<NewsFeedRow[]> {
      const [news, teams, races, drivers] = await tables(
        "news",
        "news_events",
        "teams",
        "races",
        "drivers",
      );
      const team = new Map(teams.map((t) => [t.id, t]));
      const race = new Map(races.map((r) => [r.id, r]));
      const driver = new Map(drivers.map((d) => [d.id, d]));
      return [...news]
        .sort(
          (a, b) => Date.parse(b.published_at) - Date.parse(a.published_at) || byText(b.id, a.id),
        )
        .map((n) => {
          const t = n.team_id ? team.get(n.team_id) : null;
          const r = n.race_id ? race.get(n.race_id) : null;
          return {
            ...n,
            team: t ? pick(t, ["id", "name", "short_name", "color", "sort_order"]) : null,
            race: r ? pick(r, ["id", "name", "round", "season"]) : null,
            ...(n.helps && {
              gainers: n.helps.map(
                (h) => (h.driver_id ? driver.get(h.driver_id) : team.get(h.team_id))?.name ?? "",
              ),
            }),
          };
        });
    },
    async drivers(): Promise<DriverLite[]> {
      const [drivers, teams] = await tables("drivers", "drivers", "teams");
      const team = new Map(teams.map((t) => [t.id, t]));
      return [...drivers]
        .sort((a, b) => byText(a.code, b.code))
        .flatMap((d) => {
          const t = team.get(d.team_id);
          if (!t) return [];
          return [
            {
              id: d.id,
              code: d.code,
              name: d.name,
              number: d.number,
              wet_skill: d.wet_skill,
              is_reserve: d.is_reserve,
              last_season_position: d.last_season_position ?? null,
              team: pick(t, ["id", "name", "short_name", "color", "sort_order"]),
            },
          ];
        });
    },

    async calendar(): Promise<Calendar> {
      const [races, circuits, predictions, scores] = await tables(
        "calendar",
        "races",
        "circuits",
        "predictions",
        "scores",
      );
      const circuit = new Map(circuits.map((c) => [c.id, c]));
      const outRaces = races
        .filter((r) => r.season === SEASON)
        .sort((a, b) => a.round - b.round)
        .flatMap((r) => raceLite(r, circuit) ?? []);
      // The race_favourites view: the base prediction with the highest p_win per race and stage.
      const best = new Map<string, Tables<"predictions">>();
      for (const p of predictions) {
        if (p.variant !== "base") continue;
        const key = `${p.race_id}\u0000${p.stage}`;
        const current = best.get(key);
        if (!current || p.p_win > current.p_win) best.set(key, p);
      }
      const favourites: Favourite[] = [...best.values()]
        .sort((a, b) => byText(a.race_id, b.race_id) || byText(a.stage, b.stage))
        .map((p) => ({
          race_id: p.race_id,
          stage: p.stage,
          driver_id: p.driver_id,
          p_win: p.p_win,
          model_version: p.model_version ?? "",
        }));
      const runs = predictions
        .filter((p) => p.variant === "base" && p.model_version.startsWith(MODEL_VERSION_PREFIX))
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
      return {
        races: outRaces,
        favourites,
        scoredRaceIds: scores.filter((s) => s.source === "model").map((s) => s.race_id),
        lastRun: runs[0] ? pick(runs[0], ["created_at", "model_version"]) : null,
      };
    },

    async race(round: number): Promise<RaceDetail> {
      const [races, circuits] = await tables("race", "races", "circuits");
      const row = races.find((r) => r.season === SEASON && r.round === round);
      const race = row ? raceLite(row, new Map(circuits.map((c) => [c.id, c]))) : null;
      if (!race) throw notFound();
      const { missing, side } = sideLoader();
      const [[predictions], factors, weather, news, results] = await Promise.all([
        tables("predictions", "predictions"),
        side("factors", () => load("prediction_factors")),
        side("weather", () => load("weather")),
        side("news", () => load("news_events")),
        side("results", () => load("results")),
      ]);
      const mine = predictions.filter((p) => p.race_id === race.id);
      const ids = new Set(mine.map((p) => p.id));
      const published = (n: Tables<"news_events">) =>
        n.published_at === null ? Infinity : Date.parse(n.published_at);
      return {
        race,
        predictions: mine.map((p): PredictionRow =>
          pick(p, [
            "id",
            "stage",
            "variant",
            "driver_id",
            "p_win",
            "p_podium",
            "model_version",
            "generated_at",
            "created_at",
          ]),
        ),
        factors: factors
          .filter((f) => ids.has(f.prediction_id))
          .sort((a, b) => byText(a.id, b.id))
          .map((f): FactorLite =>
            pick(f, [
              "prediction_id",
              "factor",
              "value",
              "weight",
              "contribution",
              "raw_value",
              "field_mean",
            ]),
          ),
        weather: weather
          .filter((w) => w.race_id === race.id)
          .map((w): WeatherRow => ({
            ...pick(w, [
              "session",
              "rain_prob",
              "air_temp_c",
              "track_temp_c",
              "wind_kph",
              "humidity",
              "is_sample",
            ]),
            // Every row that is not made up comes from scripts/weekend/weather.ts or climate.ts.
            ...(!w.is_sample && { source: "open-meteo" }),
            ...(w.is_climate && { is_climate: true }),
          })),
        // Newest first; like Postgres's DESC, rows without a date come first.
        news: news
          .filter((n) => n.race_id === race.id || n.race_id === null)
          .sort((a, b) => published(b) - published(a))
          .map((n): NewsRow =>
            pick(n, [
              "id",
              "race_id",
              "team_id",
              "driver_id",
              "headline",
              "summary",
              "factor",
              "stage",
              "is_sample",
              "type",
              "direction",
              "size",
              "confidence",
              "source_name",
              "source_url",
              "published_at",
              "helps",
            ]),
          ),
        grid: results
          .filter((r) => r.race_id === race.id)
          .map((r) => pick(r, ["driver_id", "grid_position", "finish_position", "is_sample"])),
        missing,
      };
    },

    async seasonOdds(): Promise<StageOddsRow[]> {
      const [predictions, races] = await tables("season odds", "predictions", "races");
      const season = new Set(races.filter((r) => r.season === SEASON).map((r) => r.id));
      return predictions
        .filter(
          (p) =>
            p.variant === "base" &&
            p.model_version.startsWith(MODEL_VERSION_PREFIX) &&
            season.has(p.race_id),
        )
        .sort((a, b) => byText(a.id, b.id))
        .map((p) =>
          pick(p, ["race_id", "stage", "driver_id", "p_win", "p_podium", "generated_at"]),
        );
    },

    async latestOdds(driverIds: string[]): Promise<SeasonOdds> {
      if (driverIds.length === 0) return { odds: [], factors: [] };
      const [predictions, factors, races] = await tables(
        "latest odds",
        "predictions",
        "prediction_factors",
        "races",
      );
      const wanted = new Set(driverIds);
      const season = new Set(races.filter((r) => r.season === SEASON).map((r) => r.id));
      const base = predictions.filter(
        (p) =>
          p.variant === "base" &&
          p.model_version.startsWith(MODEL_VERSION_PREFIX) &&
          season.has(p.race_id),
      );
      // Over every driver, so odds from before someone lost his seat are not kept for him.
      const latest = latestStageOdds(base);
      const mine = base
        .filter((p) => wanted.has(p.driver_id) && latest.get(p.race_id)?.stage === p.stage)
        .sort((a, b) => byText(a.id, b.id));
      const owner = new Map(mine.map((p) => [p.id, p]));
      return {
        odds: mine.map((p) => pick(p, ["driver_id", "race_id", "p_win", "p_podium"])),
        factors: factors
          .filter((f) => owner.has(f.prediction_id))
          .sort((a, b) => byText(a.id, b.id))
          .flatMap((f) => {
            const p = owner.get(f.prediction_id);
            if (!p) return [];
            return [
              {
                driver_id: p.driver_id,
                race_id: p.race_id,
                factor: f.factor,
                contribution: f.contribution,
                field_mean: f.field_mean,
              },
            ];
          }),
      };
    },

    async scores(): Promise<{ scores: ScoreRow[]; hasResults: boolean }> {
      const [scores, results] = await tables("scores", "scores", "results");
      return {
        scores: scores.map((s): ScoreRow =>
          pick(s, ["race_id", "stage", "source", "brier_win", "brier_podium"]),
        ),
        hasResults: results.length > 0,
      };
    },

    async results(raceId: string): Promise<{ race: StoredResult[]; sprint: StoredResult[] }> {
      const [race, sprint] = await tables("results", "results", "sprint_results");
      const cols = (r: Tables<"results"> | Tables<"sprint_results">): StoredResult =>
        pick(r, ["driver_id", "grid_position", "finish_position", "status", "points"]);
      return {
        race: race.filter((r) => r.race_id === raceId).map(cols),
        sprint: sprint.filter((r) => r.race_id === raceId).map(cols),
      };
    },
  };
}
