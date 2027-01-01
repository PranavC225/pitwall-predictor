import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { newsQuery, type NewsFeedRow } from "@/lib/queries";
import { Route as NewsRoute } from "@/routes/news";

// docs/work/PRA-64-staff-news.md: the News page's own section for staff changes and rumours.
const team = (name: string, sort_order: number) => ({
  id: `id-${name}`,
  name,
  color: "#123456",
  sort_order,
});
const FERRARI = team("Ferrari", 1);
const RED_BULL = team("Red Bull Racing", 2);

let made = 0;
const item = (headline: string, of: ReturnType<typeof team>, over: Record<string, unknown> = {}) =>
  ({
    id: `news-${made++}`,
    headline,
    summary: "",
    type: "staff",
    is_sample: false,
    team: of,
    team_id: of.id,
    driver_id: null,
    race: { round: 1, name: "Bahrain Grand Prix" },
    race_id: "r1",
    size: "small",
    direction: "none",
    factor: "team_pace",
    confidence: 0.6,
    source_name: "Example",
    source_url: "https://a.example/story",
    published_at: "2026-12-29T10:00:00Z",
    ...over,
  }) as unknown as NewsFeedRow;

const STORED = [
  item("New floor", FERRARI, { type: "upgrade", direction: "up" }),
  item("New wing", RED_BULL, { type: "upgrade", direction: "up" }),
  item("Ferrari talk to Christian Horner", FERRARI, {
    confidence: 0.3,
    summary: "Nothing is confirmed.",
  }),
  item("Christian Horner wanted by Ferrari", FERRARI, {
    confidence: 0.3,
    published_at: "2026-12-28T10:00:00Z",
  }),
  item("Fred Vasseur resigns", FERRARI, {
    confidence: 0.9,
    published_at: "2026-12-14T10:00:00Z",
  }),
  item("Pierre Wache extends", RED_BULL, { published_at: "2026-12-30T10:00:00Z" }),
];

async function openNews(address: string, heading: string, stored = STORED) {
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
  await screen.findByRole("heading", { level: 1, name: heading });
  return router;
}

const TEAM_NEWS = "Team news";
const STAFF = "Staff and rumours";
const stories = () => screen.queryAllByTestId("staff-story");
const headlines = () =>
  stories().map((story) => within(story).getAllByRole("heading")[0]?.textContent);
const sections = () => within(screen.getByRole("navigation", { name: "News section" }));
const current = () =>
  sections()
    .getAllByRole("link")
    .filter((link) => link.getAttribute("aria-current") === "page")
    .map((link) => link.textContent);

beforeAll(() => {
  // jsdom has no layout; the open list scrolls to its choice.
  Element.prototype.scrollIntoView = () => {};
});
afterEach(cleanup);

describe("the staff section", () => {
  it("lists the stories newest first, each with its certainty, team and source", async () => {
    await openNews("/news?section=staff", STAFF);
    expect(headlines()).toEqual([
      "Pierre Wache extends",
      "Ferrari talk to Christian Horner",
      "Fred Vasseur resigns",
    ]);
    const [reported, rumour, confirmed] = stories();
    expect(reported?.textContent).toContain("Reported");
    expect(reported?.textContent).toContain("Red Bull Racing");
    expect(rumour?.textContent).toContain("Rumour");
    expect(rumour?.textContent).toContain("Nothing is confirmed.");
    expect(rumour?.querySelector("time")?.dateTime).toBe("2026-12-29T10:00:00Z");
    expect(rumour?.querySelector("time")?.textContent).toMatch(/29 Dec.*10:00/);
    expect(confirmed?.textContent).toContain("Confirmed");
    expect(
      within(confirmed!)
        .getByRole("link", { name: /Example/ })
        .getAttribute("href"),
    ).toBe("https://a.example/story");
    expect(screen.queryAllByTestId("news-item")).toEqual([]);
    expect(screen.getByRole("status").textContent).toBe("3 stories");
  });

  it("says that the stories do not change the odds", async () => {
    await openNews("/news?section=staff", STAFF);
    expect(screen.getByText(/do not change the odds/)).toBeTruthy();
  });

  it("folds another report of a story under it", async () => {
    await openNews("/news?section=staff", STAFF);
    const more = screen.getByText("1 more report of this story");
    expect(more.closest('[data-testid="staff-story"]')?.textContent).toContain(
      "Christian Horner wanted by Ferrari",
    );
  });

  it("can be narrowed to one team, and ignores choices it does not have", async () => {
    await openNews("/news?section=staff&team=ferrari&type=upgrade&kind=sample", STAFF);
    expect(headlines()).toEqual(["Ferrari talk to Christian Horner", "Fred Vasseur resigns"]);
    expect(screen.getByRole("status").textContent).toBe("2 of 3 stories");
    expect(screen.queryByRole("combobox", { name: "Type" })).toBeNull();
  });

  it("stays open when its filter is cleared", async () => {
    const router = await openNews("/news?section=staff&team=ferrari", STAFF);
    fireEvent.click(screen.getByRole("link", { name: "Clear filter" }));
    await waitFor(() => expect(stories()).toHaveLength(3));
    expect(router.state.location.search).toEqual({ section: "staff" });
  });

  it("says so when it has nothing", async () => {
    await openNews("/news?section=staff", STAFF, STORED.slice(0, 2));
    expect(screen.getByText("No staff news or rumours stored yet")).toBeTruthy();
    cleanup();
    await openNews("/news?section=staff&team=haas", STAFF);
    expect(screen.getByText("No news matches this filter")).toBeTruthy();
  });
});

