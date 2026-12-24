import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AdminDialog } from "@/components/admin-dialog";
import { setAdminToken } from "@/lib/admin-session";

afterEach(() => {
  cleanup();
  act(() => setAdminToken(null));
});

async function openApp(address: string) {
  const root = createRootRoute();
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <>
        <h1>Season</h1>
        <AdminDialog />
      </>
    ),
  });
  const router = createRouter({
    routeTree: root.addChildren([home]),
    history: createMemoryHistory({ initialEntries: [address] }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByText("Season");
  return router;
}

describe("who sees the admin control", () => {
  it("shows a visitor nothing", async () => {
    await openApp("/");
    expect(screen.queryByRole("button", { name: /admin/i })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("asks for the token at the address ending in #admin, and is gone again once closed", async () => {
    const router = await openApp("/?stage=race_week#admin");
    expect(await screen.findByLabelText("Admin token")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("button", { name: /admin/i })).toBeNull();
    expect(router.state.location.hash).toBe("");
    expect(router.state.location.search).toEqual({ stage: "race_week" });
  });

  it("stays in the header while this tab holds a token", async () => {
    act(() => setAdminToken("held"));
    await openApp("/");
    fireEvent.click(screen.getByRole("button", { name: "Admin on" }));
    fireEvent.click(await screen.findByRole("button", { name: "Lock admin" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /admin/i })).toBeNull());
  });
});
