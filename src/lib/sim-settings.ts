import type { SimSettings } from "./sim-engine";

// The race simulator's settings per race and stage, written by `python -m pitwall_model sim-export`
// (actors/f1-model). Lazy: each file is its own chunk, loaded when a race's what-ifs need it.
const FILES = import.meta.glob<SimSettings>("/data/sim/*.json", { import: "default" });

/** The settings for one race and stage, or null where none were exported (the what-ifs then keep the odds). */
export async function loadSimSettings(
  season: number,
  round: number,
  stage: string,
): Promise<SimSettings | null> {
  const load = FILES[`/data/sim/${season}-${round}-${stage}.json`];
  return load ? load() : null;
}
