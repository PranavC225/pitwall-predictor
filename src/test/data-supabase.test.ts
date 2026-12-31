import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isNotFound } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A Supabase client that records each query's chain of calls and answers from `respond`. The assertions pin the
// queries the Lovable build sends, so the move into src/lib/data/supabase.ts cannot change them.
type Call = [string, unknown[]];
type Query = { table: string; chain: Call[] };
const state = vi.hoisted(() => ({
  queries: [] as { table: string; chain: [string, unknown[]][] }[],
  respond: (() => ({ data: [], error: null })) as (q: {
    table: string;
    chain: [string, unknown[]][];
  }) => { data: unknown; error: unknown; count?: number },
}));

vi.mock("@/integrations/supabase/client", () => {
  const builder = (query: Query): unknown =>
    new Proxy(
      {},
      {
        get(_, prop: string) {
          if (prop === "then")
            return (ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) =>
              Promise.resolve(state.respond(query)).then(ok, ko);
          return (...args: unknown[]) => {
            query.chain.push([prop, args]);
            return builder(query);
          };
        },
      },
    );
  return {
    supabase: {
      from(table: string) {
        const query: Query = { table, chain: [] };
        state.queries.push(query);
        return builder(query);
      },
    },
  };
});

const { supabaseBackend } = await import("@/lib/data/supabase");
const { backend, DATA_SOURCE } = await import("@/lib/data");
const { createStaticBackend } = await import("@/lib/data/static");

const RACE_SELECT =
  "id,round,name,start_date,race_date,is_sprint,news_fetched_at,circuit:circuits(id,name,location,country,length_km,laps,turns,rain_prob_base,overtaking,slug)";
const circuit = { id: "c1", name: "Ring", slug: "bahrain" };
const raceRow = { id: "r1", round: 1, name: "One", circuit };

beforeEach(() => {
  state.queries.length = 0;
  state.respond = () => ({ data: [], error: null });
});

describe("backend selection", () => {
  it("uses the Supabase backend when VITE_DATA_SOURCE is unset", () => {
    expect(DATA_SOURCE).toBe("supabase");
    expect(backend).toBe(supabaseBackend);
  });
});

