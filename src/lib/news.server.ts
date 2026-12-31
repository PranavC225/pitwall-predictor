import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { buildNewsRows, skipExistingNews, type NewsEventInsert } from "./news-core";
import type { NewsRace } from "./news-prompt";
import { classifyTeamNews, OutOfCreditsError, searchTeamNews } from "./news-sources.server";
import { runPredict } from "./predict.server";

export interface FetchNewsSummary {
  teams: number;
  failed_teams: number;
  found: number;
  saved: number;
  skipped_existing: number;
  dropped: number;
  predictions: number;
  fetched_at: string;
}
export type FetchNewsResult =
  | { ok: true; summary: FetchNewsSummary }
  | { ok: false; reason: "not_found" | "credits" | "failed" };

/** Teams handled at once. Each does one outside request at a time, which stays inside the server's limit. */
const CONCURRENCY = 5;

export async function fetchNewsForRace(raceId: string): Promise<FetchNewsResult> {
  const db = supabaseAdmin;
  const [raceR, teamsR, driversR] = await Promise.all([
    db
      .from("races")
      .select("id,name,race_date,circuit:circuits(name)")
      .eq("id", raceId)
      .maybeSingle(),
    db.from("teams").select("id,name").order("sort_order"),
    db.from("drivers").select("id,code,name,team_id"),
  ]);
  if (raceR.error || teamsR.error || driversR.error) {
    console.error(
      "[news] load failed",
      raceR.error?.message ?? teamsR.error?.message ?? driversR.error?.message,
    );
    return { ok: false, reason: "failed" };
  }
  if (!raceR.data) return { ok: false, reason: "not_found" };
  const circuit = Array.isArray(raceR.data.circuit) ? raceR.data.circuit[0] : raceR.data.circuit;
  const race: NewsRace = {
    name: raceR.data.name,
    circuit: circuit?.name ?? "",
    race_date: raceR.data.race_date,
  };
  const teams = teamsR.data;
  const now = new Date().toISOString();

  const rows: NewsEventInsert[] = [];
  let dropped = 0;
  let failed = 0;
  let outOfCredits = false;
  let next = 0;
  const worker = async () => {
    while (next < teams.length && !outOfCredits) {
      const team = teams[next++];
      if (!team) continue;
      const drivers = driversR.data.filter((d) => d.team_id === team.id);
      const subject = {
        name: team.name,
        drivers: drivers.map((d) => ({ code: d.code, name: d.name })),
      };
      try {
        const results = await searchTeamNews(subject, race);
        const items = await classifyTeamNews(subject, race, results);
        const built = buildNewsRows({ raceId, teamId: team.id, drivers, results, items, now });
        rows.push(...built.rows);
        dropped += built.dropped;
      } catch (error) {
        failed += 1;
        if (error instanceof OutOfCreditsError) outOfCredits = true;
        else
          console.error(
            `[news] ${team.name} failed`,
            error instanceof Error ? error.message : error,
          );
      }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  if (outOfCredits) return { ok: false, reason: "credits" };
  if (failed === teams.length) return { ok: false, reason: "failed" };

  let fresh: NewsEventInsert[] = [];
  let skipped = 0;
  if (rows.length > 0) {
    const existing = await db
      .from("news_events")
      .select("source_url,team_id")
      .in("source_url", [...new Set(rows.map((r) => r.source_url))]);
    if (existing.error) {
      console.error("[news] existing check failed", existing.error.message);
      return { ok: false, reason: "failed" };
    }
    ({ fresh, skipped } = skipExistingNews(rows, existing.data));
    if (fresh.length > 0) {
      const saved = await db
        .from("news_events")
        .upsert(fresh, { onConflict: "source_url,team_id", ignoreDuplicates: true });
      if (saved.error) {
        console.error("[news] save failed", saved.error.message);
        return { ok: false, reason: "failed" };
      }
    }
  }
  const stamp = await db.from("races").update({ news_fetched_at: now }).eq("id", raceId);
  if (stamp.error) console.error("[news] could not record fetch time", stamp.error.message);

  const predicted = await runPredict(raceId);
  return {
    ok: true,
    summary: {
      teams: teams.length,
      failed_teams: failed,
      found: rows.length,
      saved: fresh.length,
      skipped_existing: skipped,
      dropped,
      predictions: predicted.predictions,
      fetched_at: now,
    },
  };
}
