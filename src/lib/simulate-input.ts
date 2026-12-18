import { z } from "zod";
import { STAGES } from "./model";

/** The simulate call's input, checked the same way by the server function and by the static build's browser run. */
export const simulateInput = z.object({
  race_id: z.string().uuid(),
  stage: z.enum(STAGES),
  strategies: z.record(z.string().max(8), z.string().max(32)).default({}),
  rain_prob: z.number().min(0).max(1),
  sc_prob: z.number().min(0).max(1),
  n_sims: z.number().int().min(100).max(100000),
});
export type SimulateInput = z.infer<typeof simulateInput>;
