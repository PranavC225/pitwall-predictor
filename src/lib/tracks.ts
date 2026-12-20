/** A circuit outline in data/tracks/<slug>.json (docs/MIGRATION.md, step 5). */
export type Track = {
  slug: string;
  name: string;
  source: { repo: string; commit: string; id: string; license: string };
  /** Length of the outline in metres. */
  length_m: number;
  /** Metres east and north of the outline's centre, closed: the last point repeats the first. */
  points: [number, number][];
};

const EARTH_RADIUS_M = 6_371_008.8;

/** GeoJSON [lon, lat] to metres east and north of the points' centre (equirectangular: fine at circuit scale). */
export function project(lonLat: [number, number][]): [number, number][] {
  const lon0 = lonLat.reduce((s, p) => s + p[0], 0) / lonLat.length;
  const lat0 = lonLat.reduce((s, p) => s + p[1], 0) / lonLat.length;
  const rad = Math.PI / 180;
  const k = Math.cos(lat0 * rad);
  return lonLat.map(([lon, lat]) => [
    Math.round(EARTH_RADIUS_M * (lon - lon0) * rad * k * 10) / 10,
    Math.round(EARTH_RADIUS_M * (lat - lat0) * rad * 10) / 10,
  ]);
}

export function pathLength(points: [number, number][]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1], points[i]];
    if (a && b) total += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return total;
}

/** The gap between an outline's ends, in metres: 0 for a closed outline. */
export function closingGap(points: [number, number][]): number {
  const [first, last] = [points[0], points.at(-1)];
  return first && last ? Math.hypot(last[0] - first[0], last[1] - first[1]) : Infinity;
}

/** The circuits table's outline_points ("x,y x,y …") from a track: scaled into a 100-unit box, north up (SVG y
 * grows downwards), without the closing point, which CircuitOutline's closed spline adds back. */
export function outlinePoints(points: [number, number][]): string {
  const open = closingGap(points) === 0 ? points.slice(0, -1) : points;
  const xs = open.map((p) => p[0]);
  const ys = open.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [
    Math.min(...xs),
    Math.max(...xs),
    Math.min(...ys),
    Math.max(...ys),
  ];
  const scale = 100 / Math.max(maxX - minX, maxY - minY);
  return open
    .map(([x, y]) => `${((x - minX) * scale).toFixed(1)},${((maxY - y) * scale).toFixed(1)}`)
    .join(" ");
}

/** A circuit's outline_points from its track. Every circuit needs one: no fallback to the database's sketches. */
export function circuitOutline(slug: string, tracks: Map<string, Pick<Track, "points">>): string {
  const track = tracks.get(slug);
  if (!track) throw new Error(`no track for circuit ${slug}`);
  return outlinePoints(track.points);
}
