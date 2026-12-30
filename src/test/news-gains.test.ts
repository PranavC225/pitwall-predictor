import { describe, expect, it, vi } from "vitest";
import { classifier, collectNews, fieldInOrder } from "@/lib/data/weekend-news";
import { NEWS_GAIN_SHARE, newsAdjustment, newsApplies, type Stage } from "@/lib/model";
import { newsHelps, type NewsCar } from "@/lib/news-gains";
import { NEWS_INSTRUCTIONS, newsInput, newsSchema } from "@/lib/news-prompt";
import { newsForRace } from "@/lib/news-stories";

// docs/work/PRA-60-news-who-gains.md: who gains when a rival is in trouble.
const car = (code: string, team: string): NewsCar => ({
  id: `d-${code}`,
  code,
  name: `Driver ${code}`,
  team_id: `t-${team}`,
  team,
});
const field = [
  car("NOR", "McLaren"),
  car("LEC", "Ferrari"),
  car("PIA", "McLaren"),
  car("HAM", "Ferrari"),
  car("RUS", "Mercedes"),
  car("ANT", "Mercedes"),
];
const leclerc = { team_id: "t-Ferrari", driver_id: "d-LEC", direction: "down", size: "medium" };
const ferrari = { ...leclerc, driver_id: null };
const helps = (list: unknown, row: typeof leclerc | typeof ferrari = leclerc) =>
  newsHelps({ helps: list }, row, field);

describe("who the model may name (AC-2)", () => {
  it("keeps drivers and teams of the field", () => {
    expect(
      helps([
        { who: "NOR", size: "medium" },
        { who: "Mercedes", size: "small" },
      ]),
    ).toEqual([
      { team_id: "t-McLaren", driver_id: "d-NOR", size: "medium" },
      { team_id: "t-Mercedes", driver_id: null, size: "small" },
    ]);
  });

  it("keeps nobody for good news", () => {
    expect(helps([{ who: "NOR", size: "small" }], { ...leclerc, direction: "up" })).toEqual([]);
  });

  it("never the driver in trouble, nor that driver's team, but the teammate may gain", () => {
    expect(
      helps([
        { who: "LEC", size: "small" },
        { who: "Ferrari", size: "small" },
        { who: "HAM", size: "small" },
      ]),
    ).toEqual([{ team_id: "t-Ferrari", driver_id: "d-HAM", size: "small" }]);
  });

  it("nobody of a team in trouble", () => {
    expect(
      helps(
        [
          { who: "Ferrari", size: "small" },
          { who: "HAM", size: "small" },
        ],
        ferrari,
      ),
    ).toEqual([]);
  });

  it("nobody twice, a driver and the driver's team included", () => {
    const names = (list: { who: string; size: string }[]) =>
      helps(list).map((h) => h.driver_id ?? h.team_id);
    const one = (who: string) => ({ who, size: "small" });
    expect(names([one("NOR"), one("NOR"), one("McLaren")])).toEqual(["d-NOR"]);
    expect(names([one("McLaren"), one("NOR")])).toEqual(["t-McLaren"]);
    expect(names([one("NOR"), one("PIA")])).toEqual(["d-NOR", "d-PIA"]);
  });

  it("at most three, and never more than the story itself", () => {
    const all = ["NOR", "PIA", "RUS", "ANT"].map((who) => ({ who, size: "large" }));
    expect(helps(all)).toEqual([
      { team_id: "t-McLaren", driver_id: "d-NOR", size: "medium" },
      { team_id: "t-McLaren", driver_id: "d-PIA", size: "medium" },
      { team_id: "t-Mercedes", driver_id: "d-RUS", size: "medium" },
    ]);
  });

  it("leaves out what cannot be used and keeps the rest", () => {
    expect(
      helps([
        null,
        "NOR",
        { who: "ZZZ", size: "small" },
        { who: "PIA", size: "huge" },
        { who: "RUS", size: "small" },
      ]),
    ).toEqual([{ team_id: "t-Mercedes", driver_id: "d-RUS", size: "small" }]);
    for (const list of [undefined, null, "NOR", {}]) expect(helps(list)).toEqual([]);
    expect(newsHelps(null, leclerc, field)).toEqual([]);
  });
});

