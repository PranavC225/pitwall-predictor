import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { checkAdminToken } from "./admin-token";
import { bearerToken } from "./ingest-core";
import { seasonLineup } from "./ingest.server";
import { offLineup, type Reserve } from "./lineup-core";
import { runPredict } from "./predict.server";
import {
  resultsRaceKey,
  validateManualResult,
  validateResults,
  type ResultEntry,
  type ResultSession,
  type ResultsContext,
} from "./results-core";

type Loaded =
  | {
      ok: true;
      race: { id: string; is_sprint: boolean } | null;
      ctx: ResultsContext;
      /** Reserve drivers the app already knows, in the contract's reserve shape. */
      knownReserves: Reserve[];
    }
  | { ok: false };

async function loadContext(key: { season: number; round: number } | null): Promise<Loaded> {
  const db = supabaseAdmin;
  const [raceR, driversR] = await Promise.all([
    key
      ? db
          .from("races")
          .select("id,is_sprint")
          .eq("season", key.season)
          .eq("round", key.round)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    db.from("drivers").select("code,name,number,is_reserve,team:teams(name)"),
  ]);
  if (raceR.error || driversR.error) {
    console.error("[results] lookup failed", raceR.error?.message ?? driversR.error?.message);
    return { ok: false };
  }
  const knownReserves: Reserve[] = [];
  for (const d of driversR.data) {
    const team = Array.isArray(d.team) ? d.team[0] : d.team;
    if (d.is_reserve && team)
      knownReserves.push({
        driver_code: d.code,
        full_name: d.name,
        team: team.name,
        driver_number: d.number,
      });
  }
  return {
    ok: true,
    race: raceR.data,
    ctx: {
      raceFound: raceR.data !== null,
      isSprint: raceR.data?.is_sprint ?? false,
      lineup: seasonLineup(driversR.data),
    },
    knownReserves,
  };
}

type Stored = { ok: true; stored: { race: number; sprint: number } } | { ok: false; error: string };

/**
 * One database call, one transaction: reserves first, then the session lists given (null leaves
 * a session as stored). Then the race is re-scored with the all-or-nothing refresh, together
 * with the season's later rounds that already have a result (their championship order moved).
 */
async function storeAndRescore(
  raceId: string,
  reserves: Reserve[],
  race: ResultEntry[] | null,
  sprint: ResultEntry[] | null,
): Promise<Stored> {
  const stored = await supabaseAdmin.rpc("ingest_results", {
    p_race_id: raceId,
    p_reserves: reserves,
    p_race: race,
    p_sprint: sprint,
  });
  if (stored.error) {
    console.error("[results] store failed", stored.error.message);
    return { ok: false, error: "Could not store the results; nothing was stored." };
  }
  try {
    await runPredict(raceId, { laterScored: true });
  } catch (e) {
    console.error("[results] stored, but the re-score failed", e);
    const reason = e instanceof Error ? e.message : "unknown error";
    return {
      ok: false,
      error: `The results were stored, but re-scoring the race failed: ${reason}`,
    };
  }
  const counts = stored.data as { race?: number; sprint?: number } | null;
  return {
    ok: true,
    stored: {
      race: counts?.race ?? race?.length ?? 0,
      sprint: counts?.sprint ?? sprint?.length ?? 0,
    },
  };
}

/**
 * POST /api/admin/results: one race weekend's results from the Python job.
 * 401 without the ingest token, 422 with every failed rule, 200 with the stored counts,
 * 500 with the reason when storing or the re-score that follows fails.
 */
export async function handleResults(request: Request): Promise<Response> {
  const expected = process.env["INGEST_TOKEN"];
  const auth = await checkAdminToken(bearerToken(request.headers.get("authorization")), expected);
  if (auth !== "ok") {
    if (auth === "not_configured") console.error("[results] INGEST_TOKEN is not set");
    return Response.json({ error: "Unauthorized" }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { errors: ["Rule 1 (schema): the body is not valid JSON."] },
      { status: 422 },
    );
  }

  const loaded = await loadContext(resultsRaceKey(body));
  if (!loaded.ok) return Response.json({ error: "Could not store the results" }, { status: 500 });
  const checked = validateResults(body, loaded.ctx);
  if (!checked.ok) return Response.json({ errors: checked.errors }, { status: 422 });
  if (!loaded.race)
    return Response.json({ errors: ["Rule 2 (race): race not found."] }, { status: 422 });
  const data = checked.data;

  const saved = await storeAndRescore(
    loaded.race.id,
    offLineup(data.reserves ?? [], loaded.ctx.lineup),
    data.race,
    // On a weekend without a sprint the empty list clears anything stored by mistake.
    data.sprint ?? [],
  );
  if (!saved.ok) return Response.json({ error: saved.error }, { status: 500 });
  return Response.json({ stored: saved.stored });
}

export interface ManualResultRequest {
  season: number;
  round: number;
  session: ResultSession;
  reduced_points: boolean;
  entries: {
    driver_code: string;
    grid: number | null;
    finish_position: number | null;
    status: string;
    points: number;
  }[];
}
export type ManualResultResponse =
  { ok: true; stored: { race: number; sprint: number } } | { ok: false; errors: string[] };

/**
 * The admin's manual entry: one session, through the same rules and the same transaction as the
 * endpoint. A reserve the app already knows may stand in for a line-up driver of his team.
 */
export async function saveManualResult(input: ManualResultRequest): Promise<ManualResultResponse> {
  const loaded = await loadContext({ season: input.season, round: input.round });
  if (!loaded.ok)
    return { ok: false, errors: ["Could not reach the database; nothing was saved."] };
  const entered = new Set(input.entries.map((e) => e.driver_code));
  const reserves = loaded.knownReserves.filter((r) => entered.has(r.driver_code));
  const checked = validateManualResult(
    {
      season: input.season,
      round: input.round,
      session: input.session,
      entries: input.entries,
      reserves,
      reducedPoints: input.reduced_points,
    },
    loaded.ctx,
  );
  if (!checked.ok) return checked;
  if (!loaded.race) return { ok: false, errors: ["Rule 2 (race): race not found."] };
  const saved = await storeAndRescore(
    loaded.race.id,
    checked.reserves,
    input.session === "race" ? checked.entries : null,
    input.session === "sprint" ? checked.entries : null,
  );
  return saved.ok ? saved : { ok: false, errors: [saved.error] };
}
