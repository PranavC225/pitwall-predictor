import { queryOptions } from "@tanstack/react-query";
import { PAGE_LIMIT_MS, within } from "@/lib/loading";
import { openSession, type PackedSession, type QualiIndex } from "@/lib/quali";
import { loadCorners, loadOutline } from "./tracks";

// The qualifying laps of public/data/quali/, written by `python -m pitwall_model quali-export` (actors/f1-model).
// Static files that only the browser fetches: they stay out of the bundles, the server's included.
function load<T>(file: string): Promise<T> {
  return within(PAGE_LIMIT_MS, async () => {
    const res = await fetch(`${import.meta.env.BASE_URL}data/quali/${file}.json`);
    if (!res.ok) throw new Error(`data/quali/${file}.json: ${res.status}`);
    return (await res.json()) as T;
  });
}

export const qualiIndexQuery = queryOptions({
  queryKey: ["quali"],
  queryFn: () => load<QualiIndex>("index"),
  staleTime: Infinity,
});

/** A session and its circuit's outline and corners; `key` is the raceKey of a race in the index. */
export const qualiQuery = (key: string) =>
  queryOptions({
    queryKey: ["quali", key],
    queryFn: async () => {
      const session = openSession(await load<PackedSession>(key));
      const [points, corners] = await Promise.all([
        loadOutline(session.circuit),
        loadCorners(session.circuit),
      ]);
      return { session, points, corners };
    },
    staleTime: Infinity,
  });