describe("Supabase backend queries", () => {
  it("news: keeps samples and all races, joins labels, and pages past a short service response", async () => {
    state.respond = (q) => {
      const from = q.chain.find(([m]) => m === "range")?.[1][0];
      return {
        data:
          from === 0
            ? [{ id: "new", is_sample: true, team: [{ id: "t1" }], race: [{ id: "r1" }] }]
            : from === 1
              ? [{ id: "old", team: null, race: null }]
              : [],
        error: null,
      };
    };
    const items = await supabaseBackend.news();
    expect(items.map((n) => n.id)).toEqual(["new", "old"]);
    expect(items[0]).toMatchObject({ is_sample: true, team: { id: "t1" }, race: { id: "r1" } });
    expect(items[1]).toMatchObject({ team: null, race: null });
    expect(state.queries.map((q) => q.chain)).toEqual(
      [0, 1, 2].map((from) => [
        [
          "select",
          ["*,team:teams(id,name,short_name,color,sort_order),race:races(id,name,round,season)"],
        ],
        ["order", ["published_at", { ascending: false }]],
        ["order", ["id", { ascending: false }]],
        ["range", [from, from + 999]],
      ]),
    );
  });

  it("news: fails rather than returning a partial feed", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    state.respond = (q) => ({
      data:
        q.chain.find(([m]) => m === "range")?.[1][0] === 0
          ? [{ id: "n1", team: null, race: null }]
          : null,
      error: q.chain.find(([m]) => m === "range")?.[1][0] === 0 ? null : { message: "failed" },
    });
    await expect(supabaseBackend.news()).rejects.toThrow("Could not load news");
  });

  it("drivers: same select and order; a driver without a team is dropped", async () => {
    state.respond = () => ({
      data: [
        { id: "d1", code: "ABE", team: [{ id: "t1" }] },
        { id: "d2", code: "NOT", team: null },
      ],
      error: null,
    });
    const out = await supabaseBackend.drivers();
    expect(state.queries).toEqual([
      {
        table: "drivers",
        chain: [
          [
            "select",
            [
              "id,code,name,number,wet_skill,is_reserve,last_season_position,team:teams(id,name,short_name,color,sort_order)",
            ],
          ],
          ["order", ["code"]],
        ],
      },
    ]);
    expect(out.map((d) => d.id)).toEqual(["d1"]);
    expect(out[0]?.team).toEqual({ id: "t1" });
  });

  it("latestOdds: the model's base odds for 2027 at each race's latest stage, then their factors, paged to the end", async () => {
    const sent = (
      id: string,
      race_id: string,
      stage: string,
      driver_id: string,
      p_win: number,
    ) => ({
      id,
      race_id,
      stage,
      driver_id,
      p_win,
      p_podium: 0.5,
      races: { season: 2027 },
    });
    // d1 lost his seat before r3: the later odds there name only d2.
    const rows = [
      sent("p1", "r1", "pre_season", "d1", 0.2),
      sent("p2", "r2", "pre_season", "d1", 0.1),
      sent("p3", "r2", "race_week", "d1", 0.3),
      sent("p4", "r2", "race_week", "d2", 0.4),
      sent("p5", "r3", "pre_season", "d1", 0.2),
      sent("p6", "r3", "race_week", "d2", 0.4),
    ];
    state.respond = (q) => {
      const from = Number(q.chain.find(([m]) => m === "range")?.[1][0]);
      if (q.table === "predictions") return { data: rows.slice(from, from + 3), error: null };
      return {
        data:
          from === 0
            ? [
                {
                  id: "f1",
                  prediction_id: "p3",
                  factor: "grid",
                  contribution: 0.3,
                  field_mean: 0.1,
                },
                { id: "f2", prediction_id: "gone", factor: "x", contribution: 1, field_mean: null },
              ]
            : [],
        error: null,
      };
    };
    const out = await supabaseBackend.latestOdds(["d1"]);
    expect(out.odds).toEqual([
      { driver_id: "d1", race_id: "r1", p_win: 0.2, p_podium: 0.5 },
      { driver_id: "d1", race_id: "r2", p_win: 0.3, p_podium: 0.5 },
    ]);
    expect(out.factors).toEqual([
      { driver_id: "d1", race_id: "r2", factor: "grid", contribution: 0.3, field_mean: 0.1 },
    ]);
    const preds = state.queries.filter((q) => q.table === "predictions");
    expect(preds.map((q) => q.chain.at(-1))).toEqual([
      ["range", [0, 999]],
      ["range", [3, 1002]],
      ["range", [6, 1005]],
    ]);
    // Every driver's rows: a race's latest stage may not name this driver.
    expect(preds[0]?.chain.slice(0, -1)).toEqual([
      ["select", ["id,race_id,stage,driver_id,p_win,p_podium,races!inner(season)"]],
      ["eq", ["variant", "base"]],
      ["like", ["model_version", "pitwall-model/%"]],
      ["eq", ["races.season", 2027]],
      ["order", ["id"]],
    ]);
    const factors = state.queries.filter((q) => q.table === "prediction_factors");
    expect(factors[0]?.chain).toEqual([
      ["select", ["id,prediction_id,factor,contribution,field_mean"]],
      ["in", ["prediction_id", ["p1", "p3"]]],
      ["order", ["id"]],
      ["range", [0, 999]],
    ]);
  });

  it("seasonOdds: the model's base odds for 2027 at every stage, paged to the end", async () => {
    const row = (race_id: string, stage: string) => ({
      race_id,
      stage,
      driver_id: "d1",
      p_win: 0.2,
      p_podium: 0.5,
      generated_at: "2027-03-15T09:00:00+00:00",
    });
    const sent = (odds: object) => ({ ...odds, races: { season: 2027 } });
    state.respond = (q) => {
      const from = q.chain.find(([m]) => m === "range")?.[1][0];
      return {
        data:
          from === 0
            ? [sent(row("r1", "pre_season"))]
            : from === 1
              ? [sent(row("r1", "post_quali"))]
              : [],
        error: null,
      };
    };
    expect(await supabaseBackend.seasonOdds()).toEqual([
      row("r1", "pre_season"),
      row("r1", "post_quali"),
    ]);
    expect(state.queries.map((q) => q.table)).toEqual([
      "predictions",
      "predictions",
      "predictions",
    ]);
    expect(state.queries.map((q) => q.chain.at(-1))).toEqual([
      ["range", [0, 999]],
      ["range", [1, 1000]],
      ["range", [2, 1001]],
    ]);
    expect(state.queries[0]?.chain.slice(0, -1)).toEqual([
      ["select", ["race_id,stage,driver_id,p_win,p_podium,generated_at,races!inner(season)"]],
      ["eq", ["variant", "base"]],
      ["like", ["model_version", "pitwall-model/%"]],
      ["eq", ["races.season", 2027]],
      ["order", ["id"]],
    ]);
  });

  it("seasonOdds: a failed page fails the whole read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    state.respond = () => ({ data: null, error: { message: "failed" } });
    await expect(supabaseBackend.seasonOdds()).rejects.toThrow("Could not load season odds");
  });

  it("latestOdds: no drivers, no request; a failed page fails the whole read", async () => {
    expect(await supabaseBackend.latestOdds([])).toEqual({ odds: [], factors: [] });
    expect(state.queries).toEqual([]);
    vi.spyOn(console, "error").mockImplementation(() => {});
    state.respond = () => ({ data: null, error: { message: "failed" } });
    await expect(supabaseBackend.latestOdds(["d1"])).rejects.toThrow("Could not load latest odds");
  });

  it("calendar: the four queries as before", async () => {
    state.respond = (q) => {
      if (q.table === "races") return { data: [raceRow], error: null };
      if (q.table === "race_favourites")
        return {
          data: [
            {
              race_id: "r1",
              stage: "pre_season",
              driver_id: "d1",
              p_win: 0.4,
              model_version: null,
            },
            { race_id: null, stage: "pre_season", driver_id: "d1", p_win: 0.4, model_version: "x" },
          ],
          error: null,
        };
      if (q.table === "scores") return { data: [{ race_id: "r1" }], error: null };
      return { data: [{ created_at: "t", model_version: "pitwall-model/r3" }], error: null };
    };
    const cal = await supabaseBackend.calendar();
    expect(state.queries).toEqual([
      {
        table: "races",
        chain: [
          ["select", [RACE_SELECT]],
          ["eq", ["season", 2027]],
          ["order", ["round"]],
        ],
      },
      {
        table: "race_favourites",
        chain: [["select", ["race_id,stage,driver_id,p_win,model_version"]]],
      },
      {
        table: "scores",
        chain: [
          ["select", ["race_id"]],
          ["eq", ["source", "model"]],
        ],
      },
      {
        table: "predictions",
        chain: [
          ["select", ["created_at,model_version"]],
          ["eq", ["variant", "base"]],
          ["like", ["model_version", "pitwall-model/%"]],
          ["order", ["created_at", { ascending: false }]],
          ["limit", [1]],
        ],
      },
    ]);
    expect(cal.races).toEqual([
      {
        ...raceRow,
        circuit: {
          id: "c1",
          name: "Ring",
          outline_points: expect.stringMatching(/^[\d.]+,[\d.]+ /),
        },
      },
    ]);
    expect(cal.favourites).toEqual([
      { race_id: "r1", stage: "pre_season", driver_id: "d1", p_win: 0.4, model_version: "" },
    ]);
    expect(cal.scoredRaceIds).toEqual(["r1"]);
    expect(cal.lastRun).toEqual({ created_at: "t", model_version: "pitwall-model/r3" });
  });

  it("race: the race, then predictions, factors, weather, news and grid", async () => {
    state.respond = (q) =>
      q.table === "races" ? { data: raceRow, error: null } : { data: [], error: null };
    await supabaseBackend.race(7);
    const chains = Object.fromEntries(state.queries.map((q) => [q.table, q.chain])) as Record<
      "races" | "predictions" | "prediction_factors" | "weather" | "news_events" | "results",
      Call[]
    >;
    expect(chains.races).toEqual([
      ["select", [RACE_SELECT]],
      ["eq", ["season", 2027]],
      ["eq", ["round", 7]],
      ["maybeSingle", []],
    ]);
    expect(chains.predictions).toEqual([
      [
        "select",
        ["id,stage,variant,driver_id,p_win,p_podium,model_version,generated_at,created_at"],
      ],
      ["eq", ["race_id", "r1"]],
    ]);
    expect(chains.prediction_factors).toEqual([
      [
        "select",
        [
          "id,prediction_id,factor,value,weight,contribution,raw_value,field_mean,predictions!inner(race_id)",
        ],
      ],
      ["eq", ["predictions.race_id", "r1"]],
      ["order", ["id"]],
      ["range", [0, 999]],
    ]);
    expect(chains.weather).toEqual([
      ["select", ["session,rain_prob,air_temp_c,track_temp_c,wind_kph,humidity,is_sample"]],
      ["eq", ["race_id", "r1"]],
    ]);
    expect(chains.news_events).toEqual([
      [
        "select",
        [
          "id,race_id,team_id,driver_id,headline,summary,factor,stage,is_sample,type,direction,size,confidence,source_name,source_url,published_at",
        ],
      ],
      ["or", ["race_id.eq.r1,race_id.is.null"]],
      ["order", ["published_at", { ascending: false }]],
    ]);
    expect(chains.results).toEqual([
      ["select", ["driver_id,grid_position,finish_position,is_sample"]],
      ["eq", ["race_id", "r1"]],
    ]);
  });

  it("race: pages factors 1,000 at a time", async () => {
    let page = 0;
    state.respond = (q) => {
      if (q.table === "races") return { data: raceRow, error: null };
      if (q.table !== "prediction_factors") return { data: [], error: null };
      page += 1;
      const n = page === 1 ? 1000 : 3;
      return {
        data: Array.from({ length: n }, (_, i) => ({ prediction_id: `p${i}` })),
        error: null,
      };
    };
    const detail = await supabaseBackend.race(1);
    expect(detail.factors).toHaveLength(1003);
    const ranges = state.queries
      .filter((q) => q.table === "prediction_factors")
      .map((q) => q.chain.find(([m]) => m === "range")?.[1]);
    expect(ranges).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  it("race: notFound when the round has no row", async () => {
    state.respond = () => ({ data: null, error: null });
    await expect(supabaseBackend.race(99)).rejects.toSatisfy(isNotFound);
  });

  it("scores and results: same queries; errors fail as before", async () => {
    state.respond = (q) =>
      q.table === "results" ? { data: null, error: null, count: 3 } : { data: [], error: null };
    expect(await supabaseBackend.scores()).toEqual({ scores: [], hasResults: true });
    expect(state.queries.map((q) => [q.table, q.chain])).toEqual([
      ["scores", [["select", ["race_id,stage,source,brier_win,brier_podium"]]]],
      ["results", [["select", ["id", { count: "exact", head: true }]]]],
    ]);

    state.queries.length = 0;
    state.respond = () => ({ data: [], error: null });
    await supabaseBackend.results("r1");
    const cols = "driver_id,grid_position,finish_position,status,points";
    expect(state.queries.map((q) => [q.table, q.chain])).toEqual([
      [
        "results",
        [
          ["select", [cols]],
          ["eq", ["race_id", "r1"]],
        ],
      ],
      [
        "sprint_results",
        [
          ["select", [cols]],
          ["eq", ["race_id", "r1"]],
        ],
      ],
    ]);

    vi.spyOn(console, "error").mockImplementation(() => {});
    state.respond = () => ({ data: null, error: { message: "boom" } });
    await expect(supabaseBackend.drivers()).rejects.toThrow("Could not load drivers");
  });
});

