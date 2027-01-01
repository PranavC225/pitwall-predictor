import { describe, expect, it, vi } from "vitest";
import { classifier, collectNews } from "@/lib/data/weekend-news";
import { aiNewsItem, buildNewsRows } from "@/lib/news-core";
import { certaintyOf, staffStories } from "@/lib/news-filter";
import { NEWS_INSTRUCTIONS, newsSchema } from "@/lib/news-prompt";
import { newsForRace, newsStories, newsStoriesForRace } from "@/lib/news-stories";
import type { NewsFeedRow } from "@/lib/queries";

// docs/work/PRA-64-staff-news.md: staff changes and rumours are stored and shown, and never counted.
const now = "2027-01-02T06:00:00.000Z";
const found = {
  title: "Ferrari hold talks with Horner and other candidates",
  url: "https://a.example/horner",
  snippet: "Ferrari have spoken to Christian Horner about the vacant job.",
  date: "2026-12-29T09:00:00.000Z",
};
const answer = (over: Record<string, unknown> = {}) => ({
  source_url: found.url,
  source_name: "Example",
  driver_code: null,
  type: "staff",
  size: "large",
  direction: "down",
  factor: "experience",
  confidence: "rumour",
  headline: "Horner linked with the Ferrari job",
  summary: "Ferrari are said to have spoken to Christian Horner.",
  ...over,
});
const build = (items: unknown[], staff?: boolean) =>
  buildNewsRows({
    raceId: "race-1",
    teamId: "team-fer",
    drivers: [],
    results: [found],
    items,
    now,
    ...(staff === undefined ? {} : { staff }),
  });

describe("storing staff news", () => {
  it("is refused for the app's own database, which does not know the type", () => {
    expect(aiNewsItem.safeParse(answer()).success).toBe(false);
    expect(build([answer()])).toMatchObject({ rows: [], dropped: 1 });
  });

  it("is kept where it is asked for, with no effect whatever the model answers", () => {
    const { rows, dropped } = build([answer()], true);
    expect(dropped).toBe(0);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: "staff",
      direction: "none",
      factor: "team_pace",
      size: "small",
      confidence: 0.3,
      headline: "Horner linked with the Ferrari job",
    });
  });

  it.each([
    ["first", ["staff", "upgrade"]],
    ["last", ["upgrade", "staff"]],
  ])("never costs the car news of the same article (staff %s)", (_, types) => {
    const { rows, dropped } = build(
      types.map((type) => answer({ type, headline: `The ${type} item` })),
      true,
    );
    expect(rows.map((r) => [r.type, r.headline])).toEqual([["upgrade", "The upgrade item"]]);
    expect(dropped).toBe(1);
  });

  it("is kept when the other item of its article cannot be used", () => {
    const { rows } = build([answer(), answer({ type: "upgrade", headline: " " })], true);
    expect(rows.map((r) => r.type)).toEqual(["staff"]);
  });

  it("leaves the other types as the model labels them", () => {
    const { rows } = build([answer({ type: "driver_change" })], true);
    expect(rows[0]).toMatchObject({
      type: "driver_change",
      direction: "down",
      factor: "experience",
      size: "large",
    });
  });
});

const team = { name: "Ferrari", drivers: [{ code: "LEC", name: "Charles Leclerc" }] };
const race = { name: "Bahrain Grand Prix", circuit: "Bahrain", race_date: "2027-03-14" };
const field = [{ code: "LEC", name: "Charles Leclerc", team: "Ferrari" }] as never;

