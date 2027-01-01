import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { calendarQuery, driversQuery, raceQuery } from "@/lib/queries";
import { Route } from "@/routes/race.$round";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({
    children,
    "aria-current": current,
  }: {
    children: ReactNode;
    "aria-current"?: "page";
  }) => (
    <a href="/" aria-current={current}>
      {children}
    </a>
  ),
  useHydrated: () => true,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const race = (round: number, start_date: string, race_date: string) => ({
  id: `r${round}`,
  round,
  name: `Race ${round}`,
  is_sprint: false,
  start_date,
  race_date,
  news_fetched_at: null,
  circuit: {
    name: "Track",
    location: "Town",
    country: "Land",
    length_km: 5,
    laps: 50,
    turns: 12,
    rain_prob_base: 0.1,
    outline_points: "0,0 10,0 10,10",
  },
});
const races = [race(1, "2027-03-12", "2027-03-14"), race(3, "2027-04-02", "2027-04-04")];

const showRace3 = (raceWeekMadeAt: string, news: object[] = []) => {
  const odds = (stage: string, p_win: number, generated_at: string) => ({
    id: stage,
    race_id: "r3",
    stage,
    variant: "base",
    driver_id: "d1",
    p_win,
    p_podium: 0.5,
    model_version: "pitwall-model/r3@test",
    generated_at,
    created_at: generated_at,
  });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(calendarQuery.queryKey, { races, scoredRaceIds: ["r1"] } as never);
  client.setQueryData(driversQuery.queryKey, [
    {
      id: "d1",
      code: "VER",
      name: "Max Verstappen",
      team: { id: "t1", name: "Red Bull", color: "#0000ff" },
    },
  ] as never);
  client.setQueryData(raceQuery(3).queryKey, {
    race: races[1],
    predictions: [
      odds("pre_season", 0.3, "2026-12-18T10:00:00+00:00"),
      odds("race_week", 0.2, raceWeekMadeAt),
    ],
    factors: [],
    weather: [],
    news,
    grid: [],
    missing: [],
  } as never);
  vi.spyOn(Route, "useLoaderData").mockReturnValue({ name: "Race 3", round: 3 } as never);
  vi.spyOn(Route, "useSearch").mockReturnValue({} as never);
  const Page = Route.options.component as ComponentType;
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );
  const stages = screen.getByRole("navigation", { name: "Prediction stage" });
  return {
    shown: stages.querySelector("[aria-current]")?.textContent,
    note: screen.getByText(/Base: the model's odds/).textContent,
    text: document.body.textContent,
  };
};

it("names the round behind a later race's odds, and still says when race week's own come", () => {
  const { shown, note, text } = showRace3("2027-03-14T20:00:00+00:00");
  expect(shown).toBe("After round 1");
  expect(note).toMatch(/Race.week odds/i);
  expect(text).toContain("After round 1, base:");
});

// docs/work/PRA-65-daily-news.md: daily news stores stories well before the stage they count from.
it("says that stored news counts only from a later stage on", () => {
  const { text } = showRace3("2027-03-29T09:00:00+00:00", [
    {
      id: "n1",
      race_id: "r3",
      team_id: "t1",
      driver_id: null,
      headline: "Red Bull changes its floor",
      summary: "",
      factor: "team_pace",
      type: "upgrade",
      size: "small",
      direction: "up",
      confidence: 0.5,
      stage: "post_quali",
      source_name: "Example",
      source_url: null,
      is_sample: false,
      published_at: "2027-03-29T08:00:00Z",
    },
  ]);
  expect(text).not.toContain("Red Bull changes its floor");
  expect(text).toContain("1 story is stored for this race. It counts from a later stage on");
});

it("stops saying when a stage's odds come once that day has passed", () => {
  // Round 3's race week starts on Monday 29 March; its qualifying is on Saturday 3 April.
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-03-29T20:00:00Z") });
  expect(showRace3("2027-03-14T20:00:00+00:00").note).toContain("on Monday 29 March 2027");
  cleanup();
  vi.setSystemTime(new Date("2027-03-30T00:00:00Z"));
  const { shown, note } = showRace3("2027-03-14T20:00:00+00:00");
  expect(shown).toBe("After round 1");
  expect(note).not.toMatch(/Race.week odds/i);
  expect(note).toContain("on Saturday 3 April 2027");
});

it("calls them race week once race week's own odds are in", () => {
  const { shown, note, text } = showRace3("2027-03-29T09:00:00+00:00");
  expect(shown).toBe("Race week");
  expect(text).toContain("Race week, base: Max Verstappen is the favourite at");
  expect(note).not.toMatch(/Race.week odds/i);
});

// docs/work/PRA-64-staff-news.md, AC-3.
it("lists the race's news without the staff stories", () => {
  const story = (headline: string, over: object) => ({
    id: headline,
    race_id: "r3",
    team_id: "t1",
    driver_id: null,
    headline,
    summary: "",
    factor: "team_pace",
    size: "large",
    direction: "down",
    confidence: 0.9,
    stage: "race_week",
    source_name: "Example",
    source_url: "https://example.com/story",
    is_sample: false,
    published_at: "2027-03-29T08:00:00Z",
    ...over,
  });
  const { text } = showRace3("2027-03-29T09:00:00+00:00", [
    story("Engine trouble at Red Bull", { type: "reliability" }),
    story("Red Bull team boss leaves", { type: "staff" }),
  ]);
  expect(text).toContain("Engine trouble at Red Bull");
  expect(text).not.toContain("Red Bull team boss leaves");
});
