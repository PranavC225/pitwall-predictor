import { beforeEach, describe, expect, it, vi } from "vitest";

const LINEUP =
  "ALB ALO ANT BEA BOR BOT CAM COL GAS HAD HAM HUL LAW LEC LIN NOR PER PIA RUS SAI STR VER".split(
    " ",
  );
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
              data: LINEUP.map((code) => ({ id: `id-${code}`, code })),
              error: null,
            }),
          },
    rpc: mocks.rpc,
  },
}));
vi.mock("@/lib/predict.server", () => ({ runPredict: mocks.runPredict }));
import { handleIngest } from "@/lib/ingest.server";

const request = () =>
  new Request("http://app.test/api/admin/predictions", {
    method: "POST",
    headers: { authorization: "Bearer test-ingest-token", "content-type": "application/json" },
    body: JSON.stringify({
      season: 2027,
      round: 1,
      stage: "pre_season",
      model_version: "pitwall-model/r3@7d38484",
      generated_at: "2026-12-18T09:31:23Z",
      drivers: LINEUP.map((driver_code) => ({
        driver_code,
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
