import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sumNewsAdjustments } from "@/lib/model";
import { newsForRace, newsStories, newsStoriesForRace } from "@/lib/news-stories";

type Row = {
  id: string;
  race_id: string | null;
  team_id: string | null;
  driver_id: string | null;
  headline: string;
  summary: string | null;
  factor: string;
  type: string;
  direction: string;
  size: string;
  confidence: number;
  stage: string;
  is_sample: boolean;
  published_at: string;
};

const row = (id: string, over: Partial<Row> = {}): Row => ({
  id,
  race_id: "r1",
  team_id: "t1",
  driver_id: null,
  headline: "New front wing brings more load in slow corners",
  summary: "The revised wing passed its tunnel programme.",
  factor: "team_pace",
  type: "upgrade",
  direction: "up",
  size: "small",
  confidence: 0.5,
  stage: "race_week",
  is_sample: false,
  published_at: "2026-12-12T00:00:00Z",
  ...over,
});
const gearbox = {
  headline: "Gearbox casing gets lighter",
  summary: "Engineers saved two kilograms in the transmission.",
};
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

describe("sample news never counts", () => {
  it("drops samples at every stage, with or without real news", () => {
    const rows = [
      row("s-pre", { race_id: null, is_sample: true, stage: "pre_season" }),
      row("s1", { is_sample: true }),
      row("real", gearbox),
    ];
    expect(ids(newsForRace(rows, "r1", "pre_season"))).toEqual([]);
    expect(ids(newsForRace(rows, "r1", "race_week"))).toEqual(["real"]);
    expect(ids(newsForRace(rows, "r2", "post_quali"))).toEqual([]);
  });

  it("a sample is not a report of a real story", () => {
    const stories = newsStoriesForRace(
      [row("s1", { is_sample: true }), row("real")],
      "r1",
      "race_week",
    );
    expect(stories.map((s) => [s.lead.id, ids(s.repeats)])).toEqual([["real", []]]);
  });

  it("keeps the race and the stage of real news", () => {
    const rows = [
      row("season", { race_id: null }),
      row("later", { ...gearbox, stage: "post_quali" }),
      row("other", { race_id: "r2" }),
    ];
    expect(ids(newsForRace(rows, "r1", "race_week"))).toEqual(["season"]);
    expect(ids(newsForRace(rows, "r1", "post_quali"))).toEqual(["season", "later"]);
  });
});

describe("a story counts once", () => {
  const pace = (rows: Row[]) =>
    sumNewsAdjustments(newsForRace(rows, "r1", "race_week")).team_pace ?? 0;

  it("several reports of one story move the rating as much as its best report", () => {
    const reports = [
      row("a"),
      row("b", { headline: "Revised front wing on the way", confidence: 0.9 }),
      row("c", { headline: "Front wing passes tunnel programme" }),
    ];
    expect(pace(reports)).toBeCloseTo(0.02 * 0.9, 10);
    expect(newsStories(reports).map((s) => [s.lead.id, ids(s.repeats)])).toEqual([
      ["b", ["a", "c"]],
    ]);
  });

  it("different stories still add up", () => {
    expect(pace([row("a"), row("b", gearbox)])).toBeCloseTo(0.02, 10);
  });

  it.each([
    ["team", { team_id: "t2" }],
    ["type", { type: "reliability" }],
    ["direction", { direction: "down" }],
    ["factor", { factor: "track_fit" }],
  ])("alike words about another %s are another story", (_what, over) => {
    expect(newsStories([row("a"), row("b", over)])).toHaveLength(2);
  });

  it("two upgrades that share only general words are two stories", () => {
    const floor = {
      headline: "Upgrade package brings a new floor",
      summary: "The aero update was tested early.",
    };
    const wing = {
      headline: "Rear wing in second upgrade package",
      summary: "Another aero update, first tested at the weekend.",
    };
    expect(newsStories([row("a", floor), row("b", wing)])).toHaveLength(2);
  });

  it("a season-wide report and one for the race are one story", () => {
    const rows = [row("season", { race_id: null, confidence: 0.4 }), row("race")];
    expect(ids(newsForRace(rows, "r1", "race_week"))).toEqual(["race"]);
    expect(ids(newsForRace(rows, "r2", "race_week"))).toEqual(["season"]);
  });

  it("two drivers' stories stay apart; a team report of the story covers both", () => {
    const one = row("one", { driver_id: "d1", confidence: 0.9 });
    const two = row("two", { driver_id: "d2", confidence: 0.9 });
    const team = row("team", { confidence: 0.6 });
    expect(newsStories([one, two])).toHaveLength(2);
    expect(newsStories([one, two, team]).map((s) => s.lead.id)).toEqual(["team"]);
  });

  it("does not depend on the order of the items", () => {
    const rows = [
      row("a"),
      row("b", { confidence: 0.9 }),
      row("c", { confidence: 0.9, published_at: "2026-12-13T00:00:00Z" }),
      row("d", gearbox),
    ];
    const leads = (r: Row[]) => ids(newsForRace(r, "r1", "race_week")).sort();
    expect(leads(rows)).toEqual(["c", "d"]);
    expect(leads([...rows].reverse())).toEqual(["c", "d"]);
  });

  it("items without telling words stay single", () => {
    const bare = { headline: "News", summary: null };
    expect(newsStories([row("a", bare), row("b", bare)])).toHaveLength(2);
  });
});

describe("the stored news", () => {
  const stored = JSON.parse(readFileSync("public/data/news_events.json", "utf8")) as Row[];

  // Grouped by hand on 24 December 2026. Later news is left out, so new data cannot break this.
  const read = [
    "01f6",
    "0298 71db ee92",
    "0345 0bf0 bb37",
    "09e3 6e20 c1ef e4d8",
    "0b2e 4697",
    "2161",
    "265b 34de 434e 6a9f 6bad 793f 7e17 e813",
    "2a22 658a 7782",
    "3b60 d57e",
    "4ca4",
    "545d f79d",
    "615d 6dc9",
    "7609",
    "7ee6",
    "9ff5",
    "bc85 e70a",
    "c2cf fe84",
    "ef15",
  ];

  it("groups the way a reader would", () => {
    const known = new Set(read.flatMap((story) => story.split(" ")));
    const groups = newsStories(stored.filter((n) => known.has(n.id.slice(0, 4))))
      .map((s) =>
        ids([s.lead, ...s.repeats])
          .map((id) => id.slice(0, 4))
          .sort()
          .join(" "),
      )
      .sort();
    expect(groups).toEqual(read);
  });
});
