import { readFileSync } from "node:fs";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { QualiCompare } from "@/components/quali-compare";
import { openSession, type QualiSession } from "@/lib/quali";

// Abu Dhabi 2026: Hadjar's lap misses one sample of car data in the second sector.
const session: QualiSession = openSession(
  JSON.parse(readFileSync("public/data/quali/2026-23.json", "utf8")),
);
const lapOf = (code: string) => session.laps.find((lap) => lap.code === code)!;

beforeAll(() => {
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

function compare(a: string, b: string) {
  render(
    <QualiCompare
      session={session}
      points={[
        [0, 0],
        [100, 0],
        [100, 100],
        [0, 100],
      ]}
      corners={[]}
      pair={{ a: lapOf(a), b: lapOf(b) }}
      speed={[1, () => {}]}
    />,
  );
  return within(screen.getByTestId("quali-traces"));
}

it("draws the time gap over the whole lap and says who is behind above zero", () => {
  const charts = compare("ANT", "VER");
  expect(charts.getByText("Time gap, s: above 0, VER is behind")).toBeInTheDocument();
  expect(charts.getByTestId("gap-line").getAttribute("d")?.match(/M/g)).toHaveLength(3);
  expect(charts.queryByText(/No time gap in sector/)).toBeNull();
  expect(charts.getByText(/good to about 0\.1 s, less exact in slow corners/)).toBeInTheDocument();
});

it("leaves the line out of a sector with missing car data and says why", () => {
  const charts = compare("HAD", "ANT");
  expect(charts.getByTestId("gap-line").getAttribute("d")?.match(/M/g)).toHaveLength(2);
  expect(
    charts.getByText(/No time gap in sector 2: some car data of .* is missing\./),
  ).toBeInTheDocument();
});

it("gives the gap in the table too, from zero at the line", () => {
  const charts = compare("ANT", "VER");
  const table = charts.getByRole("table", { hidden: true });
  expect(
    within(table).getByRole("columnheader", { name: "Gap, s", hidden: true }),
  ).toBeInTheDocument();
  const rows = within(table).getAllByRole("row", { hidden: true }).slice(2);
  const gaps = rows.map((row) => row.lastElementChild!.textContent);
  expect(gaps[0]).toBe("0.00");
  expect(gaps.every((gap) => /^([+−]\d+\.\d\d|0\.00)$/.test(gap!))).toBe(true);
});
