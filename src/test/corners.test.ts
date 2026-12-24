import { readdirSync, readFileSync } from "node:fs";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { axisLabels, lapCorners, mapLabels, type Corner, type CornerFile } from "@/lib/corners";
import { qualiQuery } from "@/lib/data/quali";
import { loadReplay } from "@/lib/data/replay";
import { loadCorners } from "@/lib/data/tracks";
import { startMark, trackMap, type ReplayTrack } from "@/lib/replay";
import { pathLength, type Track } from "@/lib/tracks";

const read = <T>(file: string) => JSON.parse(readFileSync(file, "utf8")) as T;
const { circuits } = read<CornerFile>("data/corners.json");

const outlines = new Map(
  ["data/tracks", "data/tracks/past"].flatMap((dir) =>
    readdirSync(dir)
      .filter((f) => f.endsWith(".json") && f !== "sources.json")
      .map((f) => [f.slice(0, -".json".length), read<Track>(`${dir}/${f}`).points] as const),
  ),
);

type Drawn = { circuit: string; track: Pick<ReplayTrack, "start" | "direction"> };
const drawn = ["data/replay", "public/data/quali"].flatMap((dir) =>
  readdirSync(dir)
    .filter((f) => f !== "index.json")
    .map((f) => ({ file: `${dir}/${f}`, ...read<Drawn>(`${dir}/${f}`) })),
);

/** The corner numbers that labels such as "5" and "6-8" stand for. */
const numbers = (labels: { label: string }[]) =>
  labels.flatMap(({ label }) => {
    const [first, last = first] = label.split("-").map(Number);
    return Array.from({ length: last! - first! + 1 }, (_, i) => first! + i);
  });
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

// Copied from f1db at the commit that data/corners.json names, not from data/corners.json itself.
const F1DB_TURNS = {
  "albert-park": 14,
  bahrain: 15,
  baku: 20,
  barcelona: 14,
  cota: 20,
  hungaroring: 14,
  imola: 19,
  interlagos: 15,
  jeddah: 27,
  "las-vegas": 17,
  lusail: 16,
  madring: 22,
  "marina-bay": 19,
  "mexico-city": 17,
  miami: 19,
  monaco: 19,
  montreal: 14,
  monza: 11,
  "red-bull-ring": 10,
  sepang: 15,
  shanghai: 16,
  silverstone: 18,
  spa: 19,
  suzuka: 18,
  "yas-marina": 16,
  zandvoort: 14,
};

describe("the corners of data/corners.json", () => {
  it("cover every circuit with a race or a session", () => {
    // Neither has had one yet. A first session there needs corners, and the entry here goes.
    const without = ["istanbul", "portimao"];
    const missing = drawn.filter(({ circuit }) => !circuits[circuit] && !without.includes(circuit));
    expect(missing.map(({ file }) => file)).toEqual([]);
  });

  it("have the turn counts of f1db", () => {
    expect(
      Object.fromEntries(Object.entries(circuits).map(([c, { turns }]) => [c, turns])),
    ).toEqual(F1DB_TURNS);
  });

  it.each(Object.entries(circuits))("number every turn of %s once", (_, { turns, corners }) => {
    expect(numbers(corners.map(([label]) => ({ label })))).toEqual(upTo(turns));
  });

  // The places are metres along the outline, so a rebuilt outline moves them all.
  it.each(Object.entries(circuits))(
    "stand on the bends of today's outline of %s",
    (circuit, { length, corners }) => {
      const points = outlines.get(circuit)!;
      expect(Math.abs(pathLength(points) - length)).toBeLessThan(1);
      const map = trackMap(points, { start: 0, direction: 1 });
      for (const [label, metres] of corners) {
        expect(metres).toBeGreaterThanOrEqual(0);
        expect(metres).toBeLessThan(length);
        // The change of direction between the 50 m before the corner and the 50 m after it.
        const [a, b, c] = [-50, 0, 50].map((m) => map.place((metres + m) / length));
        const turn =
          Math.atan2(c![1] - b![1], c![0] - b![0]) - Math.atan2(b![1] - a![1], b![0] - a![0]);
        const degrees = Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn))) * (180 / Math.PI);
        // The middle of four slight lefts that the turn count takes as one corner.
        if (circuit === "las-vegas" && label === "13") continue;
        expect(degrees, `turn ${label}`).toBeGreaterThan(5);
      }
    },
  );

  it("follow each other round the lap from every start line", () => {
    for (const { file, circuit, track } of drawn) {
      if (!circuits[circuit]) continue;
      const at = lapCorners(circuits[circuit].corners, outlines.get(circuit)!, track).map(
        (c) => c.at,
      );
      expect(at, file).toEqual([...at].sort((a, b) => a - b));
      expect(new Set(at).size, file).toBe(at.length);
    }
  });

  it("are loaded by circuit, and none where there are none", async () => {
    expect(await loadCorners("monaco")).toEqual(circuits["monaco"]!.corners);
    expect(await loadCorners("istanbul")).toEqual([]);
  });

  describe("come with", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("a past race", async () => {
      expect((await loadReplay("2024-05"))!.corners).toEqual(circuits["shanghai"]!.corners);
    });

    it("a qualifying session", async () => {
      const file = readFileSync("public/data/quali/2024-08.json", "utf8");
      vi.stubGlobal("fetch", async () => new Response(file));
      const { corners } = await new QueryClient().fetchQuery(qualiQuery("2024-08"));
      expect(corners).toEqual(circuits["monaco"]!.corners);
    });
  });
});

