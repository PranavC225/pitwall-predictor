import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BACKTEST, BACKTEST_RACES, MODEL_ROUND, verdict } from "@/lib/backtest-2026";
import { STAGES } from "@/lib/model";
import { calendarQuery, scoresQuery } from "@/lib/queries";
import { Route as ScoreboardRoute } from "@/routes/scoreboard";

// docs/work/PRA-68-backtest-on-scoreboard.md
type Stored = {
  competitor: string;
  brier_win: number;
  brier_podium: number;
  favourite_given: number;
  favourite_won: number;
  races: number;
};
type StoredRound = { round: string; commit: string; test: Record<string, Stored[]> };
const read = (file: string) => JSON.parse(readFileSync(file, "utf8"));

describe("the numbers on the page", () => {
  const stored = (read("reports/rounds.json") as StoredRound[]).find(
    (r) => r.round === MODEL_ROUND,
  );

  it.each(STAGES)("are the stored ones at %s", (stage) => {
    const of = (name: string) => stored?.test[stage]?.find((c) => c.competitor === name);
    const baseline = of(stage === "post_quali" ? "grid" : "champ");
    const shown = BACKTEST[stage];
    for (const [ours, theirs] of [
      [shown.model, of("model")],
      [shown.lightgbm, of("lightgbm")],
      [shown.baseline, baseline],
      [shown.equal, of("uniform")],
    ] as const) {
      expect(ours.win.toFixed(4)).toBe(theirs?.brier_win.toFixed(4));
      expect(ours.podium.toFixed(4)).toBe(theirs?.brier_podium.toFixed(4));
    }
    const model = of("model");
    expect(model?.races).toBe(BACKTEST_RACES);
    expect(shown.favourite.given).toBe(Math.round((model?.favourite_given ?? 0) * 100));
    expect(shown.favourite.won).toBe(Math.round((model?.favourite_won ?? 0) * BACKTEST_RACES));
  });

  // The source and not predictions.json: a change of model fails here in its own pull request, and not on a
  // race weekend, when the first odds of the new model are stored.
  it("belong to the model that makes the odds on the site", () => {
    const features = readFileSync("actors/f1-model/pitwall_model/features.py", "utf8");
    expect(features.match(/^CURRENT_ROUND = '(\w+)'/m)?.[1]).toBe(MODEL_ROUND);
  });
});

describe("the sentence under the table", () => {
  it("says where the model lost to the baseline, and where it won", () => {
    expect(verdict("pre_season", "win")).toBe(
      "The model did worse than the championship order and worse than LightGBM.",
    );
    expect(verdict("pre_season", "podium")).toBe(
      "The model did better than the championship order but worse than LightGBM.",
    );
    expect(verdict("race_week", "win")).toBe(
      "The model did worse than the championship order and worse than LightGBM.",
    );
    expect(verdict("race_week", "podium")).toBe(
      "The model did better than the championship order but worse than LightGBM.",
    );
    expect(verdict("post_quali", "win")).toBe(
      "The model did better than the starting grid but worse than LightGBM.",
    );
    expect(verdict("post_quali", "podium")).toBe(
      "The model did worse than the starting grid and worse than LightGBM.",
    );
  });
});

const race = {
  id: "r1",
  round: 1,
  name: "Bahrain Grand Prix",
  race_date: "2027-03-14",
  season: 2027,
};
const score = { race_id: "r1", stage: "pre_season", source: "model", brier_win: 0.9123 };

async function open(search = "", scores: object[] = []) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
  client.setQueryData(scoresQuery.queryKey, { scores, hasResults: scores.length > 0 } as never);
  client.setQueryData(calendarQuery.queryKey, { races: [race] } as never);
  const rootRoute = createRootRoute();
  const route = ScoreboardRoute.update({
    id: "/scoreboard",
    path: "/scoreboard",
    getParentRoute: () => rootRoute,
  } as never);
  const router = createRouter({
    routeTree: rootRoute.addChildren([route]),
    context: { queryClient: client } as never,
    history: createMemoryHistory({ initialEntries: [`/scoreboard${search}`] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return within(
    await screen.findByRole("region", { name: "Tested on the 2026 season" }, { timeout: 10_000 }),
  );
}
const table = (section: ReturnType<typeof within>) =>
  section.getAllByRole("row").map((r: HTMLElement) => r.textContent);

describe("the scoreboard", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it("shows the backtest while no race of 2027 is scored", async () => {
    const section = await open("?stage=pre_season");
    expect(screen.getByTestId("scoring-starts")).toBeTruthy();
    expect(table(section).slice(1)).toEqual([
      expect.stringMatching(/^Pitwall model.*0\.0371$/),
      expect.stringMatching(/^LightGBM.*0\.0359$/),
      expect.stringMatching(/^Championship order.*0\.0364$/),
      expect.stringMatching(/^Equal odds.*0\.0434$/),
    ]);
    expect(section.getByText(/won 8 of the 23 races.*37%/)).toBeTruthy();
    expect(section.getByText(verdict("pre_season", "win"))).toBeTruthy();
    expect(
      section.getByText(/so the model stayed\. Both had been scored on 2026 once before/),
    ).toBeTruthy();
  });

  it("follows the stage and the outcome", async () => {
    const section = await open("?stage=post_quali&metric=podium");
    expect(table(section).slice(1)).toEqual([
      expect.stringMatching(/^Pitwall model.*0\.0684$/),
      expect.stringMatching(/^LightGBM.*0\.0636$/),
      expect.stringMatching(/^Starting grid.*0\.0681$/),
      expect.stringMatching(/^Equal odds.*0\.1178$/),
    ]);
    expect(section.queryByText(/of the 23 races/)).toBeNull(); // the favourite is about wins
  });

  it("keeps it apart from the live scores once there are some", async () => {
    const section = await open("?stage=pre_season", [{ ...score, brier_podium: 0.5 }]);
    expect(screen.getByTestId("total-model").textContent).toBe("0.9123");
    expect(table(section).join()).not.toContain("0.9123");
    expect(table(section)[1]).toContain("0.0371");
  });
});
