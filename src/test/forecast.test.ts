import { describe, expect, it } from "vitest";
import { forecastUrl, weekendForecast } from "@/lib/data/forecast";
import type { RoundTimes } from "@/lib/data/schedule";

// AC-10 of docs/work/PRA-59-static-race-weekends.md: the forecast of a race's three days, or nothing.
const times: RoundTimes = {
  round: 1,
  slug: "bahrain",
  lat: 26.0325,
  lon: 50.5106,
  timezone: "Asia/Bahrain",
  practice: "2027-03-12T11:30:00Z",
  qualifying: "2027-03-13T15:00:00Z",
  race: "2027-03-14T15:00:00Z",
  source: "jolpica",
};
const now = new Date("2027-03-11T09:00:00Z");
const HOUR = 3600;
const FIRST = Date.parse("2027-03-08T00:00:00Z") / 1000;
const UNITS = {
  time: "unixtime",
  precipitation_probability: "%",
  temperature_2m: "°C",
  relative_humidity_2m: "%",
  wind_speed_10m: "km/h",
  soil_temperature_0cm: "°C",
};

type Hourly = Record<string, (number | null)[]>;
/** Nineteen days of the same weather, as Open-Meteo answers, with some hours changed. */
function answer(change: (hourly: Hourly, at: (iso: string) => number) => void = () => {}) {
  const time = Array.from({ length: 19 * 24 }, (_, i) => FIRST + i * HOUR);
  const all = (v: number) => time.map((): number | null => v);
  const hourly: Hourly = {
    time,
    precipitation_probability: all(0),
    temperature_2m: all(25),
    relative_humidity_2m: all(50),
    wind_speed_10m: all(10),
    soil_temperature_0cm: all(35),
  };
  change(hourly, (iso) => time.indexOf(Date.parse(iso) / 1000));
  return { utc_offset_seconds: 0, hourly_units: UNITS, hourly };
}
const session = (result: ReturnType<typeof weekendForecast>, name: string) => {
  if (!("weather" in result)) throw new Error(result.missing);
  return result.weather.sessions.find((s) => s.session === name);
};

