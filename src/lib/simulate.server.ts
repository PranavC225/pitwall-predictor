import { supabase } from "@/integrations/supabase/client";
import { perturb, simulationField, type SimResult } from "./simulate-core";

import type { SimulateInput } from "./simulate-input";
export { simulateInput, type SimulateInput } from "./simulate-input";

export async function simulateRace(input: SimulateInput): Promise<SimResult[]> {
  const [preds, drivers] = await Promise.all([
    supabase
      .from("predictions")
      .select("driver_id,p_win")
      .eq("race_id", input.race_id)
      .eq("stage", input.stage)
      .eq("variant", "base"),
    supabase.from("drivers").select("id,code,wet_skill"),
  ]);
  if (preds.error || drivers.error) {
    console.error("[simulate] read failed", preds.error?.message ?? drivers.error?.message);
    throw new Error("Could not load stored predictions");
  }
  const rows = simulationField(preds.data, drivers.data);
  return perturb(
    rows,
    {
      strategies: input.strategies,
      rain_prob: input.rain_prob,
      sc_prob: input.sc_prob,
      n_sims: input.n_sims,
    },
    `${input.race_id}|${input.stage}`,
  );
}
