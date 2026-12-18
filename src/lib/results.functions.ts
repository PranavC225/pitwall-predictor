import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { checkAdminRequest } from "./admin.server";
import { RESULT_SESSIONS } from "./results-core";

const input = z.object({
  round: z.number().int().min(1).max(30),
  session: z.enum(RESULT_SESSIONS),
  reduced_points: z.boolean(),
  // Loose on purpose: the contract's own rules decide, and report every failure at once.
  entries: z
    .array(
      z.object({
        driver_code: z.string().max(8),
        grid: z.number().nullable(),
        finish_position: z.number().nullable(),
        status: z.string().max(12),
        points: z.number(),
      }),
    )
    .max(30),
});

/** Admin only: enter or correct one race's race or sprint result by hand. */
export const saveResult = createServerFn({ method: "POST" })
  .inputValidator((d) => input.parse(d))
  .handler(async ({ data }) => {
    const admin = await checkAdminRequest();
    if (admin !== "ok")
      return {
        ok: false as const,
        reason: admin,
        errors: [
          admin === "unauthorized"
            ? "The admin token was rejected. Enter it again under Admin."
            : "No admin token has been set for this app yet.",
        ],
      };
    const { saveManualResult } = await import("./results.server");
    return saveManualResult({ season: 2027, ...data });
  });
