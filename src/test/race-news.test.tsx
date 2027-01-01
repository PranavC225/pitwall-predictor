import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RaceNews } from "@/components/race-news";
import type { NewsRow } from "@/lib/queries";

afterEach(cleanup);

const item = (id: string, over: Partial<NewsRow> = {}): NewsRow =>
  ({
    id,
    race_id: "r1",
    team_id: "t1",
    driver_id: null,
    headline: `Report ${id}`,
    summary: "",
    factor: "team_pace",
    type: "upgrade",
    direction: "up",
    size: "small",
    confidence: 0.5,
    stage: "race_week",
    source_name: `Paper ${id}`,
    source_url: null,
    is_sample: false,
    published_at: "2026-12-12T00:00:00Z",
    ...over,
  }) as NewsRow;

const show = (over: Partial<Parameters<typeof RaceNews>[0]> = {}) =>
  render(
    <RaceNews
      stories={[]}
      samples={[]}
      applied={true}
      hasOdds={true}
      target={(n) => n.driver_id ?? n.team_id}
      stage="race_week"
      later={0}
      {...over}
    />,
  );

describe("the news card of a race", () => {
  it("lists a story once, with its other reports folded away as not counted again", () => {
    show({ stories: [{ lead: item("a"), repeats: [item("b"), item("c")] }] });
    const story = screen.getByText("Report a").closest("li") as HTMLElement;
    const more = within(story).getByText("2 more reports of this story, not counted again");
    const details = more.closest("details") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(within(details).getByText("Report b")).toBeTruthy();
    expect(within(details).getByText("Paper c")).toBeTruthy();
    // One number per story: the reports in the fold have none of their own.
    expect(screen.getAllByText("+0.010")).toHaveLength(1);
  });

  it("marks every sample as not counted and says the odds have no news in them", () => {
    show({ samples: [item("s", { is_sample: true })] });
    expect(screen.getByText("Sample · not counted")).toBeTruthy();
    expect(screen.getByText("+0.010").className).toContain("line-through");
    expect(document.body.textContent).toContain(
      "No real news counts at this stage, so the “With news” odds equal the ones without.",
    );
    expect(document.body.textContent).not.toMatch(/applied to the odds shown|to apply these/);
  });

  it("says whether the counted news is in the odds shown", () => {
    const stories = [{ lead: item("a"), repeats: [] }];
    const { unmount } = show({ stories });
    expect(document.body.textContent).toContain("These are applied to the odds shown.");
    expect(document.body.textContent).not.toContain("Sample");
    unmount();
    show({ stories, applied: false });
    expect(document.body.textContent).toContain(
      "Switch to “With news” to apply these to the odds.",
    );
  });

  it("names those who gain from a rival's bad news, and by how much", () => {
    const helps = [
      { team_id: "t2", driver_id: "norris", size: "large" },
      { team_id: "t3", driver_id: null, size: "small" },
    ];
    const penalty = item("a", { type: "penalty", direction: "down", size: "large", confidence: 1 });
    show({ stories: [{ lead: { ...penalty, helps }, repeats: [] }] });
    expect(screen.getByText("−0.080")).toBeTruthy();
    expect(screen.getByTestId("news-gains").textContent).toBe("Helps norris +0.040, t3 +0.010");
    expect(document.body.textContent).toContain("at most half of what it costs the rival");
  });

  it("has no line for gains on a story that helps nobody", () => {
    show({ stories: [{ lead: item("a", { helps: null }), repeats: [] }] });
    expect(screen.queryByTestId("news-gains")).toBeNull();
  });

  it("shows a penalty after qualifying, but not as counted: the grid brings it in", () => {
    const helps = [{ team_id: "t2", driver_id: "norris", size: "large" }];
    const penalty = item("a", { type: "penalty", direction: "down", size: "large", confidence: 1 });
    show({ stories: [{ lead: { ...penalty, helps }, repeats: [] }], stage: "post_quali" });
    expect(screen.getByText("−0.080").className).toContain("line-through");
    expect(screen.getByText("+0.040").className).toContain("line-through");
    expect(document.body.textContent).toContain(
      "Not counted: grid penalties come into these odds with the official starting grid.",
    );
    expect(document.body.textContent).toContain("No real news counts at this stage");
    expect(document.body.textContent).not.toContain("These are applied");
  });

  it("says so when there is nothing at all", () => {
    show();
    expect(screen.getByText("No news items apply at this stage.")).toBeTruthy();
    expect(screen.queryByTestId("news-later")).toBeNull();
  });

  it("says that news is there when it counts only from a later stage on", () => {
    const { unmount } = show({ stage: "pre_season", later: 3 });
    expect(screen.getByTestId("news-later").textContent).toBe(
      "3 stories are stored for this race. They count from a later stage on; the News page lists them.",
    );
    unmount();
    show({ stage: "pre_season", later: 1 });
    expect(screen.getByTestId("news-later").textContent).toBe(
      "1 story is stored for this race. It counts from a later stage on; the News page lists it.",
    );
  });
});
