import { notFound } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { sideLoader } from "@/lib/loading";
import { latestStageOdds, MODEL_VERSION_PREFIX, type StageOdds } from "@/lib/model";
import { circuitOutline } from "@/lib/tracks";
import type {
  Calendar,
  CircuitLite,
  DriverLite,
  FactorLite,
  Favourite,
  NewsFeedRow,
  RaceDetail,
  RaceLite,
  ScoreRow,
  SeasonOdds,
  StageOddsRow,
  StoredResult,
} from "@/lib/queries";
import type { Backend } from "./backend";
import { TRACKS } from "./tracks";
import { fail, one } from "./util";

/** The Lovable build's backend: the app's database through the Supabase client. */
export const supabaseBackend: Backend = {
  news: async (): Promise<NewsFeedRow[]> => {
    const items: NewsFeedRow[] = [];
    // Continue until empty, even when the service returns fewer rows than requested.
    for (let from = 0; ;) {
      const { data, error } = await supabase
        .from("news_events")
        .select(
          "*,team:teams(id,name,short_name,color,sort_order),race:races(id,name,round,season)",
        )
        .order("published_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, from + 999);
      if (error) fail("news", error.message);
      if (data.length === 0) break;
      items.push(...data.map((n) => ({ ...n, team: one(n.team), race: one(n.race) })));
      from += data.length;
    }
    return items;
  },
  drivers: async (): Promise<DriverLite[]> => {
    const { data, error } = await supabase
      .from("drivers")
      .select(
        "id,code,name,number,wet_skill,is_reserve,last_season_position,team:teams(id,name,short_name,color,sort_order)",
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
          last_season_position: d.last_season_position,
          team,
        });
    }
    return out;
  },

  calendar: async (): Promise<Calendar> => {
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
      if (circuit) outRaces.push({ ...r, circuit: circuitLite(circuit) });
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

  race: async (round: number): Promise<RaceDetail> => {
    const raceRes = await supabase
      .from("races")
      .select(RACE_SELECT)
      .eq("season", 2027)
      .eq("round", round)
      .maybeSingle();
    if (raceRes.error) fail("race", raceRes.error.message);
    const circuit = raceRes.data ? one(raceRes.data.circuit) : null;
    if (!raceRes.data || !circuit) throw notFound();
    const race: RaceLite = { ...raceRes.data, circuit: circuitLite(circuit) };
    const { missing, side } = sideLoader();
    const [preds, factors, weather, news, grid] = await Promise.all([
      supabase
        .from("predictions")
        .select("id,stage,variant,driver_id,p_win,p_podium,model_version,generated_at,created_at")
        .eq("race_id", race.id),
      side("factors", () => fetchFactors(race.id)),
      side("weather", async () => {
        const { data, error } = await supabase
          .from("weather")
          .select("session,rain_prob,air_temp_c,track_temp_c,wind_kph,humidity,is_sample")
          .eq("race_id", race.id);
        if (error) fail("weather", error.message);
        return data;
      }),
      side("news", async () => {
        const { data, error } = await supabase
          .from("news_events")
          .select(
            "id,race_id,team_id,driver_id,headline,summary,factor,stage,is_sample,type,direction,size,confidence,source_name,source_url,published_at",
          )
          .or(`race_id.eq.${race.id},race_id.is.null`)
          .order("published_at", { ascending: false });
        if (error) fail("news", error.message);
        return data;
      }),
      side("results", async () => {
        const { data, error } = await supabase
          .from("results")
          .select("driver_id,grid_position,finish_position,is_sample")
          .eq("race_id", race.id);
        if (error) fail("results", error.message);
        return data;
      }),
    ]);
    if (preds.error) fail("predictions", preds.error.message);
    return { race, predictions: preds.data, factors, weather, news, grid, missing };
  },

  seasonOdds: async (): Promise<StageOddsRow[]> => {
    const out: StageOddsRow[] = [];
    // Continue until empty, even when the service returns fewer rows than requested.
    for (let from = 0; ;) {
      const { data, error } = await supabase
        .from("predictions")
        .select("race_id,stage,driver_id,p_win,p_podium,generated_at,races!inner(season)")
        .eq("variant", "base")
        .like("model_version", `${MODEL_VERSION_PREFIX}%`)
        .eq("races.season", 2027)
        .order("id")
        .range(from, from + 999);
      if (error) fail("season odds", error.message);
      if (data.length === 0) break;
      for (const p of data)
        out.push({
          race_id: p.race_id,
          stage: p.stage,
          driver_id: p.driver_id,
          p_win: p.p_win,
          p_podium: p.p_podium,
          generated_at: p.generated_at,
        });
      from += data.length;
    }
    return out;
  },

  latestOdds: async (driverIds: string[]): Promise<SeasonOdds> => {
    const out: SeasonOdds = { odds: [], factors: [] };
    if (driverIds.length === 0) return out;
    // Every driver's rows, so odds from before someone lost his seat are not kept for him.
    const base: (StageOdds & { id: string })[] = [];
    // Continue until empty, even when the service returns fewer rows than requested.
    for (let from = 0; ;) {
      const { data, error } = await supabase
        .from("predictions")
        .select("id,race_id,stage,driver_id,p_win,p_podium,races!inner(season)")
        .eq("variant", "base")
        .like("model_version", `${MODEL_VERSION_PREFIX}%`)
        .eq("races.season", 2027)
        .order("id")
        .range(from, from + 999);
      if (error) fail("latest odds", error.message);
      if (data.length === 0) break;
      base.push(...data);
      from += data.length;
    }
    const latest = latestStageOdds(base);
    const owner = new Map<string, { driver_id: string; race_id: string }>();
    for (const p of base) {
      if (!driverIds.includes(p.driver_id) || latest.get(p.race_id)?.stage !== p.stage) continue;
      const { driver_id, race_id, p_win, p_podium } = p;
      owner.set(p.id, { driver_id, race_id });
      out.odds.push({ driver_id, race_id, p_win, p_podium });
    }
    const ids = [...owner.keys()];
    // 100 ids per request keeps the address short.
    for (let at = 0; at < ids.length; at += 100) {
      const chunk = ids.slice(at, at + 100);
      for (let from = 0; ;) {
        const { data, error } = await supabase
          .from("prediction_factors")
          .select("id,prediction_id,factor,contribution,field_mean")
          .in("prediction_id", chunk)
          .order("id")
          .range(from, from + 999);
        if (error) fail("latest factors", error.message);
        if (data.length === 0) break;
        for (const f of data) {
          const o = owner.get(f.prediction_id);
          if (o)
            out.factors.push({
              ...o,
              factor: f.factor,
              contribution: f.contribution,
              field_mean: f.field_mean,
            });
        }
        from += data.length;
      }
    }
    return out;
  },

  scores: async (): Promise<{ scores: ScoreRow[]; hasResults: boolean }> => {
    const [scores, results] = await Promise.all([
      supabase.from("scores").select("race_id,stage,source,brier_win,brier_podium"),
      supabase.from("results").select("id", { count: "exact", head: true }),
    ]);
    if (scores.error) fail("scores", scores.error.message);
    if (results.error) fail("results", results.error.message);
    return { scores: scores.data, hasResults: (results.count ?? 0) > 0 };
  },

  results: async (raceId: string): Promise<{ race: StoredResult[]; sprint: StoredResult[] }> => {
    const cols = "driver_id,grid_position,finish_position,status,points";
    const [race, sprint] = await Promise.all([
      supabase.from("results").select(cols).eq("race_id", raceId),
      supabase.from("sprint_results").select(cols).eq("race_id", raceId),
    ]);
    if (race.error) fail("results", race.error.message);
    if (sprint.error) fail("sprint results", sprint.error.message);
    return { race: race.data, sprint: sprint.data };
  },
};

const RACE_SELECT =
  "id,round,name,start_date,race_date,is_sprint,news_fetched_at,circuit:circuits(id,name,location,country,length_km,laps,turns,rain_prob_base,overtaking,slug)";

/** A circuit row with its outline drawn from data/tracks/, as in the static site's data. The table's own
 * outline_points are hand-drawn sketches and are not read. */
function circuitLite({
  slug,
  ...circuit
}: Omit<CircuitLite, "outline_points"> & { slug: string }): CircuitLite {
  return { ...circuit, outline_points: circuitOutline(slug, TRACKS) };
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
