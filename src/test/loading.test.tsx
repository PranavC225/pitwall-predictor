import { QueryClient } from "@tanstack/react-query";
import { notFound } from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStaticBackend, type LoadTable, type TableName } from "@/lib/data/static";
import { SIDE_LIMIT_MS, TooSlowError, queryDefaults, within } from "@/lib/loading";

const never = () => new Promise<never>(() => {});

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("within", () => {
  it("gives up on data that never arrives", async () => {
    const result = expect(within(1000, never)).rejects.toBeInstanceOf(TooSlowError);
    await vi.advanceTimersByTimeAsync(1000);
    await result;
  });

  it("passes on what arrives in time and leaves no timer behind", async () => {
    await expect(within(1000, async () => 7)).resolves.toBe(7);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("queries of page loaders", () => {
  const client = () => new QueryClient({ defaultOptions: { queries: queryDefaults } });

  it("try again after a failed request", async () => {
    const queryFn = vi.fn(async () => "odds").mockRejectedValueOnce(new Error("Could not load"));
    const result = client().ensureQueryData({ queryKey: ["a"], queryFn });
    await vi.advanceTimersByTimeAsync(5000);
    await expect(result).resolves.toBe("odds");
    expect(queryFn).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["a page that does not exist", notFound()],
    ["data that took too long", new TooSlowError(1000)],
  ])("do not try again for %s", async (_, error) => {
    const queryFn = vi.fn(() => Promise.reject(error));
    const result = expect(client().ensureQueryData({ queryKey: ["b"], queryFn })).rejects.toBe(
      error,
    );
    await vi.advanceTimersByTimeAsync(60_000);
    await result;
    expect(queryFn).toHaveBeenCalledTimes(1);
  });
});

describe("the race page's data", () => {
  const rows: Partial<Record<TableName, unknown[]>> = {
    races: [{ id: "r1", season: 2027, round: 1, name: "Bahrain Grand Prix", circuit_id: "c1" }],
    circuits: [{ id: "c1", name: "Sakhir" }],
    predictions: [{ id: "p1", race_id: "r1", driver_id: "d1", p_win: 0.2 }],
    weather: [{ race_id: "r1", session: "race", rain_prob: 0.02 }],
    results: [{ race_id: "r1", driver_id: "d1", grid_position: 1 }],
  };
  const backend = (broken: Partial<Record<TableName, () => Promise<never>>>) =>
    createStaticBackend(
      ((table: TableName) => broken[table]?.() ?? Promise.resolve(rows[table] ?? [])) as LoadTable,
    );
  const refused = () => Promise.reject(new Error("503"));

  it("is complete when everything loads", async () => {
    const race = await backend({}).race(1);
    expect(race.missing).toEqual([]);
    expect(race.weather).toHaveLength(1);
  });

  it("keeps the odds and names what is missing when side data fails", async () => {
    const load = backend({ weather: refused, news_events: refused }).race(1);
    await vi.advanceTimersByTimeAsync(5000);
    const race = await load;
    expect(race.predictions).toHaveLength(1);
    expect(race.grid).toHaveLength(1);
    expect(race.weather).toEqual([]);
    expect(race.missing.sort()).toEqual(["news", "weather"]);
  });

  it("does not wait for side data that never arrives", async () => {
    const load = backend({ prediction_factors: never }).race(1);
    await vi.advanceTimersByTimeAsync(SIDE_LIMIT_MS);
    const race = await load;
    expect(race.predictions).toHaveLength(1);
    expect(race.missing).toEqual(["factors"]);
  });

  it("tries side data a second time before it gives up", async () => {
    let calls = 0;
    const load = backend({
      weather: () => {
        calls++;
        return calls === 1 ? refused() : (Promise.resolve(rows.weather) as Promise<never>);
      },
    }).race(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect((await load).missing).toEqual([]);
  });

  it("fails when the odds themselves do not load", async () => {
    const result = expect(backend({ predictions: refused }).race(1)).rejects.toThrow(
      "Could not load",
    );
    await vi.advanceTimersByTimeAsync(5000);
    await result;
  });
});
