import { createHash } from "node:crypto";
import { championshipOrder, isModelVersion, type DriverInput } from "@/lib/model";
import { planRace } from "@/lib/predict-core";
import { outlinePoints, type Track } from "@/lib/tracks";
import type { StaticTables, TableName } from "./static";

/** One file of the model's publish output (`pitwall_model publish --dry-run`): an ingest request body. */
export type ModelRequest = {
  season: number;
  round: number;
  stage: string;
  model_version: string;
  generated_at: string;
  drivers: {
    driver_code: string;
    p_win: number;
    p_podium: number;
    factors: {
      factor: string;
      raw_value: number | null;
      value: number;
      weight: number;
      contribution: number;
      field_mean: number;
    }[];
  }[];
  reserves?: unknown[];
};

export type ExportTables = { [T in TableName]: StaticTables[T][] };
type Prediction = StaticTables["predictions"];

/** A UUID (version 5 layout) hashed from its parts, so re-running the export gives the same ids. */
export function stableId(...parts: string[]): string {
  const h = createHash("sha256").update(parts.join("|")).digest("hex");
  const variant = ((parseInt(h.charAt(16), 16) & 3) | 8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Timestamps as PostgREST returns them: ISO 8601 with a +00:00 offset (docs/MIGRATION.md, file contract). */
export const pgTime = (t: string): string => t.replace(/Z$/, "+00:00");

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The app's tables after the model's requests were stored, computed without the database: for each request what
 * ingest_predictions does (drop the race's rows for that stage, store the base odds and factors), then for each
 * race touched what runPredict and replace_race_predictions do (news odds, placeholder odds and scores from
 * planRace). Ids and timestamps come from the inputs only, so the same inputs give the same files.
 */
export function applyModelRequests(
  backup: ExportTables,
  odds: { race_id: string; driver_id: string; p_win: number; p_podium: number }[],
  requests: ModelRequest[],
): ExportTables {
  if (requests.length === 0) throw new Error("no model requests");
  const versions = new Set(requests.map((r) => r.model_version));
  if (versions.size !== 1) throw new Error(`mixed model versions: ${[...versions].join(", ")}`);
  const [version] = versions;
  if (!isModelVersion(version)) throw new Error(`not a pitwall-model version: ${version}`);

  const out: ExportTables = { ...backup };
  const raceByRound = new Map(out.races.map((r) => [`${r.season}-${r.round}`, r]));
  const driverByCode = new Map(out.drivers.map((d) => [d.code, d]));
  let predictions = [...out.predictions];
  let factors = [...out.prediction_factors];
  let scores = [...out.scores];
  const dropPredictions = (drop: (p: Prediction) => boolean) => {
    const gone = new Set(predictions.filter(drop).map((p) => p.id));
    predictions = predictions.filter((p) => !gone.has(p.id));
    factors = factors.filter((f) => !gone.has(f.prediction_id));
  };

  const touched: string[] = [];
  const seen = new Set<string>();
  for (const req of requests) {
    const race = raceByRound.get(`${req.season}-${req.round}`);
    if (!race) throw new Error(`no race for season ${req.season} round ${req.round}`);
    const key = `${race.id}|${req.stage}`;
    if (seen.has(key)) throw new Error(`two requests for round ${req.round} ${req.stage}`);
    seen.add(key);
    // store_reserves would add drivers; the export has no way to and the 2027 pre-season requests have none.
    if (req.reserves && req.reserves.length > 0)
      throw new Error(`round ${req.round}: reserves are not supported by the export`);

    // ingest_predictions: every prediction of this race and stage goes, whatever its variant.
    dropPredictions((p) => p.race_id === race.id && p.stage === req.stage);
    const at = pgTime(req.generated_at);
    for (const d of req.drivers) {
      const driver = driverByCode.get(d.driver_code);
      if (!driver) throw new Error(`round ${req.round}: unknown driver code ${d.driver_code}`);
      const id = stableId(race.id, req.stage, "base", driver.id);
      predictions.push({
        id,
        race_id: race.id,
        stage: req.stage,
        driver_id: driver.id,
        variant: "base",
        p_win: d.p_win,
        p_podium: d.p_podium,
        model_version: req.model_version,
        generated_at: at,
        created_at: at,
      });
      for (const f of d.factors)
        factors.push({
          id: stableId(id, f.factor),
          prediction_id: id,
          factor: f.factor,
          value: f.value,
          weight: f.weight,
          contribution: f.contribution,
          raw_value: f.raw_value,
          field_mean: f.field_mean,
        });
    }
    if (!touched.includes(race.id)) touched.push(race.id);
  }

  // runPredict(race.id) for each race touched, as the ingest endpoint calls it after storing.
  const now = pgTime(
    requests
      .map((r) => r.generated_at)
      .sort()
      .at(-1) ?? "",
  );
  const teamById = new Map(out.teams.map((t) => [t.id, t]));
  const circuitById = new Map(out.circuits.map((c) => [c.id, c]));
  const inputs: DriverInput[] = [];
  for (const d of out.drivers) {
    const t = teamById.get(d.team_id);
    if (!t || d.is_reserve) continue;
    inputs.push({
      id: d.id,
      driver_skill: d.driver_skill,
      experience: d.experience,
      wet_skill: d.wet_skill,
      team: { team_pace: t.team_pace, power: t.power, downforce: t.downforce, grip: t.grip },
    });
  }
  const teamOfDriver = new Map(out.drivers.map((d) => [d.id, d.team_id]));
  for (const raceId of touched) {
    const race = out.races.find((r) => r.id === raceId);
    const circuit = race && circuitById.get(race.circuit_id);
    if (!race || !circuit) continue;
    const sunday = out.weather.find((w) => w.race_id === race.id && w.session === "sunday");
    const earlier = new Set(
      out.races.filter((r) => r.season === race.season && r.round < race.round).map((r) => r.id),
    );
    const modelBase = predictions
      .filter(
        (p) => p.race_id === race.id && p.variant === "base" && isModelVersion(p.model_version),
      )
      .sort(byId);
    let temp = 0;
    const plan = planRace({
      raceId: race.id,
      circuit,
      sundayRainProb: sunday ? sunday.rain_prob : null,
      drivers: inputs,
      teamOfDriver,
      news: out.news_events,
      results: out.results.filter((r) => r.race_id === race.id),
      odds: odds.filter((o) => o.race_id === race.id),
      championship: championshipOrder(
        out.drivers,
        out.results.filter((r) => earlier.has(r.race_id)),
        out.sprint_results.filter((r) => earlier.has(r.race_id)),
      ),
      modelBase,
      now,
      newId: () => `planned-${temp++}`,
    });

    // replace_race_predictions: never base odds for a stage the model owns.
    const modelStages = new Set(modelBase.map((p) => p.stage));
    for (const p of plan.predictions)
      if (p.variant === "base" && (isModelVersion(p.model_version) || modelStages.has(p.stage)))
        throw new Error(`round ${race.round}: planned base odds for a stage the Python model owns`);
    dropPredictions(
      (p) => p.race_id === race.id && (p.variant !== "base" || !isModelVersion(p.model_version)),
    );
    const ids = new Map<string, string>();
    for (const p of plan.predictions) {
      const id = stableId(race.id, p.stage, p.variant, p.driver_id);
      ids.set(p.id, id);
      predictions.push({ ...p, id, race_id: race.id, created_at: p.generated_at ?? now });
    }
    for (const f of plan.factors) {
      const predictionId = ids.get(f.prediction_id) ?? "";
      factors.push({
        ...f,
        id: stableId(predictionId, f.factor),
        prediction_id: predictionId,
        raw_value: null,
      });
    }
    scores = scores.filter((s) => s.race_id !== race.id);
    for (const s of plan.scores)
      scores.push({
        id: stableId(race.id, s.stage, s.source),
        race_id: race.id,
        stage: s.stage,
        source: s.source,
        brier_win: s.brier_win,
        brier_podium: s.brier_podium,
        log_loss_win: s.log_loss_win,
        n_drivers: s.n_drivers,
        computed_at: s.computed_at,
      });
  }

  out.predictions = predictions.sort(byId);
  out.prediction_factors = factors.sort(byId);
  out.scores = scores.sort(byId);
  return out;
}

/** The circuits with outline_points drawn from the real outlines of data/tracks/ (step 5), every circuit needing
 * one. The app's database keeps its hand-drawn sketches; only the static site's data changes. */
export function withTracks(
  circuits: ExportTables["circuits"],
  tracks: Map<string, Track>,
): ExportTables["circuits"] {
  return circuits.map((c) => {
    const track = tracks.get(c.slug);
    if (!track) throw new Error(`no track for circuit ${c.slug}`);
    return { ...c, outline_points: outlinePoints(track.points) };
  });
}
