import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  applyModelRequests,
  stableId,
  type ExportTables,
  type ModelRequest,
  withClimate,
} from "@/lib/data/export";
import { parseClimate } from "@/lib/data/climate";
import { STATIC_TABLES } from "@/lib/data/static";
import { checkWeekend, readWeekends, resultsMark, type Weekend } from "@/lib/data/weekends";
import { pointsFor, type ResultEntry, type ResultsBody } from "@/lib/results-core";
import { HIR, SWAPPED } from "./lineup";

// Race weekends on the static site (docs/work/PRA-59-static-race-weekends.md, AC-1 to AC-6).
const BACKUP = path.resolve("data/app-export/2026-12-18");
const REQUESTS = path.resolve("data/model-requests/pre_season");
const read = (dir: string, name: string) => JSON.parse(readFileSync(path.join(dir, name), "utf8"));
const backup = () =>
  Object.fromEntries(STATIC_TABLES.map((t) => [t, read(BACKUP, `${t}.json`)])) as ExportTables;
const preSeason = (): ModelRequest[] =>
  readdirSync(REQUESTS)
    .filter((n) => n.endsWith(".json"))
    .map((n) => read(REQUESTS, n) as ModelRequest);

/** A later stage's request for a round: its pre-season odds under another version and time. */
function request(round: number, stage: "race_week" | "post_quali", patch = {}): ModelRequest {
  const base = preSeason().find((r) => r.round === round);
  if (!base) throw new Error(`no pre-season request for round ${round}`);
  return {
    ...base,
    stage,
    model_version: "pitwall-model/r3@abcdef1",
    generated_at: `2027-03-${String(10 + round)}T09:00:00Z`,
    ...patch,
  };
}

/** Every driver finishes in the order of `codes`, from the grid slot of the same number. */
const finish = (codes: string[], session: "race" | "sprint" = "race"): ResultEntry[] =>
  codes.map((driver_code, i) => ({
    driver_code,
    grid: i + 1,
    finish_position: i + 1,
    status: "finished",
    points: pointsFor(session, i + 1),
  }));
const codesOf = (r: ModelRequest) => r.drivers.map((d) => d.driver_code);
const LINEUP = codesOf(request(1, "race_week"));
const REVERSED = [...LINEUP].reverse();
/** Round 1 is a sprint weekend, round 2 is not. */
const results = (round: number, codes = LINEUP): ResultsBody => ({
  season: 2027,
  round,
  race: finish(codes),
  ...(round === 1 ? { sprint: finish(codes, "sprint") } : {}),
});
const weather = {
  fetched_at: "2027-03-11T06:00:00Z",
  source: "open-meteo.com",
  sessions: ["friday", "saturday", "sunday"].map((session, i) => ({
    session,
    rain_prob: 0.1 * (i + 1),
    air_temp_c: 24,
    track_temp_c: 35,
    wind_kph: 14,
    humidity: 0.4,
  })),
};

const dirName = (round: number) => `2027-${String(round).padStart(2, "0")}`;
const weekend = (round: number, files: Record<string, unknown>): Weekend =>
  checkWeekend(dirName(round), files, backup());
const run = (...weekends: Weekend[]) =>
  applyModelRequests(backup(), read(BACKUP, "odds.json"), preSeason(), weekends);

const raceId = (t: ExportTables, round: number) =>
  t.races.find((r) => r.round === round)?.id ?? "no race";
const driverId = (t: ExportTables, code: string) =>
  t.drivers.find((d) => d.code === code)?.id ?? "no driver";

