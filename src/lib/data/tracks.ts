import type { CornerFile, PlacedCorner } from "@/lib/corners";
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

// Circuits no longer on the calendar: loaded when a past race is opened.
const PAST_TRACKS = import.meta.glob<Track["points"]>("/data/tracks/past/*.json", {
  import: "points",
});

/** The outline of a past race's circuit, on the calendar or not. */
export async function loadOutline(circuit: string): Promise<Track["points"]> {
  const points =
    TRACKS.get(circuit)?.points ?? (await PAST_TRACKS[`/data/tracks/past/${circuit}.json`]?.());
  if (!points) throw new Error(`No outline of ${circuit}`);
  return points;
}

// A glob for its lazy chunk: only the pages that draw a map load it.
const CORNERS = import.meta.glob<CornerFile>("/data/corners.json", { import: "default" });

/** The numbered corners of a circuit's outline, none where data/corners.json does not have it. */
export async function loadCorners(circuit: string): Promise<PlacedCorner[]> {
  const file = await CORNERS["/data/corners.json"]!();
  return file.circuits[circuit]?.corners ?? [];
}
