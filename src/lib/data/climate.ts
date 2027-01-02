import { z } from "zod";
import { CLIMATE } from "@/lib/climate-years";
import { mean, round, sessionHours, sessionStarts } from "./forecast";
import type { RoundTimes } from "./schedule";
import { weatherSessions, type WeatherFile } from "./weekends";

// What the weather usually is at a race's place, date and hours, from Open-Meteo's archive: free and without a key
// (docs/work/PRA-69-real-climate.md). The site shows it until there is a forecast, so it measures the same things.
// Pure: scripts/weekend/climate.ts asks and stores.
const UNITS = {
  precipitation: "mm",
  temperature_2m: "°C",
  relative_humidity_2m: "%",
  wind_speed_10m: "km/h",
} as const;
type Value = keyof typeof UNITS;
const VALUES = Object.keys(UNITS) as Value[];

/** Open-Meteo's chance of rain is the chance of more than this in an hour. */
const WET_MM = 0.1;
const DAY = 24 * 3600;

const climateFile = z.strictObject({
  season: z.number().int(),
  source: z.literal("open-meteo"),
  fetched_at: z.iso.datetime({ offset: false }),
  from: z.literal(CLIMATE.from),
  to: z.literal(CLIMATE.to),
  days: z.literal(CLIMATE.days),
  circuits: z.record(z.string(), weatherSessions),
});
export type ClimateFile = z.infer<typeof climateFile>;
export const parseClimate = (body: unknown): ClimateFile => climateFile.parse(body);

/** The session's start in another year, some days off its date, in seconds. */
function startIn(year: number, start: string, offset: number): number {
  const at = new Date(start);
  at.setUTCFullYear(year);
  return at.getTime() / 1000 + offset * DAY;
}

const YEARS = Array.from({ length: CLIMATE.to - CLIMATE.from + 1 }, (_, i) => CLIMATE.from + i);
const OFFSETS = Array.from({ length: 2 * CLIMATE.days + 1 }, (_, i) => i - CLIMATE.days);

/** One request for each year: the days around the weekend only. */
export function climateUrls(times: RoundTimes): string[] {
  const date = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);
  return YEARS.map((year) => {
    const first = startIn(year, times.practice, -CLIMATE.days);
    const last = sessionHours(startIn(year, times.race, CLIMATE.days)).at(-1) ?? first;
    return (
      `https://archive-api.open-meteo.com/v1/archive?latitude=${times.lat}&longitude=${times.lon}` +
      `&start_date=${date(first)}&end_date=${date(last)}&hourly=${VALUES.join(",")}` +
      "&timezone=GMT&timeformat=unixtime"
    );
  });
}

const column = z.array(z.number().nullable());
const answerShape = z.object({
  hourly_units: z.object({
    time: z.literal("unixtime"),
    precipitation: z.literal(UNITS.precipitation),
    temperature_2m: z.literal(UNITS.temperature_2m),
    relative_humidity_2m: z.literal(UNITS.relative_humidity_2m),
    wind_speed_10m: z.literal(UNITS.wind_speed_10m),
  }),
  hourly: z.object({
    time: z.array(z.number()),
    precipitation: column,
    temperature_2m: column,
    relative_humidity_2m: column,
    wind_speed_10m: column,
  }),
});

/**
 * The usual weather of first practice, qualifying and the race: the share of days with rain in the wettest of the
 * session's hours, and the mean of the rest. The archive has no track temperature.
 */
export function usualWeather(answers: unknown[], times: RoundTimes): WeatherFile["sessions"] {
  const hours = new Map<number, Record<Value, number | null | undefined>>();
  for (const answer of answers) {
    const { hourly } = answerShape.parse(answer);
    hourly.time.forEach((at, i) =>
      hours.set(at, {
        precipitation: hourly.precipitation[i],
        temperature_2m: hourly.temperature_2m[i],
        relative_humidity_2m: hourly.relative_humidity_2m[i],
        wind_speed_10m: hourly.wind_speed_10m[i],
      }),
    );
  }
  const valueAt = (v: Value, at: number): number => {
    const value = hours.get(at)?.[v];
    if (value === undefined || value === null)
      throw new Error(
        `Open-Meteo: no ${v} for ${times.slug}, ${new Date(at * 1000).toISOString()}`,
      );
    return value;
  };

  return sessionStarts(times).map(([session, start]) => {
    const days = YEARS.flatMap((year) =>
      OFFSETS.map((offset) => sessionHours(startIn(year, start, offset))),
    );
    const all = (v: Value) => days.flatMap((ends) => ends.map((at) => valueAt(v, at)));
    // Every day has the same hours of the clock, so the first day's stand for all.
    const wet = (days[0] ?? []).map((_, hour) =>
      mean(
        days.map((ends) => (valueAt("precipitation", ends[hour] ?? Number.NaN) > WET_MM ? 1 : 0)),
      ),
    );
    return {
      session,
      rain_prob: round(Math.max(...wet), 2),
      air_temp_c: round(mean(all("temperature_2m")), 1),
      track_temp_c: null,
      wind_kph: round(mean(all("wind_speed_10m")), 0),
      humidity: round(mean(all("relative_humidity_2m")) / 100, 2),
    };
  });
}
