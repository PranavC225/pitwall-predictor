import { z } from "zod";
import { supabase } from "@/integrations/supabase/client";
import { STAGES } from "./model";
import { perturb, type SimResult } from "./simulate-core";

export const simulateInput = z.object({
  race_id: z.string().uuid(),
  stage: z.enum(STAGES),
  strategies: z.record(z.string().max(8), z.string().max(32)).default({}),
  rain_prob: z.number().min(0).max(1),
  sc_prob: z.number().min(0).max(1),
  n_sims: z.number().int().min(100).max(100000),
});
export type SimulateInput = z.infer<typeof simulateInput>;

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
  const byId = new Map(drivers.data.map((d) => [d.id, d]));
  const rows = preds.data
    .map((p) => {
      const d = byId.get(p.driver_id);
      return d
        ? { driver_id: p.driver_id, code: d.code, p_win: p.p_win, wet_skill: d.wet_skill }
        : null;
    })
    .filter((r): r is NonNullable<typeof r> => r !== null)
    .sort((a, b) => a.code.localeCompare(b.code));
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
