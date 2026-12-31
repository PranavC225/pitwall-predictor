import { describe, expect, it, vi } from "vitest";
import { classifier, collectNews, newsConfig } from "@/lib/data/weekend-news";
import type { NewsTeam } from "@/lib/news-prompt";

// AC-11 of docs/work/PRA-59-static-race-weekends.md: one round's news from the feeds' stories and a language model.
const now = new Date("2027-03-11T12:00:00.000Z");
const race = {
  id: "race-1",
  name: "Bahrain Grand Prix",
  circuit: "Bahrain",
  race_date: "2027-03-14",
  qualifying: "2027-03-13T16:00:00Z",
};
const teams = [
  {
    id: "team-fer",
    name: "Ferrari",
    drivers: [{ id: "d-lec", code: "LEC", name: "Charles Leclerc" }],
  },
  {
    id: "team-haa",
    name: "Haas F1 Team",
    drivers: [{ id: "d-bea", code: "BEA", name: "Oliver Bearman" }],
  },
];
const story = (title: string) => ({
  title,
  url: `https://a.example/${title.toLowerCase().replaceAll(" ", "-")}`,
  snippet: "",
  date: "2027-03-10T09:00:00.000Z",
});
const item = (url: string, over: Record<string, unknown> = {}) => ({
  source_url: url,
  source_name: "Example",
  driver_code: null,
  type: "upgrade",
  size: "medium",
  direction: "up",
  factor: "team_pace",
  confidence: "reported",
  headline: "New floor",
  summary: "A new floor.",
  ...over,
});
const FLOOR = story("Ferrari brings a floor");
const LECLERC = story("Leclerc gets a penalty");
const HAAS = story("Haas brings a wing");

type Ask = Parameters<typeof collectNews>[0]["ask"];
const all: Ask = (_team, _race, stories) => Promise.resolve(stories.map((s) => item(s.url)));
const collect = (over: Partial<Parameters<typeof collectNews>[0]> = {}) =>
  collectNews({
    race,
    teams,
    stories: [FLOOR, LECLERC, HAAS],
    stored: [],
    now,
    ask: all,
    warn: () => {},
    ...over,
  });

