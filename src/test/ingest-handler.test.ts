import { beforeEach, describe, expect, it, vi } from "vitest";
import { HIR, LINEUP, LINEUP_TEAMS, SWAPPED } from "./lineup";

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), runPredict: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) =>
      table === "races"
        ? {
            select: () => ({
              eq: () => ({
                eq: () => ({ maybeSingle: async () => ({ data: { id: "race-1" }, error: null }) }),
              }),
            }),
          }
        : {
            select: async () => ({
              data: LINEUP_TEAMS.map((d) => ({
                code: d.code,
                is_reserve: false,
                team: { name: d.team },
              })),
              error: null,
            }),
          },
    rpc: mocks.rpc,
  },
}));
vi.mock("@/lib/predict.server", () => ({ runPredict: mocks.runPredict }));
import { handleIngest } from "@/lib/ingest.server";

const request = (reserve = false, reserves: unknown[] = [HIR]) =>
  new Request("http://app.test/api/admin/predictions", {
    method: "POST",
    headers: { authorization: "Bearer test-ingest-token", "content-type": "application/json" },
    body: JSON.stringify({
      season: 2027,
      round: 1,
      stage: "pre_season",
      model_version: "pitwall-model/r3@7d38484",
      generated_at: "2026-12-18T09:31:23Z",
      ...(reserve ? { reserves } : {}),
      drivers: LINEUP.map((code) => ({
        driver_code: reserve && code === "CAM" ? "HIR" : code,
        p_win: 1 / LINEUP.length,
        p_podium: 3 / LINEUP.length,
        factors: [
          {
            factor: "champ_points_share",
            raw_value: 0.094,
            value: 2.85,
            weight: 0.41,
            contribution: 2.85 * 0.41,
            field_mean: 0.05,
          },
        ],
      })),
    }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  process.env["INGEST_TOKEN"] = "test-ingest-token";
  mocks.rpc.mockResolvedValue({ data: { predictions: 22, factors: 22 }, error: null });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("ingest: the refresh after storing", () => {
  it("answers 200 with the stored counts once the race has been refreshed", async () => {
    mocks.runPredict.mockResolvedValue({});
    const res = await handleIngest(request());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stored: { predictions: 22, factors: 22 } });
    expect(mocks.runPredict).toHaveBeenCalledWith("race-1");
  });

  it("stores a reserve with the odds, in the same database call, drivers by code", async () => {
    mocks.runPredict.mockResolvedValue({});
    const res = await handleIngest(request(true));
    expect(res.status).toBe(200);
    const [fn, args] = mocks.rpc.mock.calls[0] as [
      string,
      { p_reserves: unknown; p_drivers: { driver_code: string }[] },
    ];
    expect(fn).toBe("ingest_predictions");
    expect(args.p_reserves).toEqual([HIR]);
    expect(args.p_drivers.map((d) => d.driver_code)).toContain("HIR");
    expect(args.p_drivers.map((d) => d.driver_code)).not.toContain("CAM");
  });

  it("does not store a line-up driver named for another team as a reserve", async () => {
    mocks.runPredict.mockResolvedValue({});
    const res = await handleIngest(request(true, [...SWAPPED, HIR]));
    expect(res.status).toBe(200);
    const [, args] = mocks.rpc.mock.calls[0] as [string, { p_reserves: unknown }];
    expect(args.p_reserves).toEqual([HIR]);
  });

  it("answers 500 with the reason, not 200, when the refresh fails", async () => {
    mocks.runPredict.mockRejectedValue(
      new Error('duplicate key value violates unique constraint "predictions_pkey"'),
    );
    const res = await handleIngest(request());
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: string; stored?: unknown };
    expect(body.error).toContain("predictions_pkey");
    expect(body.stored).toBeUndefined();
  });
});
