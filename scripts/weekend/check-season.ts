// Compares the season's calendar and line-up (actors/f1-model/calendar_<season>.csv, lineup_<season>.csv) with
// Jolpica's and lists every difference. Changes nothing: docs/RUNBOOK.md says what to correct. Runs in the dev
// container:
//   docker compose run --rm dev bun scripts/weekend/check-season.ts
// Exits 0 when both are the same, 1 when something differs, 75 when Jolpica does not have all of it yet.
import { readFileSync } from "node:fs";
import { parseCalendar, type JolpicaRace } from "../../src/lib/data/schedule";
import {
  compareDrivers,
  compareRaces,
  compareTeams,
  comparisonText,
  jolpicaDriver,
  jolpicaRaces,
  parseLineup,
  type Comparison,
  type JolpicaDriver,
} from "../../src/lib/data/season-check";
import { main, NOT_OUT_YET, SEASON } from "./run";

const API = `https://api.jolpi.ca/ergast/f1/${SEASON}`;
// Jolpica allows 4 requests a second.
const PAUSE_MS = Number(process.env["PAUSE_MS"] ?? 500);

type Lists = {
  RaceTable?: { Races: JolpicaRace[] };
  DriverTable?: { Drivers: JolpicaDriver[] };
  ConstructorTable?: { Constructors: { constructorId: string }[] };
};
async function ask<T>(list: string, pick: (lists: Lists) => T[] | undefined): Promise<T[]> {
  const url = `${API}/${list}.json?limit=100`;
  const res = await fetch(url, {
    headers: { "User-Agent": "f1-schedule/1.0" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  const { MRData } = (await res.json()) as { MRData: Lists & { total: string } };
  const found = pick(MRData) ?? [];
  if (found.length !== Number(MRData.total))
    throw new Error(`${url} sent ${found.length} of ${MRData.total}`);
  await Bun.sleep(PAUSE_MS);
  return found;
}

async function theirLineup() {
  const drivers = await ask("drivers", (l) => l.DriverTable?.Drivers);
  const constructors = drivers.length
    ? await ask("constructors", (l) => l.ConstructorTable?.Constructors)
    : [];
  const teams = new Map<string, string[]>();
  for (const { constructorId } of constructors)
    for (const { driverId } of await ask(
      `constructors/${constructorId}/drivers`,
      (l) => l.DriverTable?.Drivers,
    ))
      teams.set(driverId, [...(teams.get(driverId) ?? []), constructorId]);
  return {
    drivers: drivers.map((d) => jolpicaDriver(d, teams.get(d.driverId) ?? [])),
    teams: constructors.map((c) => c.constructorId),
  };
}

const ours = (file: string) => readFileSync(`actors/f1-model/${file}_${SEASON}.csv`, "utf8");
/** Prints one comparison and gives the exit code it asks for. */
function report<T>(what: string, items: string, theirs: T[], compare: (theirs: T[]) => Comparison) {
  if (!theirs.length) {
    console.log(`${what}: not compared, Jolpica has no ${SEASON} ${items} yet`);
    return NOT_OUT_YET;
  }
  const found = compare(theirs);
  console.log(comparisonText(what, `${theirs.length} ${items}`, found));
  return found.differences.length ? 1 : found.missing.length ? NOT_OUT_YET : 0;
}

if (process.argv.length > 2) {
  console.error("usage: check-season.ts");
  process.exit(2);
}
await main(async () => {
  const races = jolpicaRaces(await ask("races", (l) => l.RaceTable?.Races));
  const { drivers, teams } = await theirLineup();
  const codes = [
    report("calendar", "races", races, (t) => compareRaces(parseCalendar(ours("calendar")), t)),
    report("line-up", "drivers", drivers, (t) => {
      const lineup = parseLineup(ours("lineup"));
      const found = compareDrivers(lineup, t);
      return { ...found, differences: [...compareTeams(lineup, teams), ...found.differences] };
    }),
  ];
  process.exit(codes.includes(1) ? 1 : Math.max(...codes));
});