describe("a race weekend's forecast", () => {
  it("asks for the hours at the circuit, the days just gone included", () => {
    const url = new URL(forecastUrl(times));
    expect(url.origin + url.pathname).toBe("https://api.open-meteo.com/v1/forecast");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      latitude: "26.0325",
      longitude: "50.5106",
      hourly:
        "precipitation_probability,temperature_2m,relative_humidity_2m,wind_speed_10m,soil_temperature_0cm",
      past_days: "3",
      forecast_days: "16",
      timezone: "GMT",
      timeformat: "unixtime",
    });
  });

  it("gives the three days in the app's units", () => {
    const result = weekendForecast(answer(), times, now);
    expect(result).toEqual({
      weather: {
        fetched_at: "2027-03-11T09:00:00.000Z",
        source: "open-meteo",
        sessions: ["friday", "saturday", "sunday"].map((name) => ({
          session: name,
          rain_prob: 0,
          air_temp_c: 25,
          track_temp_c: 35,
          wind_kph: 10,
          humidity: 0.5,
        })),
      },
    });
  });

  it("takes each day's session: first practice, qualifying and the race", () => {
    const result = weekendForecast(
      answer((h, at) => {
        h["precipitation_probability"]![at("2027-03-12T12:00:00Z")] = 10;
        h["precipitation_probability"]![at("2027-03-13T16:00:00Z")] = 20;
        h["precipitation_probability"]![at("2027-03-14T18:00:00Z")] = 30;
        // Outside them. A rain value is for the hour before its time, so 15:00 is before a race at 15:00.
        h["precipitation_probability"]![at("2027-03-13T03:00:00Z")] = 90;
        h["precipitation_probability"]![at("2027-03-14T15:00:00Z")] = 90;
        h["precipitation_probability"]![at("2027-03-14T19:00:00Z")] = 90;
      }),
      times,
      now,
    );
    expect(session(result, "friday")?.rain_prob).toBe(0.1);
    expect(session(result, "saturday")?.rain_prob).toBe(0.2);
    expect(session(result, "sunday")?.rain_prob).toBe(0.3);
  });

  it("takes the wettest hour of a session, and the mean of the rest", () => {
    const result = weekendForecast(
      answer((h, at) => {
        const i = at("2027-03-14T16:00:00Z");
        h["precipitation_probability"]!.splice(i, 3, 5, 45, 12);
        h["temperature_2m"]!.splice(i, 3, 20, 21, 23);
        h["relative_humidity_2m"]!.splice(i, 3, 40, 50, 61);
        h["wind_speed_10m"]!.splice(i, 3, 10, 11, 14);
      }),
      times,
      now,
    );
    expect(session(result, "sunday")).toEqual({
      session: "sunday",
      rain_prob: 0.45,
      air_temp_c: 21.3,
      track_temp_c: 35,
      wind_kph: 12,
      humidity: 0.5,
    });
  });

  it("covers the whole of a session that starts at half past", () => {
    // 11:30 to 14:30 is in the hours that end at 12:00, 13:00, 14:00 and 15:00.
    const rainAt = (iso: string) =>
      session(
        weekendForecast(
          answer((h, at) => {
            h["precipitation_probability"]![at(iso)] = 60;
          }),
          times,
          now,
        ),
        "friday",
      )?.rain_prob;
    expect(rainAt("2027-03-12T11:00:00Z")).toBe(0);
    expect(rainAt("2027-03-12T12:00:00Z")).toBe(0.6);
    expect(rainAt("2027-03-12T15:00:00Z")).toBe(0.6);
    expect(rainAt("2027-03-12T16:00:00Z")).toBe(0);
  });

  it("gives nothing for a race beyond the forecast's reach", () => {
    const later = { ...times, race: "2027-03-28T15:00:00Z" };
    expect(weekendForecast(answer(), later, now)).toEqual({
      missing: "no forecast yet for sunday, 2027-03-28T15:00:00Z",
    });
  });

  it.each([
    "precipitation_probability",
    "temperature_2m",
    "relative_humidity_2m",
    "wind_speed_10m",
  ])("gives nothing when an hour of a session has no %s", (value) => {
    const result = weekendForecast(
      answer((h, at) => {
        h[value]![at("2027-03-14T16:00:00Z")] = null;
      }),
      times,
      now,
    );
    expect(result).toEqual({ missing: "no forecast yet for sunday, 2027-03-14T15:00:00Z" });
  });

  // At some circuits the ground's temperature is forecast for a week, the rest for sixteen days.
  it("goes without the ground's temperature on a day that lacks an hour of it", () => {
    const result = weekendForecast(
      answer((h, at) => {
        const i = at("2027-03-14T16:00:00Z");
        h["soil_temperature_0cm"]!.splice(i, 3, 41, null, null);
      }),
      times,
      now,
    );
    expect(session(result, "saturday")?.track_temp_c).toBe(35);
    expect(session(result, "sunday")).toEqual({
      session: "sunday",
      rain_prob: 0,
      air_temp_c: 25,
      track_temp_c: null,
      wind_kph: 10,
      humidity: 0.5,
    });
  });

  it("refuses an answer in other units, or of another shape", () => {
    const wind = answer();
    expect(() =>
      weekendForecast({ ...wind, hourly_units: { ...UNITS, wind_speed_10m: "mp/h" } }, times, now),
    ).toThrow(/wind_speed_10m/);
    expect(() => weekendForecast({ error: true, reason: "no" }, times, now)).toThrow();
  });

  it("refuses an answer whose columns do not line up", () => {
    const short = answer((h) => {
      h["temperature_2m"]!.pop();
    });
    expect(() => weekendForecast(short, times, now)).toThrow(/temperature_2m/);
  });
});
