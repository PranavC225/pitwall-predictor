import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { isNotFound } from "@tanstack/react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dataSource } from "@/lib/data/source";
import { expectedTotals, latestStageOdds } from "@/lib/model";
import {
  createStaticBackend,
  fetchTables,
  STATIC_TABLES,
  type LoadTable,
  type TableName,
} from "@/lib/data/static";

describe("VITE_DATA_SOURCE", () => {
  it("defaults to supabase, as the Lovable build never sets it", () => {
    expect(dataSource({})).toBe("supabase");
    expect(dataSource({ VITE_DATA_SOURCE: "" })).toBe("supabase");
    expect(dataSource({ VITE_DATA_SOURCE: "supabase" })).toBe("supabase");
  });
  it("selects static", () => {
    expect(dataSource({ VITE_DATA_SOURCE: "static" })).toBe("static");
  });
  it("refuses any other value", () => {
    expect(() => dataSource({ VITE_DATA_SOURCE: "Static" })).toThrow(
      /must be "supabase" or "static"/,
    );
  });
});

function fromTables(tables: Partial<Record<TableName, unknown[]>>): LoadTable {
  return (async (table: TableName) => tables[table] ?? []) as LoadTable;
}

describe("static backend on synthetic tables", () => {
  const teams = [{ id: "t1", name: "Red", short_name: "RED", color: "#f00", sort_order: 1 }];
  const driver = (id: string, code: string, team_id: string, is_reserve = false) => ({
    id,
    code,
    name: code,
    number: 1,
    team_id,
    wet_skill: 0.5,
    is_reserve,
  });
  const circuits = [
    {
      id: "c1",
      slug: "ring",
      name: "Ring",
      location: "L",
      country: "C",
      length_km: 5,
      laps: 50,
      turns: 10,
      rain_prob_base: 0.1,
      overtaking: 0.5,
      outline_points: "0,0 1,1",
    },
  ];
  const race = (id: string, season: number, round: number) => ({
    id,
    season,
    round,
    name: id,
    circuit_id: "c1",
    start_date: "2027-03-05",
    race_date: "2027-03-07",
    is_sprint: false,
    news_fetched_at: null,
  });
  const pred = (id: string, race_id: string, driver_id: string, p_win: number, extra = {}) => ({
    id,
    race_id,
    driver_id,
    stage: "pre_season",
    variant: "base",
    p_win,
    p_podium: 0.5,
    model_version: "pitwall-model/r3@x",
    created_at: "2026-12-18T10:00:00+00:00",
    generated_at: null,
    ...extra,
  });
  const factor = (id: string, prediction_id: string) => ({
    id,
    prediction_id,
    factor: id,
    value: 1,
    weight: 1,
    contribution: 1,
    raw_value: null,
    field_mean: null,
  });
  const news = (id: string, race_id: string | null, published_at: string | null) => ({
    id,
    race_id,
    published_at,
    headline: id,
  });
  const backend = createStaticBackend(
    fromTables({
      teams,
      drivers: [
        driver("d2", "ZED", "t1"),
        driver("d1", "ABE", "t1", true),
        driver("d3", "NOT", "x"),
      ],
      circuits,
      races: [race("r2", 2027, 2), race("r1", 2027, 1), race("old", 2026, 1)],
      predictions: [
        pred("p1", "r1", "d1", 0.3),
        pred("p2", "r1", "d2", 0.7),
        pred("p3", "r1", "d1", 0.9, { variant: "news" }),
        pred("p4", "r2", "d1", 0.6, {
          model_version: "heuristic-v1",
          created_at: "2026-12-19T10:00:00+00:00",
        }),
      ],
      prediction_factors: [factor("f2", "p1"), factor("f1", "p2"), factor("f3", "p4")],
      news_events: [
        news("n1", "r1", "2026-12-10T00:00:00+00:00"),
        news("n2", null, "2026-12-12T00:00:00+00:00"),
        news("n3", "r2", "2026-12-13T00:00:00+00:00"),
        news("n4", "r1", null),
      ],
      scores: [
        { race_id: "r1", stage: "pre_season", source: "model", brier_win: 0.1, brier_podium: 0.2 },
        {
          race_id: "r2",
          stage: "pre_season",
          source: "baseline",
          brier_win: 0.1,
          brier_podium: 0.2,
        },
      ],
      results: [
        {
          id: "x",
          race_id: "r1",
          driver_id: "d1",
          grid_position: 1,
          finish_position: 2,
          status: "finished",
          points: 18,
          is_sample: false,
        },
      ],
    }),
  );

  it("orders drivers by code, nests the team and drops drivers without one", async () => {
    const out = await backend.drivers();
    expect(out.map((d) => d.code)).toEqual(["ABE", "ZED"]);
    expect(out[0]?.team).toEqual(teams[0]);
    expect(out[0]?.is_reserve).toBe(true);
    expect(out[0]?.last_season_position).toBeNull();
  });

  it("latestOdds: only the model's base odds of 2027 races, with their factors", async () => {
    // d1 also has a news variant (p3) and placeholder odds (p4); neither counts.
    expect(await backend.latestOdds(["d1"])).toEqual({
      odds: [{ driver_id: "d1", race_id: "r1", p_win: 0.3, p_podium: 0.5 }],
      factors: [
        { driver_id: "d1", race_id: "r1", factor: "f2", contribution: 1, field_mean: null },
      ],
    });
    const both = await backend.latestOdds(["d1", "d2"]);
    expect(both.odds.map((o) => o.driver_id)).toEqual(["d1", "d2"]);
    expect(both.factors.map((f) => f.factor)).toEqual(["f1", "f2"]);
    expect(await backend.latestOdds([])).toEqual({ odds: [], factors: [] });
    const old = createStaticBackend(
      fromTables({ races: [race("old", 2026, 1)], predictions: [pred("p", "old", "d1", 0.5)] }),
    );
    expect((await old.latestOdds(["d1"])).odds).toEqual([]);
  });

  it("latestOdds: each race at the latest stage sent for it, also for a driver left out of it", async () => {
    const later = createStaticBackend(
      fromTables({
        races: [race("r1", 2027, 1), race("r2", 2027, 2)],
        predictions: [
          pred("a", "r1", "d1", 0.1),
          pred("b", "r1", "d1", 0.2, { stage: "race_week" }),
          pred("c", "r1", "d1", 0.3, { stage: "post_quali" }),
          pred("d", "r2", "d1", 0.4),
          // d2 lost his seat: r1's later odds do not name him.
          pred("e", "r1", "d2", 0.5),
          pred("f", "r2", "d2", 0.6),
        ],
        prediction_factors: [factor("f1", "a"), factor("f2", "c"), factor("f3", "e")],
      }),
    );
    const { odds, factors } = await later.latestOdds(["d1", "d2"]);
    expect(odds.map((o) => [o.race_id, o.driver_id, o.p_win])).toEqual([
      ["r1", "d1", 0.3],
      ["r2", "d1", 0.4],
      ["r2", "d2", 0.6],
    ]);
    expect(factors.map((f) => f.factor)).toEqual(["f2"]);
  });

  it("seasonOdds: the model's base odds of 2027 races at every stage, in id order", async () => {
    // p3 is a news variant, p4 placeholder odds; neither counts.
    const row = (race_id: string, driver_id: string, p_win: number) => ({
      race_id,
      stage: "pre_season",
      driver_id,
      p_win,
      p_podium: 0.5,
      generated_at: null,
    });
    expect(await backend.seasonOdds()).toEqual([row("r1", "d1", 0.3), row("r1", "d2", 0.7)]);
    const staged = createStaticBackend(
      fromTables({
        races: [race("r1", 2027, 1), race("old", 2026, 1)],
        predictions: [
          pred("b", "r1", "d1", 0.4, { stage: "post_quali" }),
          pred("a", "r1", "d1", 0.3),
          pred("c", "old", "d1", 0.5),
        ],
      }),
    );
    expect((await staged.seasonOdds()).map((o) => o.stage)).toEqual(["pre_season", "post_quali"]);
  });

  it("news: includes all races and samples, newest first with stable ties and joined labels", async () => {
    const feed = createStaticBackend(
      fromTables({
        teams,
        races: [race("r1", 2027, 1), race("old", 2026, 1)],
        news_events: [
          { ...news("a", "r1", "2026-12-12T00:00:00Z"), team_id: "t1", is_sample: true },
          { ...news("b", "old", "2026-12-12T00:00:00Z"), team_id: "t1", is_sample: false },
          { ...news("c", null, "2026-12-10T00:00:00Z"), team_id: null, is_sample: true },
        ],
      }),
    );
    const items = await feed.news();
    expect(items.map((n) => n.id)).toEqual(["b", "a", "c"]);
    expect(items[0]?.race).toEqual({ id: "old", name: "old", round: 1, season: 2026 });
    expect(items[1]).toMatchObject({ team: teams[0], is_sample: true, race: { id: "r1" } });
    expect(items[2]).toMatchObject({ team: null, race: null, is_sample: true });
    expect(await createStaticBackend(fromTables({})).news()).toEqual([]);
  });

  it("news: names those who gain from a story, a driver or a whole team", async () => {
    const team = teams[0]!;
    const story = { ...news("a", "r1", "2026-12-12T00:00:00Z"), team_id: "t9", is_sample: false };
    const helps = [
      { team_id: team.id, driver_id: "d1", size: "small" },
      { team_id: team.id, driver_id: null, size: "small" },
    ];
    const feed = createStaticBackend(
      fromTables({
        teams,
        drivers: [driver("d1", "ABE", team.id)],
        races: [race("r1", 2027, 1)],
        news_events: [
          { ...story, helps },
          { ...story, id: "b" },
        ],
      }),
    );
    const items = await feed.news();
    expect(items.find((n) => n.id === "a")?.gainers).toEqual([
      driver("d1", "ABE", team.id).name,
      team.name,
    ]);
    expect(items.find((n) => n.id === "b")?.gainers ?? []).toEqual([]);
  });

  it("builds the calendar like the race_favourites view and the model-status query", async () => {
    const cal = await backend.calendar();
    expect(cal.races.map((r) => r.id)).toEqual(["r1", "r2"]);
    expect(cal.races[0]?.circuit).not.toHaveProperty("slug");
    expect(cal.favourites).toEqual([
      {
        race_id: "r1",
        stage: "pre_season",
        driver_id: "d2",
        p_win: 0.7,
        model_version: "pitwall-model/r3@x",
      },
      {
        race_id: "r2",
        stage: "pre_season",
        driver_id: "d1",
        p_win: 0.6,
        model_version: "heuristic-v1",
      },
    ]);
    expect(cal.scoredRaceIds).toEqual(["r1"]);
    expect(cal.lastRun).toEqual({
      created_at: "2026-12-18T10:00:00+00:00",
      model_version: "pitwall-model/r3@x",
    });
  });

  it("loads one race: its predictions, factors in id order, news newest first", async () => {
    const detail = await backend.race(1);
    expect(detail.race.id).toBe("r1");
    expect(detail.predictions.map((p) => p.id)).toEqual(["p1", "p2", "p3"]);
    expect(detail.factors.map((f) => f.factor)).toEqual(["f1", "f2"]);
    expect(detail.news.map((n) => n.id)).toEqual(["n4", "n2", "n1"]);
    expect(detail.grid).toEqual([
      { driver_id: "d1", grid_position: 1, finish_position: 2, is_sample: false },
    ]);
  });

  it("names Open-Meteo as the source of a forecast and of the usual weather, not of placeholders", async () => {
    const day = (session: string, is_sample: boolean, is_climate?: true) => ({
      id: session,
      race_id: "r1",
      session,
      rain_prob: 0.2,
      air_temp_c: 20,
      track_temp_c: 30,
      wind_kph: 10,
      humidity: 0.5,
      is_sample,
      ...(is_climate && { is_climate }),
    });
    const weather = [day("friday", false, true), day("saturday", true), day("sunday", false)];
    const { weather: rows } = await createStaticBackend(
      fromTables({ circuits, races: [race("r1", 2027, 1)], weather }),
    ).race(1);
    expect(rows.map((w) => [w.session, w.source, w.is_climate])).toEqual([
      ["friday", "open-meteo", true],
      ["saturday", undefined, undefined],
      ["sunday", "open-meteo", undefined],
    ]);
  });

  it("throws notFound for a round the season lacks", async () => {
    await expect(backend.race(9)).rejects.toSatisfy(isNotFound);
  });

  it("reads scores and stored results", async () => {
    const scores = await backend.scores();
    expect(scores.hasResults).toBe(true);
    expect(scores.scores).toHaveLength(2);
    expect(await backend.results("r1")).toEqual({
      race: [
        { driver_id: "d1", grid_position: 1, finish_position: 2, status: "finished", points: 18 },
      ],
      sprint: [],
    });
  });
});