describe("the team news", () => {
  it("does not hold the staff stories", async () => {
    await openNews("/news", TEAM_NEWS);
    expect(screen.getAllByTestId("news-item")).toHaveLength(2);
    expect(screen.getByRole("status").textContent).toBe("2 items · 0 samples");
    expect(stories()).toEqual([]);
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Type" }), { key: "ArrowDown" });
    await screen.findByRole("option", { name: "All types" });
    expect(screen.queryByRole("option", { name: /staff/i })).toBeNull();
  });

  it("opens for a section that does not exist", async () => {
    await openNews("/news?section=gossip", TEAM_NEWS);
    expect(screen.getAllByTestId("news-item")).toHaveLength(2);
  });
});

describe("the team filter", () => {
  const chosen = () => screen.getByRole("combobox", { name: "Team" }).textContent;

  it("names a team that only the other section has news of", async () => {
    await openNews("/news?section=staff&team=red-bull-racing", STAFF, STORED.slice(0, 5));
    expect(screen.getByText("No news matches this filter")).toBeTruthy();
    expect(chosen()).toBe("Red Bull Racing");
  });

  it("says so when no section has the team", async () => {
    await openNews("/news?section=staff&team=ferari", STAFF);
    expect(chosen()).toBe("Unknown: ferari");
  });
});

describe("switching the section", () => {
  it("changes nothing when the open section is chosen again", async () => {
    const router = await openNews("/news?team=ferrari&type=upgrade&kind=real", TEAM_NEWS);
    fireEvent.click(sections().getByRole("link", { name: TEAM_NEWS }));
    await waitFor(() => expect(router.state.status).toBe("idle"));
    expect(router.state.location.search).toEqual({
      team: "ferrari",
      type: "upgrade",
      kind: "real",
    });
    expect(current()).toEqual([TEAM_NEWS]);
  });

  it("can be undone with Back, which brings the filter back too", async () => {
    const router = await openNews("/news?team=ferrari&type=upgrade", TEAM_NEWS);
    fireEvent.click(sections().getByRole("link", { name: STAFF }));
    await screen.findByRole("heading", { level: 1, name: STAFF });
    router.history.back();
    await screen.findByRole("heading", { level: 1, name: TEAM_NEWS });
    expect(router.state.location.search).toEqual({ team: "ferrari", type: "upgrade" });
  });

  it("keeps the team and drops the choices the other section does not have", async () => {
    const router = await openNews("/news?team=ferrari&type=upgrade&kind=real", TEAM_NEWS);
    expect(current()).toEqual([TEAM_NEWS]);
    fireEvent.click(sections().getByRole("link", { name: STAFF }));
    await screen.findByRole("heading", { level: 1, name: STAFF });
    expect(router.state.location.search).toEqual({ section: "staff", team: "ferrari" });
    // Only this one: a link to the plain page also matches an address that says more.
    expect(current()).toEqual([STAFF]);
    fireEvent.click(sections().getByRole("link", { name: TEAM_NEWS }));
    await screen.findByRole("heading", { level: 1, name: TEAM_NEWS });
    expect(router.state.location.search).toEqual({ team: "ferrari" });
  });
});
