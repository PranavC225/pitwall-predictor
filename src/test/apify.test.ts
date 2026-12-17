import { afterEach, describe, expect, it, vi } from "vitest";
import { lapCheckInput, LAP_TIMEOUT_MESSAGE, totalLaps } from "@/lib/apify-core";
import { runActorLapCheck } from "@/lib/apify.server";

const rows = [
  {
    driver_code: "ANT",
    team_name: "Mercedes",
    laps_recorded: 53,
    best_lap_s: 90.965,
    median_lap_s: 93.137,
    session_key: 10006,
  },
  {
    driver_code: "VER",
    team_name: "Red Bull Racing",
    laps_recorded: 52,
    best_lap_s: null,
    median_lap_s: null,
  },
];
const input = { year: 2025, country_name: "Japan", session_name: "Race" };
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});
function credentials() {
  vi.stubEnv("LOVABLE_API_KEY", "test-gateway-key");
  vi.stubEnv("APIFY_API_KEY", "test-connection-key");
}
describe("Python lap check", () => {
  it("sums all returned drivers' lap counts", () => {
    expect(totalLaps(rows)).toBe(105);
    expect(totalLaps([])).toBe(0);
  });
  it("validates the session inputs", () => {
    expect(lapCheckInput.parse(input)).toEqual(input);
    expect(lapCheckInput.safeParse({ ...input, country_name: " " }).success).toBe(false);
    expect(lapCheckInput.safeParse({ ...input, year: 2022 }).success).toBe(false);
  });
  it("runs the fixed private Actor once synchronously and preserves dataset fields", async () => {
    credentials();
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(JSON.stringify(rows), { status: 201 }));
    expect(await runActorLapCheck(input, request)).toEqual({
      ok: true,
      items: rows,
      total_laps: 105,
    });
    expect(request).toHaveBeenCalledTimes(1);
    const [url, options] = request.mock.calls[0]!;
    expect(url).toBe(
      "https://connector-gateway.lovable.dev/apify/acts/YCsDDNYDaSvSyJg1r/run-sync-get-dataset-items",
    );
    expect(JSON.parse(options?.body as string)).toEqual(input);
    expect(options?.signal).toBeDefined();
  });
  it("returns the private-Actor error plainly without retrying", async () => {
    credentials();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const request = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response('{"error":{"message":"Actor not found or access denied"}}', { status: 403 }),
      );
    const result = await runActorLapCheck(input, request);
    expect(result.ok).toBe(false);
    if (!result.ok)
      expect(result.message).toContain(
        'HTTP 403: {"error":{"message":"Actor not found or access denied"}}',
      );
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("makes both request and provider timeouts visible", async () => {
    credentials();
    vi.spyOn(console, "error").mockImplementation(() => {});
    for (const request of [
      vi
        .fn<typeof fetch>()
        .mockRejectedValue(new DOMException("Request timed out", "TimeoutError")),
      vi.fn<typeof fetch>().mockResolvedValue(new Response("Timed out", { status: 504 })),
    ]) {
      const result = await runActorLapCheck(input, request);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toBe(LAP_TIMEOUT_MESSAGE);
      expect(request).toHaveBeenCalledTimes(1);
    }
  });
  it("does not call Apify without credentials", async () => {
    vi.stubEnv("APIFY_API_KEY", "");
    const request = vi.fn<typeof fetch>();
    expect((await runActorLapCheck(input, request)).ok).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });
});
