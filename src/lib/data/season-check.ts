import { csvRows } from "./csv";
import type { JolpicaRace } from "./schedule";

// Our calendar and line-up of a season against Jolpica's, for scripts/weekend/check-season.ts. Both were written by
// hand before Jolpica had the season, and the collector and the model join on their round numbers and ids
// (docs/work/PRA-59-static-race-weekends.md, AC-14).

/** Undefined is what Jolpica has not published yet. */
export type SeasonRace = {
  round: number;
  name: string;
  circuit_id: string;
  start_date: string | undefined;
  race_date: string;
  is_sprint: boolean | undefined;
};
export type SeasonDriver = {
  driver_id: string;
  name: string;
  code: string | undefined;
  number: number | undefined;
  /** Constructor ids. Ours has one; Jolpica has every team the driver has been in this season, or none yet. */
  teams: string[];
};
/** A driver in Jolpica's answers. */
export type JolpicaDriver = {
  driverId: string;
  code?: string;
  permanentNumber?: string;
  givenName: string;
  familyName: string;
};
export type Comparison = {
  differences: string[];
  /** What could not be compared because Jolpica does not have it yet, with how often: "team (3)". */
  missing: string[];
  /** Drivers only Jolpica has. */
  extra: string[];
  /** Drivers whom Jolpica has in several teams: it lists all of a season's teams and not which one is current. */
  several: string[];
};

export const jolpicaRaces = (races: JolpicaRace[]): SeasonRace[] =>
  races.map((r) => ({
    round: Number(r.round),
    name: r.raceName,
    circuit_id: r.Circuit.circuitId,
    start_date: r.FirstPractice?.date,
    race_date: r.date,
    // The key is there on sprint weekends only, so without any session it says nothing.
    is_sprint: r.FirstPractice || r.Sprint ? r.Sprint !== undefined : undefined,
  }));

/** `teams` are the constructor ids whose lists have the driver. */
export const jolpicaDriver = (d: JolpicaDriver, teams: string[]): SeasonDriver => ({
  driver_id: d.driverId,
  name: `${d.givenName} ${d.familyName}`,
  code: d.code,
  number: d.permanentNumber === undefined ? undefined : Number(d.permanentNumber),
  teams,
});

/** actors/f1-model/lineup_<season>.csv */
export const parseLineup = (csv: string): SeasonDriver[] =>
  csvRows(csv, "line-up").map((cell) => ({
    driver_id: cell("driver_id"),
    name: cell("full_name"),
    code: cell("driver_code"),
    number: Number(cell("driver_number")),
    teams: [cell("constructor_id")],
  }));

const words = (name: string): string[] =>
  name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[\s-]+/);
/** "Kimi Antonelli" is Jolpica's "Andrea Kimi Antonelli". */
const sameName = (ours: string, theirs: string): boolean => {
  const all = words(theirs);
  return words(ours).every((w) => all.includes(w));
};

/** Collects what one comparison finds. */
function findings() {
  const differences: string[] = [];
  const counts = new Map<string, number>();
  return {
    differences,
    compare<T>(who: string, what: string, ours: T, theirs: T | undefined, same = ours === theirs) {
      if (theirs === undefined) counts.set(what, (counts.get(what) ?? 0) + 1);
      else if (!same) differences.push(`${who}: ${what} ${ours}, Jolpica ${theirs}`);
    },
    missing: () => [...counts].map(([what, n]) => `${what} (${n})`),
  };
}

const yes = (is: boolean | undefined) => (is === undefined ? undefined : is ? "yes" : "no");

/** Races are matched by circuit, so that one cancelled race is one difference and not a season of them. */
export function compareRaces(ours: SeasonRace[], theirs: SeasonRace[]): Comparison {
  const { differences, compare, missing } = findings();
  const left = new Set(theirs);
  for (const race of ours) {
    const who = `round ${race.round}, ${race.name}`;
    const there = [...left].filter((r) => r.circuit_id === race.circuit_id);
    const found = there.find((r) => r.round === race.round) ?? there[0];
    if (!found) {
      differences.push(`${who}: Jolpica has no race at ${race.circuit_id}`);
      continue;
    }
    left.delete(found);
    compare(who, "round", race.round, found.round);
    compare(who, "name", race.name, found.name, sameName(race.name, found.name));
    compare(who, "first day", race.start_date, found.start_date);
    compare(who, "race date", race.race_date, found.race_date);
    compare(who, "sprint", yes(race.is_sprint), yes(found.is_sprint));
  }
  for (const r of left)
    differences.push(
      `Jolpica's round ${r.round}, ${r.name}, at ${r.circuit_id} on ${r.race_date}: not in the calendar`,
    );
  return { differences, missing: missing(), extra: [], several: [] };
}

export function compareDrivers(ours: SeasonDriver[], theirs: SeasonDriver[]): Comparison {
  const { differences, compare, missing } = findings();
  const several: string[] = [];
  const left = new Set(theirs);
  for (const driver of ours) {
    const who = driver.name;
    const found = theirs.find((d) => d.driver_id === driver.driver_id);
    if (!found) {
      const alike = [...left].find((d) => d.code === driver.code);
      if (alike) left.delete(alike);
      differences.push(
        `${who}: Jolpica has no driver_id ${driver.driver_id}` +
          (alike ? `; its ${driver.code} is ${alike.driver_id}, ${alike.name}` : ""),
      );
      continue;
    }
    left.delete(found);
    const teams = found.teams.length ? found.teams.join(" and ") : undefined;
    const inTeam = driver.teams.every((t) => found.teams.includes(t));
    compare(who, "name", driver.name, found.name, sameName(driver.name, found.name));
    compare(who, "code", driver.code, found.code);
    compare(who, "number", driver.number, found.number);
    compare(who, "team", driver.teams.join(" and "), teams, inTeam);
    if (inTeam && found.teams.length > 1)
      several.push(`${who} (${teams}, here ${driver.teams.join(" and ")})`);
  }
  const extra = [...left].map((d) => `${d.name} (${[d.driver_id, ...d.teams].join(", ")})`);
  return { differences, missing: missing(), extra, several };
}

/** The differences for the teams that do not have two drivers in the line-up. `teams` are Jolpica's. */
export const compareTeams = (ours: SeasonDriver[], teams: string[]): string[] =>
  teams
    .map((team) => ({ team, n: ours.filter((d) => d.teams.includes(team)).length }))
    .filter(({ n }) => n !== 2)
    .map(({ team, n }) => `${team}: ${n} driver${n === 1 ? "" : "s"} in the line-up, not 2`);

/** The lines to print. `what` is "calendar", `theirs` is "23 races". */
export function comparisonText(what: string, theirs: string, c: Comparison): string {
  const n = c.differences.length;
  const partly = c.missing.length ? ", as far as it could be compared" : "";
  const result = n ? `${n} difference${n === 1 ? "" : "s"} from` : "the same as";
  return [
    `${what}: ${result} Jolpica's (${theirs})${partly}`,
    ...c.differences,
    ...(c.missing.length ? [`Jolpica does not have yet: ${c.missing.join(", ")}`] : []),
    ...(c.extra.length
      ? [
          "Jolpica also has, which is normal for reserves and practice drivers: " +
            c.extra.join(", "),
        ]
      : []),
    ...(c.several.length ? [`Check which team is the current one: ${c.several.join(", ")}`] : []),
  ].join("\n  ");
}
