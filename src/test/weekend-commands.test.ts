import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// AC-10 and AC-11 of docs/work/PRA-59-static-race-weekends.md: weather.ts and news.ts as they are run, with their own
// copy of what they can write and with the internet replaced: the weather is the same all weekend, every feed has the
// same stories, and the model keeps every story it is asked about. $AT_THE_MODEL is run when it is asked.
const STUB = `
import { appendFileSync, cpSync } from "node:fs";
const item = (n, title) => "<item><title>" + title + "</title><link>https://a.example/" + n + "</link></item>";
const HOURS = Array.from({ length: 19 * 24 }, (_, i) => Date.parse("2099-03-10T00:00:00Z") / 1000 + i * 3600);
const same = (v) => HOURS.map(() => v);
globalThis.fetch = async (url, init) => {
  appendFileSync("asked", url + "\\n");
  if (url.startsWith("https://api.open-meteo.com/"))
    return Response.json({
      hourly_units: {
        time: "unixtime", precipitation_probability: "%", temperature_2m: "°C",
        relative_humidity_2m: "%", wind_speed_10m: "km/h", soil_temperature_0cm: "°C",
      },
      hourly: {
        time: HOURS, precipitation_probability: same(process.env.NOT_YET ? null : 20), temperature_2m: same(25),
        relative_humidity_2m: same(50), wind_speed_10m: same(10),
        soil_temperature_0cm: same(process.env.NO_GROUND ? null : 35),
      },
    });
  if (!url.startsWith("https://llm.example/"))
    return new Response(item(1, "Ferrari brings a new floor") + item(2, "Antonelli gets a penalty"));
  if (process.env.AT_THE_MODEL) (0, eval)("(cpSync) => {" + process.env.AT_THE_MODEL + "}")(cpSync);
  const { search_results: found, drivers } = JSON.parse(JSON.parse(init.body).messages[1].content);
  const items = found.map((s) => ({
    source_url: s.url, source_name: "Example", type: "upgrade", size: "small", direction: "up",
    factor: "team_pace", confidence: "reported", headline: s.title, summary: s.title,
    driver_code: drivers.find((d) => s.title.includes(d.name.split(" ").at(-1)))?.code ?? null,
  }));
  if (process.env.INVENT) items[0].source_url = "https://made.up/story";
  return Response.json({ choices: [{ message: { content: JSON.stringify({ items }) } }] });
};`;
const SETTINGS = {
  NEWS_LLM_BASE_URL: "https://llm.example/v1",
  NEWS_LLM_MODEL: "some-model",
  NEWS_LLM_API_KEY: "secret-key",
};

function folder() {
  const cwd = mkdtempSync(path.join(tmpdir(), "weekend-"));
  for (const dir of ["data", "actors/f1-model"])
    mkdirSync(path.join(cwd, dir), { recursive: true });
  for (const dir of [
    "data/app-export",
    "data/climate",
    "data/model-requests",
    "data/tracks",
    "actors/f1-model/calendar_2027.csv",
  ])
    symlinkSync(path.resolve(dir), path.join(cwd, dir));
  for (const dir of ["public/data", "data/schedule"])
    cpSync(dir, path.join(cwd, dir), { recursive: true });
  // A race this test will not see start.
  const file = path.join(cwd, "data/schedule/2027.json");
  const { season, rounds } = JSON.parse(readFileSync(file, "utf8"));
  Object.assign(rounds[1], {
    practice: "2099-03-19T13:30:00Z",
    qualifying: "2099-03-20T17:00:00Z",
    race: RACE,
  });
  writeFileSync(file, JSON.stringify({ season, rounds }));
  writeFileSync(path.join(cwd, "stub.ts"), STUB);
  const run = (script: string, args: string[], env: Record<string, string>) =>
    spawnSync(
      "bun",
      ["--preload", "./stub.ts", path.resolve("scripts/weekend", script), "--round", "2", ...args],
      { cwd, encoding: "utf8", env: { PATH: process.env["PATH"], ...env } },
    );
  const news = (args: string[], env: Record<string, string> = SETTINGS) =>
    run("news.ts", args, env);
  const weather = (args: string[], env: Record<string, string> = {}) =>
    run("weather.ts", args, env);
  const read = (file: string) => JSON.parse(readFileSync(path.join(cwd, file), "utf8"));
  const asked = () =>
    existsSync(path.join(cwd, "asked")) ? readFileSync(path.join(cwd, "asked"), "utf8") : "";
  const stored = () => existsSync(path.join(cwd, "data/weekends"));
  return { cwd, news, weather, read, asked, stored };
}
const RACE = "2099-03-21T17:00:00Z";
const FILE = "data/weekends/2027-02/news.json";
const WEATHER = "data/weekends/2027-02/weather.json";