describe("the question to the model", () => {
  const sent = async (withField: boolean) => {
    const http = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ choices: [{ message: { content: '{"items":[]}' } }] })),
    );
    const ask = classifier({ url: "https://llm.example/v1", model: "m", key: "k" }, http);
    await ask(team, race, [found], withField ? field : undefined);
    const body = JSON.parse(String(http.mock.calls[0]?.[1]?.body));
    return {
      prompt: String(body.messages[0].content),
      types: body.response_format.json_schema.schema.properties.items.items.properties.type.enum,
    };
  };

  it("asks for staff news and rumours, and says that they have no direction", async () => {
    const { prompt, types } = await sent(true);
    expect(types).toContain("staff");
    expect(prompt).toContain(
      "- type: upgrade, penalty, reliability, driver_change, staff or other.",
    );
    expect(prompt).toContain("Always none for staff.");
    expect(prompt).toMatch(/only a rumour/);
    expect(prompt).not.toContain("staff or business news");
    // The sentence that ends the rules is still there, once.
    expect(prompt.split("If nothing qualifies, return an empty list.")).toHaveLength(2);
    // Reports of one story are told by the name in their headlines.
    expect(prompt).toContain("name the person in full");
    expect(prompt).toContain("- helps:");
    // One article gives one item, and the race comes first.
    expect(prompt).toMatch(/When a result reports both, label the news that affects the race/);
    // Else a story about a driver's engineer is joined with one about the driver's contract.
    expect(prompt).toMatch(/For staff, the driver only when the story is about their own contract/);
  });

  it("is unchanged for the app's own job", async () => {
    const { prompt, types } = await sent(false);
    expect(prompt).toBe(NEWS_INSTRUCTIONS);
    expect(prompt).toContain("staff or business news with no clear effect");
    expect(types).not.toContain("staff");
    expect(JSON.stringify(newsSchema(team))).not.toContain('"staff"');
  });
});

describe("collecting a round's news", () => {
  const collect = (withField: boolean) => {
    const warn = vi.fn();
    return collectNews({
      race: { id: "race-1", ...race, qualifying: "2027-03-13T16:00:00Z" },
      teams: [
        {
          id: "team-fer",
          name: "Ferrari",
          drivers: [{ id: "d-lec", code: "LEC", name: "Charles Leclerc" }],
        },
      ],
      stories: [found],
      stored: [],
      now: new Date(now),
      ask: () => Promise.resolve([answer({ helps: [{ who: "LEC", size: "small" }] })] as never),
      warn,
      ...(withField ? { field } : {}),
    }).then((made) => ({ ...made, warn }));
  };

  it("keeps a staff story, and nobody gains from it", async () => {
    const { rows, warn } = await collect(true);
    expect(rows.map((r) => [r.type, r.direction, r.source_url])).toEqual([
      ["staff", "none", found.url],
    ]);
    expect(rows[0]).not.toHaveProperty("helps");
    expect(warn).not.toHaveBeenCalled();
  });

  it("drops it when it was not asked for", async () => {
    const { rows, warn } = await collect(false);
    expect(rows).toEqual([]);
    expect(warn).toHaveBeenCalledOnce();
  });
});

let made = 0;
const stored = (headline: string, over: Record<string, unknown> = {}) => ({
  id: `s${made++}`,
  race_id: "r1" as string | null,
  team_id: "t1",
  driver_id: null,
  headline,
  summary: "" as string | null,
  factor: "team_pace",
  type: "staff",
  direction: "none",
  size: "small",
  confidence: 0.6,
  stage: "race_week",
  is_sample: false,
  published_at: "2026-12-29T09:00:00Z",
  ...over,
});

describe("the odds", () => {
  it.each(["race_week", "post_quali"] as const)("never count a staff story (%s)", (stage) => {
    // Even one that says it hurts, as an older file could.
    const rows = [
      stored("Team boss leaves", { direction: "down", size: "large", confidence: 0.9 }),
      stored("New floor", { type: "upgrade", direction: "up" }),
    ];
    expect(newsStoriesForRace(rows, "r1", stage).map((s) => s.lead.headline)).toEqual([
      "New floor",
    ]);
    expect(newsForRace(rows, "r1", stage).map((n) => n.headline)).toEqual(["New floor"]);
  });
});

const grouped = (rows: ReturnType<typeof stored>[]) =>
  newsStories(rows).map((s) => [s.lead, ...s.repeats].map((n) => n.headline).sort());

