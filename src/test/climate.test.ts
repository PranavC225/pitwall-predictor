import { describe, expect, it } from "vitest";
import { climateUrls, usualWeather } from "@/lib/data/climate";
import type { RoundTimes } from "@/lib/data/schedule";

// AC-1 of docs/work/PRA-69-real-climate.md: what the weather usually is on a race's three days.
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
const HOUR = 3600;
const UNITS = {
  time: "unixtime",
  precipitation: "mm",
  temperature_2m: "°C",
  relative_humidity_2m: "%",
  wind_speed_10m: "km/h",
};

type Hourly = {
  time: number[];
  precipitation: (number | null)[];
  temperature_2m: (number | null)[];
  relative_humidity_2m: (number | null)[];
  wind_speed_10m: (number | null)[];
};
type Change = (hourly: Hourly, at: (iso: string) => number) => void;
/** One year's March as the archive answers, with the same dry weather in all hours but the changed ones. */
function answer(year: number, change: Change = () => {}) {
  const first = Date.parse(`${year}-03-01T00:00:00Z`) / 1000;
  const time = Array.from({ length: 31 * 24 }, (_, i) => first + i * HOUR);
  const all = (v: number) => time.map((): number | null => v);
  const hourly: Hourly = {
    time,
    precipitation: all(0),
    temperature_2m: all(20),
    relative_humidity_2m: all(50),
    wind_speed_10m: all(10),
  };
  change(hourly, (iso) => time.indexOf(Date.parse(iso) / 1000));
  return { hourly_units: UNITS, hourly };
}
const years = (change: (year: number) => Change | undefined = () => undefined) =>
  Array.from({ length: 10 }, (_, i) => answer(2017 + i, change(2017 + i)));
const session = (answers: unknown[], name: string) =>
  usualWeather(answers, times).find((s) => s.session === name);

describe("the usual weather of a race weekend", () => {
  it("asks the archive for the two weeks around the weekend, in each of the last ten years", () => {
    const urls = climateUrls(times).map((u) => new URL(u));
    expect(urls.map((u) => u.searchParams.get("start_date"))).toEqual(
      Array.from({ length: 10 }, (_, i) => `${2017 + i}-03-05`),
    );
    expect(urls.map((u) => u.searchParams.get("end_date"))).toEqual(
      Array.from({ length: 10 }, (_, i) => `${2017 + i}-03-21`),
    );
    const first = urls[0];
    expect(first && first.origin + first.pathname).toBe(
      "https://archive-api.open-meteo.com/v1/archive",
    );
    expect(Object.fromEntries(first?.searchParams ?? [])).toMatchObject({
      latitude: "26.0325",
      longitude: "50.5106",
      hourly: "precipitation,temperature_2m,relative_humidity_2m,wind_speed_10m",
      timezone: "GMT",
      timeformat: "unixtime",
    });
  });

  it("is the mean of the sessions' hours, without a track temperature", () => {
    // Practice in the morning, so that no hour of its clock is one of the other sessions'. In five of the ten years
    // the mornings are warmer.
    const morning = { ...times, practice: "2027-03-12T07:30:00Z" };
    const warm: Change = (hourly) => {
      hourly.time.forEach((at, i) => {
        if (new Date(at * 1000).getUTCHours() < 14) hourly.temperature_2m[i] = 30;
      });
    };
    const answers = years((year) => (year < 2022 ? warm : undefined));
    expect(usualWeather(answers, morning)).toEqual([
      {
        session: "friday",
        rain_prob: 0,
        air_temp_c: 25,
        track_temp_c: null,
        wind_kph: 10,
        humidity: 0.5,
      },
      expect.objectContaining({ session: "saturday", air_temp_c: 20 }),
      expect.objectContaining({ session: "sunday", air_temp_c: 20 }),
    ]);
  });

  it("counts the days with rain in the wettest hour", () => {
    // 15 days in 10 years are 150 race days. In three years, the first nine days are wet in the race's second hour
    // and the last nine in the third: 27 days each, but all 45 in one hour or the other.
    const wet =
      (mm: number): Change =>
      (hourly) => {
        hourly.time.forEach((at, i) => {
          const day = new Date(at * 1000).getUTCDate();
          const hour = new Date(at * 1000).getUTCHours();
          if ((hour === 17 && day >= 7 && day < 16) || (hour === 18 && day > 12 && day <= 21))
            hourly.precipitation[i] = mm;
        });
      };
    const of = (mm: number) =>
      session(
        years((year) => (year < 2020 ? wet(mm) : undefined)),
        "sunday",
      )?.rain_prob;
    expect(of(0.2)).toBe(0.18);
    // As in the forecast, 0.1 mm in an hour is not rain yet.
    expect(of(0.1)).toBe(0);
  });

  it("counts a week before and after the date, and no day more", () => {
    // The race's date is the 14th, qualifying's the 13th. Both are at the same hours.
    const rainOn = (...days: string[]) =>
      years(() => (hourly) => {
        hourly.time.forEach((at, i) => {
          const date = new Date(at * 1000).toISOString();
          if (days.includes(date.slice(8, 10)) && date.slice(11, 13) === "17")
            hourly.precipitation[i] = 1;
        });
      });
    expect(session(rainOn("07"), "sunday")?.rain_prob).toBe(0.07);
    expect(session(rainOn("21"), "sunday")?.rain_prob).toBe(0.07);
    expect(session(rainOn("06", "22"), "sunday")?.rain_prob).toBe(0);
  });

  it("does not count rain outside the session's hours or days", () => {
    const answers = [
      answer(2017, (hourly, at) => {
        hourly.precipitation[at("2017-03-14T03:00:00Z")] = 9;
        hourly.precipitation[at("2017-03-25T17:00:00Z")] = 9;
      }),
      ...years().slice(1),
    ];
    expect(usualWeather(answers, times).map((s) => s.rain_prob)).toEqual([0, 0, 0]);
  });

  it("stops when a year or an hour is missing", () => {
    expect(() => usualWeather(years().slice(1), times)).toThrow(/bahrain, 2017-03-05/);
    const gap = years((year) =>
      year === 2020
        ? (hourly, at) => {
            if (hourly.temperature_2m) hourly.temperature_2m[at("2020-03-14T16:00:00Z")] = null;
          }
        : undefined,
    );
    expect(() => usualWeather(gap, times)).toThrow(/no temperature_2m for bahrain, 2020-03-14T16/);
  });

  it("stops when the units are others", () => {
    const answers = [
      { ...answer(2017), hourly_units: { ...UNITS, precipitation: "inch" } },
      ...years().slice(1),
    ];
    expect(() => usualWeather(answers, times)).toThrow();
  });
});
