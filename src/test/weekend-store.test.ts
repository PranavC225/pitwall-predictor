import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { ModelRequest } from "@/lib/data/export";
import { EXPORT_PATHS, exportFiles } from "@/lib/data/export-files";
import { storeOutlooks, storeWeekend, type StorePaths } from "@/lib/data/weekend-store";
import { readWeekendFolders, resultsMark } from "@/lib/data/weekends";
import { pointsFor } from "@/lib/results-core";

// One command stores a session's files and rebuilds the site's tables (docs/work/PRA-59-static-race-weekends.md,
// AC-3 and AC-7 to AC-9). Round 2 is used: not a sprint. It starts on 2027-03-21 at 17:00 UTC in SCHEDULE.
const PRE_RACE = new Date("2027-03-20T19:00:00Z");
const STARTED = new Date("2027-03-21T17:00:00Z");
const ROUND = { season: 2027, round: 2 };
const SCHEDULE = {
  season: 2027,
  rounds: [
    {
      round: 2,
      slug: "jeddah",
      lat: 21.6,
      lon: 39.1,
      timezone: "Asia/Riyadh",
      practice: "2027-03-19T13:30:00Z",
      qualifying: "2027-03-20T17:00:00Z",
      race: "2027-03-21T17:00:00Z",
      source: "estimate 2025",
    },
  ],
};

const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const preSeason = json(path.join(EXPORT_PATHS.requests, "2027-2-pre_season.json")) as ModelRequest;
const request = (stage: string, patch = {}) => ({
  ...preSeason,
  stage,
  generated_at: "2027-03-20T18:30:00Z",
  ...patch,
});
const results = {
  ...ROUND,
  race: preSeason.drivers.map((d, i) => ({
    driver_code: d.driver_code,
    grid: i + 1,
    finish_position: i + 1,
    status: "finished",
    points: pointsFor("race", i + 1),
  })),
};
const weather = (rain: number, fetched_at = "2027-03-20T18:00:00Z") => ({
  fetched_at,
  source: "open-meteo.com",
  sessions: ["friday", "saturday", "sunday"].map((session) => ({
    session,
    rain_prob: rain,
    air_temp_c: 24,
    track_temp_c: 35,
    wind_kph: 14,
    humidity: 0.4,
  })),
});
/** As the model writes it: 0.0 stays 0.0, which JSON.stringify would not keep. */
const sim = (stage: string, generated_at = "2027-03-20T18:31:00Z", loss = "0.0") =>
  `{"season":2027,"round":2,"stage":"${stage}","generated_at":"${generated_at}","laps":50,` +
  `"params":{"loss":${loss}},"drivers":[],"plans":[]}\n`;

let tmp: string;
let paths: StorePaths;
const input = (name: string, body: unknown) => {
  const file = path.join(tmp, "in", name);
  writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body));
  return file;
};
const store = (
  files: Record<string, unknown>,
  opts: { now?: Date; dryRun?: boolean; sim?: string; round?: number } = {},
) =>
  storeWeekend({
    ...ROUND,
    ...(opts.round ? { round: opts.round } : {}),
    files: Object.fromEntries(
      Object.entries(files).map(([name, body]) => [name, input(`${name}.json`, body)]),
    ),
    ...(opts.sim ? { sim: input("sim.json", opts.sim) } : {}),
    now: opts.now ?? PRE_RACE,
    dryRun: opts.dryRun ?? false,
    paths,
  });
/** Every file under the output folders with its text. */
const snapshot = () =>
  Object.fromEntries(
    ["weekends", "sim", "out"].flatMap((d) =>
      existsSync(path.join(tmp, d))
        ? readdirSync(path.join(tmp, d), { recursive: true, withFileTypes: true })
            .filter((e) => e.isFile())
            .map((e) => path.join(e.parentPath, e.name))
            .sort()
            .map((f) => [path.relative(tmp, f), readFileSync(f, "utf8")])
        : [],
    ),
  );
const table = (name: string) => json(path.join(tmp, "out", `${name}.json`));

/** The site's tables as they are before the first weekend: public/data/ has the stored weekends in it. */
const preSeasonTables = exportFiles({
  ...EXPORT_PATHS,
  weekends: path.join(tmpdir(), "no-weekends"),
}).files;

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "weekend-store-"));
  for (const d of ["in", "sim"]) mkdirSync(path.join(tmp, d));
  mkdirSync(path.join(tmp, "out"));
  for (const [name, text] of preSeasonTables) writeFileSync(path.join(tmp, "out", name), text);
  writeFileSync(path.join(tmp, "schedule.json"), JSON.stringify(SCHEDULE));
  paths = {
    ...EXPORT_PATHS,
    weekends: path.join(tmp, "weekends"),
    sim: path.join(tmp, "sim"),
    out: path.join(tmp, "out"),
    schedule: path.join(tmp, "schedule.json"),
  };
});