const story = {
  id: "s1",
  race_id: "race-1",
  team_id: "t-Ferrari",
  driver_id: "d-LEC" as string | null,
  type: "reliability",
  size: "large",
  direction: "down",
  factor: "team_pace",
  confidence: 0.9,
  headline: "Leclerc engine trouble",
  summary: "Leclerc has engine trouble.",
  published_at: "2027-03-10T09:00:00.000Z",
  stage: "race_week",
  is_sample: false,
  helps: [
    { team_id: "t-McLaren", driver_id: "d-NOR", size: "large" },
    { team_id: "t-Mercedes", driver_id: null, size: "small" },
  ],
};
type Story = typeof story;
const effects = (items: Story[], stage: Stage = "race_week") => {
  const counted = newsForRace(items, "race-1", stage);
  return Object.fromEntries(
    field.map((d) => [
      d.code,
      counted
        .filter((n) => newsApplies(n, d.id, d.team_id))
        .reduce((sum, n) => sum + newsAdjustment(n), 0),
    ]),
  );
};

describe("the odds (AC-4, AC-5)", () => {
  it("gives those who gain half of what their size is worth", () => {
    const got = effects([story]);
    expect(NEWS_GAIN_SHARE).toBe(0.5);
    expect(got["LEC"]).toBeCloseTo(-0.08 * 0.9);
    expect(got["NOR"]).toBeCloseTo(0.08 * 0.9 * 0.5);
    expect(got["RUS"]).toBeCloseTo(0.02 * 0.9 * 0.5);
    expect(got["ANT"]).toBeCloseTo(0.02 * 0.9 * 0.5);
    expect(got["PIA"]).toBe(0);
    expect(got["HAM"]).toBe(0);
  });

  it("counts them once however many outlets tell the story", () => {
    const again = { ...story, id: "s2", confidence: 0.6 };
    expect(effects([story, again])).toEqual(effects([story]));
  });

  it("gives every effect its own id", () => {
    const ids = newsForRace([story], "race-1", "race_week").map((n) => n.id);
    expect(new Set(ids).size).toBe(3);
  });

  it("changes nothing for a story without the list", () => {
    const { helps: _, ...bare } = story;
    expect(newsForRace([bare], "race-1", "race_week")).toEqual([bare]);
  });

  it("no longer counts a penalty after qualifying: the grid brings it in", () => {
    const penalty = { ...story, type: "penalty" };
    expect(effects([penalty])).toEqual(effects([story]));
    expect(newsForRace([penalty], "race-1", "post_quali")).toEqual([]);
    expect(effects([story], "post_quali")).toEqual(effects([story]));
  });
});

const team = { name: "Ferrari", drivers: [{ code: "LEC", name: "Driver LEC" }] };
const race = { name: "Bahrain Grand Prix", circuit: "Bahrain", race_date: "2027-03-14" };
const found = {
  title: "Leclerc engine trouble",
  url: "https://a.example/leclerc",
  snippet: "",
  date: "2027-03-10T09:00:00.000Z",
};

describe("the question (AC-1, AC-7)", () => {
  it("is the same as before without the field", () => {
    expect(NEWS_INSTRUCTIONS).not.toContain("- helps:");
    expect(JSON.stringify(newsSchema(team))).not.toContain("helps");
    expect(Object.keys(JSON.parse(newsInput(team, race, [found])))).toEqual([
      "team",
      "drivers",
      "upcoming_race",
      "search_results",
    ]);
  });

  it("gives the model the field in its order and lets it name only drivers and teams of it", async () => {
    const http = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ choices: [{ message: { content: '{"items":[]}' } }] })),
    );
    const ask = classifier({ url: "https://llm.example/v1", model: "m", key: "k" }, http);
    await ask(team, race, [found], field);
    const body = JSON.parse(String(http.mock.calls[0]?.[1]?.body));
    expect(body.messages[0].content).toContain("helps");
    expect(JSON.parse(body.messages[1].content).field).toEqual(
      field.map((d) => ({ code: d.code, name: d.name, team: d.team })),
    );
    const item = body.response_format.json_schema.schema.properties.items.items;
    expect(item.required).toContain("helps");
    expect(item.properties.helps.items.properties.who.enum).toEqual([
      ...["NOR", "LEC", "PIA", "HAM", "RUS", "ANT"],
      ...["McLaren", "Ferrari", "Mercedes"],
    ]);
  });

  it("puts the likeliest winner of the race first, by its latest odds", () => {
    const row = (driver: string, stage: string, p_win: number, over = {}) => ({
      race_id: "race-1",
      driver_id: `d-${driver}`,
      variant: "base",
      stage,
      p_win,
      p_podium: p_win,
      ...over,
    });
    const tables = {
      teams: [
        { id: "t-Ferrari", name: "Ferrari" },
        { id: "t-McLaren", name: "McLaren" },
      ],
      drivers: field
        .slice(0, 4)
        .map(({ id, code, name, team_id }) => ({ id, code, name, team_id, is_reserve: false }))
        .concat({ id: "d-RES", code: "RES", name: "R", team_id: "t-Ferrari", is_reserve: true }),
      predictions: [
        row("NOR", "pre_season", 0.9),
        row("NOR", "race_week", 0.1),
        row("PIA", "race_week", 0.2),
        row("HAM", "race_week", 0.4),
        row("PIA", "race_week", 0.9, { variant: "news" }),
        row("PIA", "race_week", 0.9, { race_id: "race-2" }),
      ],
    };
    const got = fieldInOrder(tables, "race-1");
    // Leclerc has no odds here, and the reserve does not race.
    expect(got.map((d) => d.code)).toEqual(["HAM", "PIA", "NOR", "LEC"]);
    expect(got[0]).toEqual(car("HAM", "Ferrari"));
  });
});

