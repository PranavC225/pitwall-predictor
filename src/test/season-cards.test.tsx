import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { expect, it, vi } from "vitest";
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

const race = (round: number, name: string, is_sprint: boolean) => ({
  id: `r${round}`,
  round,
  name,
  is_sprint,
  start_date: "2027-03-12",
  race_date: "2027-03-14",
  circuit: { name: "Albert Park", location: "Melbourne", outline_points: "0,0 10,0 10,10" },
});

it("gives each race card a short name and reads its odds once", () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(calendarQuery.queryKey, {
    races: [race(1, "Australian Grand Prix", false), race(2, "Chinese Grand Prix", true)],
  } as never);
  client.setQueryData(driversQuery.queryKey, [
    { id: "d1", code: "VER", name: "Max Verstappen", team: { color: "#0000ff" } },
  ] as never);
  client.setQueryData(seasonOddsQuery.queryKey, [
    { race_id: "r1", stage: "pre_season", driver_id: "d1", p_win: 0.3, source: "model" },
  ] as never);
  const Page = Route.options.component as ComponentType;
  render(
    <QueryClientProvider client={client}>
      <Page />
    </QueryClientProvider>,
  );

  const [first, second] = screen.getAllByRole("link");
  expect(first).toHaveAccessibleName(/^Australian Grand Prix, round 1, 12.+Mar(, next race)?$/);
  expect(first).toHaveAccessibleDescription(/^VER 30%$/);
  expect(first?.querySelector('[role="img"][aria-label*="win chance"]')).toBeNull();
  expect(second).toHaveAccessibleName(/^Chinese Grand Prix, round 2, .+, sprint weekend/);
  expect(second).toHaveAccessibleDescription("No model odds yet");
});
