import { createHash } from "node:crypto";
import { championshipOrder, isModelVersion, type DriverInput } from "@/lib/model";
import type { Reserve } from "@/lib/lineup-core";
import { skipExistingNews } from "@/lib/news-core";
import { planRace } from "@/lib/predict-core";
import type { ResultEntry } from "@/lib/results-core";
import { circuitOutline, type Track } from "@/lib/tracks";
import type { ClimateFile } from "./climate";
import type { StaticTables, TableName } from "./static";
import type { WeatherFile, Weekend } from "./weekends";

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
  reserves?: Reserve[];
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
export const pgTime = (t: string): string => t.replace(/(\.0+)?Z$/, "+00:00");

const weatherRows = (
  raceId: string,
  { fetched_at, sessions }: Pick<WeatherFile, "fetched_at" | "sessions">,
): ExportTables["weather"] =>
  sessions.map((s) => ({
    ...s,
    id: stableId(raceId, "weather", s.session),
    race_id: raceId,
    is_sample: false,
    updated_at: pgTime(fetched_at),
  }));

/**
 * The backup without its made-up rows: every race has the usual weather of its place and dates instead, until a
 * forecast is stored, and the sample news is gone. A circuit without climate has no weather rows.
 */
export function withClimate(backup: ExportTables, climate: ClimateFile): ExportTables {
  const of = (circuitId: string) =>
    climate.circuits[backup.circuits.find((c) => c.id === circuitId)?.slug ?? ""];
  return {
    ...backup,
    news_events: backup.news_events.filter((n) => !n.is_sample),
    weather: backup.races
      .filter((r) => r.season === climate.season)
      .flatMap((r) =>
        weatherRows(r.id, { ...climate, sessions: of(r.circuit_id) ?? [] }).map((row) => ({
          ...row,
          is_climate: true as const,
        })),
      )
      .sort(byId),
    circuits: backup.circuits.map((c) => ({
      ...c,
      rain_prob_base: of(c.id)?.find((s) => s.session === "sunday")?.rain_prob ?? c.rain_prob_base,
    })),
  };
}

const byId = <T extends { id: string }>(a: T, b: T) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * The app's tables after the model's requests and the race weekends' files were stored, computed without the
 * database: for each file what the app's endpoint does with it (ingest_predictions, ingest_results, the news and
 * weather writes), then for every race with an input what runPredict and replace_race_predictions do (news odds,
 * placeholder odds and scores from planRace). Everything is stored before any race is planned, so a corrected
 * result also re-scores the later rounds. Ids and timestamps come from the inputs only, so the same inputs give
 * the same files.
 *
 * `requests` is one publish run, the pre-season set: one model version. A weekend's requests have their own.
 */