describe.skipIf(!existsSync(BACKUP) || !existsSync(REQUESTS))("weekend folders", () => {
  it("change nothing when there are none", () => {
    const without = applyModelRequests(backup(), read(BACKUP, "odds.json"), preSeason());
    expect(run()).toEqual(without);
    expect(readWeekends(path.resolve("data/no-such-folder"), backup())).toEqual([]);
  });

  it("add a stage's odds under their own version and leave the other rounds as they were", () => {
    const before = run();
    const after = run(
      weekend(1, {
        race_week: request(1, "race_week"),
        post_quali: request(1, "post_quali", { model_version: "pitwall-model/r4@abcdef2" }),
      }),
    );
    const id = raceId(after, 1);
    const stageRows = (t: ExportTables, stage: string, variant: string) =>
      t.predictions.filter((p) => p.race_id === id && p.stage === stage && p.variant === variant);
    for (const variant of ["base", "news"]) {
      expect(stageRows(after, "pre_season", variant)).toEqual(
        stageRows(before, "pre_season", variant),
      );
      expect(stageRows(after, "race_week", variant)).toHaveLength(22);
      expect(new Set(stageRows(after, "race_week", variant).map((p) => p.model_version))).toEqual(
        new Set(["pitwall-model/r3@abcdef1"]),
      );
      expect(new Set(stageRows(after, "post_quali", variant).map((p) => p.model_version))).toEqual(
        new Set(["pitwall-model/r4@abcdef2"]),
      );
    }
    const others = (t: ExportTables) => t.predictions.filter((p) => p.race_id !== id);
    expect(others(after)).toEqual(others(before));
    expect(after.scores).toEqual([]);
  });

  it("still refuse two versions within the pre-season set", () => {
    const [first, ...rest] = preSeason();
    if (!first) throw new Error("no requests");
    const mixed = [{ ...first, model_version: "pitwall-model/r4@abcdef2" }, ...rest];
    expect(() => applyModelRequests(backup(), [], mixed, [])).toThrow(/mixed model versions/);
  });

  it("put results on the race's page and score every stage with model odds", () => {
    const out = run(
      weekend(1, {
        race_week: request(1, "race_week"),
        post_quali: request(1, "post_quali"),
        results: results(1),
      }),
    );
    const id = raceId(out, 1);
    expect(out.results).toHaveLength(22);
    expect(out.sprint_results).toHaveLength(22);
    const winner = driverId(out, LINEUP[0] ?? "");
    expect(out.results.find((r) => r.driver_id === winner)).toEqual({
      id: stableId(id, "race", winner),
      race_id: id,
      driver_id: winner,
      grid_position: 1,
      finish_position: 1,
      status: "finished",
      points: 25,
      is_sample: false,
    });
    expect(out.sprint_results.find((r) => r.driver_id === winner)?.points).toBe(8);
    expect(out.scores.every((s) => s.race_id === id && s.n_drivers === 22)).toBe(true);
    expect(out.scores.map((s) => `${s.stage} ${s.source}`).sort()).toEqual([
      "post_quali grid",
      "post_quali model",
      "post_quali news",
      "pre_season championship",
      "pre_season model",
      "pre_season news",
      "race_week championship",
      "race_week model",
      "race_week news",
    ]);
  });

  it("re-score a later round when an earlier result is corrected", () => {
    const second = weekend(2, { results: results(2) });
    const championship = (t: ExportTables) =>
      t.scores.find(
        (s) => s.race_id === raceId(t, 2) && s.stage === "race_week" && s.source === "championship",
      )?.brier_win;
    const first = run(weekend(1, { results: results(1) }), second);
    const corrected = run(weekend(1, { results: results(1, REVERSED) }), second);
    expect(championship(first)).toBeTypeOf("number");
    expect(championship(corrected)).toBeTypeOf("number");
    expect(championship(corrected)).not.toBe(championship(first));
    // The order the folders are given in does not matter.
    expect(run(second, weekend(1, { results: results(1) }))).toEqual(first);
  });

  it("give the same bytes whatever the order of the rows in a results file", () => {
    const shuffled = (r: ResultsBody): ResultsBody => ({
      ...r,
      race: [...r.race].reverse(),
      ...(r.sprint ? { sprint: [...r.sprint].reverse() } : {}),
    });
    const files = [1, 2].map((round) => ({
      round,
      odds: request(round, "race_week"),
      results: results(round),
    }));
    const text = (change: (r: ResultsBody) => ResultsBody) =>
      JSON.stringify(
        run(
          ...files.map((f) => weekend(f.round, { race_week: f.odds, results: change(f.results) })),
        ),
      );
    expect(text(shuffled) === text((r) => r)).toBe(true);
  });

  it("leave the scores of an earlier round as they were when a later one gets its files", () => {
    const first = weekend(1, { race_week: request(1, "race_week"), results: results(1) });
    const both = run(
      first,
      weekend(2, { race_week: request(2, "race_week"), results: results(2, REVERSED) }),
    );
    const of1 = (t: ExportTables) => t.scores.filter((s) => s.race_id === raceId(t, 1));
    // Model, news and championship order for two stages, and the grid, which needs no model odds.
    expect(of1(both)).toHaveLength(7);
    expect(of1(both)).toEqual(of1(run(first)));
  });

  it("add a reserve as the database does: once, for the team named, with the default ratings", () => {
    const codes = LINEUP.map((c) => (c === "BEA" ? "HIR" : c));
    const base = request(1, "post_quali");
    const out = run(
      weekend(1, {
        post_quali: {
          ...base,
          drivers: base.drivers.map((d) =>
            d.driver_code === "BEA" ? { ...d, driver_code: "HIR" } : d,
          ),
          reserves: [HIR],
        },
        results: { ...results(1, codes), reserves: [{ ...HIR, driver_number: 51 }] },
      }),
    );
    const haas = out.teams.find((t) => t.name === HIR.team)?.id;
    expect(out.drivers).toHaveLength(23);
    expect(out.drivers.filter((d) => d.code === "HIR")).toEqual([
      {
        id: stableId("driver", "HIR"),
        code: "HIR",
        name: "Ryo Hirakawa",
        number: 51,
        team_id: haas,
        driver_skill: 0.5,
        experience: 0.5,
        wet_skill: 0.5,
        last_season_position: null,
        is_reserve: true,
      },
    ]);
    const hir = stableId("driver", "HIR");
    expect(out.results.some((r) => r.driver_id === hir)).toBe(true);
    expect(
      out.predictions.filter((p) => p.driver_id === hir).map((p) => `${p.stage} ${p.variant}`),
    ).toHaveLength(2);
  });

  it("leave a line-up driver in his season team when a weekend names him for another", () => {
    const files = { post_quali: request(1, "post_quali"), results: results(1) };
    const moved = {
      post_quali: { ...files.post_quali, reserves: SWAPPED },
      results: { ...files.results, reserves: SWAPPED },
    };
    // Same drivers, odds and results as without the names: only the check of the teams differs.
    expect(run(weekend(1, moved))).toEqual(run(weekend(1, files)));
    const own = { ...SWAPPED[0]!, team: "Red Bull Racing" };
    expect(() => run(weekend(1, { results: { ...files.results, reserves: [own] } }))).toThrow(
      "reserve HAD is on the season line-up",
    );
  });

  it("store the forecast in place of the usual weather", () => {
    const climate = parseClimate(read(path.resolve("data/climate"), "2027.json"));
    const ref = withClimate(backup(), climate);
    const out = applyModelRequests(ref, read(BACKUP, "odds.json"), preSeason(), [
      weekend(1, { weather }),
    ]);
    const id = raceId(out, 1);
    const rows = out.weather.filter((w) => w.race_id === id);
    expect(rows).toHaveLength(3);
    expect(out.weather).toHaveLength(72);
    expect(rows.find((w) => w.session === "sunday")).toEqual({
      id: stableId(id, "weather", "sunday"),
      race_id: id,
      session: "sunday",
      rain_prob: 0.1 * 3,
      air_temp_c: 24,
      track_temp_c: 35,
      wind_kph: 14,
      humidity: 0.4,
      is_sample: false,
      updated_at: "2027-03-11T06:00:00+00:00",
    });
  });

  const story = (t: ExportTables, round: number, patch = {}) => ({
    race_id: raceId(t, round),
    team_id: t.drivers.find((d) => d.code === "VER")?.team_id,
    driver_id: null,
    type: "upgrade",
    size: "large",
    direction: "up",
    factor: "team_pace",
    confidence: 0.9,
    headline: "New floor for Red Bull",
    summary: "A new floor.",
    source_name: "Example",
    source_url: "https://example.com/floor",
    published_at: "2027-03-18T08:00:00.000Z",
    stage: "race_week",
    is_sample: false,
    ...patch,
  });

  it("store news, which moves the news odds from race week on and stamps the race", () => {
    const t = backup();
    const files = { race_week: request(2, "race_week") };
    const news = { fetched_at: "2027-03-18T09:00:00Z", rows: [story(t, 2)], left_out: [] };
    const without = run(weekend(2, files));
    const out = run(weekend(2, { ...files, news }));
    const id = raceId(out, 2);
    const ver = driverId(out, "VER");
    const odds = (x: ExportTables, stage: string, variant: string) =>
      x.predictions.find(
        (p) =>
          p.race_id === id && p.driver_id === ver && p.stage === stage && p.variant === variant,
      )?.p_win ?? NaN;
    expect(odds(out, "race_week", "news")).toBeGreaterThan(odds(without, "race_week", "news"));
    expect(odds(out, "race_week", "base")).toBe(odds(without, "race_week", "base"));
    expect(odds(out, "pre_season", "news")).toBe(odds(without, "pre_season", "news"));
    expect(out.races.find((r) => r.id === id)?.news_fetched_at).toBe("2027-03-18T09:00:00+00:00");
    const row = out.news_events.find((n) => n.source_url === "https://example.com/floor");
    expect(row).toMatchObject({ race_id: id, impact: 0, is_sample: false, confidence: 0.9 });
    expect(row?.published_at).toBe("2027-03-18T08:00:00+00:00");
  });

  it("leave the race-week odds alone when the news came after qualifying started", () => {
    const t = backup();
    const files = { race_week: request(2, "race_week"), post_quali: request(2, "post_quali") };
    const late = [story(t, 2, { stage: "post_quali" })];
    const news = { fetched_at: "2027-03-20T18:00:00Z", rows: late, left_out: [] };
    const odds = (x: ExportTables, stage: string) =>
      x.predictions
        .filter((p) => p.race_id === raceId(x, 2) && p.stage === stage && p.variant === "news")
        .map((p) => p.p_win);
    const without = run(weekend(2, files));
    const out = run(weekend(2, { ...files, news }));
    expect(odds(without, "race_week").length).toBeGreaterThan(0);
    expect(odds(out, "race_week")).toEqual(odds(without, "race_week"));
    expect(odds(out, "post_quali")).not.toEqual(odds(without, "post_quali"));
  });

  it("keep the race-week report of a story that is reported again after qualifying", () => {
    const t = backup();
    const files = { race_week: request(2, "race_week"), post_quali: request(2, "post_quali") };
    const headline = "New floor with revised edge wing";
    const early = story(t, 2, { headline, size: "small" });
    const late = story(t, 2, {
      headline,
      stage: "post_quali",
      source_url: "https://example.org/floor-again",
      published_at: "2027-03-20T17:00:00.000Z",
    });
    const odds = (rows: ReturnType<typeof story>[], stage: string) => {
      const news = { fetched_at: "2027-03-20T18:00:00Z", rows, left_out: [] };
      const x = run(weekend(2, { ...files, news }));
      return x.predictions
        .filter((p) => p.race_id === raceId(x, 2) && p.stage === stage && p.variant === "news")
        .map((p) => p.p_win);
    };
    expect(odds([early, late], "race_week")).toEqual(odds([early], "race_week"));
    expect(odds([early], "race_week")).not.toEqual(odds([], "race_week"));
    expect([odds([early], "post_quali"), odds([late], "post_quali")]).toContainEqual(
      odds([early, late], "post_quali"),
    );
  });

  it("let a rival's penalty help those the story names, in the odds with news only", () => {
    const t = backup();
    const files = { race_week: request(2, "race_week") };
    const at = (code: string) => t.drivers.find((d) => d.code === code)!;
    const penalty = story(t, 2, { driver_id: at("VER").id, type: "penalty", direction: "down" });
    const helps = [{ team_id: at("NOR").team_id, driver_id: at("NOR").id, size: "large" }];
    const withNews = (row: object) =>
      run(
        weekend(2, {
          ...files,
          news: { fetched_at: "2027-03-18T09:00:00Z", rows: [row], left_out: [] },
        }),
      );
    const plain = withNews(penalty);
    const out = withNews({ ...penalty, helps });
    const id = raceId(out, 2);
    const odds = (x: ExportTables, code: string, variant: string) =>
      x.predictions.find(
        (p) =>
          p.race_id === id &&
          p.driver_id === at(code).id &&
          p.stage === "race_week" &&
          p.variant === variant,
      )?.p_win ?? NaN;
    expect(odds(plain, "VER", "news")).toBeLessThan(odds(plain, "VER", "base"));
    expect(odds(out, "NOR", "news")).toBeGreaterThan(odds(plain, "NOR", "news"));
    expect(odds(out, "NOR", "base")).toBe(odds(plain, "NOR", "base"));
    const row = out.news_events.find((n) => n.source_url === "https://example.com/floor");
    expect(row?.helps).toEqual(helps);
    expect(plain.news_events.some((n) => "helps" in n)).toBe(false);
  });

  // docs/work/PRA-64-staff-news.md, AC-1 and AC-3.
  it("publish a staff story without moving the odds", () => {
    const t = backup();
    // With a direction, which the news step never stores, so that only the type can keep it out.
    const staff = { type: "staff", direction: "down" };
    const news = {
      fetched_at: "2027-03-11T09:00:00Z",
      rows: [story(t, 1, staff)],
      left_out: [],
    };
    const race_week = request(1, "race_week");
    const out = run(weekend(1, { race_week, news }));
    expect(out.news_events.find((n) => n.source_url === "https://example.com/floor")).toMatchObject(
      staff,
    );
    const without = run(weekend(1, { race_week, news: { ...news, rows: [] } }));
    const odds = (x: ExportTables) =>
      x.predictions
        .filter(
          (p) => p.race_id === raceId(x, 1) && p.stage === "race_week" && p.variant === "news",
        )
        .map((p) => p.p_win);
    expect(odds(out).length).toBeGreaterThan(0);
    expect(odds(out)).toEqual(odds(without));
  });

  it("keep a story once per team, under the first round that found it", () => {
    const t = backup();
    const at = (round: number) =>
      weekend(round, {
        news: { fetched_at: `2027-03-1${round}T09:00:00Z`, rows: [story(t, round)], left_out: [] },
      });
    const rows = run(at(1), at(2)).news_events.filter(
      (n) => n.source_url === "https://example.com/floor",
    );
    expect(rows.map((n) => n.race_id)).toEqual([raceId(t, 1)]);
  });

  describe("are refused, naming the file, when", () => {
    const t = backup();
    const helping = (gain: object) => ({
      fetched_at: "2027-03-11T09:00:00Z",
      rows: [story(t, 1, { direction: "down", helps: [gain] })],
      left_out: [],
    });
    const bad: [string, string, Record<string, unknown>, RegExp][] = [
      ["the folder's name is not a round", "2027-1", {}, /2027-1: not a <season>-<round> folder/],
      ["the round does not exist", "2027-99", {}, /2027-99: no race for season 2027 round 99/],
      ["a file has another name", "2027-01", { raceweek: {} }, /2027-01\/raceweek\.json: not one/],
      [
        "win odds do not sum to 1",
        "2027-01",
        {
          race_week: request(1, "race_week", {
            drivers: request(1, "race_week").drivers.map((d) => ({ ...d, p_win: d.p_win / 2 })),
          }),
        },
        /2027-01\/race_week\.json: Rule 5/,
      ],
      [
        "a request is for another round",
        "2027-01",
        { race_week: request(2, "race_week") },
        /2027-01\/race_week\.json: is for 2027 round 2 race_week/,
      ],
      [
        "a request is for another stage",
        "2027-01",
        { race_week: request(1, "post_quali") },
        /2027-01\/race_week\.json: is for 2027 round 1 post_quali/,
      ],
      [
        "a result is for another round",
        "2027-01",
        { results: results(2) },
        /2027-01\/results\.json: is for 2027 round 2/,
      ],
      [
        "a sprint weekend's sprint result is missing",
        "2027-01",
        { results: { season: 2027, round: 1, race: finish(LINEUP) } },
        /2027-01\/results\.json: Rule 3/,
      ],
      [
        "a forecast lacks a day",
        "2027-01",
        { weather: { ...weather, sessions: weather.sessions.slice(1) } },
        /2027-01\/weather\.json: .*friday/,
      ],
      [
        "a forecast is out of range",
        "2027-01",
        {
          weather: { ...weather, sessions: weather.sessions.map((s) => ({ ...s, rain_prob: 40 })) },
        },
        /2027-01\/weather\.json: .*rain_prob/,
      ],
      [
        "a story belongs to another race",
        "2027-01",
        { news: { fetched_at: "2027-03-11T09:00:00Z", rows: [story(t, 2)], left_out: [] } },
        /2027-01\/news\.json: .*another race/,
      ],
      [
        "a story names a team the app does not know",
        "2027-01",
        {
          news: {
            fetched_at: "2027-03-11T09:00:00Z",
            rows: [story(t, 1, { team_id: "x" })],
            left_out: [],
          },
        },
        /2027-01\/news\.json: .*unknown team/,
      ],
      [
        "a story names a driver who is not on its team",
        "2027-01",
        {
          news: {
            fetched_at: "2027-03-11T09:00:00Z",
            left_out: [],
            rows: [
              story(t, 1, {
                driver_id: t.drivers.find((d) => d.team_id !== story(t, 1).team_id)?.id ?? null,
              }),
            ],
          },
        },
        /2027-01\/news\.json: .*not on that team/,
      ],
      [
        "a story helps a team the app does not know",
        "2027-01",
        { news: helping({ team_id: "x", driver_id: null, size: "small" }) },
        /2027-01\/news\.json: .*helps an unknown team/,
      ],
      [
        "a story helps a driver who is not on the team it names",
        "2027-01",
        {
          news: helping({
            team_id: t.drivers[0]!.team_id,
            driver_id: t.drivers.find((d) => d.team_id !== t.drivers[0]!.team_id)!.id,
            size: "small",
          }),
        },
        /2027-01\/news\.json: .*helps a driver not on that team/,
      ],
      [
        "a story helps by a size there is no number for",
        "2027-01",
        { news: helping({ team_id: t.drivers[0]!.team_id, driver_id: null, size: "huge" }) },
        /2027-01\/news\.json: .*size/,
      ],
    ];
    it.each(bad)("%s", (_, name, files, error) => {
      expect(() => checkWeekend(name, files, backup())).toThrow(error);
    });

    it("a file is not JSON", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "weekends-"));
      mkdirSync(path.join(dir, "2027-01"));
      writeFileSync(path.join(dir, "2027-01", "results.json"), "{");
      expect(() => readWeekends(dir, backup())).toThrow(/2027-01\/results\.json: /);
    });

    it("a file is not where or what the reader expects", () => {
      const dir = mkdtempSync(path.join(tmpdir(), "weekends-"));
      mkdirSync(path.join(dir, "2027-01"));
      writeFileSync(path.join(dir, ".gitkeep"), "");
      expect(readWeekends(dir, backup())).toHaveLength(1);
      writeFileSync(path.join(dir, "2027-01", "results.JSON"), "{}");
      expect(() => readWeekends(dir, backup())).toThrow(/2027-01\/results\.JSON: not a \.json/);
      const flat = mkdtempSync(path.join(tmpdir(), "weekends-"));
      writeFileSync(path.join(flat, "results.json"), "{}");
      expect(() => readWeekends(flat, backup())).toThrow(/results\.json: not a <season>-<round>/);
    });
  });

  it("are read in round order from the folder", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "weekends-"));
    for (const round of [2, 1]) {
      mkdirSync(path.join(dir, dirName(round)));
      writeFileSync(path.join(dir, dirName(round), "results.json"), JSON.stringify(results(round)));
    }
    expect(readWeekends(dir, backup())).toEqual([
      weekend(1, { results: results(1) }),
      weekend(2, { results: results(2) }),
    ]);
  });
});

