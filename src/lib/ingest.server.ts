import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { checkAdminToken } from "./admin-token";
import { isKnownFactor } from "./format";
import { bearerToken, ingestRaceKey, validateIngest } from "./ingest-core";
import { offLineup, type LineupDriver } from "./lineup-core";
import { runPredict } from "./predict.server";

/** The season line-up from the drivers table: everyone who is not a reserve. */
export function seasonLineup(
  drivers: {
    code: string;
    is_reserve: boolean;
    team: { name: string } | { name: string }[] | null;
  }[],
): LineupDriver[] {
  const out: LineupDriver[] = [];
  for (const d of drivers) {
    const team = Array.isArray(d.team) ? d.team[0] : d.team;
    if (!d.is_reserve && team) out.push({ code: d.code, team: team.name });
  }
  return out;
}

/**
 * POST /api/admin/predictions: one race and stage from the Python model.
 * 401 without the ingest token, 422 with every failed rule, 200 with the stored counts,
 * 500 with the reason when storing or the refresh that follows fails.
 */
export async function handleIngest(request: Request): Promise<Response> {
  const expected = process.env["INGEST_TOKEN"];
  const auth = await checkAdminToken(bearerToken(request.headers.get("authorization")), expected);
  if (auth !== "ok") {
    if (auth === "not_configured") console.error("[ingest] INGEST_TOKEN is not set");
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

  const db = supabaseAdmin;
  const key = ingestRaceKey(body);
  const [raceR, driversR] = await Promise.all([
    key
      ? db.from("races").select("id").eq("season", key.season).eq("round", key.round).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    db.from("drivers").select("code,is_reserve,team:teams(name)"),
  ]);
  if (raceR.error || driversR.error) {
    console.error("[ingest] lookup failed", raceR.error?.message ?? driversR.error?.message);
    return Response.json({ error: "Could not store predictions" }, { status: 500 });
  }
  const race = raceR.data;
  const lineup = seasonLineup(driversR.data);

  const checked = validateIngest(body, { raceFound: race !== null, lineup });
  if (!checked.ok) return Response.json({ errors: checked.errors }, { status: 422 });
  if (!race) return Response.json({ errors: ["Rule 2 (race): race not found."] }, { status: 422 });
  const data = checked.data;

  const unknown = new Set<string>();
  for (const d of data.drivers)
    for (const f of d.factors) if (!isKnownFactor(f.factor)) unknown.add(f.factor);
  if (unknown.size > 0)
    console.warn(
      `[ingest] factor names without a label (${data.model_version}): ${[...unknown].join(", ")}`,
    );

  // One database call, one transaction: the old rows go and the new ones arrive together.
  const stored = await db.rpc("ingest_predictions", {
    p_race_id: race.id,
    p_stage: data.stage,
    p_model_version: data.model_version,
    p_generated_at: data.generated_at,
    // Reserves are stored first, in the same transaction; drivers are looked up by code there.
    p_reserves: offLineup(data.reserves ?? [], lineup),
    p_drivers: data.drivers.map((d) => ({
      driver_code: d.driver_code,
      p_win: d.p_win,
      p_podium: d.p_podium,
      factors: d.factors,
    })),
  });
  if (stored.error) {
    console.error("[ingest] store failed", stored.error.message);
    return Response.json({ error: "Could not store predictions" }, { status: 500 });
  }

  // The news variant and the scores are the app's own: refresh them from the new base odds.
  // That refresh is all or nothing. If it fails the sender must hear about it: the model's base
  // odds are stored, but this race's news odds and other stages are not up to date.
  try {
    await runPredict(race.id);
  } catch (e) {
    console.error("[ingest] stored, but the refresh failed", e);
    const reason = e instanceof Error ? e.message : "unknown error";
    return Response.json(
      {
        error: `The base odds were stored, but refreshing the news odds, the other stages and the scores failed: ${reason}`,
      },
      { status: 500 },
    );
  }
  const factors = data.drivers.reduce((n, d) => n + d.factors.length, 0);
  return Response.json({ stored: { predictions: data.drivers.length, factors } });
}