describe("a round's news", () => {
  it("asks about each team's own stories and makes rows of the answers", async () => {
    const ask = vi.fn<Ask>((team, _race, stories) =>
      Promise.resolve(
        stories.map((s) => item(s.url, { driver_code: team.name === "Ferrari" ? "LEC" : null })),
      ),
    );
    const { rows } = await collect({ ask });
    expect(ask.mock.calls.map(([t, r, s]) => [t.name, r.name, s.map((x) => x.title)])).toEqual([
      ["Ferrari", "Bahrain Grand Prix", [FLOOR.title, LECLERC.title]],
      ["Haas F1 Team", "Bahrain Grand Prix", [HAAS.title]],
    ]);
    expect(rows.map((r) => [r.race_id, r.team_id, r.driver_id, r.source_url])).toEqual([
      ["race-1", "team-fer", "d-lec", FLOOR.url],
      ["race-1", "team-fer", "d-lec", LECLERC.url],
      ["race-1", "team-haa", null, HAAS.url],
    ]);
    expect(rows[0]).toMatchObject({
      published_at: FLOOR.date,
      confidence: 0.6,
      stage: "race_week",
    });
  });

  it("keeps news found after qualifying started out of the race-week odds", async () => {
    const stages = async (at: string) => {
      const { rows } = await collect({ now: new Date(at) });
      return [...new Set(rows.map((r) => r.stage))];
    };
    expect(await stages("2027-03-13T15:59:59.000Z")).toEqual(["race_week"]);
    expect(await stages("2027-03-13T16:00:00.000Z")).toEqual(["post_quali"]);
  });

  it("drops a story whose address was not in the feeds", async () => {
    const warn = vi.fn();
    const { rows } = await collect({
      ask: () => Promise.resolve([item("https://made.up/story")]),
      warn,
    });
    expect(rows).toEqual([]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("Ferrari"));
  });

  it("does not ask again about a story it has for that team, whichever round found it", async () => {
    const ask = vi.fn(all);
    const { rows } = await collect({
      ask,
      stored: [
        { team_id: "team-fer", source_url: FLOOR.url },
        { team_id: "team-haa", source_url: HAAS.url },
      ],
    });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(rows.map((r) => r.source_url)).toEqual([LECLERC.url]);
  });

  it("nor when that story is still in the feeds after qualifying, so it keeps its stage", async () => {
    const before = await collect();
    const stored = before.rows.map(({ team_id, source_url }) => ({ team_id, source_url }));
    expect(stored).toHaveLength(3);
    const ask = vi.fn(all);
    const { rows } = await collect({ ask, stored, now: new Date("2027-03-13T18:00:00.000Z") });
    expect(ask).not.toHaveBeenCalled();
    expect(rows).toEqual([]);
  });

  it("tells which stories the model left out, so that they are not asked about again", async () => {
    const { rows, left_out } = await collect({
      ask: (team, r, stories) =>
        team.name === "Ferrari" ? all(team, r, stories.slice(0, 1)) : Promise.resolve([]),
    });
    expect(rows.map((r) => r.source_url)).toEqual([FLOOR.url]);
    expect(left_out).toEqual([
      { team_id: "team-fer", source_url: LECLERC.url },
      { team_id: "team-haa", source_url: HAAS.url },
    ]);
  });

  it("but not those with an answer that could not be used", async () => {
    const { rows, left_out } = await collect({
      ask: (team, _race, stories) =>
        Promise.resolve(
          team.name === "Ferrari" ? stories.map((s) => item(` ${s.url} `, { size: "huge" })) : [],
        ),
    });
    expect(rows).toEqual([]);
    expect(left_out).toEqual([{ team_id: "team-haa", source_url: HAAS.url }]);
  });

  it("but not those of a question that failed", async () => {
    const { left_out } = await collect({
      ask: (team) =>
        team.name === "Ferrari" ? Promise.reject(new Error("HTTP 500")) : Promise.resolve([]),
    });
    expect(left_out).toEqual([{ team_id: "team-haa", source_url: HAAS.url }]);
  });

  it("drops a label for a driver the team does not have, which would count for the whole team", async () => {
    const warn = vi.fn();
    const { rows, left_out } = await collect({
      warn,
      ask: (team, _race, stories) =>
        Promise.resolve(
          stories.map((s) =>
            item(s.url, {
              driver_code: team.name === "Ferrari" && s === stories[0] ? "BEA" : null,
            }),
          ),
        ),
    });
    expect(rows.map((r) => r.source_url)).toEqual([LECLERC.url, HAAS.url]);
    expect(warn.mock.calls).toEqual([["Ferrari: 1 unusable answers dropped"]]);
    // The model did not leave that story out, so it is asked about again.
    expect(left_out).toEqual([]);
  });

  it("goes on when one team fails, and says so", async () => {
    const warn = vi.fn();
    const { rows } = await collect({
      warn,
      ask: (team, r, stories) =>
        team.name === "Ferrari" ? Promise.reject(new Error("HTTP 500")) : all(team, r, stories),
    });
    expect(rows.map((r) => r.team_id)).toEqual(["team-haa"]);
    expect(warn).toHaveBeenCalledWith("Ferrari: HTTP 500");
  });

  it("asks about many stories in parts a free plan takes, and keeps the parts that were answered", async () => {
    const long = (n: number) => ({ ...story(`Ferrari story ${n}`), snippet: "x".repeat(1500) });
    const stories = Array.from({ length: 20 }, (_, n) => long(n));
    const parts: string[][] = [];
    const warn = vi.fn();
    const { rows } = await collect({
      stories,
      warn,
      ask: (team, r, part) => {
        parts.push(part.map((s) => s.url));
        if (parts.length === 2) return Promise.reject(new Error("HTTP 500"));
        expect(JSON.stringify(part).length).toBeLessThanOrEqual(12_000);
        return all(team, r, part);
      },
    });
    expect(parts.flat()).toEqual(stories.map((s) => s.url));
    expect(parts).toHaveLength(3);
    expect(rows).toHaveLength(20 - (parts[1]?.length ?? 0));
    expect(warn.mock.calls).toEqual([["Ferrari: HTTP 500"]]);
  });

  it("fails when every team asked about fails", async () => {
    await expect(collect({ ask: () => Promise.reject(new Error("HTTP 401")) })).rejects.toThrow(
      /HTTP 401/,
    );
  });

  it("asks nothing when no story names a team", async () => {
    const ask = vi.fn(all);
    expect(await collect({ ask, stories: [story("Calendar news")] })).toEqual({
      rows: [],
      left_out: [],
    });
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("the language model", () => {
  const team: NewsTeam = { name: "Ferrari", drivers: [{ code: "LEC", name: "Charles Leclerc" }] };
  const config = { url: "https://llm.example/v1", model: "some-model", key: "secret-key" };
  const answer = (content: string) =>
    new Response(JSON.stringify({ choices: [{ message: { content } }] }));
  const about = { name: "Bahrain Grand Prix", circuit: "Bahrain", race_date: "2027-03-14" };

  it("is asked for labels only, in a strict shape with this team's drivers", async () => {
    const http = vi.fn((_url: string, _init: RequestInit) =>
      Promise.resolve(answer(JSON.stringify({ items: [item(FLOOR.url)] }))),
    );
    const items = await classifier(config, http)(team, about, [FLOOR]);
    expect(items).toEqual([item(FLOOR.url)]);
    const [url, init] = http.mock.calls[0]!;
    expect(url).toBe("https://llm.example/v1/chat/completions");
    expect(new Headers(init.headers).get("authorization")).toBe("Bearer secret-key");
    const body = JSON.parse(String(init.body)) as {
      model: string;
      messages: { role: string; content: string }[];
      response_format: {
        type: string;
        json_schema: {
          name: string;
          strict: boolean;
          schema: { properties: { items: { items: { properties: Record<string, unknown> } } } };
        };
      };
    };
    expect(body.model).toBe("some-model");
    expect(body.messages.map((m) => m.role)).toEqual(["system", "user"]);
    expect(JSON.parse(body.messages[1]!.content)).toEqual({
      team: "Ferrari",
      drivers: team.drivers,
      upcoming_race: about,
      search_results: [FLOOR],
    });
    const { type, json_schema: format } = body.response_format;
    expect([type, format.name, format.strict]).toEqual(["json_schema", "team_news", true]);
    expect(format.schema.properties.items.items.properties["driver_code"]).toEqual({
      type: ["string", "null"],
      enum: ["LEC", null],
    });
  });

  it("is asked again after the wait it asks for when there were too many questions", async () => {
    const waits: number[] = [];
    const replies = [
      new Response("slow down", { status: 429, headers: { "retry-after": "12" } }),
      new Response("busy", { status: 503 }),
      answer('{"items":[]}'),
    ];
    const ask = classifier(
      config,
      () => Promise.resolve(replies.shift()!),
      (s) => Promise.resolve(void waits.push(s)),
    );
    expect(await ask(team, about, [FLOOR])).toEqual([]);
    expect(waits[0]).toBe(12);
    expect(waits).toHaveLength(2);
  });

  it("gives up after a few times", async () => {
    let asked = 0;
    const ask = classifier(
      config,
      () => {
        asked += 1;
        return Promise.resolve(new Response("slow down", { status: 429 }));
      },
      () => Promise.resolve(),
    );
    await expect(ask(team, about, [FLOOR])).rejects.toThrow(/HTTP 429/);
    expect(asked).toBe(5);
  });

  it("fails on a refusal and on an answer that is no list, and never shows the key", async () => {
    const say = (reply: Response) =>
      classifier(config, () => Promise.resolve(reply))(team, about, [FLOOR]).then(
        () => "answered",
        (e: unknown) => String(e),
      );
    const refused = await say(new Response("bad key secret-key for some-model", { status: 401 }));
    expect(refused).toMatch(/HTTP 401.*some-model/);
    expect(refused).not.toContain("secret-key");
    expect(await say(answer("not json"))).toMatch(/could not be read/);
    expect(await say(answer('{"items":3}'))).toMatch(/could not be read/);
    expect(await say(new Response("{}"))).toMatch(/could not be read/);
  });

  it("never shows the key when the request itself fails", async () => {
    const failed = await classifier(config, () =>
      Promise.reject(
        new TypeError("Header 'Authorization' has invalid value: 'Bearer secret-key'"),
      ),
    )(team, about, [FLOOR]).catch((e: unknown) => String(e));
    expect(failed).toMatch(/invalid value: 'Bearer \*\*\*'/);
  });

  it("refuses a key with a character no key has, without showing it", () => {
    for (const key of ["secret\u200bkey", "“secret-key”", "secret\nkey", "secret key"]) {
      const config = newsConfig({
        NEWS_LLM_BASE_URL: "https://llm.example/v1",
        NEWS_LLM_MODEL: "some-model",
        NEWS_LLM_API_KEY: key,
      });
      expect(config).toEqual({ problem: expect.stringMatching(/^NEWS_LLM_API_KEY /) as string });
      expect(JSON.stringify(config)).not.toContain("secret");
    }
  });

  it("needs its three settings, and says which are missing", () => {
    const env = {
      NEWS_LLM_BASE_URL: "https://llm.example/v1/",
      NEWS_LLM_MODEL: "some-model",
      NEWS_LLM_API_KEY: "secret-key",
    };
    expect(newsConfig(env)).toEqual(config);
    expect(newsConfig({ ...env, NEWS_LLM_API_KEY: " " })).toEqual({
      problem: "NEWS_LLM_API_KEY not set",
    });
    expect(newsConfig({})).toEqual({
      problem: "NEWS_LLM_BASE_URL, NEWS_LLM_MODEL, NEWS_LLM_API_KEY not set",
    });
  });
});