// The odds a later race gets after another one's result (docs/work/PRA-62-later-races.md, AC-1 to AC-3 and AC-6).
describe("an outlook", () => {
  const outlook = (round: number, patch = {}) => ({
    results: "0123456789abcdef",
    request: request(round, "race_week", patch),
  });
  const check = (files: Record<string, unknown>, dir = "2027-05") =>
    checkWeekend(dir, files, backup());

  it("is the race's race-week odds until those are there", () => {
    const early = outlook(5);
    expect(check({ outlook: early }).requests).toEqual([early.request]);
    const real = request(5, "race_week", { generated_at: "2027-05-03T09:00:00Z" });
    expect(check({ outlook: early, race_week: real }).requests).toEqual([real]);
  });

  it("leaves the season-start odds as they are", () => {
    const build = (weekends: Weekend[]) =>
      applyModelRequests(backup(), read(BACKUP, "odds.json"), preSeason(), weekends);
    const before = build([]);
    const after = build([check({ outlook: outlook(5) })]);
    const of = (t: ExportTables, stage: string) => t.predictions.filter((p) => p.stage === stage);
    expect(of(after, "pre_season")).toEqual(of(before, "pre_season"));
    expect(of(before, "race_week")).toEqual([]);
    expect(of(after, "race_week")).toHaveLength(2 * LINEUP.length); // win and podium
  });

  it("is not scored as race week's odds when the race never got those", () => {
    const stages = (files: Record<string, unknown>) =>
      new Set(
        applyModelRequests(backup(), read(BACKUP, "odds.json"), preSeason(), [
          check({ ...files, results: results(5) }),
        ])
          .scores.filter((s) => s.source === "model")
          .map((s) => s.stage),
      );
    const early = outlook(5);
    expect(stages({ outlook: early })).toEqual(new Set(["pre_season"]));
    const real = request(5, "race_week", { generated_at: "2027-05-03T09:00:00Z" });
    expect(stages({ outlook: early, race_week: real })).toEqual(
      new Set(["pre_season", "race_week"]),
    );
  });

  it("is refused in another race's folder, for another stage, or by the endpoint's rules", () => {
    expect(() => check({ outlook: outlook(6) })).toThrow(/outlook\.json: is for 2027 round 6/);
    expect(() => check({ outlook: outlook(5, { stage: "post_quali" }) })).toThrow(
      /outlook\.json: is for 2027 round 5 post_quali/,
    );
    expect(() => check({ outlook: outlook(5, { drivers: [] }) })).toThrow(/2027-05\/outlook\.json/);
  });

  it("is refused without the results it was made from, or with anything else in it", () => {
    expect(() => check({ outlook: { request: outlook(5).request } })).toThrow(
      /outlook\.json: results/,
    );
    expect(() => check({ outlook: { ...outlook(5), note: "x" } })).toThrow(/outlook\.json/);
  });
});

describe("the mark of the results", () => {
  const folder = (round: number, codes = LINEUP) => ({
    dir: `2027-0${round}`,
    files: { results: results(round, codes) },
  });

  it("changes with a new or a corrected result, and with nothing else", () => {
    const mark = resultsMark([folder(1)]);
    expect(mark).toMatch(/^[0-9a-f]{16}$/);
    expect(resultsMark([folder(1), { dir: "2027-02", files: { race_week: {} } }])).toBe(mark);
    expect(resultsMark([folder(1), folder(2)])).not.toBe(mark);
    expect(resultsMark([folder(1, REVERSED)])).not.toBe(mark);
  });
});
