import { queryOptions } from "@tanstack/react-query";
import index from "../../../data/replay/index.json";
import type { ReplayIndex, ReplayRace } from "@/lib/replay";
import type { Track } from "@/lib/tracks";
import { loadOutline } from "./tracks";

// The past races of data/replay/, written by `python -m pitwall_model replay-export` (actors/f1-model). Lazy: each
// race is its own chunk, loaded when it is opened.
const RACES = import.meta.glob<ReplayRace>(["/data/replay/*.json", "!/data/replay/index.json"], {
  import: "default",
});

export const REPLAYS = index as ReplayIndex;

/** A past race and its circuit's outline, or null where there is no such race; `key` is its raceKey. */
export async function loadReplay(
  key: string,
): Promise<{ race: ReplayRace; points: Track["points"] } | null> {
  const race = await RACES[`/data/replay/${key}.json`]?.();
  if (!race) return null;
  return { race, points: await loadOutline(race.circuit) };
}

export const replayQuery = (key: string) =>
  queryOptions({
    queryKey: ["replay", key],
    queryFn: () => loadReplay(key),
    staleTime: Infinity,
  });
