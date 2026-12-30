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

// AC-11 of docs/work/PRA-59-static-race-weekends.md: news.ts as it is run, with its own copy of what it can write and
// with the internet replaced: every feed has the same stories, and the model keeps every story it is asked about.
const STUB = `
import { appendFileSync } from "node:fs";
const item = (n, title) => "<item><title>" + title + "</title><link>https://a.example/" + n + "</link></item>";
globalThis.fetch = async (url, init) => {
  appendFileSync("asked", url + "\\n");
  if (!url.startsWith("https://llm.example/"))
    return new Response(item(1, "Ferrari brings a new floor") + item(2, "Antonelli gets a penalty"));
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
  const cwd = mkdtempSync(path.join(tmpdir(), "news-"));
  mkdirSync(path.join(cwd, "data"));
  for (const dir of ["data/app-export", "data/model-requests", "data/tracks"])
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
  const news = (args: string[], env: Record<string, string> = SETTINGS) =>
    spawnSync(
      "bun",
      ["--preload", "./stub.ts", path.resolve("scripts/weekend/news.ts"), "--round", "2", ...args],
      { cwd, encoding: "utf8", env: { PATH: process.env["PATH"], ...env } },
    );
  const read = (file: string) => JSON.parse(readFileSync(path.join(cwd, file), "utf8"));
  const asked = () =>
    existsSync(path.join(cwd, "asked")) ? readFileSync(path.join(cwd, "asked"), "utf8") : "";
  return { cwd, news, read, asked };
}
const RACE = "2099-03-21T17:00:00Z";
const FILE = "data/weekends/2027-02/news.json";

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
    writeFileSync(file, JSON.stringify({ ...stored, rows: stored.rows.slice(0, 1) }));
    // As before that story was found: the tables are a function of the files.
    cpSync("public/data", path.join(cwd, "public/data"), { recursive: true });
    expect(news([]).status).toBe(0);
    expect(read(FILE).rows).toHaveLength(2);
  });

  it("stores no story the feeds do not have", () => {
    const { news, read } = folder();
    const { stderr } = news([], { ...SETTINGS, INVENT: "1" });
    expect(stderr).toMatch(/1 unusable/);
    expect(JSON.stringify(read(FILE))).not.toContain("made.up");
  });

  it("without its settings asks nothing, stores nothing, says so and has its own exit code", () => {
    const { cwd, news, asked } = folder();
    const { status, stderr } = news([], {});
    expect(status).toBe(78);
    expect(stderr).toMatch(/NEWS_LLM_BASE_URL, NEWS_LLM_MODEL, NEWS_LLM_API_KEY.*\.env\.local/);
    expect(asked()).toBe("");
    expect(existsSync(path.join(cwd, "data/weekends"))).toBe(false);
  });

  it("asks nothing about a race that has started", () => {
    const { news, asked } = folder();
    const { status, stderr } = news(["--dry-run", "--now", RACE]);
    expect(status).toBe(1);
    expect(stderr).toMatch(/has started/);
    expect(asked()).toBe("");
  });

  it("--dry-run asks, and writes nothing", () => {
    const { cwd, news } = folder();
    const { status, stdout } = news(["--dry-run"]);
    expect(status).toBe(0);
    expect(stdout).toContain(`would write ${FILE}\n`);
    expect(existsSync(path.join(cwd, "data/weekends"))).toBe(false);
  });

  it("takes no files", () => {
    expect(folder().news(["news=x.json"]).status).toBe(2);
  });
});
