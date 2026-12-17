import { z } from "zod";

export const lapCheckInput = z.object({
  year: z.number().int().min(2023).max(2100),
  country_name: z.string().trim().min(1).max(100),
  session_name: z.string().trim().min(1).max(100),
});
export type LapCheckInput = z.infer<typeof lapCheckInput>;
export const lapItems = z.array(
  z
    .object({
      driver_code: z.string().nullable(),
      team_name: z.string().nullable(),
      laps_recorded: z.number().int().nonnegative(),
      best_lap_s: z.number().nonnegative().nullable(),
      median_lap_s: z.number().nonnegative().nullable(),
    })
    .catchall(z.json()),
);
export type LapItem = z.infer<typeof lapItems>[number];
export const LAP_CHECK_TIMEOUT_MS = 90_000;
export const LAP_TIMEOUT_MESSAGE =
  "The Python check timed out. Apify may still be running it; check the run in Apify before trying again.";
export function totalLaps(items: LapItem[]) {
  return items.reduce((total, item) => total + item.laps_recorded, 0);
}
export function lapRequestError(error: unknown): string {
  if (
    error !== null &&
    typeof error === "object" &&
    "name" in error &&
    "message" in error &&
    /timeout|timed out|aborted/i.test(`${String(error.name)} ${String(error.message)}`)
  )
    return LAP_TIMEOUT_MESSAGE;
  return "The Python check could not reach Apify. Please try again.";
}
