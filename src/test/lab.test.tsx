import { readFileSync } from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { LabParams, LabResult, StrategyGains } from "@/lib/simulate-core";

const { simulate, compare } = vi.hoisted(() => ({ simulate: vi.fn(), compare: vi.fn() }));
vi.mock("@/lib/use-simulate", async (original) => ({
  ...(await original<typeof import("@/lib/use-simulate")>()),
  simulateInWorker: simulate,
  compareInWorkers: compare,
}));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));

import { StrategyLab } from "@/components/strategy-lab";
import { createStaticBackend, type LoadTable } from "@/lib/data/static";
import type { DriverLite, RaceDetail } from "@/lib/queries";

const BACKUP = path.resolve("data/app-export/2026-12-18");
const load: LoadTable = (name) =>
  Promise.resolve(JSON.parse(readFileSync(path.join(BACKUP, `${name}.json`), "utf8")));

const MONZA = 14;
let detail: RaceDetail;
let drivers: DriverLite[];

beforeAll(async () => {
  const backend = createStaticBackend(load);
  detail = await backend.race(MONZA);
  drivers = await backend.drivers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  Element.prototype.scrollIntoView = () => {};
});

const stored = () =>
  detail.predictions
    .filter((p) => p.stage === "pre_season" && p.variant === "base")
    .sort((a, b) => b.p_win - a.p_win);
const codeOf = (id: string) => drivers.find((d) => d.id === id)!.code;

/** The stored odds with some drivers' win odds moved. */
function moved(changes: number[], margin: number): LabResult {
  return {
    odds: stored().map((p, i) => ({
      driver_id: p.driver_id,
      p_win: p.p_win + (changes[i] ?? 0),
      p_podium: p.p_podium,
    })),
    margin,
    race: null,
  } as LabResult;
}

let finish: (result: LabResult) => void;
let fail: (error: Error) => void;
beforeEach(() => {
  simulate.mockReset();
  simulate.mockImplementation(
    () =>
      new Promise<LabResult>((resolve, reject) => {
        finish = resolve;
        fail = reject;
      }),
  );
});
afterEach(cleanup);

async function open() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <StrategyLab detail={detail} drivers={drivers} stage="pre_season" stageName="Pre-season" />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(runButton()).toBeEnabled());
}
const runButton = () => screen.getByRole("button", { name: /^(Run simulation|Simulating…)$/ });
const status = () => screen.getByRole("status");
const setLap = (label: string, lap: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: lap } });
async function run(result: LabResult) {
  fireEvent.click(runButton());
  await waitFor(() => expect(simulate).toHaveBeenCalled());
  await act(async () => finish(result));
}

