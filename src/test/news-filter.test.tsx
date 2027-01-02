import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { newsQuery, type NewsFeedRow } from "@/lib/queries";
import { Route as NewsRoute } from "@/routes/news";

const team = (name: string, sort_order: number) => ({
  id: `id-${name}`,
  name,
  color: "#123456",
  sort_order,
});
const FERRARI = team("Ferrari", 1);
const RED_BULL = team("Red Bull Racing", 2);

let made = 0;
const item = (
  headline: string,
  of: ReturnType<typeof team> | null,
  type: string,
  is_sample = false,
) =>
  ({
    id: `news-${made++}`,
    headline,
    summary: "",
    type,
    is_sample,
    team: of,
    team_id: of?.id ?? null,
    race: null,
    race_id: null,
    size: "small",
    direction: "positive",
    confidence: 0.5,
    source_name: null,
    source_url: null,
    published_at: "2026-12-18T10:00:00Z",
  }) as unknown as NewsFeedRow;

const STORED = [
  item("New floor", FERRARI, "upgrade"),
  { ...item("Gearbox trouble", FERRARI, "reliability"), gainers: ["Lando Norris", "Mercedes"] },
  item("New wing", RED_BULL, "upgrade"),
  item("Made-up wing", RED_BULL, "upgrade", true),
  item("Calendar changes", null, "other"),
];

async function openNews(address: string, stored = STORED) {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(newsQuery.queryKey, stored);
  const root = createRootRoute();
  // As the generated route tree does it.
  const news = NewsRoute.update({
    id: "/news",
    path: "/news",
    getParentRoute: () => root,
  } as never);
  const router = createRouter({
    routeTree: root.addChildren([news as never]),
    history: createMemoryHistory({ initialEntries: [address] }),
    context: { queryClient: client } as never,
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { name: "Team news" });
  return router;
}

const shown = () =>
  screen
    .queryAllByTestId("news-item")
    .map((article) => within(article).getByRole("heading").textContent);

const choose = async (name: string, option: string) => {
  fireEvent.keyDown(screen.getByRole("combobox", { name }), { key: "ArrowDown" });
  fireEvent.keyDown(await screen.findByRole("option", { name: option }), { key: "Enter" });
  await waitFor(() => expect(screen.queryByRole("option")).toBeNull());
};

beforeAll(() => {
  // jsdom has no layout; the open list scrolls to its choice.
  Element.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

// docs/work/PRA-60-news-who-gains.md, AC-6.
it("names those who gain from a story, only on a story that has them", async () => {
  await openNews("/news");
  const helps = screen.getAllByText("Helps");
  expect(helps.map((term) => term.nextElementSibling?.textContent)).toEqual([
    "Lando Norris, Mercedes",
  ]);
  const story = helps[0]?.closest<HTMLElement>('[data-testid="news-item"]');
  expect(story?.textContent).toContain("Gearbox trouble");
});

describe("the news filter", () => {
  it("does not speak of samples when there are none", async () => {
    await openNews(
      "/news",
      STORED.filter((n) => !n.is_sample),
    );
    expect(screen.getByRole("status").textContent).toBe("4 items");
    expect(screen.queryByRole("combobox", { name: "Real or sample" })).toBeNull();
    expect(screen.queryByText(/sample/i)).toBeNull();
  });

  it("shows every item without a choice", async () => {
    await openNews("/news");
    expect(shown()).toHaveLength(5);
    expect(screen.getByRole("status").textContent).toBe("5 items · 1 sample");
    expect(screen.queryByRole("link", { name: "Clear filter" })).toBeNull();
  });

  it.each([
    ["team=ferrari", ["New floor", "Gearbox trouble"], "2 of 5 items · 0 samples"],
    ["team=general", ["Calendar changes"], "1 of 5 items · 0 samples"],
    ["type=upgrade", ["New floor", "New wing", "Made-up wing"], "3 of 5 items · 1 sample"],
    ["kind=sample", ["Made-up wing"], "1 of 5 items · 1 sample"],
    ["team=red-bull-racing&type=upgrade&kind=real", ["New wing"], "1 of 5 items · 0 samples"],
  ])("opens %s as given", async (query, headlines, count) => {
    await openNews(`/news?${query}`);
    expect(shown()).toEqual(headlines);
    expect(screen.getByRole("status").textContent).toBe(count);
  });

  it("puts each choice in the address, and Back undoes it", async () => {
    const router = await openNews("/news");
    await choose("Team", "Ferrari");
    await choose("Type", "Reliability");
    expect(router.state.location.search).toEqual({ team: "ferrari", type: "reliability" });
    expect(shown()).toEqual(["Gearbox trouble"]);

    act(() => router.history.back());
    await waitFor(() => expect(shown()).toHaveLength(2));
    expect(router.state.location.search).toEqual({ team: "ferrari" });

    await choose("Team", "All teams");
    expect(router.state.location.search).toEqual({});
    expect(shown()).toHaveLength(5);
  });

  it("offers the teams and types that have news", async () => {
    await openNews("/news");
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Team" }), { key: "ArrowDown" });
    expect((await screen.findAllByRole("option")).map((o) => o.textContent)).toEqual([
      "All teams",
      "Ferrari",
      "Red Bull Racing",
      "General news",
    ]);
  });

  it.each(["team=nobody", "type=nonsense", "kind=neither", "team=ferrari&kind=sample"])(
    "says that nothing matches %s and offers to clear it",
    async (query) => {
      const router = await openNews(`/news?${query}`);
      expect(shown()).toEqual([]);
      expect(screen.getByText("No news matches this filter")).toBeTruthy();
      expect(screen.getByRole("status").textContent).toBe("0 of 5 items · 0 samples");
      fireEvent.click(screen.getByRole("link", { name: "Clear filter" }));
      await waitFor(() => expect(shown()).toHaveLength(5));
      expect(router.state.location.search).toEqual({});
    },
  );

  it("takes a number in the address as a choice too, which no item has", async () => {
    await openNews("/news?team=2");
    expect(shown()).toEqual([]);
    expect(screen.getByRole("combobox", { name: "Team" })).toHaveTextContent("Unknown: 2");
  });

  it("does not blame the filter when nothing is stored", async () => {
    await openNews("/news?team=ferrari", []);
    expect(screen.getByText("No news stored yet")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
