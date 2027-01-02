import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { withRaceLaps, withTracks, type ExportTables } from "@/lib/data/export";
import { EXPORT_PATHS } from "@/lib/data/export-files";
import { parseCalendar } from "@/lib/data/schedule";
import { closingGap, outlinePoints, pathLength, project, type Track } from "@/lib/tracks";

// The circuit outlines (docs/MIGRATION.md, step 5) and the 2027 circuits of the backup (step 1).
const TRACKS = path.resolve("data/tracks");
const BACKUP = path.resolve("data/app-export/2026-12-18");
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const circuits = (): ExportTables["circuits"] =>
  existsSync(BACKUP) ? json(path.join(BACKUP, "circuits.json")) : [];
const track = (slug: string): Track => json(path.join(TRACKS, `${slug}.json`));
const sources = () =>
  json(path.join(TRACKS, "sources.json")) as { commit: string; circuits: Record<string, string> };

describe("track geometry", () => {
  it("projects to metres around the centre, north up", () => {
    // 0.001° of latitude is about 111 m; at 60°N, 0.002° of longitude is about the same.
    const pts = project([
      [10, 60],
      [10.002, 60],
      [10.002, 60.001],
      [10, 60.001],
    ]);
    expect(pts[1]![0] - pts[0]![0]).toBeCloseTo(111.4, 0);
    expect(pts[2]![1] - pts[1]![1]).toBeCloseTo(111.2, 0);
  });

  it("draws outline_points in a 100-unit box without the closing point", () => {
    const square: [number, number][] = [
      [0, 0],
      [200, 0],
      [200, 100],
      [0, 100],
      [0, 0],
    ];
    expect(closingGap(square)).toBe(0);
    expect(pathLength(square)).toBe(600);
    // 200 m wide, so 0.5 units a metre; the south edge (y = 0) is drawn at the bottom.
    expect(outlinePoints(square)).toBe("0.0,50.0 100.0,50.0 100.0,0.0 0.0,0.0");
  });
});

describe.skipIf(!existsSync(TRACKS) || !existsSync(BACKUP))("the 2027 circuit outlines", () => {
  it("has one outline per 2027 circuit, from the pinned bacinger/f1-circuits commit", () => {
    const slugs = circuits()
      .map((c) => c.slug)
      .sort();
    expect(slugs).toHaveLength(24);
    expect(Object.keys(sources().circuits).sort()).toEqual(slugs);
    const files = readdirSync(TRACKS).filter((f) => f.endsWith(".json") && f !== "sources.json");
    expect(files.map((f) => f.replace(/\.json$/, "")).sort()).toEqual(slugs);
    for (const slug of slugs) {
      const t = track(slug);
      expect(t.slug).toBe(slug);
      expect(t.source).toEqual({
        repo: "bacinger/f1-circuits",
        commit: sources().commit,
        id: sources().circuits[slug],
        license: "MIT",
      });
    }
  });

  it.each(circuits().map((c) => [c.slug, c.length_km] as const))(
    "%s is a closed outline of the circuit's length",
    (slug, lengthKm) => {
      const t = track(slug);
      expect(t.points.length).toBeGreaterThanOrEqual(50);
      expect(closingGap(t.points)).toBe(0);
      // No straight jump bridging a hole in the outline: the longest segment on the 2027 calendar is the Las Vegas
      // Strip's 860 m.
      for (let i = 1; i < t.points.length; i++)
        expect(pathLength([t.points[i - 1]!, t.points[i]!])).toBeLessThan(1000);
      expect(t.length_m).toBe(Math.round(pathLength(t.points)));
      expect(Math.abs(t.length_m / (lengthKm * 1000) - 1)).toBeLessThan(0.02);
    },
  );

  it("keeps the MIT notice beside the outlines and with the site", () => {
    const notice = readFileSync(path.join(TRACKS, "LICENSE-f1-circuits.md"), "utf8");
    expect(notice).toContain("Copyright (c) 2019-2025 Tomislav Bacinger");
    expect(notice).toContain("Permission is hereby granted, free of charge");
    expect(readFileSync(path.resolve("public/licenses/f1-circuits.txt"), "utf8")).toBe(notice);
  });

  it("is what public/data/circuits.json draws", () => {
    const tracks = new Map(circuits().map((c) => [c.slug, track(c.slug)]));
    const published = json(path.resolve("public/data/circuits.json"));
    const calendar = parseCalendar(readFileSync(EXPORT_PATHS.calendar, "utf8"));
    // The rain chance comes from data/climate/, which static-export.test.ts covers.
    const dry = (rows: ExportTables["circuits"]) =>
      rows.map((c) => ({ ...c, rain_prob_base: null }));
    expect(dry(published)).toEqual(dry(withRaceLaps(withTracks(circuits(), tracks), calendar)));
    expect(() => withTracks(circuits(), new Map())).toThrow(/no track for circuit/);
  });
});

describe("the outlines of circuits raced in 2023-2026 but not in 2027", () => {
  const past = () =>
    (json(path.join(TRACKS, "sources.json")) as { past: Record<string, string> }).past;

  it("keeps them apart from the 2027 circuits, from the same commit", () => {
    expect(Object.keys(past()).sort()).toEqual(["barcelona", "imola", "sepang", "zandvoort"]);
    expect(Object.keys(sources().circuits)).not.toContain("barcelona");
    expect(readdirSync(path.join(TRACKS, "past")).sort()).toEqual(
      Object.keys(past())
        .map((slug) => `${slug}.json`)
        .sort(),
    );
  });

  it.each([
    ["barcelona", 4657],
    ["imola", 4909],
    ["sepang", 5543],
    ["zandvoort", 4259],
  ])("%s is a closed outline of the circuit's length", (slug, length) => {
    const t: Track = json(path.join(TRACKS, "past", `${slug}.json`));
    expect(t.source).toEqual({
      repo: "bacinger/f1-circuits",
      commit: sources().commit,
      id: past()[slug],
      license: "MIT",
    });
    expect(closingGap(t.points)).toBeLessThan(1);
    expect(Math.abs(pathLength(t.points) / length - 1)).toBeLessThan(0.03);
  });
});
