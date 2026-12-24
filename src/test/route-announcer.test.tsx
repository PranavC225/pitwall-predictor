import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RouteAnnouncer } from "@/components/route-announcer";
import { usePageTitle } from "@/lib/use-page-title";

function Page({ name }: { name: string }) {
  usePageTitle(name);
  return <h1>{name}</h1>;
}

describe("the route announcer", () => {
  it("says the title of the new page, and nothing for the first page or a new filter", async () => {
    const root = createRootRoute({
      component: () => (
        <>
          <Outlet />
          <RouteAnnouncer />
        </>
      ),
    });
    const page = (path: string, name: string) =>
      createRoute({ getParentRoute: () => root, path, component: () => <Page name={name} /> });
    const router = createRouter({
      routeTree: root.addChildren([page("/", "Season"), page("/news", "News")]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    render(<RouterProvider router={router} />);
    await screen.findByRole("heading", { name: "Season" });
    await act(() => new Promise((done) => setTimeout(done, 400)));
    expect(screen.getByRole("status").textContent).toBe("");

    await act(() => router.navigate({ to: "/", search: { stage: "race_week" } as never }));
    await act(() => new Promise((done) => setTimeout(done, 400)));
    expect(screen.getByRole("status").textContent).toBe("");

    await act(() => router.navigate({ to: "/news" as never }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("News — Pitwall 2027"));
  });
});
