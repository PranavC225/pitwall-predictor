// Writes data/tracks/<slug>.json for every circuit in data/tracks/sources.json from bacinger/f1-circuits (MIT) at
// the pinned commit, with its licence notice (docs/MIGRATION.md, step 5). Circuits under `past` were raced in
// 2023-2026 but are not on the 2027 calendar; the race replay and the qualifying comparison read them. Runs in the
// dev container:
//   docker compose run --rm dev bun scripts/tracks/build-tracks.ts
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathLength, project, type Track } from "../../src/lib/tracks";

const DIR = "data/tracks";
const sources = JSON.parse(readFileSync(path.join(DIR, "sources.json"), "utf8")) as {
  repo: string;
  commit: string;
  license: string;
  circuits: Record<string, string>;
  past: Record<string, string>;
};
const raw = (file: string) =>
  `https://raw.githubusercontent.com/${sources.repo}/${sources.commit}/${file}`;
async function get(file: string): Promise<string> {
  const res = await fetch(raw(file));
  if (!res.ok) throw new Error(`${res.status} for ${raw(file)}`);
  return res.text();
}

type Feature = {
  properties: { id: string; Name: string };
  geometry: { type: string; coordinates: [number, number][] };
};
const geojson = JSON.parse(await get("f1-circuits.geojson")) as { features: Feature[] };
const byId = new Map(geojson.features.map((f) => [f.properties.id, f]));

function write(dir: string, slug: string, id: string) {
  const feature = byId.get(id);
  if (!feature) throw new Error(`${slug}: no ${id} in ${sources.repo}@${sources.commit}`);
  if (feature.geometry.type !== "LineString") throw new Error(`${slug}: ${id} is not a LineString`);
  const points = project(feature.geometry.coordinates);
  const track: Track = {
    slug,
    name: feature.properties.Name,
    source: { repo: sources.repo, commit: sources.commit, id, license: sources.license },
    length_m: Math.round(pathLength(points)),
    points,
  };
  writeFileSync(path.join(dir, `${slug}.json`), JSON.stringify(track) + "\n");
}
const PAST = path.join(DIR, "past");
mkdirSync(PAST, { recursive: true });
for (const [slug, id] of Object.entries(sources.circuits)) write(DIR, slug, id);
for (const [slug, id] of Object.entries(sources.past)) write(PAST, slug, id);

// The MIT licence asks for its notice with every copy: one beside the outlines, one shipped with the site.
const licence = await get("LICENSE.md");
writeFileSync(path.join(DIR, "LICENSE-f1-circuits.md"), licence);
mkdirSync("public/licenses", { recursive: true });
writeFileSync("public/licenses/f1-circuits.txt", licence);
console.log(
  `wrote ${Object.keys({ ...sources.circuits, ...sources.past }).length} tracks from ${sources.repo}@${sources.commit.slice(0, 7)}`,
);
