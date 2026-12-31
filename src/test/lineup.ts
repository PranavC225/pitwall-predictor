// The 2027 season line-up (actors/f1-model/lineup_2027.csv), by driver code.
import type { LineupDriver } from "@/lib/lineup-core";

const PAIRS: [string, string][] = [
  ["COL", "Alpine"],
  ["GAS", "Alpine"],
  ["ALO", "Aston Martin"],
  ["STR", "Aston Martin"],
  ["BOR", "Audi"],
  ["HUL", "Audi"],
  ["BOT", "Cadillac"],
  ["PER", "Cadillac"],
  ["HAM", "Ferrari"],
  ["LEC", "Ferrari"],
  ["BEA", "Haas F1 Team"],
  ["CAM", "Haas F1 Team"],
  ["NOR", "McLaren"],
  ["PIA", "McLaren"],
  ["ANT", "Mercedes"],
  ["RUS", "Mercedes"],
  ["LAW", "Racing Bulls"],
  ["LIN", "Racing Bulls"],
  ["HAD", "Red Bull Racing"],
  ["VER", "Red Bull Racing"],
  ["ALB", "Williams"],
  ["SAI", "Williams"],
];
export const LINEUP_TEAMS: LineupDriver[] = PAIRS.map(([code, team]) => ({ code, team })).sort(
  (a, b) => a.code.localeCompare(b.code),
);
/** The 22 codes, alphabetical. */
export const LINEUP = LINEUP_TEAMS.map((d) => d.code);
/** Hirakawa standing in at Haas, as in the contracts' example. */
export const HIR = {
  driver_code: "HIR",
  full_name: "Ryo Hirakawa",
  team: "Haas F1 Team",
  driver_number: 50,
};
/** Lawson (Racing Bulls) and Hadjar (Red Bull Racing) in each other's cars. */
export const SWAPPED = [
  { driver_code: "HAD", full_name: "Isack Hadjar", team: "Racing Bulls", driver_number: 6 },
  { driver_code: "LAW", full_name: "Liam Lawson", team: "Red Bull Racing", driver_number: 30 },
];