describe("storing a weekend's files", () => {
  it("writes the odds, the simulator settings and the tables they change", () => {
    const { changed } = store({ post_quali: request("post_quali") }, { sim: sim("post_quali") });
    expect(changed.map((f) => path.relative(tmp, f)).sort()).toEqual([
      "out/prediction_factors.json",
      "out/predictions.json",
      "sim/2027-2-post_quali.json",
      "weekends/2027-02/post_quali.json",
    ]);
    expect(readFileSync(path.join(tmp, "sim/2027-2-post_quali.json"), "utf8")).toBe(
      sim("post_quali"),
    );
    const race = table("races").find((r: { round: number }) => r.round === 2);
    expect(
      table("predictions").filter(
        (p: { race_id: string; stage: string }) =>
          p.race_id === race.id && p.stage === "post_quali",
      ).length,
    ).toBeGreaterThan(0);
  });

  it("leaves the tables as the export command would write them", () => {
    store({ race_week: request("race_week"), weather: weather(0.2) });
    store({ results }, { now: STARTED });
    const built = exportFiles(paths);
    for (const [name, text] of built.files)
      expect(readFileSync(path.join(tmp, "out", name), "utf8"), name).toBe(text);
    expect(built.weekends).toHaveLength(1);
  });

  it("keeps every file when a new run gives the same odds, settings, forecast and results", () => {
    store({ post_quali: request("post_quali"), weather: weather(0.2) }, { sim: sim("post_quali") });
    store({ results }, { now: STARTED });
    const before = snapshot();
    const later = "2027-03-20T21:00:00Z";
    // The race is over by now, but the same content is not a change to refuse.
    const { changed } = store(
      {
        post_quali: request("post_quali", { generated_at: later }),
        weather: weather(0.2, later),
        results,
      },
      { sim: sim("post_quali", later), now: STARTED },
    );
    expect(changed).toEqual([]);
    expect(snapshot()).toEqual(before);
  });

  it("writes only the settings when only they changed", () => {
    store({ post_quali: request("post_quali") }, { sim: sim("post_quali") });
    const { changed } = store(
      { post_quali: request("post_quali") },
      { sim: sim("post_quali", undefined, "1.5") },
    );
    expect(changed.map((f) => path.relative(tmp, f))).toEqual(["sim/2027-2-post_quali.json"]);
  });

  it("repairs the tables after a run that stopped half way", () => {
    store({ race_week: request("race_week") });
    const good = snapshot();
    writeFileSync(path.join(tmp, "out", "predictions.json"), "[]\n");
    const { changed } = store({ race_week: request("race_week") });
    expect(changed.map((f) => path.relative(tmp, f))).toEqual(["out/predictions.json"]);
    expect(snapshot()).toEqual(good);
  });

  it("replaces a file whole, so a run killed while writing leaves the old one", () => {
    const races = path.join(tmp, "out", "races.json");
    const before = readFileSync(races, "utf8");
    // A second name for the same file: it would show a write into the file itself.
    linkSync(races, path.join(tmp, "old-races.json"));
    writeFileSync(races, "[]");
    store({ post_quali: request("post_quali") }, { sim: sim("post_quali") });
    expect(readFileSync(races, "utf8")).toBe(before);
    expect(readFileSync(path.join(tmp, "old-races.json"), "utf8")).toBe("[]");
    expect(Object.keys(snapshot()).filter((f) => path.basename(f).startsWith("."))).toEqual([]);
  });

  it("takes the model's -0.0 for the 0 it is stored as", () => {
    const [first, ...others] = preSeason.drivers;
    const factors = first?.factors.map((f, i, all) =>
      i === all.length - 1 ? { ...f, value: 0, contribution: 0 } : f,
    );
    const odds = request("post_quali", { drivers: [{ ...first, factors }, ...others] });
    const text = JSON.stringify(odds).replace('"contribution":0,', '"contribution":-0.0,');
    expect(text).toContain("-0.0");
    expect(store({ post_quali: text }).changed).not.toEqual([]);
    expect(store({ post_quali: text }).changed).toEqual([]);
  });

  it("writes nothing on a dry run and says what it would change", () => {
    const before = snapshot();
    const { changed } = store(
      { race_week: request("race_week") },
      { sim: sim("race_week"), dryRun: true },
    );
    expect(changed).toHaveLength(4);
    expect(snapshot()).toEqual(before);
  });
});

