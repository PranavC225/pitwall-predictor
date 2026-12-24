import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invalidate = vi.fn();
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useRouter: () => ({ invalidate }),
}));

import { PageSkeleton } from "@/components/page-bits";
import { MissingData, RouteError } from "@/components/route-states";
import { TooSlowError } from "@/lib/loading";
import { getRouter } from "@/router";

let online = true;

function connection(up: boolean) {
  online = up;
  window.dispatchEvent(new Event(up ? "online" : "offline"));
}

beforeEach(() => {
  online = true;
  vi.spyOn(navigator, "onLine", "get").mockImplementation(() => online);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  invalidate.mockClear();
});

const missScript = () => {
  const event = new Event("vite:preloadError", { cancelable: true });
  window.dispatchEvent(event);
  return event;
};

describe("the loading outline", () => {
  it("says that it is loading, what to do when it takes long, and that it needs JavaScript", () => {
    render(<PageSkeleton />);
    expect(screen.getByText(/^Loading…/).className).not.toContain("sr-only");
    expect(screen.getByText(/taking longer than usual/).className).toContain("appear-late");
    expect(renderToString(<PageSkeleton />)).toMatch(/<noscript>.*needs JavaScript/);
  });
});

describe("the error panel", () => {
  const panel = (error: Error) => render(<RouteError error={error} reset={vi.fn()} />);

  it("is part of the router, so it does not depend on a page's own script", () => {
    expect(getRouter().options.defaultErrorComponent).toBe(RouteError);
  });

  it("names the cause it knows", () => {
    panel(new Error("races.json: 500"));
    expect(screen.getByText(/The data feed didn't respond/)).toBeTruthy();
    cleanup();
    panel(new TooSlowError(15_000));
    expect(screen.getByText(/took too long to arrive/)).toBeTruthy();
    // As it arrives from the server render: the class is gone, the message is kept.
    cleanup();
    panel(new Error(new TooSlowError(15_000).message));
    expect(screen.getByText(/took too long to arrive/)).toBeTruthy();
  });

  it("follows the connection", () => {
    online = false;
    panel(new Error("Failed to fetch"));
    expect(screen.getByText(/You are offline/)).toBeTruthy();
    act(() => connection(true));
    expect(screen.queryByText(/You are offline/)).toBeNull();
  });

  it("loads the data again on Try again", () => {
    const reset = vi.fn();
    render(<RouteError error={new Error("races.json: 500")} reset={reset} />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(invalidate).toHaveBeenCalledOnce();
    expect(reset).toHaveBeenCalledOnce();
  });
});

// Last: a missed script stays missed until the page reloads.
describe("a page script that does not arrive", () => {
  it("is left to the router online, and goes to the error panel offline", () => {
    expect(missScript().defaultPrevented).toBe(false);
    online = false;
    expect(missScript().defaultPrevented).toBe(true);
  });

  it("makes Try again reload the page, once online", () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    online = false;
    render(<RouteError error={new Error("undefined")} reset={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reload).not.toHaveBeenCalled();
    act(() => connection(true));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(reload).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });
});

describe("the notice for missing parts", () => {
  it("shows nothing when everything loaded", () => {
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <MissingData missing={[]} queryKey={["race", 1]} />
      </QueryClientProvider>,
    );
    expect(container.textContent).toBe("");
  });

  it("names the parts and loads them again", async () => {
    const client = new QueryClient();
    const load = vi.spyOn(client, "invalidateQueries").mockResolvedValue();
    render(
      <QueryClientProvider client={client}>
        <MissingData missing={["weather", "news"]} queryKey={["race", 1]} />
      </QueryClientProvider>,
    );
    expect(screen.getByRole("alert").textContent).toContain(
      "Could not load the weather and the news.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() =>
      expect(load).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ["race", 1] })),
    );
  });
});
