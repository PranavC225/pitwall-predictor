import { startMark, type ReplayTrack, type TrackMap } from "@/lib/replay";
import { pathLength } from "@/lib/tracks";

/** A corner's label and its place: metres along the outline, counted in the order of the outline's points. */
export type PlacedCorner = [label: string, metres: number];

/**
 * data/corners.json. The corners stand in driving order from the start line; "6-8" is three of them in one place.
 * `length` is that of the outline they were placed on, in metres.
 */
export interface CornerFile {
  source: string;
  turn_counts: { source: string; url: string; commit: string; licence: string };
  circuits: Record<string, { turns: number; length: number; corners: PlacedCorner[] }>;
}

export interface Corner {
  label: string;
  at: number; // share of the lap from the start line, in the cars' direction
}

/** The corners as shares of a lap that begins at `track.start` of the outline. */
export function lapCorners(
  placed: PlacedCorner[],
  points: [number, number][],
  track: Pick<ReplayTrack, "start" | "direction">,
): Corner[] {
  const length = pathLength(points);
  return placed.map(([label, metres]) => {
    const laps = track.direction * (metres / length - track.start);
    return { label, at: laps - Math.floor(laps) };
  });
}

// Neighbouring corners that share a label: "3" to "5-6" is "3-6", half way from the first to the last.
function shared(corners: Corner[]): Corner {
  const [first, last] = [corners[0]!, corners.at(-1)!];
  if (first === last) return first;
  return {
    label: `${first.label.split("-")[0]}-${last.label.split("-").at(-1)}`,
    at: (first.at + last.at) / 2,
  };
}

const mergeWithNext = (groups: Corner[][], i: number) => [
  ...groups.slice(0, i),
  [...groups[i]!, ...groups[i + 1]!],
  ...groups.slice(i + 2),
];

const textWidth = (label: string, size: number) => label.length * 0.6 * size; // the digits are monospaced

export interface MapLabel {
  label: string;
  x: number; // the middle of the text
  y: number;
}

const TRACK = 8; // half the width of the track as drawn
const SAMPLES = 800; // points round the lap that stand for the track
const REACH = 0.04; // a label belongs to the track within this share of a lap from its corner

/**
 * Where the corner numbers go on a map at a text size, `pad` units past its edges at most: beside the track, on the
 * outside of the bend where there is room, and closer to its own corner than to any other. A corner without room
 * shares the label of its nearer neighbour.
 */
export function mapLabels(map: TrackMap, corners: Corner[], size: number, pad: number): MapLabel[] {
  const track = Array.from({ length: SAMPLES }, (_, i) => map.place(i / SAMPLES));
  const start = startMark(map);
  const gap = size * 0.2;
  const places = corners.map((corner) => ({ corner, p: map.place(corner.at) }));

  const spot = (group: Corner[], taken: (MapLabel & { w: number; h: number })[]) => {
    const { label, at } = shared(group);
    const [w, h] = [textWidth(label, size), size * 0.72];
    const [x, y] = map.place(at);
    const [before, after] = [map.place(at - 0.004), map.place(at + 0.004)];
    const [from, to] = [map.place(at - 0.012), map.place(at + 0.012)];
    // Square to the track, away from the middle of the chord across the bend.
    let out = Math.atan2(after[0] - before[0], before[1] - after[1]);
    if (
      Math.cos(out) * ((from[0] + to[0]) / 2 - x) + Math.sin(out) * ((from[1] + to[1]) / 2 - y) >
      0
    )
      out += Math.PI;

    const free = (cx: number, cy: number) => {
      if (cx - w / 2 < -pad || cx + w / 2 > map.width + pad) return false;
      if (cy - h / 2 < -pad || cy + h / 2 > map.height + pad) return false;
      const away = ([px, py]: [number, number]) =>
        Math.hypot(Math.max(Math.abs(px - cx) - w / 2, 0), Math.max(Math.abs(py - cy) - h / 2, 0));
      if (start.marks.some((p) => away(p) < 6 + gap)) return false;
      if (
        taken.some(
          (t) =>
            Math.abs(t.x - cx) < (t.w + w) / 2 + gap && Math.abs(t.y - cy) < (t.h + h) / 2 + gap,
        )
      )
        return false;
      const closest = (mine: boolean) =>
        Math.min(
          ...places.filter(({ corner }) => group.includes(corner) === mine).map(({ p }) => away(p)),
        );
      if (closest(true) >= closest(false)) return false;
      let [nearest, own] = [Infinity, false];
      for (const [i, p] of track.entries()) {
        const d = away(p);
        if (d < TRACK + gap) return false;
        if (d >= nearest) continue;
        const laps = Math.abs(i / SAMPLES - at);
        [nearest, own] = [d, Math.min(laps, 1 - laps) < REACH];
      }
      return own;
    };

    for (const { turn, more } of TRIES) {
      const [nx, ny] = [Math.cos(out + turn), Math.sin(out + turn)];
      const reach = TRACK + gap + (Math.abs(nx) * w + Math.abs(ny) * h) / 2 + more * size;
      const [cx, cy] = [x + nx * reach, y + ny * reach];
      if (free(cx, cy)) return { label, x: cx, y: cy, w, h };
    }
    return null;
  };

  let groups = corners.map((c) => [c]);
  for (;;) {
    const placed: (MapLabel & { w: number; h: number })[] = [];
    const stuck = groups.findIndex((group) => {
      const label = spot(group, placed);
      if (label) placed.push(label);
      return !label;
    });
    if (stuck < 0 || groups.length === 1) return placed.map(({ label, x, y }) => ({ label, x, y }));
    const space = (i: number) =>
      groups[i] && groups[i + 1] ? groups[i + 1]![0]!.at - groups[i]!.at(-1)!.at : Infinity;
    groups = mergeWithNext(groups, space(stuck - 1) <= space(stuck) ? stuck - 1 : stuck);
  }
}

// Directions from straight out of the bend, and distances past the closest one in text sizes, best first: near the
// corner before far from it, outside before inside.
const TRIES = [0, 25, -25, 50, -50, 180, 155, -155, 130, -130]
  .flatMap((degrees) =>
    [0, 0.2, 0.4, 0.7, 1, 1.4].map((more) => ({
      turn: (degrees * Math.PI) / 180,
      more,
      cost:
        more +
        (Math.abs(degrees) > 90 ? 0.6 + (180 - Math.abs(degrees)) / 100 : Math.abs(degrees) / 100),
    })),
  )
  .sort((a, b) => a.cost - b.cost);

export interface AxisLabel {
  label: string;
  x: number; // the middle of the text
}

/** The corner numbers along an axis at a text size; neighbours that would touch share a label, the closest first. */
export function axisLabels(
  corners: Corner[],
  x: (share: number) => number,
  size: number,
): AxisLabel[] {
  let groups = corners.map((c) => [c]);
  for (;;) {
    const labels = groups.map(shared).map(({ label, at }) => ({ label, x: x(at) }));
    let [tightest, room] = [-1, size * 0.4];
    for (const [i, next] of labels.slice(1).entries()) {
      const last = labels[i]!;
      const between =
        next.x - last.x - (textWidth(last.label, size) + textWidth(next.label, size)) / 2;
      if (between < room) [tightest, room] = [i, between];
    }
    if (tightest < 0) return labels;
    groups = mergeWithNext(groups, tightest);
  }
}
