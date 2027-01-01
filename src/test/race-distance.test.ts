import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { withRaceLaps, type ExportTables } from "@/lib/data/export";
import { EXPORT_PATHS } from "@/lib/data/export-files";
import { parseCalendar } from "@/lib/data/schedule";

// A race is the fewest whole laps that exceed its distance: 305 km until 2026, 290 km in 2027 (docs/SPEC.md).
const csv = readFileSync(EXPORT_PATHS.calendar, "utf8");
const calendar = parseCalendar(csv);
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const before: ExportTables["circuits"] = json(`${EXPORT_PATHS.backup}/circuits.json`);
const published: ExportTables["circuits"] = json(`${EXPORT_PATHS.out}/circuits.json`);

/** How far the start line is ahead of the finish line, where it decides the count: official km of 2026 races. */
const AHEAD_KM: Record<string, number> = { jeddah: 0.25, suzuka: 0.3 };
const fewestLaps = (slug: string, lengthKm: number, distanceKm: number) =>
  Math.floor((distanceKm + (AHEAD_KM[slug] ?? 0)) / lengthKm) + 1;

describe("the lap counts of the 2027 races", () => {
  it.each(calendar.map((r) => [r.slug, r.laps] as const))(
    "%s: %i laps, the fewest over 290 km",
    (slug, laps) => {
      const circuit = before.find((c) => c.slug === slug)!;
      if (slug === "monaco") return expect(laps).toBe(circuit.laps); // the 260 km exception stays
      expect(laps).toBe(fewestLaps(slug, circuit.length_km, 290));
      // The same rule gives the count of a 305 km race, so it can be trusted for the new distance.
      expect(circuit.laps).toBe(fewestLaps(slug, circuit.length_km, 305));
    },
  );

  it("are what the site shows, and nothing else of a circuit changes", () => {
    const laps = new Map(calendar.map((r) => [r.slug, r.laps]));
    expect(published.map((c) => [c.slug, c.laps])).toEqual(
      before.map((c) => [c.slug, laps.get(c.slug)]),
    );
    expect(withRaceLaps(before, calendar).map((c) => ({ ...c, laps: 0 }))).toEqual(
      before.map((c) => ({ ...c, laps: 0 })),
    );
  });

  it("must be there for every circuit, as whole numbers", () => {
    expect(() => withRaceLaps(before, calendar.slice(1))).toThrow(/no laps for circuit bahrain/);
    expect(() => parseCalendar(csv.replace(/,54\n/, ",\n"))).toThrow(/laps/);
  });
});
