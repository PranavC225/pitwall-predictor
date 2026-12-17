import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  MODEL_VERSION,
  applyNewsLogOdds,
  isModelVersion,
  MODEL_VERSION_PREFIX,
  newsApplies,
  newsLogOddsShift,
  newsForRace,
  sumNewsAdjustments,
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

interface ModelBaseRow {
  race_id: string;
  stage: string;
  driver_id: string;
  p_win: number;
  p_podium: number;
  model_version: string;
  generated_at: string | null;
}

/** Base predictions the Python model sent for these races. runPredict reads them, never writes them. */
async function loadModelBase(raceIds: string[]): Promise<ModelBaseRow[]> {
  const out: ModelBaseRow[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await supabaseAdmin
      .from("predictions")
      .select("id,race_id,stage,driver_id,p_win,p_podium,model_version,generated_at")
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

export async function runPredict(raceId?: string): Promise<PredictSummary> {
  const db = supabaseAdmin;
  const [circuitsR, racesR, teamsR, driversR, weatherR, newsR, resultsR, oddsR] = await Promise.all(
    [
      db.from("circuits").select("*"),
      db.from("races").select("*").order("round"),
      db.from("teams").select("*"),
      db.from("drivers").select("*").order("code"),
      db.from("weather").select("race_id,session,rain_prob"),
      db.from("news_events").select("*"),
      db.from("results").select("race_id,driver_id,grid_position,finish_position,status"),
      db.from("odds").select("race_id,driver_id,p_win,p_podium"),
    ],
  );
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
    generated_at: string | null;
  }[] = [];
  const factorRows: {
    prediction_id: string;
    factor: string;
    value: number;
    weight: number;
    contribution: number;
    field_mean: number;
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

  const modelByStage = new Map<string, ModelBaseRow[]>();
  for (const r of await loadModelBase(races.map((x) => x.id))) {
    const k = `${r.race_id}|${r.stage}`;
    const list = modelByStage.get(k) ?? [];
    list.push(r);
    modelByStage.set(k, list);
  }

  for (const race of races) {
    const circuit = circuitById.get(race.circuit_id);
    if (!circuit) continue;
    const sunday = weather.find((w) => w.race_id === race.id && w.session === "sunday");
    const raceResults = results.filter((r) => r.race_id === race.id);
    const grid = new Map<string, number>();
    for (const r of raceResults) if (r.grid_position) grid.set(r.driver_id, r.grid_position);

    const racePredictions: ScoreRaceInput["predictions"] = [];
    const raceNews = newsForRace(news, race.id);

    STAGES.forEach((stage, stageIdx) => {
      const rainProb =
        stage === "pre_season" || !sunday ? circuit.rain_prob_base : sunday.rain_prob;
      const adjustments = new Map<string, Partial<Record<Factor, number>>>();
      const stageNews = raceNews.filter(
        (n) => (isStage(n.stage) ? STAGES.indexOf(n.stage) : 1) <= stageIdx,
      );

      // The Python model owns this stage's base odds: keep them as stored and only
      // derive the news variant from them, in log-odds.
      const modelRows = modelByStage.get(`${race.id}|${stage}`);
      const first = modelRows?.[0];
      if (modelRows && first) {
        const shifts = new Map<string, number>();
        for (const r of modelRows) {
          const items = stageNews.filter((n) =>
            newsApplies(n, r.driver_id, teamOfDriver.get(r.driver_id)),
          );
          if (items.length > 0) shifts.set(r.driver_id, newsLogOddsShift(items));
        }
        for (const r of modelRows)
          racePredictions.push({
            stage,
            variant: "base",
            driver_id: r.driver_id,
            p_win: r.p_win,
            p_podium: r.p_podium,
          });
        for (const r of applyNewsLogOdds(modelRows, shifts)) {
          racePredictions.push({ stage, variant: "news", ...r });
          predictionRows.push({
            id: crypto.randomUUID(),
            race_id: race.id,
            stage,
            variant: "news",
            ...r,
            model_version: first.model_version,
            generated_at: first.generated_at,
          });
        }
        return;
      }
      for (const d of inputs) {
        const items = stageNews.filter((n) => newsApplies(n, d.id, teamOfDriver.get(d.id)));
        if (items.length > 0) adjustments.set(d.id, sumNewsAdjustments(items));
      }
      for (const variant of VARIANTS) {
        const preds = predictRace(inputs, circuit, stage, {
          rainProb,
          ...(variant === "news" ? { adjustments } : {}),
          ...(stage === "post_quali" && grid.size > 0 ? { grid } : {}),
        });
        const fieldMean = new Map<string, number>();
        for (const p of preds)
          for (const f of p.factors)
            fieldMean.set(f.factor, (fieldMean.get(f.factor) ?? 0) + f.contribution / preds.length);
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
            generated_at: now,
          });
          for (const f of p.factors)
            factorRows.push({
              prediction_id: id,
              ...f,
              field_mean: fieldMean.get(f.factor) ?? 0,
            });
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
  // Never touch the Python model's base odds: clear every news variant (rebuilt above)
  // and only those base rows that are not the model's.
  const delNews = await db
    .from("predictions")
    .delete()
    .in("race_id", raceIds)
    .eq("variant", "news");
  const delBase = await db
    .from("predictions")
    .delete()
    .in("race_id", raceIds)
    .eq("variant", "base")
    .not("model_version", "like", `${MODEL_VERSION_PREFIX}%`);
  const delError = delNews.error ?? delBase.error;
  if (delError) {
    console.error("[predict] clear failed", delError.message);
    throw new Error("Could not clear old predictions");
  }
  await insertChunked(
    predictionRows,
    1000,
    (c) => db.from("predictions").insert(c),
    "save predictions",
  );
  await insertChunked(
    factorRows,
    2500,
    (c) => db.from("prediction_factors").insert(c),
    "save factors",
  );
  const delScores = await db.from("scores").delete().in("race_id", raceIds);
  if (delScores.error) throw new Error("Could not clear old scores");
  if (scoreRows.length > 0) {
    await insertChunked(scoreRows, 500, (c) => db.from("scores").insert(c), "save scores");
  }

  return {
    model_version: MODEL_VERSION,
    races: races.length,
    model_stages: races.reduce(
      (n, r) => n + STAGES.filter((st) => modelByStage.has(`${r.id}|${st}`)).length,
      0,
    ),
    predictions: predictionRows.length,
    factors: factorRows.length,
    scored_races: new Set(scoreRows.map((s) => s.race_id)).size,
  };
}
