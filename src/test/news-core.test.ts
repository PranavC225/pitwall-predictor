import { describe, expect, it } from "vitest";
import { newsAdjustment } from "@/lib/model";
import { buildNewsRows, NEWS_CONFIDENCE, skipExistingNews } from "@/lib/news-core";

const results = [
  { url: "https://example.com/a", title: "A", snippet: "…", date: "2027-03-08" },
  { url: "https://example.com/b", title: "B", snippet: "…", date: null },
];
const drivers = [
  { id: "d-nor", code: "NOR" },
  { id: "d-pia", code: "PIA" },
];
const item = (over: Record<string, unknown> = {}) => ({
  source_url: "https://example.com/a",
  source_name: "Example Motorsport",
  driver_code: null,
  type: "upgrade",
  size: "medium",
  direction: "up",
  factor: "team_pace",
  confidence: "confirmed",
  headline: "New floor for round 1",
  summary: "The team confirmed a new floor.",
  ...over,
});
const build = (items: unknown[]) =>
  buildNewsRows({
    raceId: "race-1",
    teamId: "team-1",
    drivers,
    results,
    items,
    now: "2027-03-10T12:00:00.000Z",
  });

describe("fetched news rows", () => {
  it("builds a real, sourced row for the team and race", () => {
    const { rows, dropped } = build([item({ driver_code: "PIA" })]);
    expect(dropped).toBe(0);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      race_id: "race-1",
      team_id: "team-1",
      driver_id: "d-pia",
      type: "upgrade",
      size: "medium",
      direction: "up",
      factor: "team_pace",
      source_url: "https://example.com/a",
      source_name: "Example Motorsport",
      published_at: "2027-03-08T00:00:00.000Z",
      is_sample: false,
    });
  });

  it("drops items without a source URL or with one the search did not return", () => {
    const { rows, dropped } = build([
      item({ source_url: "" }),
      item({ source_url: null }),
      item({ source_url: "not a link" }),
      item({ source_url: "https://made-up.example/story" }),
    ]);
    expect(rows).toEqual([]);
    expect(dropped).toBe(4);
  });

  it("never stores a number chosen by the AI", () => {
    const { rows, dropped } = build([
      item({ confidence: 0.99 }),
      item({ size: 0.5 }),
      item({ size: "huge" }),
      item({ direction: 1 }),
      item({
        source_url: "https://example.com/b",
        confidence: "rumour",
        size: "large",
        direction: "down",
      }),
    ]);
    expect(dropped).toBe(4);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.confidence).toBe(NEWS_CONFIDENCE.rumour);
    expect(newsAdjustment(rows[0]!)).toBeCloseTo(-0.08 * 0.3, 10);
  });

  it("keeps one row per source link and an unknown driver becomes a team item", () => {
    const { rows, dropped } = build([
      item({ driver_code: "XXX" }),
      item({ headline: "Same story again" }),
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.driver_id).toBeNull();
    expect(dropped).toBe(1);
  });

  it("skips rows whose source link is already stored for that team", () => {
    const rows = [
      { source_url: "https://example.com/a", team_id: "team-1" },
      { source_url: "https://example.com/b", team_id: "team-1" },
      { source_url: "https://example.com/a", team_id: "team-2" },
    ];
    const { fresh, skipped } = skipExistingNews(rows, [
      { source_url: "https://example.com/a", team_id: "team-1" },
    ]);
    expect(skipped).toBe(1);
    expect(fresh).toEqual([rows[1], rows[2]]);
  });
});