describe("running the lab", () => {
  it("keeps the focus on the button while it runs, and starts one run only", async () => {
    await open();
    runButton().focus();
    fireEvent.click(runButton());
    await waitFor(() => expect(status()).toHaveTextContent("Simulating 2,000 races"));
    expect(runButton()).toBeEnabled();
    expect(runButton()).toHaveAttribute("aria-disabled", "true");
    expect(runButton()).toHaveFocus();
    fireEvent.click(runButton());
    await act(async () => finish(moved([], 0)));
    expect(simulate).toHaveBeenCalledTimes(1);
    expect(runButton()).toHaveFocus();
  });

  it("says next to the button what the run changed", async () => {
    await open();
    setLap("Safety car on lap", "20");
    await run(moved([-0.05, 0.05], 0.01));
    const [first, second] = stored();
    expect(status()).toHaveTextContent(`${codeOf(second!.driver_id)} gains most: +5.0 points`);
    expect(status()).toHaveTextContent(`${codeOf(first!.driver_id)} loses most: −5.0 points`);
    const movers = within(screen.getByTestId("sim-movers"));
    expect(movers.getByText("Biggest gain")).toBeInTheDocument();
    expect(movers.getByText("Biggest loss")).toBeInTheDocument();
  });

  it("names no winner or loser when nothing was changed", async () => {
    await open();
    await run(moved([], 0));
    expect(status()).toHaveTextContent("No change");
    expect(screen.queryByText("Biggest gain")).toBeNull();
    expect(screen.queryByText("Biggest loss")).toBeNull();
  });

  it("does not present a change that chance can make as a result", async () => {
    await open();
    setLap("Safety car on lap", "20");
    await run(moved([-0.012, 0.012], 0.016));
    expect(status()).toHaveTextContent("No driver's win odds moved by more than chance");
    expect(screen.queryByText("Biggest gain")).toBeNull();
    expect(screen.queryByText("Biggest loss")).toBeNull();
  });

  it("marks the results as out of date once a setting changes, and keeps them during the next run", async () => {
    await open();
    setLap("Safety car on lap", "20");
    await run(moved([-0.05, 0.05], 0.01));
    expect(screen.queryByText(/^Out of date/)).toBeNull();
    setLap("Safety car on lap", "30");
    expect(status()).toHaveTextContent("The settings changed after this run");
    expect(screen.getByText(/^Out of date/)).toBeInTheDocument();
    fireEvent.click(runButton());
    await waitFor(() => expect(simulate).toHaveBeenCalledTimes(2));
    expect(screen.getByText("Biggest gain")).toBeInTheDocument();
    setLap("Safety car on lap", "20");
    await act(async () => finish(moved([0.05, -0.05], 0.01)));
    // This run was for lap 30, the control says 20 again.
    expect(screen.getByText(/^Out of date/)).toBeInTheDocument();
    setLap("Safety car on lap", "30");
    expect(screen.queryByText(/^Out of date/)).toBeNull();
  });

  it("lists the drivers by their simulated odds after a run", async () => {
    await open();
    setLap("Safety car on lap", "20");
    const [first, second] = stored();
    const change = first!.p_win - second!.p_win + 0.05;
    await run(moved([-change / 2, change / 2], 0.001));
    const rows = screen.getAllByTestId(/^odds-row-/);
    expect(rows[0]).toHaveTextContent(codeOf(second!.driver_id));
    expect(rows[1]).toHaveTextContent(codeOf(first!.driver_id));
  });

  it("drops a run that finishes after Reset", async () => {
    await open();
    setLap("Safety car on lap", "20");
    fireEvent.click(runButton());
    await waitFor(() => expect(simulate).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await act(async () => finish(moved([-0.05, 0.05], 0.01)));
    expect(screen.queryByTestId("sim-movers")).toBeNull();
    expect(screen.getByText(/^Showing the stored/)).toBeInTheDocument();
  });

  it("reports a failed run and keeps the earlier results", async () => {
    await open();
    setLap("Safety car on lap", "20");
    await run(moved([-0.05, 0.05], 0.01));
    fireEvent.click(runButton());
    await waitFor(() => expect(simulate).toHaveBeenCalledTimes(2));
    await act(async () => fail(new Error("worker")));
    expect(await screen.findByRole("alert")).toHaveTextContent("The simulation didn't run");
    expect(screen.getByText("Biggest gain")).toBeInTheDocument();
  });

  it("sends only what differs from the stored prediction", async () => {
    await open();
    await run(moved([], 0));
    const params = simulate.mock.calls[0]![1] as LabParams;
    expect(params.strategies).toEqual({});
    expect(params.stints).toEqual({});
    expect(params.rain_from).toBeUndefined();
  });
});

describe("the lab's controls", () => {
  it("say in the page which laps the preset plans stop on", async () => {
    await open();
    expect(screen.getByText(/^One-stop is Medium, then Hard from about lap \d+\./)).toBeVisible();
  });

  it("read the chances as percentages", async () => {
    await open();
    for (const name of ["Chance of rain", "Chance of a safety car"])
      expect(screen.getByRole("slider", { name })).toHaveAttribute(
        "aria-valuetext",
        expect.stringMatching(/^\d+%$/),
      );
  });

  it("mark a lap outside the race and tie it to its message", async () => {
    await open();
    setLap("Safety car on lap", "999");
    const lap = screen.getByLabelText("Safety car on lap");
    expect(lap).toHaveAttribute("aria-invalid", "true");
    expect(lap).toHaveAccessibleDescription(/^Choose a lap from 2 to \d+\.$/);
    expect(runButton()).toBeDisabled();
  });
});

describe("the best strategy per driver", () => {
  let finishCompare: (rows: StrategyGains[]) => void;
  let failCompare: (error: Error) => void;
  beforeEach(() => {
    compare.mockReset();
    compare.mockImplementation(
      () =>
        new Promise<StrategyGains[]>((resolve, reject) => {
          finishCompare = resolve;
          failCompare = reject;
        }),
    );
  });
  const button = () => screen.getByRole("button", { name: /^(Compare strategies|Comparing…)$/ });
  const table = () => screen.getByRole("table", { name: /strategy per driver/i });
  const rows = (): StrategyGains[] => {
    const gains = [
      { id: "one_stop" as const, gain: 0.8, margin: 0.1 },
      { id: "two_stop" as const, gain: 0.76, margin: 0.1 },
      { id: "undercut" as const, gain: -0.3, margin: 0.1 },
      { id: "long_first" as const, gain: -0.01, margin: 0.1 },
    ];
    const [a, b, c] = stored().map((p) => codeOf(p.driver_id)) as [string, string, string];
    return [
      { code: c, gains, best: [] },
      { code: b, gains, best: ["one_stop", "two_stop"] },
      { code: a, gains, best: ["one_stop"] },
    ];
  };
  async function compared() {
    fireEvent.click(button());
    await waitFor(() => expect(compare).toHaveBeenCalled());
    await act(async () => finishCompare(rows()));
  }

  it("lists the drivers in the order of the prediction, with the best plan and every gain", async () => {
    await open();
    await compared();
    const [, first, second, third] = within(table()).getAllByRole("row");
    expect(first).toHaveTextContent(codeOf(stored()[0]!.driver_id));
    expect(
      within(first!)
        .getAllByRole("cell")
        .map((c) => c.textContent),
    ).toEqual(["One-stop", "+0.8", "+0.8", "−0.3", "0.0"]);
    expect(second).toHaveTextContent("One-stop or Two-stop");
    expect(third).toHaveTextContent("No clear gain");
  });

  it("keeps the focus on the button while it runs, and starts one run only", async () => {
    await open();
    button().focus();
    fireEvent.click(button());
    await waitFor(() => expect(button()).toHaveTextContent("Comparing…"));
    expect(button()).toHaveFocus();
    fireEvent.click(button());
    await act(async () => finishCompare(rows()));
    expect(compare).toHaveBeenCalledTimes(1);
    expect(simulate).not.toHaveBeenCalled();
  });

  it("is out of date once a setting changes, and not when it is set back", async () => {
    await open();
    await compared();
    expect(screen.queryByText(/^Out of date/)).toBeNull();
    setLap("Safety car on lap", "30");
    expect(screen.getByText(/^Out of date/)).toBeInTheDocument();
    setLap("Safety car on lap", "");
    expect(screen.queryByText(/^Out of date/)).toBeNull();
  });

  it("is dropped by Reset, also while it runs", async () => {
    await open();
    await compared();
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.queryByRole("table", { name: /strategy per driver/i })).toBeNull();
    fireEvent.click(button());
    await waitFor(() => expect(compare).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    await act(async () => finishCompare(rows()));
    expect(screen.queryByRole("table", { name: /strategy per driver/i })).toBeNull();
    expect(button()).toHaveTextContent("Compare strategies");
  });

  it("stops its workers on Reset and when the page is left", async () => {
    await open();
    const signal = (call: number) => compare.mock.calls[call]![2] as AbortSignal;
    fireEvent.click(button());
    await waitFor(() => expect(compare).toHaveBeenCalledTimes(1));
    expect(signal(0).aborted).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(signal(0).aborted).toBe(true);
    fireEvent.click(button());
    await waitFor(() => expect(compare).toHaveBeenCalledTimes(2));
    expect(signal(1).aborted).toBe(false);
    cleanup();
    expect(signal(1).aborted).toBe(true);
  });

  it("can be scrolled sideways with the keyboard", async () => {
    await open();
    await compared();
    const area = screen.getByRole("region", { name: /scrolls sideways/ });
    expect(area).toContainElement(table());
    expect(area).toHaveAttribute("tabindex", "0");
  });

  it("cannot run with a lap outside the race, and reports a failed run", async () => {
    await open();
    setLap("Safety car on lap", "999");
    expect(button()).toBeDisabled();
    setLap("Safety car on lap", "20");
    fireEvent.click(button());
    await waitFor(() => expect(compare).toHaveBeenCalled());
    await act(async () => failCompare(new Error("worker")));
    expect(await screen.findByRole("alert")).toHaveTextContent("The comparison didn't run");
  });
});
