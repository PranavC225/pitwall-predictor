import {
  lapItems,
  LAP_CHECK_TIMEOUT_MS,
  LAP_TIMEOUT_MESSAGE,
  lapRequestError,
  totalLaps,
  type LapCheckInput,
} from "./apify-core";

/** One synchronous run, with no retries and no database writes. */
export async function runActorLapCheck(input: LapCheckInput, request: typeof fetch = fetch) {
  const apiKey = process.env["LOVABLE_API_KEY"];
  const connectionKey = process.env["APIFY_API_KEY"];
  if (!apiKey || !connectionKey)
    return {
      ok: false as const,
      message: "Apify is not configured. Connect Apify before running the Python check.",
    };
  try {
    const response = await request(
      "https://connector-gateway.lovable.dev/apify/acts/YCsDDNYDaSvSyJg1r/run-sync-get-dataset-items",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "X-Connection-Api-Key": connectionKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(LAP_CHECK_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      const body = await response.text();
      console.error(`Apify lap check failed [${response.status}]: ${body}`);
      if ([408, 504].includes(response.status))
        return { ok: false as const, status: response.status, message: LAP_TIMEOUT_MESSAGE };
      return {
        ok: false as const,
        status: response.status,
        message: `Apify returned HTTP ${response.status}: ${body}`,
      };
    }
    const parsed = lapItems.safeParse(await response.json());
    if (!parsed.success)
      return {
        ok: false as const,
        message:
          "Apify returned data that is not a lap-summary table. Check the Actor's dataset output.",
      };
    return { ok: true as const, items: parsed.data, total_laps: totalLaps(parsed.data) };
  } catch (error) {
    console.error("Apify lap check request failed", error);
    return { ok: false as const, message: lapRequestError(error) };
  }
}
