import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { csvRows } from "@/lib/data/csv";
import {
  localTime,
  newestRaces,
  parseCalendar,
  parseSchedule,
  roundTimes,
  utcTime,
  type CalendarRace,
  type JolpicaRace,
} from "@/lib/data/schedule";

// When the sessions of a round run (docs/work/PRA-59-static-race-weekends.md, AC-9 and AC-12).
const calendar = (round: number, slug: string, race_date: string): CalendarRace => ({
  season: 2027,
  round,
  slug,
  race_date,
});
const at = (utc: string) => {
  const [date = "", time = ""] = utc.split("T");
  return { date, time };
};
const reference = (
  season: string,
  race: string,
  qualifying?: string,
  practice?: string,
  Location = { lat: "36.1147", long: "-115.173" },
): JolpicaRace => ({
  season,
  round: "1",
  raceName: "X Grand Prix",
  Circuit: { circuitId: "x", Location },
  ...at(race),
  ...(qualifying ? { Qualifying: at(qualifying) } : {}),
  ...(practice ? { FirstPractice: at(practice) } : {}),
});

describe("local and UTC time", () => {
  it("convert both ways, on both sides of a clock change", () => {
    expect(localTime("2026-11-22T04:00:00Z", "America/Los_Angeles")).toEqual({
      date: "2026-11-21",
      time: "20:00",
    });
    expect(utcTime("2027-03-27", "14:00", "Europe/Madrid")).toBe("2027-03-27T13:00:00Z");
    expect(utcTime("2027-03-28", "14:00", "Europe/Madrid")).toBe("2027-03-28T12:00:00Z");
    expect(utcTime("2027-04-04", "00:00", "Australia/Melbourne")).toBe("2027-04-03T13:00:00Z");
  });
});

describe("a round's session times", () => {
  it("are estimated at the same local clock time as the circuit's last race", () => {
    const t = roundTimes(
      calendar(3, "albert-park", "2027-04-04"),
      reference("2026", "2026-03-08T04:00:00Z", "2026-03-07T05:00:00Z", "2026-03-06T01:30:00Z", {
        lat: "-37.8497",
        long: "144.968",
      }),
      "Australia/Melbourne",
    );
    // 15:00 in Melbourne both times: summer time in March 2026, and the day it ends in April 2027.
    expect(t).toEqual({
      round: 3,
      slug: "albert-park",
      lat: -37.8497,
      lon: 144.968,
      timezone: "Australia/Melbourne",
      practice: "2027-04-02T01:30:00Z",
      qualifying: "2027-04-03T05:00:00Z",
      race: "2027-04-04T05:00:00Z",
      source: "estimate 2026",
    });
  });

  it("keep a Saturday night race, whose UTC date is the Sunday of the calendar", () => {
    const t = roundTimes(
      calendar(22, "las-vegas", "2027-11-21"),
      reference("2026", "2026-11-22T04:00:00Z", "2026-11-21T04:00:00Z", "2026-11-20T00:30:00Z"),
      "America/Los_Angeles",
    );
    expect(t.race).toBe("2027-11-21T04:00:00Z");
    expect(t.qualifying).toBe("2027-11-20T04:00:00Z");
    expect(t.practice).toBe("2027-11-19T00:30:00Z");
  });

  it("move to the calendar's weekday when the last race ran on another one", () => {
    const t = roundTimes(
      calendar(16, "baku", "2027-09-26"),
      reference("2026", "2026-09-26T11:00:00Z", "2026-09-25T12:00:00Z", "2026-09-24T08:30:00Z"),
      "Asia/Baku",
    );
    expect(t.race).toBe("2027-09-26T11:00:00Z");
    expect(t.qualifying).toBe("2027-09-25T12:00:00Z");
  });

  it("put qualifying a day before the race where the last race's schedule has no session times", () => {
    const t = roundTimes(
      calendar(9, "portimao", "2027-06-20"),
      { ...reference("2021", "2021-05-02T14:00:00Z"), Qualifying: { date: "2021-05-01" } },
      "Europe/Lisbon",
    );
    expect(t.race).toBe("2027-06-20T14:00:00Z");
    expect(t.qualifying).toBe("2027-06-19T14:00:00Z");
    expect(t.practice).toBe("2027-06-18T12:30:00Z");
    expect(t.source).toBe("estimate 2021");
  });

  it("are the published ones once the season's own schedule has them", () => {
    const t = roundTimes(
      calendar(1, "bahrain", "2027-03-14"),
      reference("2027", "2027-03-13T15:30:00Z", "2027-03-12T16:00:00Z", "2027-03-11T11:30:00Z"),
      "Asia/Bahrain",
    );
    expect(t.source).toBe("jolpica");
    expect([t.practice, t.qualifying, t.race]).toEqual([
      "2027-03-11T11:30:00Z",
      "2027-03-12T16:00:00Z",
      "2027-03-13T15:30:00Z",
    ]);
  });

  it("keep the published start when the season's schedule has no other times yet", () => {
    const t = roundTimes(
      calendar(1, "bahrain", "2027-03-14"),
      reference("2027", "2027-03-14T14:00:00Z"),
      "Asia/Bahrain",
    );
    expect(t.source).toBe("jolpica");
    expect(t.race).toBe("2027-03-14T14:00:00Z");
    expect(t.qualifying).toBe("2027-03-13T14:00:00Z");
  });

  it("are refused when the schedule has a date without a start time", () => {
    const { time: _time, ...noTime } = reference("2027", "2027-03-14T15:00:00Z");
    expect(() => roundTimes(calendar(1, "bahrain", "2027-03-14"), noTime, "Asia/Bahrain")).toThrow(
      "no start time",
    );
  });
});

