import { beforeEach, describe, expect, it, vi } from "vitest";
import { pointsFor } from "@/lib/results-core";
import { HIR, LINEUP, LINEUP_TEAMS, SWAPPED } from "./lineup";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  runPredict: vi.fn(),
  race: { id: "race-1", is_sprint: true } as { id: string; is_sprint: boolean } | null,
  reserves: [] as { code: string; name: string; number: number; team: string }[],
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) =>
      table === "races"
        ? {
            select: () => ({
              eq: () => ({
                eq: () => ({ maybeSingle: async () => ({ data: mocks.race, error: null }) }),
              }),
            }),
          }
        : {
            select: async () => ({
              data: [
                ...LINEUP_TEAMS.map((d) => ({
                  code: d.code,
                  name: d.code,
                  number: 1,
                  is_reserve: false,
                  team: { name: d.team },
                })),
                ...mocks.reserves.map((r) => ({
                  code: r.code,
                  name: r.name,
                  number: r.number,
                  is_reserve: true,
                  team: { name: r.team },
                })),
              ],
              error: null,
            }),
          },
    rpc: mocks.rpc,
  },
}));
vi.mock("@/lib/predict.server", () => ({ runPredict: mocks.runPredict }));
import { handleResults, saveManualResult } from "@/lib/results.server";

const session = (kind: "race" | "sprint") =>
  LINEUP.map((driver_code, i) => ({
    driver_code,
    grid: i + 1,
    finish_position: i + 1,
    status: "finished",
    points: pointsFor(kind, i + 1),
  }));
const request = (body: unknown, token = "test-ingest-token") =>
  new Request("http://app.test/api/admin/results", {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const weekend = () => ({
  season: 2027,
  round: 1,
  race: session("race"),
  sprint: session("sprint"),
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env["INGEST_TOKEN"] = "test-ingest-token";
  mocks.race = { id: "race-1", is_sprint: true };
  mocks.reserves = [];
  mocks.rpc.mockResolvedValue({ data: { race: 22, sprint: 22 }, error: null });
  mocks.runPredict.mockResolvedValue({});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("POST /api/admin/results", () => {
  it("answers 401 without the ingest token and reads nothing", async () => {
    const res = await handleResults(request(weekend(), "wrong"));
    expect(res.status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("answers 422 with every failed rule and stores nothing", async () => {
    const b = weekend();
    b.race[0]!.points = 24;
    b.sprint[21]!.grid = 1;
    const res = await handleResults(request(b));
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({
      errors: [
        "Rule 6 (grid, sprint): slot 1 is given more than once.",
        "Rule 7 (points, race): ALB has 24 points; position 1 scores 25.",
      ].sort((x, y) => (x.includes("race") ? -1 : 1) - (y.includes("race") ? -1 : 1)),
    });
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.runPredict).not.toHaveBeenCalled();
  });

  it("stores race, sprint and reserves in one database call, then re-scores the race", async () => {
    const b = { ...weekend(), reserves: [HIR] };
    b.race.find((e) => e.driver_code === "CAM")!.driver_code = "HIR";
    const res = await handleResults(request(b));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ stored: { race: 22, sprint: 22 } });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    expect(mocks.rpc).toHaveBeenCalledWith("ingest_results", {
      p_race_id: "race-1",
      p_reserves: [HIR],
      p_race: b.race,
      p_sprint: b.sprint,
    });
    expect(mocks.runPredict).toHaveBeenCalledWith("race-1", { laterScored: true });
  });

  it("does not store a line-up driver named for another team as a reserve", async () => {
    const res = await handleResults(request({ ...weekend(), reserves: SWAPPED }));
    expect(res.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith(
      "ingest_results",
      expect.objectContaining({ p_reserves: [] }),
    );
  });

  it("answers 500 when storing fails, and does not re-score", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "connection lost" } });
    const res = await handleResults(request(weekend()));
    expect(res.status).toBe(500);
    expect(mocks.runPredict).not.toHaveBeenCalled();
  });

  it("answers 500 with the reason when the re-score fails", async () => {
    mocks.runPredict.mockRejectedValue(new Error("Could not save predictions for round 1"));
    const res = await handleResults(request(weekend()));
    expect(res.status).toBe(500);
    expect(((await res.json()) as { error: string }).error).toContain("round 1");
  });
});

describe("manual result entry", () => {
  const input = (over: Partial<Parameters<typeof saveManualResult>[0]> = {}) => ({
    season: 2027,
    round: 1,
    session: "race" as const,
    reduced_points: false,
    entries: session("race"),
    ...over,
  });

  it("saves one session through the same database call and leaves the other alone", async () => {
    const r = await saveManualResult(input({ session: "sprint", entries: session("sprint") }));
    expect(r.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledWith("ingest_results", {
      p_race_id: "race-1",
      p_reserves: [],
      p_race: null,
      p_sprint: session("sprint"),
    });
    expect(mocks.runPredict).toHaveBeenCalledWith("race-1", { laterScored: true });
  });

  it("refuses reduced points unless the admin ticked reduced points", async () => {
    const half = session("race").map((e) => ({ ...e, points: e.points / 2 }));
    const refused = await saveManualResult(input({ entries: half }));
    expect(refused.ok).toBe(false);
    expect(mocks.rpc).not.toHaveBeenCalled();
    const saved = await saveManualResult(input({ entries: half, reduced_points: true }));
    expect(saved.ok).toBe(true);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("names a stored reserve who drove as that team's reserve", async () => {
    mocks.reserves = [{ code: "HIR", name: "Ryo Hirakawa", number: 50, team: "Haas F1 Team" }];
    const e = session("race");
    e.find((x) => x.driver_code === "CAM")!.driver_code = "HIR";
    const r = await saveManualResult(input({ entries: e }));
    expect(r.ok).toBe(true);
    expect(mocks.rpc.mock.calls[0]?.[1]).toMatchObject({ p_reserves: [HIR] });
  });
});
