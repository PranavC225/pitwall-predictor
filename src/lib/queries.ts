import { queryOptions } from "@tanstack/react-query";
import { backend } from "./data";
import { PAGE_LIMIT_MS, within, type SideData } from "./loading";
import type { NewsHelp } from "./news-gains";

// Every data read in the app goes through these queries. The backend is fixed at build time by
// VITE_DATA_SOURCE (src/lib/data): the app's database (default, the Lovable build) or public/data/*.json.

export interface TeamLite {
  id: string;
  name: string;
  short_name: string;
  color: string;
  sort_order: number;
}
export interface DriverLite {
  id: string;
  code: string;
  name: string;
  number: number;
  wet_skill: number;
  /** A stand-in stored from an ingest request; never part of the season line-up. */
  is_reserve: boolean;
  /** Final position in the 2026 championship; null when he was not classified. */
  last_season_position: number | null;
  team: TeamLite;
}

export const driversQuery = queryOptions({
  queryKey: ["drivers"],
  staleTime: 5 * 60_000,
  queryFn: (): Promise<DriverLite[]> => within(PAGE_LIMIT_MS, () => backend.drivers()),
});

export interface CircuitLite {
  id: string;
  name: string;
  location: string;
  country: string;
  length_km: number;
  laps: number;
  turns: number;
  rain_prob_base: number;
  overtaking: number;
  outline_points: string;
}
export interface RaceLite {
  id: string;
  round: number;
  name: string;
  start_date: string;
  race_date: string;
  is_sprint: boolean;
  news_fetched_at: string | null;
  circuit: CircuitLite;
}
export interface Favourite {
  /** Which model produced these odds; the Season page shows the Python model's only. */
  model_version: string;
  race_id: string;
  stage: string;
  driver_id: string;
  p_win: number;
}
export interface Calendar {
  races: RaceLite[];
  favourites: Favourite[];
  scoredRaceIds: string[];
  lastRun: { created_at: string; model_version: string } | null;
}

export const calendarQuery = queryOptions({
  queryKey: ["calendar"],
  queryFn: (): Promise<Calendar> => within(PAGE_LIMIT_MS, () => backend.calendar()),
});

export interface PredictionRow {
  id: string;
  stage: string;
  variant: string;
  driver_id: string;
  p_win: number;
  p_podium: number;
  model_version: string;
  generated_at: string | null;
  created_at: string;
}
export interface FactorLite {
  prediction_id: string;
  factor: string;
  value: number;
  weight: number;
  contribution: number;
  raw_value: number | null;
  field_mean: number | null;
}
export interface WeatherRow {
  session: string;
  rain_prob: number;
  air_temp_c: number;
  /** Null while a forecast on the static site does not have it yet. */
  track_temp_c: number | null;
  wind_kph: number;
  humidity: number;
  is_sample: boolean;
  /** Set by the static site only: Open-Meteo's licence asks for a link next to its data. */
  source?: "open-meteo";
  /** Set by the static site only: what the weather usually is on these dates, while there is no forecast. */
  is_climate?: true;
}
export interface NewsRow {
  id: string;
  race_id: string | null;
  team_id: string | null;
  driver_id: string | null;
  headline: string;
  summary: string;
  factor: string;
  stage: string;
  is_sample: boolean;
  type: string;
  direction: string | null;
  size: string;
  confidence: number;
  source_name: string | null;
  source_url: string | null;
  published_at: string;
  /** Who gains from bad news. Only the static site's news has it; the Lovable app's table has no such column. */
  helps?: NewsHelp[] | null | undefined;
}
export interface NewsFeedRow extends NewsRow {
  /** The names of those in `helps`, in the same order. */
  gainers?: string[];
  team: TeamLite | null;
  race: { id: string; name: string; round: number; season: number } | null;
}

/** All stored news, including samples and season-wide items, newest first. */
export const newsQuery = queryOptions({
  queryKey: ["news"],
  queryFn: (): Promise<NewsFeedRow[]> => within(PAGE_LIMIT_MS, () => backend.news()),
});

export interface RaceDetail {
  race: RaceLite;
  predictions: PredictionRow[];
  factors: FactorLite[];
  weather: WeatherRow[];
  news: NewsRow[];
  grid: {
    driver_id: string;
    grid_position: number | null;
    finish_position: number | null;
    is_sample: boolean;
  }[];
  /** What did not load: these parts are empty although there may be data. */
  missing: SideData[];
}

export const raceQuery = (round: number) =>
  queryOptions({
    queryKey: ["race", round],
    queryFn: (): Promise<RaceDetail> => within(PAGE_LIMIT_MS, () => backend.race(round)),
  });

export interface SeasonOddsRow {
  driver_id: string;
  race_id: string;
  p_win: number;
  p_podium: number;
}
export interface SeasonFactorRow {
  driver_id: string;
  race_id: string;
  factor: string;
  contribution: number;
  field_mean: number | null;
}
export interface SeasonOdds {
  odds: SeasonOddsRow[];
  factors: SeasonFactorRow[];
}
/** The Python model's latest base odds and stored top factors for these drivers, for each 2027 race. */
export const latestOddsQuery = (driverIds: string[]) => {
  const ids = [...driverIds].sort();
  return queryOptions({
    queryKey: ["latest-odds", ids],
    queryFn: (): Promise<SeasonOdds> => within(PAGE_LIMIT_MS, () => backend.latestOdds(ids)),
  });
};

export interface StageOddsRow {
  race_id: string;
  stage: string;
  driver_id: string;
  p_win: number;
  p_podium: number;
  generated_at: string | null;
}
/** The Python model's base odds for every 2027 race at every stage it has sent; the Season page's top 3 and outlook. */
export const seasonOddsQuery = queryOptions({
  queryKey: ["season-odds"],
  queryFn: (): Promise<StageOddsRow[]> => within(PAGE_LIMIT_MS, () => backend.seasonOdds()),
});

export interface ScoreRow {
  race_id: string;
  stage: string;
  source: string;
  brier_win: number;
  brier_podium: number;
}
export const scoresQuery = queryOptions({
  queryKey: ["scores"],
  queryFn: (): Promise<{ scores: ScoreRow[]; hasResults: boolean }> =>
    within(PAGE_LIMIT_MS, () => backend.scores()),
});

export interface StoredResult {
  driver_id: string;
  grid_position: number | null;
  finish_position: number | null;
  status: string;
  points: number;
}
/** A race weekend's stored race and sprint result, for the admin entry form. */
export const resultsQuery = (raceId: string) =>
  queryOptions({
    queryKey: ["results", raceId],
    queryFn: (): Promise<{ race: StoredResult[]; sprint: StoredResult[] }> =>
      within(PAGE_LIMIT_MS, () => backend.results(raceId)),
  });