describe("once the race has started", () => {
  it.each([
    ["post_quali", request("post_quali")],
    ["race_week", request("race_week")],
    ["weather", weather(0.9)],
    ["news", { fetched_at: "2027-03-21T18:00:00Z", rows: [], left_out: [] }],
  ])("%s is refused and nothing is written", (name, body) => {
    const before = snapshot();
    expect(() => store({ [name]: body }, { now: STARTED })).toThrow(/round 2 .*started/);
    expect(snapshot()).toEqual(before);
  });

  it("new simulator settings are refused too", () => {
    store({ post_quali: request("post_quali") }, { sim: sim("post_quali") });
    expect(() =>
      store(
        { post_quali: request("post_quali") },
        { sim: sim("post_quali", undefined, "1.5"), now: STARTED },
      ),
    ).toThrow(/started/);
  });

  it("results are stored, and corrected results after them", () => {
    expect(store({ results }, { now: STARTED }).changed.length).toBeGreaterThan(0);
    const swapped = structuredClone(results);
    const [first, second] = swapped.race;
    if (!first || !second) throw new Error("no drivers");
    [first.driver_code, second.driver_code] = [second.driver_code, first.driver_code];
    expect(store({ results: swapped }, { now: STARTED }).changed).toContain(
      path.join(tmp, "weekends/2027-02/results.json"),
    );
  });

  it("the results count as the start, whatever the estimated time says", () => {
    store({ results });
    expect(() => store({ race_week: request("race_week") })).toThrow(/started/);
  });
});

describe("a file that is not right leaves everything as it was", () => {
  const wrongRound = request("race_week", { round: 3 });
  const oneDriverShort = request("race_week", { drivers: preSeason.drivers.slice(1) });
  it.each([
    ["another round's odds", { race_week: wrongRound }, undefined, /round 3/],
    ["odds without a driver", { race_week: oneDriverShort }, undefined, /race_week\.json/],
    [
      "a good file next to a bad one",
      { weather: weather(0.1), race_week: wrongRound },
      undefined,
      /round 3/,
    ],
    [
      "settings of another stage",
      { race_week: request("race_week") },
      sim("post_quali"),
      /settings/,
    ],
    ["settings without their odds", { weather: weather(0.1) }, sim("race_week"), /settings/],
  ])("%s", (_what, files, simText, message) => {
    const before = snapshot();
    expect(() => store(files, simText ? { sim: simText } : {})).toThrow(message);
    expect(snapshot()).toEqual(before);
  });

  it("tells which start time it went by, so that an estimate can be pointed out", () => {
    const { times } = store({ weather: weather(0.1) });
    expect(times).toMatchObject({ race: "2027-03-21T17:00:00Z", source: "estimate 2025" });
  });

  it("a round without session times is an error, not a race that never starts", () => {
    writeFileSync(paths.schedule, JSON.stringify({ season: 2027, rounds: [] }));
    expect(() => store({ race_week: request("race_week") })).toThrow("no session times");
  });
});

