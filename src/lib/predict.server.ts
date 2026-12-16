import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  MODEL_VERSION,
  predictRace,
  scoreRace,
  STAGES,
  VARIANTS,
  isStage,
  type DriverInput,
  type Factor,
  type ScoreRaceInput,
  type Stage,
} from "./model";

function check<T>(res: { data: T | null; error: { message: string } | null }, what: string): T {
  if (res.error || res.data === null) {
    console.error(`[predict] ${what} failed`, res.error?.message);
    throw new Error(`Could not ${what}`);
  }
  return res.data;
}

async function insertChunked<T>(
  rows: T[],
  size: number,
  insert: (chunk: T[]) => PromiseLike<{ error: { message: string } | null }>,
  what: string,
) {
  for (let i = 0; i < rows.length; i += size) {
    const { error } = await insert(rows.slice(i, i + size));
    if (error) {
      console.error(`[predict] ${what} failed`, error.message);
      throw new Error(`Could not ${what}`);
    }
  }
}

export interface PredictSummary {
  model_version: string;
  races: number;
  predictions: number;
  factors: number;
  scored_races: number;
}

export async function runPredict(raceId?: string): Promise<PredictSummary> {
  const db = supabaseAdmin;
  const [circuitsR, racesR, teamsR, driversR, weatherR, newsR, resultsR, oddsR] = await Promise.all([
    db.from("circuits").select("*"),
    db.from("races").select("*").order("round"),
    db.from("teams").select("*"),
    db.from("drivers").select("*").order("code"),
    db.from("weather").select("race_id,session,rain_prob"),
    db.from("news_events").select("*"),
    db.from("results").select("race_id,driver_id,grid_position,finish_position,status"),
    db.from("odds").select("race_id,driver_id,p_win,p_podium"),
  ]);
  const circuits = check(circuitsR, "load circuits");
  const allRaces = check(racesR, "load races");
  const teams = check(teamsR, "load teams");
  const drivers = check(driversR, "load drivers");
  const weather = check(weatherR, "load weather");
  const news = check(newsR, "load news");
  const results = check(resultsR, "load results");
  const odds = check(oddsR, "load odds");

  const races = raceId ? allRaces.filter((r) => r.id === raceId) : allRaces;
  if (races.length === 0) throw new Error("Race not found");

  const teamById = new Map(teams.map((t) => [t.id, t]));
  const circuitById = new Map(circuits.map((c) => [c.id, c]));
  const inputs: DriverInput[] = [];
  for (const d of drivers) {
    const t = teamById.get(d.team_id);
    if (!t) continue;
    inputs.push({
      id: d.id,
      driver_skill: d.driver_skill,
      experience: d.experience,
      wet_skill: d.wet_skill,
      team: { team_pace: t.team_pace, power: t.power, downforce: t.downforce, grip: t.grip },
    });
  }
  const teamOfDriver = new Map(drivers.map((d) => [d.id, d.team_id]));

  const predictionRows: {
    id: string;
    race_id: string;
    stage: Stage;
    driver_id: string;
    variant: string;
    p_win: number;
    p_podium: number;
    model_version: string;
  }[] = [];
  const factorRows: {
    prediction_id: string;
    factor: string;
    value: number;
    weight: number;
    contribution: number;
  }[] = [];
  const scoreRows: {
    race_id: string;
    stage: string;
    source: string;
    brier_win: number;
    brier_podium: number;
    log_loss_win: number;
    n_drivers: number;
    computed_at: string;
  }[] = [];
  const now = new Date().toISOString();

  for (const race of races) {
    const circuit = circuitById.get(race.circuit_id);
    if (!circuit) continue;
    const sunday = weather.find((w) => w.race_id === race.id && w.session === "sunday");
    const raceResults = results.filter((r) => r.race_id === race.id);
    const grid = new Map<string, number>();
    for (const r of raceResults) if (r.grid_position) grid.set(r.driver_id, r.grid_position);

    const racePredictions: ScoreRaceInput["predictions"] = [];

    STAGES.forEach((stage, stageIdx) => {
      const rainProb = stage === "pre_season" || !sunday ? circuit.rain_prob_base : sunday.rain_prob;
      const adjustments = new Map<string, Partial<Record<Factor, number>>>();
      for (const n of news) {
        if (n.race_id && n.race_id !== race.id) continue;
        const from = isStage(n.stage) ? STAGES.indexOf(n.stage) : 1;
        if (from > stageIdx) continue;
        for (const d of inputs) {
          const hit = n.driver_id ? n.driver_id === d.id : n.team_id === teamOfDriver.get(d.id);
          if (!hit) continue;
          const cur = adjustments.get(d.id) ?? {};
          const f = n.factor as Factor;
          cur[f] = (cur[f] ?? 0) + n.impact;
          adjustments.set(d.id, cur);
        }
      }
      for (const variant of VARIANTS) {
        const preds = predictRace(inputs, circuit, stage, {
          rainProb,
          ...(variant === "news" ? { adjustments } : {}),
          ...(stage === "post_quali" && grid.size > 0 ? { grid } : {}),
        });
        for (const p of preds) {
          racePredictions.push({
            stage,
            variant,
            driver_id: p.driver_id,
            p_win: p.p_win,
            p_podium: p.p_podium,
          });
          const id = crypto.randomUUID();
          predictionRows.push({
            id,
            race_id: race.id,
            stage,
            driver_id: p.driver_id,
            variant,
            p_win: p.p_win,
            p_podium: p.p_podium,
            model_version: MODEL_VERSION,
          });
          for (const f of p.factors) factorRows.push({ prediction_id: id, ...f });
        }
      }
    });

    // Score every stage once the race has a winner.
    const raceScores = scoreRace({
      results: raceResults,
      predictions: racePredictions,
      odds: odds.filter((o) => o.race_id === race.id),
    });
    for (const sc of raceScores) scoreRows.push({ race_id: race.id, ...sc, computed_at: now });
  }

  const raceIds = races.map((r) => r.id);
  const del = await db.from("predictions").delete().in("race_id", raceIds);
  if (del.error) {
    console.error("[predict] clear failed", del.error.message);
    throw new Error("Could not clear old predictions");
  }
  await insertChunked(predictionRows, 1000, (c) => db.from("predictions").insert(c), "save predictions");
  await insertChunked(factorRows, 2500, (c) => db.from("prediction_factors").insert(c), "save factors");
  const delScores = await db.from("scores").delete().in("race_id", raceIds);
  if (delScores.error) throw new Error("Could not clear old scores");
  if (scoreRows.length > 0) {
    await insertChunked(scoreRows, 500, (c) => db.from("scores").insert(c), "save scores");
  }

  return {
    model_version: MODEL_VERSION,
    races: races.length,
    predictions: predictionRows.length,
    factors: factorRows.length,
    scored_races: new Set(scoreRows.map((s) => s.race_id)).size,
  };
}