describe("reports of one staff story", () => {
  it("are folded together", () => {
    const rows = [
      stored("Ferrari approached Christian Horner over the team principal role"),
      stored("Ferrari consider Christian Horner for team boss despite opposition"),
    ];
    expect(grouped(rows)).toHaveLength(1);
  });

  it("are kept apart when they are about different people at one team", () => {
    const rows = [
      stored("Fred Vasseur resigns as Ferrari team principal", {
        summary: "The team principal leaves his position after two years in the role.",
      }),
      stored("Head of track engineering Matteo Togninalli leaves Ferrari", {
        summary: "The head engineer leaves his position after many years in the role.",
      }),
      stored("Adam Hynes leaves his technical director role", {
        summary: "The director departs and a replacement will be appointed.",
      }),
    ];
    expect(grouped(rows)).toHaveLength(3);
  });

  it("are not joined by what their summaries have in common", () => {
    const summary =
      "Hamilton and Leclerc were told at Maranello before the winter break, and Horner is a candidate.";
    const rows = [
      stored("Fred Vasseur resigns as Ferrari team principal", { summary }),
      stored("Ferrari part ways with track engineering head Matteo Togninalli", { summary }),
    ];
    expect(grouped(rows)).toHaveLength(2);
  });

  it("are not joined by the name of a driver whom only one of them is about", () => {
    const engineer = stored("Lewis Hamilton race engineer Riccardo Adami moves");
    const contract = (headline: string) => stored(headline, { driver_id: "ham" });
    const rows = [
      engineer,
      contract("Lewis Hamilton contract for 2028 discussed"),
      contract("Ferrari and Lewis Hamilton talk about 2028"),
    ];
    expect(grouped(rows).map((g) => g.length)).toEqual([1, 2]);
    expect(grouped([...rows].reverse()).map((g) => g.length)).toEqual([2, 1]);
  });

  it.each([
    "Christian Horner will not join Ferrari",
    "Christian Horner won't join Ferrari",
    "Christian Horner won’t join Ferrari",
    "Christian Horner denies Ferrari talks",
    "Christian Horner rules out Ferrari",
    "Christian Horner rejects Ferrari offer",
    "No Ferrari talks with Christian Horner, says Elkann",
  ])("are not joined when one denies it: %s", (denial) => {
    const claim = stored("Christian Horner to join Ferrari");
    const other = stored("Ferrari in talks with Christian Horner");
    expect(grouped([claim, stored(denial), other])).toEqual([
      [claim.headline, other.headline].sort(),
      [denial],
    ]);
  });

  it("are joined when both deny it, and someone no longer in a job is not a denial", () => {
    expect(
      grouped([
        stored("Christian Horner will not join Ferrari"),
        stored("Christian Horner denies Ferrari talks"),
      ]),
    ).toHaveLength(1);
    expect(
      grouped([
        stored("Fred Vasseur leaves Ferrari"),
        stored("Fred Vasseur no longer Ferrari team principal"),
      ]),
    ).toHaveLength(1);
  });

  it("are not joined by a report that names both people", () => {
    const vasseur = "Fred Vasseur resigns as Ferrari team principal";
    const both = "Ferrari want Christian Horner to replace Fred Vasseur";
    const horner = "Christian Horner in talks with Ferrari";
    for (const order of [
      [vasseur, both, horner],
      [both, horner, vasseur],
      [horner, vasseur, both],
    ]) {
      const groups = grouped(order.map((h) => stored(h)));
      expect(groups).toHaveLength(2);
      expect(groups.some((g) => g.includes(vasseur) && g.includes(horner))).toBe(false);
    }
  });
});

describe("how sure a story is", () => {
  it.each([
    [0.9, "confirmed"],
    [0.6, "reported"],
    [0.3, "rumour"],
  ])("%s is %s", (confidence, word) => expect(certaintyOf(confidence)).toBe(word));
});

describe("the staff section's list", () => {
  const list = (rows: ReturnType<typeof stored>[]) =>
    staffStories(rows as unknown as NewsFeedRow[]).map((s) => [
      s.lead.headline,
      ...s.repeats.map((n) => n.headline),
    ]);

  it("never hides a rumour under a confirmed report of the same story", () => {
    const rumour = stored("Christian Horner joins Ferrari, says an Italian paper", {
      confidence: 0.3,
    });
    const confirmed = stored("Christian Horner joins Ferrari", {
      confidence: 0.9,
      published_at: "2027-01-05T09:00:00Z",
    });
    expect(grouped([rumour, confirmed])).toHaveLength(1);
    expect(list([rumour, confirmed])).toEqual([[confirmed.headline], [rumour.headline]]);
  });

  it("is newest first, whatever the certainty", () => {
    const rows = [
      stored("Cowell exits", { confidence: 0.9, published_at: "2026-12-21T09:00:00Z" }),
      stored("Horner linked", { confidence: 0.3, published_at: "2026-12-29T09:00:00Z" }),
      stored("Wache stays", { confidence: 0.6, published_at: "2026-12-28T09:00:00Z" }),
    ];
    expect(list(rows)).toEqual([["Horner linked"], ["Wache stays"], ["Cowell exits"]]);
  });
});
