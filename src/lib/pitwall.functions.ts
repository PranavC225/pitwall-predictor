import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { checkAdminRequest } from "./admin.server";
import { runPredict } from "./predict.server";
import { simulateInput, simulateRace } from "./simulate.server";

/** Admin only. Tells the Admin dialog whether the token sent in the admin header is the right one. */
export const verifyAdmin = createServerFn({ method: "POST" }).handler(async () => ({
  result: await checkAdminRequest(),
}));

/**
 * "predict": recomputes p_win / p_podium and factor contributions for all three stages.
 * Admin only: the caller must send the admin token header.
 */
export const predict = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ race_id: z.string().uuid().optional() }).parse(d ?? {}))
  .handler(async ({ data }) => {
    const admin = await checkAdminRequest();
    if (admin !== "ok") return { ok: false as const, reason: admin };
    return { ok: true as const, summary: await runPredict(data.race_id) };
  });

/** "simulate": {race_id, stage, strategies, rain_prob, sc_prob, n_sims} -> [{driver_id, p_win, p_podium}]. Public, read-only. */
export const simulate = createServerFn({ method: "POST" })
  .inputValidator((d) => simulateInput.parse(d))
  .handler(async ({ data }) => simulateRace(data));