// All later races at once, after a race's result (docs/work/PRA-62-later-races.md, AC-1 to AC-3).
describe("storeOutlooks", () => {
  const ROUNDS = [3, 4];
  const AFTER = new Date("2027-03-22T06:00:00Z");
  const times = (round: number, race: string) => ({
    ...SCHEDULE.rounds[0],
    round,
    slug: `round-${round}`,
    race,
  });
  beforeEach(() => {
    const rounds = [
      ...SCHEDULE.rounds,
      times(3, "2027-04-04T14:00:00Z"),
      times(4, "2027-04-11T14:00:00Z"),
    ];
    writeFileSync(paths.schedule, JSON.stringify({ ...SCHEDULE, rounds }));
    store({ results }, { now: AFTER });
  });

  const odds = (round: number, generated_at = "2027-03-22T05:50:00Z", patch = {}) => ({
    ...(json(path.join(EXPORT_PATHS.requests, `2027-${round}-pre_season.json`)) as ModelRequest),
    stage: "race_week",
    generated_at,
    ...patch,
  });
  const settings = (round: number, generated_at?: string) =>
    sim("race_week", generated_at).replace('"round":2', `"round":${round}`);
  const outlooks = (
    opts: { made?: string; now?: Date; dryRun?: boolean; rounds?: number[]; sim?: string } = {},
  ) =>
    storeOutlooks({
      season: 2027,
      outlooks: (opts.rounds ?? ROUNDS).map((round) => ({
        round,
        request: input(`odds-${round}.json`, odds(round, opts.made)),
        sim: input(`sim-${round}.json`, opts.sim ?? settings(round, opts.made)),
      })),
      now: opts.now ?? AFTER,
      dryRun: opts.dryRun ?? false,
      paths,
    });
  const mark = () => resultsMark(readWeekendFolders(paths.weekends));
  const outlook = (round: number) =>
    json(path.join(paths.weekends, `2027-0${round}`, "outlook.json"));
  const shown = (round: number) =>
    (table("predictions") as { race_id: string; stage: string; generated_at: string }[]).filter(
      (p) =>
        p.stage === "race_week" &&
        (table("races") as { id: string; round: number }[]).find((r) => r.id === p.race_id)
          ?.round === round,
    );

  it("stores every race's odds with the mark of the results, its settings and the site's tables", () => {
    outlooks();
    for (const round of ROUNDS) {
      expect(outlook(round)).toEqual({ results: mark(), request: odds(round) });
      expect(readFileSync(path.join(paths.sim, `2027-${round}-race_week.json`), "utf8")).toBe(
        settings(round),
      );
      expect(shown(round)).toHaveLength(2 * preSeason.drivers.length);
    }
    expect(shown(2)).toEqual([]);
  });

  it("writes the files that say it is done last, so that a run that broke off is done again", () => {
    const { changed } = outlooks();
    const last = ROUNDS.map((round) => path.join(paths.weekends, `2027-0${round}`, "outlook.json"));
    expect(changed.slice(-2)).toEqual(last);
    expect(changed.length).toBeGreaterThan(4);
  });

  it("leaves out a race whose race week began before its odds were made", () => {
    // Round 3's Monday is 29 March: from then on the site would call them race week's own.
    const { changed, tooLate } = outlooks({ made: "2027-03-29T00:00:00Z" });
    expect(tooLate).toEqual([3]);
    expect(changed.filter((file) => /2027-0?3\b/.test(file))).toEqual([]);
    expect(shown(3)).toEqual([]);
    expect(shown(4)).not.toEqual([]);
    expect(outlooks({ made: "2027-03-28T23:59:59Z" }).tooLate).toEqual([]);
    expect(shown(3)).not.toEqual([]);
  });

  it("changes nothing for the same odds from the same results", () => {
    outlooks();
    const before = snapshot();
    expect(outlooks({ made: "2027-03-22T09:00:00Z" }).changed).toEqual([]);
    expect(snapshot()).toEqual(before);
  });

  it("takes on a corrected result's mark also when the odds stay the same", () => {
    outlooks();
    const old = mark();
    const race = results.race.map((r, i) =>
      i === results.race.length - 1 ? { ...r, status: "dnf", finish_position: null } : r,
    );
    store({ results: { ...results, race } }, { now: AFTER });
    expect(mark()).not.toBe(old);
    outlooks({ made: "2027-03-22T09:00:00Z" });
    expect(ROUNDS.map((round) => outlook(round).results)).toEqual([mark(), mark()]);
  });

  it("gives way to the race-week odds, also when those are the same", () => {
    outlooks();
    const made = "2027-03-29T09:00:00Z";
    storeWeekend({
      season: 2027,
      round: 3,
      files: { race_week: input("race_week.json", odds(3, made)) },
      now: new Date("2027-03-29T09:05:00Z"),
      dryRun: false,
      paths,
    });
    expect(new Set(shown(3).map((p) => Date.parse(p.generated_at)))).toEqual(
      new Set([Date.parse(made)]),
    );
  });

  it("is refused, all of it, for a race with race-week odds or one that has started", () => {
    store({ race_week: odds(3) }, { now: AFTER, round: 3 });
    const before = snapshot();
    expect(() => outlooks()).toThrow(/round 3 has its race-week odds/);
    expect(() => outlooks({ rounds: [4], now: new Date("2027-04-11T14:00:00Z") })).toThrow(
      /round 4 has started/,
    );
    expect(snapshot()).toEqual(before);
  });

  it("is refused with another race's settings, and writes nothing in a dry run", () => {
    const before = snapshot();
    expect(() => outlooks({ sim: settings(5) })).toThrow(/settings for 2027 round 5 race_week/);
    expect(outlooks({ dryRun: true }).changed.length).toBeGreaterThan(4);
    expect(snapshot()).toEqual(before);
  });

  it("is refused before the season's first result", () => {
    unlinkSync(path.join(paths.weekends, "2027-02", "results.json"));
    expect(() => outlooks()).toThrow(/no results/);
  });
});
