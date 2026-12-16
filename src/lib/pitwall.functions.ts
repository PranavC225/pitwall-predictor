import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { runPredict } from "./predict.server";
import { simulateInput, simulateRace } from "./simulate.server";

/** "predict": recomputes p_win / p_podium and factor contributions for all three stages. */
export const predict = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ race_id: z.string().uuid().optional() }).parse(d ?? {}))
  .handler(async ({ data }) => runPredict(data.race_id));

/** "simulate": {race_id, stage, strategies, rain_prob, sc_prob, n_sims} -> [{driver_id, p_win, p_podium}] */
export const simulate = createServerFn({ method: "POST" })
  .inputValidator((d) => simulateInput.parse(d))
  .handler(async ({ data }) => simulateRace(data));
