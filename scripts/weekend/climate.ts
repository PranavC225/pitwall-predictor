// Works out the usual weather of each race of the season, from ten years of Open-Meteo's archive: free, without a key.
// The site shows it until there is a forecast. Run by hand when the calendar or the sessions' times change, in the dev
// container:
//   docker compose run --rm dev bun scripts/weekend/climate.ts
// It asks for each round and year, 240 small answers, and writes data/climate/<season>.json only when it has all.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CLIMATE } from "../../src/lib/climate-years";
import { climateUrls, parseClimate, usualWeather } from "../../src/lib/data/climate";
import { EXPORT_PATHS } from "../../src/lib/data/export-files";
import { parseSchedule } from "../../src/lib/data/schedule";
import { main, SEASON } from "./run";

const ROUNDS_AT_ONCE = 4;

async function ask(url: string): Promise<unknown> {
  const res = await fetch(url, {
    headers: { "User-Agent": "f1-weather/1.0" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok)
    throw new Error(`Open-Meteo -> HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

await main(async () => {
  const file = `data/schedule/${SEASON}.json`;
  const { rounds } = parseSchedule(JSON.parse(readFileSync(file, "utf8")));
  const circuits: Record<string, ReturnType<typeof usualWeather>> = {};
  const waiting = [...rounds];
  const work = async () => {
    for (let times = waiting.shift(); times; times = waiting.shift()) {
      const answers: unknown[] = [];
      for (const url of climateUrls(times)) answers.push(await ask(url));
      circuits[times.slug] = usualWeather(answers, times);
    }
  };
  await Promise.all(Array.from({ length: ROUNDS_AT_ONCE }, work));

  const climate = parseClimate({
    season: SEASON,
    source: "open-meteo",
    fetched_at: new Date().toISOString().replace(/\.\d+/, ""),
    ...CLIMATE,
    circuits: Object.fromEntries(rounds.map(({ slug }) => [slug, circuits[slug]])),
  });
  mkdirSync(path.dirname(EXPORT_PATHS.climate), { recursive: true });
  writeFileSync(EXPORT_PATHS.climate, JSON.stringify(climate, null, 2) + "\n");
  for (const [slug, sessions] of Object.entries(climate.circuits))
    console.log(
      `${slug}: ${sessions.map((s) => `rain ${Math.round(s.rain_prob * 100)}%, ${s.air_temp_c}°, ${s.wind_kph} km/h`).join(" | ")}`,
    );
});