describe("fetchTables", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fetches each table once, under the site's base path", async () => {
    const fetch = vi.fn(async () => new Response(JSON.stringify([{ id: 1 }])));
    vi.stubGlobal("fetch", fetch);
    const load = fetchTables("/pitwall-predictor/");
    await load("teams");
    await load("teams");
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith("/pitwall-predictor/data/teams.json");
  });

  it("fails like the Supabase backend when a file is missing", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("no", { status: 404 })),
    );
    vi.spyOn(console, "error").mockImplementation(() => {});
    const backend = createStaticBackend(fetchTables("/"));
    await expect(backend.drivers()).rejects.toThrow("Could not load drivers");
  });
});

// The backup of the app's tables (docs/MIGRATION.md, step 1), read the way public/data/ will be.
const BACKUP = path.resolve("data/app-export/2026-12-18");
const backup = (name: string): Record<string, unknown>[] =>
  JSON.parse(readFileSync(path.join(BACKUP, `${name}.json`), "utf8"));

describe.skipIf(!existsSync(BACKUP))("static backend on the 18 December 2026 backup", () => {
  const backend = createStaticBackend((async (table: TableName) => backup(table)) as LoadTable);

  it("has a file for every table the backend reads", () => {
    for (const table of STATIC_TABLES)
      expect(existsSync(path.join(BACKUP, `${table}.json`))).toBe(true);
  });

  it("reads the line-up and the calendar", async () => {
    expect(await backend.drivers()).toHaveLength(22);
    const cal = await backend.calendar();
    expect(cal.races.map((r) => r.round)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
    expect(cal.lastRun?.model_version).toBe("pitwall-model/r3@7d38484");
    expect(cal.scoredRaceIds).toEqual([]);
  });

  it("reads a driver's latest odds for all 24 races with the stored factors", async () => {
    const ver = (await backend.drivers()).find((d) => d.code === "VER");
    const season = await backend.latestOdds(ver ? [ver.id] : []);
    expect(season.odds).toHaveLength(24);
    expect(new Set(season.odds.map((o) => o.race_id)).size).toBe(24);
    expect(season.factors).toHaveLength(120);
  });

  it("computes the same favourites as the race_favourites view", async () => {
    const pickFav = (row: object) => {
      const f = row as Record<string, unknown>;
      return {
        race_id: f["race_id"],
        stage: f["stage"],
        driver_id: f["driver_id"],
        p_win: f["p_win"],
        model_version: f["model_version"],
      };
    };
    const byKey = (
      a: { race_id: unknown; stage: unknown },
      b: { race_id: unknown; stage: unknown },
    ) => (`${a.race_id}/${a.stage}` < `${b.race_id}/${b.stage}` ? -1 : 1);
    const ours = (await backend.calendar()).favourites.map(pickFav).sort(byKey);
    expect(ours).toEqual(backup("race_favourites").map(pickFav).sort(byKey));
  });

  it("season odds: every race at its latest stage, the favourite as in race_favourites", async () => {
    const latest = latestStageOdds(await backend.seasonOdds());
    expect(latest.size).toBe(24);
    const view = backup("race_favourites");
    for (const [raceId, { stage, odds }] of latest) {
      expect(odds.reduce((s, o) => s + o.p_win, 0)).toBeCloseTo(1, 9);
      const fav = view.find((f) => f["race_id"] === raceId && f["stage"] === stage);
      expect(odds[0]?.driver_id).toBe(fav?.["driver_id"]);
    }
    const totals = expectedTotals(latest);
    expect(totals.reduce((s, t) => s + t.wins, 0)).toBeCloseTo(24, 9);
    expect(totals.reduce((s, t) => s + t.podiums, 0)).toBeCloseTo(72, 9);
  });

  it("loads a race: 44 predictions, the base variant's 110 factors, news newest first", async () => {
    const detail = await backend.race(1);
    expect(detail.predictions).toHaveLength(44);
    expect(detail.factors).toHaveLength(110);
    const published = backup("news_events");
    const when = new Map(published.map((n) => [n["id"], Date.parse(String(n["published_at"]))]));
    const times = detail.news.map((n) => when.get(n.id) ?? 0);
    expect(times).toEqual([...times].sort((a, b) => b - a));
  });
});
