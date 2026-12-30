// Stores the weather forecast of one race weekend for the static site, from Open-Meteo: free, without a key. Runs in
// the dev container:
//   docker compose run --rm dev bun scripts/weekend/weather.ts --round N [--dry-run] [--now TIME]
// The forecast reaches 16 days. Before all three days are in it, this stores nothing and exits 75: try again later.
// The track temperature is the forecast for bare ground, the nearest thing Open-Meteo has.
import { readFileSync } from "node:fs";
import { forecastUrl, weekendForecast } from "../../src/lib/data/forecast";
import { parseSchedule, timesOf } from "../../src/lib/data/schedule";
import { STORE_PATHS } from "../../src/lib/data/weekend-store";
import { main, NOT_OUT_YET, readRun, SEASON, storeMade } from "./run";

const { refuse, ...run } = readRun("weather.ts --round N [--dry-run] [--now TIME]");
if (run.files.length > 0) refuse(`${run.files.join(" ")}: takes no files`);

await main(async () => {
  const schedule = parseSchedule(JSON.parse(readFileSync(STORE_PATHS.schedule, "utf8")));
  const times = timesOf(schedule, SEASON, run.round);
  const res = await fetch(forecastUrl(times), { headers: { "User-Agent": "f1-weather/1.0" } });
  if (!res.ok) throw new Error(`Open-Meteo -> HTTP ${res.status}`);
  const forecast = weekendForecast(await res.json(), times, run.now);
  if ("missing" in forecast) {
    console.error(`round ${run.round}: ${forecast.missing}`);
    process.exit(NOT_OUT_YET);
  }
  for (const s of forecast.weather.sessions)
    console.log(
      `${s.session}: rain ${Math.round(s.rain_prob * 100)}%, air ${s.air_temp_c}, ground ${s.track_temp_c}`,
    );
  storeMade(run, forecast);
});