describe("a round's news (AC-3)", () => {
  const answer = (over: object = {}) => ({
    source_url: found.url,
    source_name: "Example",
    driver_code: "LEC",
    type: "reliability",
    size: "medium",
    direction: "down",
    factor: "team_pace",
    confidence: "reported",
    headline: "Leclerc engine trouble",
    summary: "Leclerc has engine trouble.",
    helps: [{ who: "NOR", size: "small" }],
    ...over,
  });
  const collect = (item: object, cars?: NewsCar[]) =>
    collectNews({
      race: { id: "race-1", qualifying: "2027-03-13T16:00:00Z", ...race },
      teams: [
        {
          id: "t-Ferrari",
          name: "Ferrari",
          drivers: [{ id: "d-LEC", code: "LEC", name: "Charles Leclerc" }],
        },
      ],
      stories: [found],
      stored: [],
      now: new Date("2027-03-11T12:00:00.000Z"),
      ask: () => Promise.resolve([item]),
      warn: () => {},
      ...(cars && { field: cars }),
    });

  it("stores who gains on the story itself, and makes no row for them", async () => {
    const { rows } = await collect(answer(), field);
    expect(rows.map((r) => [r.team_id, r.driver_id, r.helps])).toEqual([
      ["t-Ferrari", "d-LEC", [{ team_id: "t-McLaren", driver_id: "d-NOR", size: "small" }]],
    ]);
  });

  it("keeps the story when the list cannot be used, and stores no empty list", async () => {
    for (const list of ["nobody", [], [{ who: "ZZZ", size: "small" }]]) {
      const { rows } = await collect(answer({ helps: list }), field);
      expect(rows).toHaveLength(1);
      expect(rows[0]).not.toHaveProperty("helps");
    }
  });

  describe("an article that is good news for the rival itself", () => {
    const both = { ...found, title: "Ferrari engine trouble helps McLaren" };
    const rows = async (own: object, helps: object[]) => {
      const { rows } = await collectNews({
        race: { id: "race-1", qualifying: "2027-03-13T16:00:00Z", ...race },
        teams: ["Ferrari", "McLaren"].map((name) => ({
          id: `t-${name}`,
          name,
          drivers: field.filter((d) => d.team === name),
        })),
        stories: [both],
        stored: [],
        now: new Date("2027-03-11T12:00:00.000Z"),
        ask: (team) =>
          Promise.resolve([answer(team.name === "Ferrari" ? { helps } : { helps: [], ...own })]),
        warn: () => {},
        field,
      });
      return rows.map((r) => [r.driver_id ?? r.team_id, r.direction, r.helps]);
    };
    const NOR = { who: "NOR", size: "small" };
    const RUS = { who: "RUS", size: "small" };
    const russell = { team_id: "t-Mercedes", driver_id: "d-RUS", size: "small" };

    it("does not count for that rival a second time as a gain", async () => {
      expect(await rows({ driver_code: "NOR", direction: "up" }, [NOR, RUS])).toEqual([
        ["d-LEC", "down", [russell]],
        ["d-NOR", "up", undefined],
      ]);
      expect(await rows({ driver_code: null, direction: "up" }, [NOR])).toEqual([
        ["d-LEC", "down", undefined],
        ["t-McLaren", "up", undefined],
      ]);
    });

    it("still counts as a gain for the teammate, and when the rival's own row is no good news", async () => {
      const norris = [{ team_id: "t-McLaren", driver_id: "d-NOR", size: "small" }];
      expect((await rows({ driver_code: "PIA", direction: "up" }, [NOR]))[0]?.[2]).toEqual(norris);
      expect((await rows({ driver_code: "NOR", direction: "none" }, [NOR]))[0]?.[2]).toEqual(
        norris,
      );
    });
  });

  it("stores no list when the field was not given", async () => {
    const { rows } = await collect(answer());
    expect(rows[0]).not.toHaveProperty("helps");
  });
});