describe("news.ts", () => {
  it("stores the round's news and rebuilds the site's tables; a second run finds nothing new", () => {
    const { news, read, asked } = folder();
    const first = news([]);
    expect(first.stderr).not.toMatch(/secret-key/);
    expect(first.status).toBe(0);
    expect(first.stdout).toContain("Ferrari: upgrade, small, up: Ferrari brings a new floor");
    expect(first.stdout).toContain(`wrote ${FILE}\n`);
    const { rows } = read(FILE) as { rows: { source_url: string; driver_id: string | null }[] };
    const drivers = read("public/data/drivers.json") as { id: string; code: string }[];
    const about = Object.fromEntries(
      rows.map((r) => [r.source_url, drivers.find((d) => d.id === r.driver_id)?.code]),
    );
    expect(about).toEqual({ "https://a.example/1": undefined, "https://a.example/2": "ANT" });
    const site = read("public/data/news_events.json") as { source_url: string | null }[];
    expect(site.filter((n) => n.source_url?.startsWith("https://a.example/"))).toHaveLength(2);

    const questions = asked().split("https://llm.example/").length;
    const second = news([]);
    expect(second.stdout).toBe("no new stories\nno change\n");
    expect(asked().split("https://llm.example/")).toHaveLength(questions);
  });

  it("adds to the stories the round already has", () => {
    const { cwd, news, read } = folder();
    news([]);
    const file = path.join(cwd, FILE);
    const stored = read(FILE);
    writeFileSync(file, JSON.stringify({ ...stored, rows: stored.rows.slice(0, 1), left_out: [] }));
    // As before that story was found: the tables are a function of the files.
    cpSync("public/data", path.join(cwd, "public/data"), { recursive: true });
    expect(news([]).status).toBe(0);
    expect(read(FILE).rows).toHaveLength(2);
  });

  it("stores no story the feeds do not have, and does not ask again about what the model left out", () => {
    const { news, read, asked } = folder();
    const { stderr } = news([], { ...SETTINGS, INVENT: "1" });
    expect(stderr).toMatch(/1 unusable/);
    expect(JSON.stringify(read(FILE))).not.toContain("made.up");

    const questions = asked().split("https://llm.example/").length;
    const kept = read(FILE).rows as unknown[];
    const again = news([]);
    expect(again.stdout).toBe("no new stories\nno change\n");
    expect(asked().split("https://llm.example/")).toHaveLength(questions);
    expect(read(FILE).rows).toEqual(kept);
  });

  it("stores nothing when the race starts while the model is answering", () => {
    const { news, stored } = folder();
    const { status, stderr } = news([], {
      ...SETTINGS,
      AT_THE_MODEL: `
        const Real = globalThis.Date;
        const at = Real.parse("${RACE}");
        globalThis.Date = class extends Real {
          constructor(...args) { super(...(args.length > 0 ? args : [at])); }
          static now() { return at; }
        };`,
    });
    expect(stderr).toMatch(/has started/);
    expect(status).toBe(1);
    expect(stored()).toBe(false);
  });

  it("keeps what another run stored while the model was answering, and no story twice", () => {
    const { cwd, news, read } = folder();
    news([]);
    const { rows, ...rest } = read(FILE) as { rows: { source_url: string }[] };
    const other = { ...rows[0], source_url: "https://a.example/other" };
    writeFileSync(
      path.join(cwd, "other.json"),
      JSON.stringify({ ...rest, rows: [rows[0], other] }),
    );
    writeFileSync(path.join(cwd, FILE), JSON.stringify({ ...rest, rows: [] }));
    const { status } = news([], {
      ...SETTINGS,
      AT_THE_MODEL: `cpSync("other.json", "${FILE}");`,
    });
    expect(status).toBe(0);
    const urls = (read(FILE).rows as { source_url: string }[]).map((r) => r.source_url).sort();
    expect(urls).toEqual([...rows.map((r) => r.source_url), other.source_url].sort());
  });

  it("without its settings asks nothing, stores nothing, says so and has its own exit code", () => {
    const { news, asked, stored } = folder();
    const { status, stderr } = news([], {});
    expect(status).toBe(78);
    expect(stderr).toMatch(/NEWS_LLM_BASE_URL, NEWS_LLM_MODEL, NEWS_LLM_API_KEY.*\.env\.local/);
    expect(asked()).toBe("");
    expect(stored()).toBe(false);
  });

  it("asks nothing about a race that has started", () => {
    const { news, asked } = folder();
    const { status, stderr } = news(["--dry-run", "--now", RACE]);
    expect(status).toBe(1);
    expect(stderr).toMatch(/has started/);
    expect(asked()).toBe("");
  });

  it("--dry-run asks, and writes nothing", () => {
    const { news, stored } = folder();
    const { status, stdout } = news(["--dry-run"]);
    expect(status).toBe(0);
    expect(stdout).toContain(`would write ${FILE}\n`);
    expect(stored()).toBe(false);
  });

  it("takes no files, and no option it does not know", () => {
    const { news } = folder();
    expect(news(["news=x.json"]).status).toBe(2);
    const { status, stderr } = news(["--dryrun"]);
    expect(status).toBe(2);
    expect(stderr).toMatch(/--dryrun.*\nusage: /);
  });
});

