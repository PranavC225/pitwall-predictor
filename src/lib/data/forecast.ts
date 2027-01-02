import { z } from "zod";
import type { RoundTimes } from "./schedule";
import type { WeatherFile } from "./weekends";

// A race weekend's weather from Open-Meteo, free and without a key (docs/work/PRA-59-static-race-weekends.md, AC-10).
// Pure: scripts/weekend/weather.ts asks and stores.
const UNITS = {
  precipitation_probability: "%",
  temperature_2m: "°C",
  relative_humidity_2m: "%",
  wind_speed_10m: "km/h",
  // Open-Meteo has no track temperature; the bare ground's is the nearest thing to it. Some circuits have it for the
  // next week only, so a day can go without it until a later forecast.
  soil_temperature_0cm: "°C",
} as const;
type Value = keyof typeof UNITS;
const VALUES = Object.keys(UNITS) as Value[];
const NEEDED = VALUES.filter((v) => v !== "soil_temperature_0cm");

const HOUR = 3600;
/** How much of a day counts: from the session's start, long enough for a race with a stop. */
const SESSION = 3 * HOUR;

/** The past days are asked for too, so that a run on Sunday still has Friday. */
export const forecastUrl = ({ lat, lon }: Pick<RoundTimes, "lat" | "lon">): string =>
  `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&hourly=${VALUES.join(",")}` +
  "&past_days=3&forecast_days=16&timezone=GMT&timeformat=unixtime";

const column = z.array(z.number().nullable());
const answerShape = z.object({
  hourly_units: z.object({
    time: z.literal("unixtime"),
    precipitation_probability: z.literal(UNITS.precipitation_probability),
    temperature_2m: z.literal(UNITS.temperature_2m),
    relative_humidity_2m: z.literal(UNITS.relative_humidity_2m),
    wind_speed_10m: z.literal(UNITS.wind_speed_10m),
    soil_temperature_0cm: z.literal(UNITS.soil_temperature_0cm),
  }),
  hourly: z.object({
    time: z.array(z.number()),
    precipitation_probability: column,
    temperature_2m: column,
    relative_humidity_2m: column,
    wind_speed_10m: column,
    soil_temperature_0cm: column,
  }),
});

export const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
export const round = (value: number, decimals: number) => Number(value.toFixed(decimals));

/** The days of a race's weather, each with the session that it is for. */
export const sessionStarts = (times: RoundTimes) =>
  [
    ["friday", times.practice],
    ["saturday", times.qualifying],
    ["sunday", times.race],
  ] as const;

/**
 * The hours of a session that starts at this second, each by its end. Open-Meteo gives the rain of the hour before
 * each time, so a session has the hours that end after it starts.
 */
export function sessionHours(from: number): number[] {
  const ends: number[] = [];
  for (let end = (Math.floor(from / HOUR) + 1) * HOUR; end - HOUR < from + SESSION; end += HOUR)
    ends.push(end);
  return ends;
}

/**
 * The forecast for first practice, qualifying and the race: the wettest hour's chance of rain and the mean of the
 * rest. All three days or none, but for the ground's temperature: a weekend with a day missing says which one, and the
 * page keeps what it has.
 */
export function weekendForecast(
  answer: unknown,
  times: RoundTimes,
  now: Date,
): { weather: WeatherFile } | { missing: string } {
  const { hourly } = answerShape.parse(answer);
  for (const v of VALUES)
    if (hourly[v].length !== hourly.time.length)
      throw new Error(`Open-Meteo: ${hourly[v].length} of ${v} for ${hourly.time.length} hours`);

  const sessions: WeatherFile["sessions"] = [];
  for (const [session, start] of sessionStarts(times)) {
    const ends = sessionHours(Date.parse(start) / 1000).map((end) => hourly.time.indexOf(end));
    const of = (v: Value) => ends.flatMap((i) => hourly[v][i] ?? []);
    if (NEEDED.some((v) => of(v).length < ends.length))
      return { missing: `no forecast yet for ${session}, ${start}` };
    const ground = of("soil_temperature_0cm");
    sessions.push({
      session,
      rain_prob: round(Math.max(...of("precipitation_probability")) / 100, 2),
      air_temp_c: round(mean(of("temperature_2m")), 1),
      track_temp_c: ground.length < ends.length ? null : round(mean(ground), 1),
      wind_kph: round(mean(of("wind_speed_10m")), 0),
      humidity: round(mean(of("relative_humidity_2m")) / 100, 2),
    });
  }
  return { weather: { fetched_at: now.toISOString(), source: "open-meteo", sessions } };
}
