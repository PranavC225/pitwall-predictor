import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { calendarQuery, driversQuery, seasonOddsQuery } from "@/lib/queries";
import { Route } from "@/routes/index";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({
    children,
    to: _to,
    params: _params,
    ...rest
  }: {
    children: ReactNode;
    to: string;
    params: object;
  }) => (
    <a href="/" {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/components/run-model-button", () => ({ RunModelButton: () => null }));
vi.mock("@/components/season-outlook", () => ({ SeasonOutlook: () => null }));

afterEach(cleanup);

const race = (round: number, name: string, is_sprint: boolean, race_date = "2027-03-14") => ({
  id: `r${round}`,
  round,
  name,
  is_sprint,
  start_date: race_date === "2027-03-14" ? "2027-03-12" : "2027-05-07",
  race_date,
  circuit: { name: "Albert Park", location: "Melbourne", outline_points: "0,0 10,0 10,10" },
});

const showSeason = (races: object[], odds: object[]) => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(calendarQuery.queryKey, { races, scoredRaceIds: ["r1"] } as never);
  client.setQueryData(driversQuery.queryKey, [
    { id: "d1", code: "VER", name: "Max Verstappen", team: { color: "#0000ff" } },
  ] as never);
  client.setQueryData(seasonOddsQuery.queryKey, odds as never);
  const Page = Route.options.component as ComponentType;
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );
};

it("says after which round the odds of a later race were made", () => {
  const odds = (race_id: string, stage: string, p_win: number, generated_at: string) => ({
    race_id,
    stage,
    driver_id: "d1",
    p_win,
    p_podium: 0.5,
    generated_at,
  });
  showSeason(
    [race(1, "Australian Grand Prix", false), race(8, "Chinese Grand Prix", false, "2027-05-09")],
    [
      odds("r1", "race_week", 0.4, "2027-03-08T09:00:00+00:00"),
      odds("r8", "pre_season", 0.3, "2026-12-18T10:00:00+00:00"),
      odds("r8", "race_week", 0.2, "2027-03-14T20:00:00+00:00"),
    ],
  );
  const [first, second] = screen.getAllByRole("link");
  expect(first?.textContent).toContain("Race week");
  expect(second?.textContent).toContain("After round 1");
  expect(second).toHaveAccessibleDescription(/^VER 20%$/);
});

it("gives each race card a short name and reads its odds once", () => {
  showSeason(
    [race(1, "Australian Grand Prix", false), race(2, "Chinese Grand Prix", true)],
    [{ race_id: "r1", stage: "pre_season", driver_id: "d1", p_win: 0.3, source: "model" }],
  );

  const [first, second] = screen.getAllByRole("link");
  expect(first).toHaveAccessibleName(/^Australian Grand Prix, round 1, 12.+Mar(, next race)?$/);
  expect(first).toHaveAccessibleDescription(/^VER 30%$/);
  expect(first?.querySelector('[role="img"][aria-label*="win chance"]')).toBeNull();
  expect(second).toHaveAccessibleName(/^Chinese Grand Prix, round 2, .+, sprint weekend/);
  expect(second).toHaveAccessibleDescription("No model odds yet");
});