// The app's tables on 18 December 2026 (docs/MIGRATION.md, step 1), whose circuits hold the hand-drawn sketches,
// against the static site's published data.
const BACKUP = path.resolve("data/app-export/2026-12-18");
type Row = Record<string, unknown>;
const rows = (dir: string, table: string): Row[] =>
  JSON.parse(readFileSync(path.join(dir, `${table}.json`), "utf8"));

describe.skipIf(!existsSync(BACKUP))("circuit outlines", () => {
  /** Answers the races queries from the backup, with the whole circuit row joined as the database would. */
  const respondFromBackup = (circuits: Row[]) => {
    const races = rows(BACKUP, "races")
      .filter((r) => r["season"] === 2027)
      .map((r) => ({ ...r, circuit: circuits.find((c) => c["id"] === r["circuit_id"]) }));
    state.respond = (q) => {
      if (q.table !== "races") return { data: [], error: null };
      const round = q.chain.find(([m, args]) => m === "eq" && args[0] === "round")?.[1][1];
      if (round === undefined) return { data: races, error: null };
      return {
        data: races.find((r) => (r as Row)["round"] === round) ?? null,
        error: null,
      };
    };
  };
  const staticBackend = createStaticBackend((async (table: string) =>
    rows(path.resolve("public/data"), table)) as Parameters<typeof createStaticBackend>[0]);

  it("are the same in both backends for all 24 circuits, and never the database's sketches", async () => {
    const circuits = rows(BACKUP, "circuits");
    const sketches = new Map(circuits.map((c) => [c["id"], c["outline_points"]]));
    respondFromBackup(circuits);
    const ours = (await supabaseBackend.calendar()).races;
    const theirs = (await staticBackend.calendar()).races;
    const outlines = (races: typeof ours) =>
      Object.fromEntries(races.map((r) => [r.circuit.id, r.circuit.outline_points]));
    expect(Object.keys(outlines(ours))).toHaveLength(24);
    expect(outlines(ours)).toEqual(outlines(theirs));
    for (const { round, circuit } of ours) {
      expect(circuit.outline_points).not.toBe(sketches.get(circuit.id));
      const detail = (await supabaseBackend.race(round)).race.circuit;
      expect(detail.outline_points).toBe(circuit.outline_points);
      expect((await staticBackend.race(round)).race.circuit.outline_points).toBe(
        circuit.outline_points,
      );
    }
  });

  it("fail the read when a circuit has no track file", async () => {
    respondFromBackup(
      rows(BACKUP, "circuits").map((c) => (c["slug"] === "monaco" ? { ...c, slug: "nowhere" } : c)),
    );
    await expect(supabaseBackend.calendar()).rejects.toThrow("no track for circuit nowhere");
    const monaco = rows(BACKUP, "races").find((r) => r["name"] === "Monaco Grand Prix");
    await expect(supabaseBackend.race(monaco?.["round"] as number)).rejects.toThrow(
      "no track for circuit nowhere",
    );
  });
});
