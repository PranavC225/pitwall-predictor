import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  MODEL_VERSION,
  MODEL_VERSION_PREFIX,
  championshipOrder,
  isModelVersion,
  type DriverInput,
} from "./model";
import { planRace, type ModelBaseRow } from "./predict-core";

function check<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error || res.data === null) {
    console.error(`[predict] ${what} failed`, res.error?.message);
    throw new Error(`Could not ${what}`);
  }
  return res.data;
}

type StoredModelRow = ModelBaseRow & { race_id: string };

/** Base predictions the Python model sent for these races. runPredict reads them, never writes them. */
async function loadModelBase(raceIds: string[]): Promise<StoredModelRow[]> {
  const out: StoredModelRow[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await supabaseAdmin
      .from("predictions")
      .select("race_id,stage,driver_id,p_win,p_podium,model_version,generated_at")
      .in("race_id", raceIds)
      .eq("variant", "base")
      .like("model_version", `${MODEL_VERSION_PREFIX}%`)
      .order("id")
      .range(from, from + page - 1);
    if (error) {
      console.error("[predict] load model predictions failed", error.message);
      throw new Error("Could not load model predictions");
    }
    for (const r of data) if (isModelVersion(r.model_version)) out.push(r);
    if (data.length < page) break;
  }
  return out;
}

export interface PredictSummary {
  model_version: string;
  races: number;
  /** Race stages whose base odds came from the Python model and were left untouched. */
  model_stages: number;
  predictions: number;
  factors: number;
  scored_races: number;
}

/**
 * Refreshes one race, or every race. With `laterScored`, the season's later rounds that already
 * have a result are refreshed too: their championship baseline depends on this race's points.
 */
export async function runPredict(
  raceId?: string,
  opts: { laterScored?: boolean } = {},
): Promise<PredictSummary> {
  const db = supabaseAdmin;
  const [circuitsR, racesR, teamsR, driversR, weatherR, newsR, resultsR, oddsR, sprintsR] =
    await Promise.all([
      db.from("circuits").select("*"),
      db.from("races").select("*").order("round"),
      db.from("teams").select("*"),
      db.from("drivers").select("*").order("code"),
      db.from("weather").select("race_id,session,rain_prob"),
      db.from("news_events").select("*"),
      db.from("results").select("race_id,driver_id,grid_position,finish_position,status,points"),
      db.from("odds").select("race_id,driver_id,p_win,p_podium"),
      db.from("sprint_results").select("race_id,driver_id,points"),
    ]);
  const circuits = check(circuitsR, "load circuits");
  const allRaces = check(racesR, "load races");
  const teams = check(teamsR, "load teams");
  const drivers = check(driversR, "load drivers");
  const weather = check(weatherR, "load weather");
  const news = check(newsR, "load news");
  const results = check(resultsR, "load results");
  const odds = check(oddsR, "load odds");
  const sprints = check(sprintsR, "load sprint results");

  const target = raceId ? allRaces.find((r) => r.id === raceId) : undefined;
  const withResult = new Set(results.map((r) => r.race_id));
  const races = raceId
    ? allRaces.filter(
        (r) =>
          r.id === raceId ||
          (opts.laterScored === true &&
            target !== undefined &&
            r.season === target.season &&
            r.round > target.round &&
            withResult.has(r.id)),
      )
    : allRaces;
  if (races.length === 0) throw new Error("Race not found");

  const teamById = new Map(teams.map((t) => [t.id, t]));
  const circuitById = new Map(circuits.map((c) => [c.id, c]));
  const inputs: DriverInput[] = [];
  for (const d of drivers) {
    const t = teamById.get(d.team_id);
    // The placeholder model rates the season line-up only; a reserve has no rating.
    if (!t || d.is_reserve) continue;
    inputs.push({
      id: d.id,
      driver_skill: d.driver_skill,
      experience: d.experience,
      wet_skill: d.wet_skill,
      team: { team_pace: t.team_pace, power: t.power, downforce: t.downforce, grip: t.grip },
    });
  }
  const teamOfDriver = new Map(drivers.map((d) => [d.id, d.team_id]));

  const now = new Date().toISOString();
  const modelByRace = new Map<string, StoredModelRow[]>();
  for (const r of await loadModelBase(races.map((x) => x.id))) {
    const list = modelByRace.get(r.race_id) ?? [];
    list.push(r);
    modelByRace.set(r.race_id, list);
  }

  let nPredictions = 0;
  let nFactors = 0;
  let nModelStages = 0;
  let nScored = 0;
  for (const race of races) {
    const circuit = circuitById.get(race.circuit_id);
    if (!circuit) continue;
    const sunday = weather.find((w) => w.race_id === race.id && w.session === "sunday");
    // Championship order before this race: the points of the season's earlier races and sprints,
    // else last season's order.
    const earlier = new Set(
      allRaces.filter((r) => r.season === race.season && r.round < race.round).map((r) => r.id),
    );
    const championship = championshipOrder(
      drivers,
      results.filter((r) => earlier.has(r.race_id)),
      sprints.filter((r) => earlier.has(r.race_id)),
    );
    const plan = planRace({
      raceId: race.id,
      circuit,
      sundayRainProb: sunday ? sunday.rain_prob : null,
      drivers: inputs,
      teamOfDriver,
      news,
      results: results.filter((r) => r.race_id === race.id),
      odds: odds.filter((o) => o.race_id === race.id),
      championship,
      modelBase: modelByRace.get(race.id) ?? [],
      now,
      newId: () => crypto.randomUUID(),
    });

    // One database call, one transaction per race: its old news odds, placeholder odds,
    // factors and scores go and the new ones arrive together, or nothing changes.
    const saved = await db.rpc("replace_race_predictions", {
      p_race_id: race.id,
      p_predictions: plan.predictions,
      p_factors: plan.factors,
      p_scores: plan.scores.map((sc) => ({ ...sc })),
    });
    if (saved.error) {
      console.error(`[predict] save round ${race.round} failed`, saved.error.message);
      throw new Error(
        `Could not save predictions for round ${race.round} (nothing changed for it): ${saved.error.message}`,
      );
    }
    nPredictions += plan.predictions.length;
    nFactors += plan.factors.length;
    nModelStages += plan.modelStages.length;
    if (plan.scores.length > 0) nScored += 1;
  }

  return {
    model_version: MODEL_VERSION,
    races: races.length,
    model_stages: nModelStages,
    predictions: nPredictions,
    factors: nFactors,
    scored_races: nScored,
  };
}
