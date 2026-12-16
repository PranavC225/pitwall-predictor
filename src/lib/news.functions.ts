import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { checkAdminRequest } from "./admin.server";
import { fetchNewsForRace } from "./news.server";

/**
 * "fetchNews": searches each team's news from the last 7 days, stores the cited items for this race
 * and re-runs predict for it. Admin only: the caller must send the admin token header.
 */
export const fetchNews = createServerFn({ method: "POST" })
  .inputValidator((d) => z.object({ race_id: z.string().uuid() }).parse(d))
  .handler(async ({ data }) => {
    const admin = await checkAdminRequest();
    if (admin !== "ok") return { ok: false as const, reason: admin };
    return fetchNewsForRace(data.race_id);
  });
