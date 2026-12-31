import { readFileSync } from "node:fs";
import path from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children }: { children: ReactNode }) => <a href="/">{children}</a>,
}));

import { StrategyLab } from "@/components/strategy-lab";
import { createStaticBackend, type LoadTable } from "@/lib/data/static";
import { DEFAULT_SETUP, type LabSetup, type LabSetupSearch } from "@/lib/lab-setup";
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
});
afterEach(cleanup);

const onChange = vi.fn();
const client = new QueryClient();
const lab = (setup: LabSetup | undefined, report: (setup: LabSetupSearch) => void) => (
  <QueryClientProvider client={client}>
    <StrategyLab
      detail={detail}
      drivers={drivers}
      stage="pre_season"
      stageName="Pre-season"
      setup={setup}
      onSetupChange={report}
    />
  </QueryClientProvider>
);
async function open(setup?: LabSetup) {
  onChange.mockReset();
  const page = render(lab(setup, onChange));
  await waitFor(() => expect(screen.getByRole("button", { name: "Run simulation" })).toBeEnabled());
  return page;
}
const setLap = (label: string, lap: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value: lap } });
const pause = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const slider = (name: string) => screen.getByRole("slider", { name });

const SETUP: LabSetup = {
  strategies: { VER: "undercut" },
  plans: {
    NOR: [
      [0, "SOFT"],
      [20, "HARD"],
    ],
  },
  rain: 80,
  rainFrom: 12,
  intensity: 1.5,
  sc: 5,
  scLap: 30,
  nSims: 5000,
};
const nameOf = (code: string) => drivers.find((d) => d.code === code)!.name;

describe("the lab's setup", () => {
  it("opens as given", async () => {
    await open(SETUP);
    expect(slider("Chance of rain")).toHaveAttribute("aria-valuenow", "80");
    expect(slider("Chance of a safety car")).toHaveAttribute("aria-valuenow", "5");
    expect(screen.getByLabelText("Rain starts on lap")).toHaveValue(12);
    expect(screen.getByLabelText("Safety car on lap")).toHaveValue(30);
    expect(screen.getByLabelText("Rain intensity")).toHaveTextContent("Heavy");
    expect(screen.getByLabelText("Simulated races")).toHaveTextContent("5,000");
    const strategy = (code: string) => screen.getByLabelText(`Strategy for ${nameOf(code)}`);
    expect(strategy("VER")).toHaveTextContent("Early undercut");
    expect(strategy("NOR")).toHaveTextContent("Custom plan");
    expect(strategy("ALB")).toHaveTextContent("Standard");
  });

  it("is not reported while nobody changes it", async () => {
    await open(SETUP);
    await pause(400);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("is reported once after a run of changes", async () => {
    await open();
    for (const lap of ["1", "12", "123", "12"]) setLap("Rain starts on lap", lap);
    fireEvent.keyDown(slider("Chance of a safety car"), { key: "Home" });
    expect(onChange).not.toHaveBeenCalled();
    await pause(400);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0]).toEqual({ rainlap: 12, sc: 0 });
  });

  it("does not name a chance that is back at its default", async () => {
    await open();
    const rain = slider("Chance of rain");
    fireEvent.keyDown(rain, { key: "ArrowRight" });
    await pause(400);
    fireEvent.keyDown(rain, { key: "ArrowLeft" });
    await pause(400);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange.mock.calls[1]![0]).toEqual({});
  });

  it("is empty after Reset, the number of races included", async () => {
    await open(SETUP);
    fireEvent.click(screen.getByRole("button", { name: "Reset" }));
    expect(screen.getByLabelText("Simulated races")).toHaveTextContent("2,000");
    await pause(400);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0]).toEqual({});
  });

  it("is reported in time although the page renders again meanwhile", async () => {
    const page = await open();
    setLap("Safety car on lap", "20");
    for (let i = 0; i < 4; i++) {
      await pause(100);
      page.rerender(lab(undefined, (setup) => onChange(setup)));
    }
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0]![0]).toEqual({ sclap: 20 });
  });

  it("is not reported after the lab has gone", async () => {
    await open();
    setLap("Safety car on lap", "20");
    cleanup();
    await pause(400);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("starts at the defaults without one", async () => {
    await open(DEFAULT_SETUP);
    expect(screen.getByLabelText("Simulated races")).toHaveTextContent("2,000");
    expect(screen.getByLabelText("Rain starts on lap")).toHaveValue(null);
  });
});
