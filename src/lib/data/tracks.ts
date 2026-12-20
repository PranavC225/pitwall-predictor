import type { Track } from "@/lib/tracks";

const files = import.meta.glob<Track["points"]>(
  ["/data/tracks/*.json", "!/data/tracks/sources.json"],
  { eager: true, import: "points" },
);

/** Every circuit outline of data/tracks/ by slug, bundled at build time: the Lovable build's server has no files. */
export const TRACKS = new Map(
  Object.entries(files).map(([file, points]) => [
    file.slice(file.lastIndexOf("/") + 1, -".json".length),
    { points },
  ]),
);