describe("weather.ts", () => {
  it("stores the round's forecast and rebuilds the site's tables", () => {
    const { weather, read } = folder();
    const { status, stdout } = weather([]);
    expect(status).toBe(0);
    expect(stdout).toContain("sunday: rain 20%, air 25, ground 35\n");
    expect(stdout).toContain(`wrote ${WEATHER}\n`);
    expect(read(WEATHER).sessions).toHaveLength(3);
    const race = (read("public/data/races.json") as { id: string; round: number }[]).find(
      (r) => r.round === 2,
    );
    const site = read("public/data/weather.json") as {
      race_id: string;
      rain_prob: number;
    }[];
    expect(site.filter((w) => w.race_id === race?.id).map((w) => w.rain_prob)).toEqual([
      0.2, 0.2, 0.2,
    ]);
  });

  it("stores a forecast without the ground's temperature, and a later one with it", () => {
    const { weather, read } = folder();
    const ground = () => {
      const id = (read("public/data/races.json") as { id: string; round: number }[]).find(
        (r) => r.round === 2,
      )?.id;
      return (read("public/data/weather.json") as { race_id: string; track_temp_c: unknown }[])
        .filter((w) => w.race_id === id)
        .map((w) => w.track_temp_c);
    };
    const { status, stdout } = weather([], { NO_GROUND: "1" });
    expect(status).toBe(0);
    expect(stdout).toContain("sunday: rain 20%, air 25, ground not known yet\n");
    expect(ground()).toEqual([null, null, null]);

    expect(weather([]).status).toBe(0);
    expect(ground()).toEqual([35, 35, 35]);
  });

  it("has its own exit code when the forecast does not reach the weekend yet", () => {
    const { weather, stored } = folder();
    const { status, stderr } = weather([], { NOT_YET: "1" });
    expect(status).toBe(75);
    expect(stderr).toMatch(/no forecast yet for friday/);
    expect(stored()).toBe(false);
  });

  it("--dry-run asks, and writes nothing", () => {
    const { weather, stored } = folder();
    const { status, stdout } = weather(["--dry-run"]);
    expect(status).toBe(0);
    expect(stdout).toContain(`would write ${WEATHER}\n`);
    expect(stored()).toBe(false);
  });

  it("asks nothing about a race that has started", () => {
    const { weather, asked } = folder();
    const { status, stderr } = weather(["--dry-run", "--now", RACE]);
    expect(status).toBe(1);
    expect(stderr).toMatch(/has started/);
    expect(asked()).toBe("");
  });
});
