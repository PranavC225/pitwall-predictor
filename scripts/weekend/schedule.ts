// Writes data/schedule/<season>.json: when each round's sessions run, which the weekend scripts need to know what is
// due and when a race has started. A round Jolpica has published times for gets those; the others are estimated from
// the last race at their circuit (src/lib/data/schedule.ts). race-week.sh and after-quali.sh run it, so that published
// times replace the estimates. Time zones come from Open-Meteo. Runs in the dev container:
//   docker compose run --rm dev bun scripts/weekend/schedule.ts
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  newestRaces,
  parseCalendar,
  parseSchedule,
  roundTimes,
  type JolpicaRace,
} from "../../src/lib/data/schedule";

const SEASON = 2027;
const OLDEST = 2018;
const FILE = `data/schedule/${SEASON}.json`;

const getJson = async <T>(url: string): Promise<T> => {
  const res = await fetch(url, { headers: { "User-Agent": "f1-schedule/1.0" } });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return (await res.json()) as T;
};

const calendar = parseCalendar(readFileSync(`actors/f1-model/calendar_${SEASON}.csv`, "utf8"));
const seasons = Array.from({ length: SEASON - OLDEST + 1 }, (_, i) => SEASON - i);
const found = await newestRaces(calendar, seasons, async (season) => {
  const body = await getJson<{ MRData: { RaceTable: { Races: JolpicaRace[] } } }>(
    `https://api.jolpi.ca/ergast/f1/${season}.json?limit=100`,
  );
  return body.MRData.RaceTable.Races;
});
const races = calendar.flatMap((r) => {
  const from = found.get(r.circuit_id);
  return from ? [{ ...r, from }] : [];
});

const places = await getJson<{ timezone: string }[]>(
  "https://api.open-meteo.com/v1/forecast?timezone=auto&forecast_days=1&daily=sunrise" +
    `&latitude=${races.map((r) => r.from.Circuit.Location.lat).join(",")}` +
    `&longitude=${races.map((r) => r.from.Circuit.Location.long).join(",")}`,
);
const schedule = parseSchedule({
  season: SEASON,
  rounds: races.map((r, i) => roundTimes(r, r.from, places[i]?.timezone ?? "")),
});

const text = JSON.stringify(schedule, null, 2) + "\n";
const changed = !existsSync(FILE) || readFileSync(FILE, "utf8") !== text;
if (changed) {
  mkdirSync(path.dirname(FILE), { recursive: true });
  writeFileSync(FILE, text);
}
const estimates = schedule.rounds.filter((r) => r.source !== "jolpica").length;
console.log(
  `${FILE} ${changed ? "written" : "unchanged"}: ${schedule.rounds.length} rounds, ` +
    `${estimates} of them estimates because Jolpica has no ${SEASON} times for them yet`,
);
