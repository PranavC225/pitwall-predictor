import { supabase } from "@/integrations/supabase/client";
import { loadSimSettings } from "./sim-settings";
import { SERVER_MAX_SIMS, simulationInputs, whatIf, type SimResult } from "./simulate-core";

import type { SimulateInput } from "./simulate-input";
export { simulateInput, type SimulateInput } from "./simulate-input";

/** No stored race has the asked id: the caller's mistake, not a failed read. */
export class UnknownRaceError extends Error {}

export async function simulateRace(input: SimulateInput): Promise<SimResult[]> {
  const [preds, drivers, race, weather] = await Promise.all([
    supabase
      .from("predictions")
      .select("driver_id,p_win,p_podium")
      .eq("race_id", input.race_id)
      .eq("stage", input.stage)
      .eq("variant", "base"),
    supabase.from("drivers").select("id,code,wet_skill"),
    supabase
      .from("races")
      .select("season,round,circuit:circuits(rain_prob_base)")
      .eq("id", input.race_id)
      .maybeSingle(),
    supabase.from("weather").select("session,rain_prob").eq("race_id", input.race_id),
  ]);
  if (!race.error && !race.data) throw new UnknownRaceError("No race with this race_id");
  if (preds.error || drivers.error || race.error || weather.error || !race.data?.circuit) {
    const error = preds.error ?? drivers.error ?? race.error ?? weather.error;
    console.error("[simulate] read failed", error?.message ?? "race has no circuit");
    throw new Error("Could not load stored predictions");
  }
  const settings = await loadSimSettings(race.data.season, race.data.round, input.stage);
  return whatIf(
    simulationInputs({
      raceId: input.race_id,
      stage: input.stage,
      preds: preds.data,
      drivers: drivers.data,
      weather: weather.data,
      circuitRainBase: race.data.circuit.rain_prob_base,
      settings,
    }),
    {
      strategies: input.strategies,
      rain_prob: input.rain_prob,
      sc_prob: input.sc_prob,
      n_sims: Math.min(input.n_sims, SERVER_MAX_SIMS),
    },
  );
}