describe("a corner's place on the lap", () => {
  // A square of 400 m: metres along it are easy to read.
  const square: [number, number][] = [
    [0, 0],
    [100, 0],
    [100, 100],
    [0, 100],
    [0, 0],
  ];

  it("counts from the start line in the direction of the cars", () => {
    const placed: [string, number][] = [["1", 100]];
    expect(lapCorners(placed, square, { start: 0, direction: 1 })[0]!.at).toBeCloseTo(0.25);
    expect(lapCorners(placed, square, { start: 0.5, direction: 1 })[0]!.at).toBeCloseTo(0.75);
    expect(lapCorners(placed, square, { start: 0.5, direction: -1 })[0]!.at).toBeCloseTo(0.25);
  });

  it("is the same point of the outline on the map", () => {
    for (const direction of [1, -1] as const) {
      const track = { start: 0.6, direction };
      const [corner] = lapCorners([["1", 100]], square, track);
      const [x, y] = trackMap(square, track).place(corner!.at);
      expect([x, y].map(Math.round)).toEqual([1000, 1000]); // the bottom right corner
    }
  });
});

describe("corner numbers on the map", () => {
  const PAD = 60;
  const maps = Object.entries(circuits).map(([circuit, { corners, turns }]) => {
    const { track } = drawn.find((d) => d.circuit === circuit)!;
    const points = outlines.get(circuit)!;
    return { circuit, turns, map: trackMap(points, track), on: lapCorners(corners, points, track) };
  });

  describe.each([34, 20])("at a text size of %i", (size) => {
    it.each(maps)("keep clear of the track and of each other: $circuit", ({ turns, map, on }) => {
      const labels = mapLabels(map, on, size, PAD);
      expect(numbers(labels)).toEqual(upTo(turns));

      const boxes = labels.map(({ label, x, y }) => {
        const [w, h] = [label.length * size * 0.58, size * 0.7];
        return { label, left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2 };
      });
      const away = (b: (typeof boxes)[number], [x, y]: [number, number]) =>
        Math.hypot(Math.max(b.left - x, 0, x - b.right), Math.max(b.top - y, 0, y - b.bottom));
      const line = Array.from({ length: 3000 }, (_, i) => map.place(i / 3000));
      const { x, y, angle } = startMark(map);
      const turned = (dx: number, dy: number): [number, number] => {
        const [cos, sin] = [Math.cos((angle * Math.PI) / 180), Math.sin((angle * Math.PI) / 180)];
        return [x + dx * cos - dy * sin, y + dx * sin + dy * cos];
      };
      for (const [i, box] of boxes.entries()) {
        // The track is drawn 16 units wide.
        expect(Math.min(...line.map((p) => away(box, p))), box.label).toBeGreaterThan(8);
        for (const p of [turned(4, 34), turned(22, 34), turned(40, 34)])
          expect(away(box, p), `${box.label} and the arrow`).toBeGreaterThan(2);
        expect(box.left).toBeGreaterThanOrEqual(-PAD);
        expect(box.top).toBeGreaterThanOrEqual(-PAD);
        expect(box.right).toBeLessThanOrEqual(map.width + PAD);
        expect(box.bottom).toBeLessThanOrEqual(map.height + PAD);
        // Read as the number of the corner it is closest to.
        const [first, last = first] = box.label.split("-").map(Number);
        const closest = on.reduce((a, b) =>
          away(box, map.place(b.at)) < away(box, map.place(a.at)) ? b : a,
        );
        const [turn] = closest.label.split("-").map(Number);
        expect(turn! >= first! && turn! <= last!, `${box.label} is at ${closest.label}`).toBe(true);
        for (const other of boxes.slice(i + 1))
          expect(
            box.right <= other.left ||
              other.right <= box.left ||
              box.bottom <= other.top ||
              other.bottom <= box.top,
            `${box.label} and ${other.label}`,
          ).toBe(true);
      }
    });
  });

  it("has none without corners", () => {
    expect(mapLabels(maps[0]!.map, [], 20, PAD)).toEqual([]);
  });
});

describe("corner numbers on the distance axis", () => {
  const corners: Corner[] = [
    { label: "1", at: 0.1 },
    { label: "2", at: 0.5 },
    { label: "3", at: 0.51 },
    { label: "4-5", at: 0.52 },
    { label: "6", at: 0.9 },
  ];

  it("share a label where there is no room, in the middle of theirs", () => {
    const labels = axisLabels(corners, (share) => share * 700, 10);
    expect(labels.map((l) => l.label)).toEqual(["1", "2-5", "6"]);
    expect(labels[1]!.x).toBeCloseTo(357);
  });

  it("stay on their own where there is room", () => {
    const labels = axisLabels(corners, (share) => share * 7000, 10);
    expect(labels.map((l) => l.label)).toEqual(["1", "2", "3", "4-5", "6"]);
  });

  it("never overlap, on any circuit", () => {
    for (const { circuit, track } of drawn) {
      if (!circuits[circuit]) continue;
      const on = lapCorners(circuits[circuit].corners, outlines.get(circuit)!, track);
      const labels = axisLabels(on, (share) => share * 700, 10);
      expect(numbers(labels), circuit).toEqual(upTo(circuits[circuit].turns));
      labels.slice(1).forEach((next, i) => {
        const last = labels[i]!;
        const widths = ((last.label.length + next.label.length) / 2) * 10 * 0.58;
        expect(next.x - last.x, `${circuit}: ${last.label} and ${next.label}`).toBeGreaterThan(
          widths,
        );
      });
    }
  });
});
