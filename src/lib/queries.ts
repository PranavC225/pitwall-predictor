import { queryOptions } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { MODEL_VERSION_PREFIX } from "./model";

function one<T>(v: T | T[] | null | undefined): T | null {
  if (Array.isArray(v)) return v[0] ?? null;
  return v ?? null;
}
function fail(what: string, message: string): never {
  console.error(`[pitwall] ${what}: ${message}`);
  throw new Error(`Could not load ${what}`);
}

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
  team: TeamLite;
}

export const driversQuery = queryOptions({
  queryKey: ["drivers"],
  staleTime: 5 * 60_000,
  queryFn: async (): Promise<DriverLite[]> => {
    const { data, error } = await supabase
      .from("drivers")
      .select(
        "id,code,name,number,wet_skill,is_reserve,team:teams(id,name,short_name,color,sort_order)",
      )
      .order("code");
    if (error) fail("drivers", error.message);
    const out: DriverLite[] = [];
    for (const d of data) {
      const team = one(d.team);
      if (team)
        out.push({
          id: d.id,
          code: d.code,
          name: d.name,
          number: d.number,
          wet_skill: d.wet_skill,
          is_reserve: d.is_reserve,
          team,
        });
    }
    return out;
  },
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

const RACE_SELECT =
  "id,round,name,start_date,race_date,is_sprint,news_fetched_at,circuit:circuits(id,name,location,country,length_km,laps,turns,rain_prob_base,overtaking,outline_points)";

export const calendarQuery = queryOptions({
  queryKey: ["calendar"],
  queryFn: async (): Promise<Calendar> => {
    const [races, favs, scores, last] = await Promise.all([
      supabase.from("races").select(RACE_SELECT).eq("season", 2027).order("round"),
      supabase.from("race_favourites").select("race_id,stage,driver_id,p_win,model_version"),
      supabase.from("scores").select("race_id").eq("source", "model"),
      supabase
        .from("predictions")
        .select("created_at,model_version")
        .eq("variant", "base")
        .like("model_version", `${MODEL_VERSION_PREFIX}%`)
        .order("created_at", { ascending: false })
        .limit(1),
    ]);
    if (races.error) fail("calendar", races.error.message);
    if (favs.error) fail("favourites", favs.error.message);
    if (scores.error) fail("scores", scores.error.message);
    if (last.error) fail("model status", last.error.message);
    const outRaces: RaceLite[] = [];
    for (const r of races.data) {
      const circuit = one(r.circuit);
      if (circuit) outRaces.push({ ...r, circuit });
    }
    const favourites: Favourite[] = [];
    for (const f of favs.data) {
      if (f.race_id && f.stage && f.driver_id && f.p_win !== null) {
        favourites.push({
          race_id: f.race_id,
          stage: f.stage,
          driver_id: f.driver_id,
          p_win: f.p_win,
          model_version: f.model_version ?? "",
        });
      }
    }
    return {
      races: outRaces,
      favourites,
      scoredRaceIds: scores.data.map((s) => s.race_id),
      lastRun: last.data[0] ?? null,
    };
  },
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
  track_temp_c: number;
  wind_kph: number;
  humidity: number;
  is_sample: boolean;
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
}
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
}

async function fetchFactors(raceId: string): Promise<FactorLite[]> {
  const out: FactorLite[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await supabase
      .from("prediction_factors")
      .select(
        "id,prediction_id,factor,value,weight,contribution,raw_value,field_mean,predictions!inner(race_id)",
      )
      .eq("predictions.race_id", raceId)
      .order("id")
      .range(from, from + page - 1);
    if (error) fail("factors", error.message);
    for (const f of data) {
      out.push({
        prediction_id: f.prediction_id,
        factor: f.factor,
        value: f.value,
        weight: f.weight,
        contribution: f.contribution,
        raw_value: f.raw_value,
        field_mean: f.field_mean,
      });
    }
    if (data.length < page) break;
  }
  return out;
}

export const raceQuery = (round: number) =>
  queryOptions({
    queryKey: ["race", round],
    queryFn: async (): Promise<RaceDetail> => {
      const raceRes = await supabase
        .from("races")
        .select(RACE_SELECT)
        .eq("season", 2027)
        .eq("round", round)
        .maybeSingle();
      if (raceRes.error) fail("race", raceRes.error.message);
      const circuit = raceRes.data ? one(raceRes.data.circuit) : null;
      if (!raceRes.data || !circuit) throw notFound();
      const race: RaceLite = { ...raceRes.data, circuit };
      const [preds, factors, weather, news, grid] = await Promise.all([
        supabase
          .from("predictions")
          .select("id,stage,variant,driver_id,p_win,p_podium,model_version,generated_at,created_at")
          .eq("race_id", race.id),
        fetchFactors(race.id),
        supabase
          .from("weather")
          .select("session,rain_prob,air_temp_c,track_temp_c,wind_kph,humidity,is_sample")
          .eq("race_id", race.id),
        supabase
          .from("news_events")
          .select(
            "id,race_id,team_id,driver_id,headline,summary,factor,stage,is_sample,type,direction,size,confidence,source_name,source_url",
          )
          .or(`race_id.eq.${race.id},race_id.is.null`)
          .order("published_at", { ascending: false }),
        supabase
          .from("results")
          .select("driver_id,grid_position,finish_position,is_sample")
          .eq("race_id", race.id),
      ]);
      if (preds.error) fail("predictions", preds.error.message);
      if (weather.error) fail("weather", weather.error.message);
      if (news.error) fail("news", news.error.message);
      if (grid.error) fail("results", grid.error.message);
      return {
        race,
        predictions: preds.data,
        factors,
        weather: weather.data,
        news: news.data,
        grid: grid.data,
      };
    },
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
  queryFn: async (): Promise<{ scores: ScoreRow[]; hasResults: boolean }> => {
    const [scores, results] = await Promise.all([
      supabase.from("scores").select("race_id,stage,source,brier_win,brier_podium"),
      supabase.from("results").select("id", { count: "exact", head: true }),
    ]);
    if (scores.error) fail("scores", scores.error.message);
    if (results.error) fail("results", results.error.message);
    return { scores: scores.data, hasResults: (results.count ?? 0) > 0 };
  },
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
    queryFn: async (): Promise<{ race: StoredResult[]; sprint: StoredResult[] }> => {
      const cols = "driver_id,grid_position,finish_position,status,points";
      const [race, sprint] = await Promise.all([
        supabase.from("results").select(cols).eq("race_id", raceId),
        supabase.from("sprint_results").select(cols).eq("race_id", raceId),
      ]);
      if (race.error) fail("results", race.error.message);
      if (sprint.error) fail("sprint results", sprint.error.message);
      return { race: race.data, sprint: sprint.data };
    },
  });