export function applyModelRequests(
  backup: ExportTables,
  odds: { race_id: string; driver_id: string; p_win: number; p_podium: number }[],
  requests: ModelRequest[],
  weekends: Weekend[] = [],
): ExportTables {
  if (requests.length === 0) throw new Error("no model requests");
  const versions = new Set(requests.map((r) => r.model_version));
  if (versions.size !== 1) throw new Error(`mixed model versions: ${[...versions].join(", ")}`);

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

  /**
   * The time of the newest input of each race touched, which stands for the time its news odds and scores were
   * computed. A results file has no time of its own, so results do not move it (the database would).
   */
  const touched = new Map<string, string>();
  const touch = (raceId: string, at: string) => {
    if (at > (touched.get(raceId) ?? "")) touched.set(raceId, at);
  };
  const raceOf = (season: number, round: number) => {
    const race = raceByRound.get(`${season}-${round}`);
    if (!race) throw new Error(`no race for season ${season} round ${round}`);
    return race;
  };
  const driverOf = (round: number, code: string) => {
    const driver = driverByCode.get(code);
    if (!driver) throw new Error(`round ${round}: unknown driver code ${code}`);
    return driver;
  };

  // store_reserves: a new driver gets the column defaults, a known reserve only the number.
  // A line-up driver named for another team drives for it that weekend; his row stays.
  const storeReserves = (round: number, reserves: Reserve[] = []) => {
    for (const r of reserves) {
      const team = out.teams.find((t) => t.name === r.team);
      if (!team)
        throw new Error(`round ${round}: reserve ${r.driver_code}: no team named ${r.team}`);
      const have = driverByCode.get(r.driver_code);
      if (have && !have.is_reserve) {
        if (have.team_id !== team.id) continue;
        throw new Error(`round ${round}: reserve ${r.driver_code} is on the season line-up`);
      }
      driverByCode.set(
        r.driver_code,
        have
          ? { ...have, number: r.driver_number }
          : {
              id: stableId("driver", r.driver_code),
              code: r.driver_code,
              name: r.full_name,
              number: r.driver_number,
              team_id: team.id,
              driver_skill: 0.5,
              experience: 0.5,
              wet_skill: 0.5,
              last_season_position: null,
              is_reserve: true,
            },
      );
    }
  };

  const seen = new Set<string>();
  const storeRequest = (req: ModelRequest) => {
    if (!isModelVersion(req.model_version))
      throw new Error(`not a pitwall-model version: ${req.model_version}`);
    const race = raceOf(req.season, req.round);
    const key = `${race.id}|${req.stage}`;
    if (seen.has(key)) throw new Error(`two requests for round ${req.round} ${req.stage}`);
    seen.add(key);
    storeReserves(req.round, req.reserves);

    // ingest_predictions: every prediction of this race and stage goes, whatever its variant.
    dropPredictions((p) => p.race_id === race.id && p.stage === req.stage);
    const at = pgTime(req.generated_at);
    touch(race.id, at);
    for (const d of req.drivers) {
      const driver = driverOf(req.round, d.driver_code);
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
  };

  // ingest_results: both sessions are replaced; no sprint list clears the sprint.
  const storeResults = (w: Weekend) => {
    if (!w.results) return;
    const race = raceOf(w.season, w.round);
    storeReserves(w.round, w.results.reserves);
    const rows = (session: "race" | "sprint", entries: ResultEntry[]) =>
      entries.map((e) => {
        const driver = driverOf(w.round, e.driver_code);
        return {
          id: stableId(race.id, session, driver.id),
          race_id: race.id,
          driver_id: driver.id,
          grid_position: e.grid,
          finish_position: e.finish_position,
          status: e.status,
          points: e.points,
          is_sample: false,
        };
      });
    const others = <T extends { race_id: string }>(t: T[]) =>
      t.filter((r) => r.race_id !== race.id);
    out.results = [...others(out.results), ...rows("race", w.results.race)];
    out.sprint_results = [...others(out.sprint_results), ...rows("sprint", w.results.sprint ?? [])];
  };

  // The news job: a story is stored once per team, whichever race found it first.
  const storeNews = (w: Weekend) => {
    if (!w.news) return;
    const race = raceOf(w.season, w.round);
    const at = pgTime(w.news.fetched_at);
    touch(race.id, at);
    const { fresh } = skipExistingNews(w.news.rows, out.news_events);
    out.news_events = [
      ...out.news_events,
      ...fresh.map((n) => ({
        ...n,
        id: stableId("news", n.source_url, n.team_id),
        impact: 0,
        published_at: pgTime(n.published_at),
      })),
    ];
    out.races = out.races.map((r) => (r.id === race.id ? { ...r, news_fetched_at: at } : r));
  };

  const storeWeather = (w: Weekend) => {
    if (!w.weather) return;
    const race = raceOf(w.season, w.round);
    const at = pgTime(w.weather.fetched_at);
    touch(race.id, at);
    out.weather = [
      ...out.weather.filter((r) => r.race_id !== race.id),
      ...weatherRows(race.id, w.weather),
    ];
  };

  for (const req of requests) storeRequest(req);
  /** The races whose race_week odds are an outlook: not what the site said in race week, so not scored as that. */
  const outlooks = new Set(
    weekends.filter((w) => w.outlook).map((w) => raceOf(w.season, w.round).id),
  );
  // In round order, whatever order they come in: the first round to find a story keeps it.
  for (const w of [...weekends].sort((a, b) => a.season - b.season || a.round - b.round)) {
    for (const req of w.requests) storeRequest(req);
    storeResults(w);
    storeNews(w);
    storeWeather(w);
  }
  // Sorted before anything is computed from them, so that the order of a file's rows never reaches a score's last
  // digits. The backup's tables are sorted by id already.
  out.drivers = [...driverByCode.values()].sort(byId);
  out.results = [...out.results].sort(byId);
  out.sprint_results = [...out.sprint_results].sort(byId);
  out.news_events = [...out.news_events].sort(byId);
  out.weather = [...out.weather].sort(byId);

  // runPredict(race.id) for each race touched, as the endpoints call it after storing, and for each race with a
  // result, whose championship score depends on the rounds before it.
  for (const r of out.results) if (!touched.has(r.race_id)) touched.set(r.race_id, "");
  const newest = [...touched.values()].sort().at(-1) ?? "";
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
  for (const [raceId, at] of touched) {
    const now = at || newest;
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
    for (const s of plan.scores) {
      if (s.stage === "race_week" && outlooks.has(race.id)) continue;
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
  }

  out.predictions = predictions.sort(byId);
  out.prediction_factors = factors.sort(byId);
  out.scores = scores.sort(byId);
  return out;
}

/** The circuits with outline_points drawn from the real outlines of data/tracks/ (step 5), every circuit needing
 * one. The app's database keeps its hand-drawn sketches, which the Supabase backend replaces as it reads. */
export function withTracks(
  circuits: ExportTables["circuits"],
  tracks: Map<string, Track>,
): ExportTables["circuits"] {
  return circuits.map((c) => ({ ...c, outline_points: circuitOutline(c.slug, tracks) }));
}

/** The circuits with the laps of their race on the calendar: 2027 races are shorter than those the backup holds. */
export function withRaceLaps(
  circuits: ExportTables["circuits"],
  calendar: { slug: string; laps: number }[],
): ExportTables["circuits"] {
  const laps = new Map(calendar.map((race) => [race.slug, race.laps]));
  return circuits.map((c) => {
    const count = laps.get(c.slug);
    if (count === undefined) throw new Error(`no laps for circuit ${c.slug} on the calendar`);
    return { ...c, laps: count };
  });
}