describe("the races the times are taken from", () => {
  const race = (circuitId: string, season: number, time?: string): JolpicaRace => ({
    season: String(season),
    round: "1",
    raceName: "X Grand Prix",
    date: `${season}-05-02`,
    ...(time ? { time } : {}),
    Circuit: { circuitId, Location: { lat: "1", long: "1" } },
  });
  const circuits = [
    { circuit_id: "bahrain", race_date: "2027-05-02" },
    { circuit_id: "portimao", race_date: "2027-05-02" },
  ];

  it("are the newest with a start time at each circuit, and no older season is asked for", async () => {
    const seasons: Record<number, JolpicaRace[]> = {
      2027: [race("bahrain", 2027), race("elsewhere", 2027, "13:00:00Z")],
      2026: [race("bahrain", 2026, "15:00:00Z")],
      2025: [race("bahrain", 2025, "15:00:00Z"), race("portimao", 2025, "14:00:00Z")],
    };
    const asked: number[] = [];
    const found = await newestRaces(circuits, [2027, 2026, 2025, 2024], async (season) => {
      asked.push(season);
      return seasons[season] ?? [];
    });
    expect(asked).toEqual([2027, 2026, 2025]);
    expect([...found].map(([id, r]) => [id, r.season])).toEqual([
      ["bahrain", "2026"],
      ["portimao", "2025"],
    ]);
  });

  it.each([2027, 2026])(
    "are the nearest to our date when %i has two at one circuit",
    async (year) => {
      const at = (date: string, time?: string) => ({
        ...race("bahrain", year, time),
        date: `${year}-${date}`,
      });
      const from = async (races: JolpicaRace[]) =>
        (
          await newestRaces(circuits.slice(0, 1), [2027, 2026, 2025], async (season) =>
            season === year ? races : season === 2025 ? [race("bahrain", 2025, "15:00:00Z")] : [],
          )
        ).get("bahrain")?.date;
      const ours = at("05-09", "15:00:00Z");
      expect(await from([ours, at("10-10", "17:00:00Z")])).toBe(ours.date);
      expect(await from([at("04-18", "17:00:00Z"), ours])).toBe(ours.date);
      // Ours has no time yet: an older race gives it, not the other one.
      expect(await from([at("05-09"), at("10-10", "17:00:00Z")])).toBe("2025-05-02");
    },
  );

  it("must include every circuit", async () => {
    await expect(newestRaces(circuits, [2027, 2026], async () => [])).rejects.toThrow(
      "no race with a start time at bahrain, portimao from 2027 back to 2026",
    );
  });
});

describe("the calendar", () => {
  it("has the 24 rounds the app has", () => {
    const rounds = parseCalendar(readFileSync("actors/f1-model/calendar_2027.csv", "utf8"));
    expect(rounds.map((r) => r.round)).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
    expect(rounds[21]).toEqual({
      season: 2027,
      round: 22,
      name: "Las Vegas Grand Prix",
      slug: "las-vegas",
      start_date: "2027-11-19",
      race_date: "2027-11-21",
      is_sprint: false,
      circuit_id: "vegas",
      laps: 47,
    });
  });
  it("reads a cell in quotes, commas and all", () => {
    const [row] = csvRows('a,b,c\n1,"two, ""2""",3', "file");
    expect([row?.("a"), row?.("b"), row?.("c")]).toEqual(["1", 'two, "2"', "3"]);
    expect(() => row?.("d")).toThrow("file line 2: no d");
  });
  it("refuses a sprint that is neither true nor false", () => {
    const csv = readFileSync("actors/f1-model/calendar_2027.csv", "utf8");
    expect(() => parseCalendar(csv.replace(",true,", ",yes,"))).toThrow("line 2: is_sprint yes");
  });
  it("refuses a line with a column missing", () => {
    expect(() => parseCalendar("season,round,app_slug,race_date,circuit_id\n2027,1,x")).toThrow(
      "line 2",
    );
  });
});

describe("the schedule file", () => {
  const round = {
    round: 1,
    slug: "bahrain",
    lat: 26.03,
    lon: 50.51,
    timezone: "Asia/Bahrain",
    practice: "2027-03-12T11:30:00Z",
    qualifying: "2027-03-13T16:00:00Z",
    race: "2027-03-14T15:00:00Z",
    source: "estimate 2025",
  };
  it("is read back as it was written", () => {
    expect(parseSchedule({ season: 2027, rounds: [round] }).rounds).toEqual([round]);
  });
  it("refuses sessions out of order, a round twice and an unknown time zone", () => {
    const bad =
      (...rounds: unknown[]) =>
      () =>
        parseSchedule({ season: 2027, rounds });
    expect(bad({ ...round, qualifying: "2027-03-15T16:00:00Z" })).toThrow("round 1");
    expect(bad(round, round)).toThrow("round 1");
    expect(bad({ ...round, timezone: "Asia/Nowhere" })).toThrow("time zone");
  });
});
