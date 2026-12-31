import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseCalendar } from "@/lib/data/schedule";
import {
  compareDrivers,
  compareRaces,
  compareTeams,
  jolpicaRaces,
  parseLineup,
  type SeasonDriver,
  type SeasonRace,
} from "@/lib/data/season-check";

// AC-14 of docs/work/PRA-59-static-race-weekends.md: the season's calendar and line-up against Jolpica's.
const CALENDAR = parseCalendar(readFileSync("actors/f1-model/calendar_2027.csv", "utf8"));
const LINEUP = parseLineup(readFileSync("actors/f1-model/lineup_2027.csv", "utf8"));
const race = (round: number, circuit_id: string, more: Partial<SeasonRace> = {}): SeasonRace => ({
  round,
  name: `${circuit_id} Grand Prix`,
  circuit_id,
  start_date: "2027-03-12",
  race_date: "2027-03-14",
  is_sprint: false,
  ...more,
});
const driver = (driver_id: string, more: Partial<SeasonDriver> = {}): SeasonDriver => ({
  driver_id,
  name: driver_id,
  code: driver_id.slice(0, 3).toUpperCase(),
  number: 7,
  teams: ["haas"],
  ...more,
});

describe("the calendar against Jolpica's", () => {
  it("has nothing to say when both are the same", () => {
    expect(compareRaces(CALENDAR, CALENDAR)).toEqual({
      differences: [],
      missing: [],
      extra: [],
      several: [],
    });
  });
  it("names the round and both values of everything that differs", () => {
    const { differences } = compareRaces(
      [race(1, "bahrain", { is_sprint: true })],
      [
        race(1, "bahrain", {
          name: "Gulf Grand Prix",
          start_date: "2027-03-19",
          race_date: "2027-03-21",
        }),
      ],
    );
    expect(differences).toEqual([
      "round 1, bahrain Grand Prix: name bahrain Grand Prix, Jolpica Gulf Grand Prix",
      "round 1, bahrain Grand Prix: first day 2027-03-12, Jolpica 2027-03-19",
      "round 1, bahrain Grand Prix: race date 2027-03-14, Jolpica 2027-03-21",
      "round 1, bahrain Grand Prix: sprint yes, Jolpica no",
    ]);
  });
  it("finds a race by its circuit, so a cancelled one does not make every later race look replaced", () => {
    const { differences } = compareRaces(
      [race(1, "bahrain"), race(2, "jeddah"), race(3, "suzuka")],
      [race(1, "bahrain"), race(2, "suzuka"), race(3, "sepang")],
    );
    expect(differences).toEqual([
      "round 2, jeddah Grand Prix: Jolpica has no race at jeddah",
      "round 3, suzuka Grand Prix: round 3, Jolpica 2",
      "Jolpica's round 3, sepang Grand Prix, at sepang on 2027-03-14: not in the calendar",
    ]);
  });
  it("takes the race of the same round when a circuit has two", () => {
    const { differences } = compareRaces(
      [race(2, "bahrain")],
      [race(1, "bahrain", { race_date: "2027-03-07" }), race(2, "bahrain")],
    );
    expect(differences).toEqual([
      "Jolpica's round 1, bahrain Grand Prix, at bahrain on 2027-03-07: not in the calendar",
    ]);
  });
  it("does not mind accents", () => {
    const ours = [race(1, "interlagos", { name: "Sao Paulo Grand Prix" })];
    const theirs = [race(1, "interlagos", { name: "São Paulo Grand Prix" })];
    expect(compareRaces(ours, theirs).differences).toEqual([]);
  });

  const published = (more: object) => ({
    season: "2027",
    round: "1",
    raceName: "Bahrain Grand Prix",
    Circuit: { circuitId: "bahrain", Location: { lat: "26", long: "50" } },
    date: "2027-03-14",
    ...more,
  });
  it("reads a race as Jolpica publishes it", () => {
    const FirstPractice = { date: "2027-03-12", time: "13:00:00Z" };
    const Sprint = { date: "2027-03-13" };
    expect(
      jolpicaRaces([
        published({ FirstPractice, Sprint }),
        published({ round: "2", FirstPractice }),
      ]),
    ).toEqual([
      {
        round: 1,
        name: "Bahrain Grand Prix",
        circuit_id: "bahrain",
        start_date: "2027-03-12",
        race_date: "2027-03-14",
        is_sprint: true,
      },
      expect.objectContaining({ round: 2, is_sprint: false }),
    ]);
  });
  it("says what it could not compare, when Jolpica has the races but not their sessions yet", () => {
    const ours = [race(1, "bahrain", { name: "Bahrain Grand Prix", is_sprint: true })];
    expect(compareRaces(ours, jolpicaRaces([published({})]))).toEqual({
      differences: [],
      missing: ["first day (1)", "sprint (1)"],
      extra: [],
      several: [],
    });
  });
});

describe("the line-up against Jolpica's", () => {
  it("has nothing to say when both are the same", () => {
    expect(LINEUP).toHaveLength(22);
    expect(LINEUP[0]).toEqual({
      driver_id: "colapinto",
      name: "Franco Colapinto",
      code: "COL",
      number: 43,
      teams: ["alpine"],
    });
    expect(compareDrivers(LINEUP, LINEUP)).toEqual({
      differences: [],
      missing: [],
      extra: [],
      several: [],
    });
  });
  it("names the driver and both values of everything that differs", () => {
    const { differences } = compareDrivers(
      [driver("ocon")],
      [driver("ocon", { name: "E. Ocon", code: "OCN", number: 31, teams: ["alpine", "audi"] })],
    );
    expect(differences).toEqual([
      "ocon: code OCO, Jolpica OCN",
      "ocon: number 7, Jolpica 31",
      "ocon: team haas, Jolpica alpine and audi",
    ]);
    const renamed = compareDrivers(
      [driver("perez", { name: "Sergio Peres" })],
      [driver("perez", { name: "Sergio Pérez" })],
    );
    expect(renamed.differences).toEqual(["Sergio Peres: name Sergio Peres, Jolpica Sergio Pérez"]);
  });
  it("does not mind accents, a second first name, or a second team", () => {
    const { differences } = compareDrivers(
      [
        driver("antonelli", { name: "Kimi Antonelli" }),
        driver("hulkenberg", { name: "Nico Hulkenberg" }),
      ],
      [
        driver("antonelli", { name: "Andrea Kimi Antonelli" }),
        driver("hulkenberg", { name: "Nico Hülkenberg", teams: ["rb", "haas"] }),
      ],
    );
    expect(differences).toEqual([]);
  });
  it("says under which id Jolpica has a driver it does not know by ours", () => {
    const { differences, extra } = compareDrivers(
      [driver("camara", { name: "Rafael Camara" }), driver("ocon")],
      [driver("rafael_camara", { name: "Rafael Camara", code: "CAM" })],
    );
    expect(differences).toEqual([
      "Rafael Camara: Jolpica has no driver_id camara; its CAM is rafael_camara, Rafael Camara",
      "ocon: Jolpica has no driver_id ocon",
    ]);
    expect(extra).toEqual([]);
  });
  it("lists who else Jolpica has, apart from the differences", () => {
    const { differences, extra } = compareDrivers(
      [driver("ocon")],
      [driver("ocon"), driver("hirakawa", { name: "Ryo Hirakawa", teams: [] })],
    );
    expect(differences).toEqual([]);
    expect(extra).toEqual(["Ryo Hirakawa (hirakawa)"]);
  });
  it("wants two drivers in each of Jolpica's teams", () => {
    const teams = [...new Set(LINEUP.flatMap((d) => d.teams))];
    expect(compareTeams(LINEUP, teams)).toEqual([]);
    expect(compareTeams([], teams)).toHaveLength(11);
    const haas = driver("ocon");
    expect(compareTeams([haas], ["haas"])).toEqual(["haas: 1 driver in the line-up, not 2"]);
    expect(compareTeams([haas, haas, haas], ["haas"])).toEqual([
      "haas: 3 drivers in the line-up, not 2",
    ]);
  });
  it("says who has driven for several teams, as only one of them is the current one", () => {
    const { several } = compareDrivers(
      [driver("ocon"), driver("lawson", { name: "Liam Lawson", teams: ["rb"] })],
      [driver("ocon"), driver("lawson", { name: "Liam Lawson", teams: ["rb", "red_bull"] })],
    );
    expect(several).toEqual(["Liam Lawson (rb and red_bull, here rb)"]);
  });
  it("says what Jolpica does not have yet", () => {
    const theirs = [driver("ocon", { code: undefined, number: undefined, teams: [] })];
    expect(compareDrivers([driver("ocon")], theirs)).toEqual({
      differences: [],
      missing: ["code (1)", "number (1)", "team (1)"],
      extra: [],
      several: [],
    });
  });
});

// The model reads the two files, the site's tables come from the app's backup: a correction must reach both.
describe("the site's tables", () => {
  const table = <T>(name: string): T[] =>
    JSON.parse(readFileSync(`public/data/${name}.json`, "utf8")) as T[];
  const circuits = table<{ id: string; slug: string }>("circuits");
  const teams = table<{ id: string; name: string }>("teams");

  it("have the calendar's races", () => {
    const rows = table<{
      season: number;
      round: number;
      name: string;
      circuit_id: string;
      start_date: string;
      race_date: string;
      is_sprint: boolean;
    }>("races").filter((r) => r.season === 2027);
    const slug = (id: string) => circuits.find((c) => c.id === id)?.slug;
    expect(
      rows
        .sort((a, b) => a.round - b.round)
        .map((r) => [r.round, r.name, slug(r.circuit_id), r.start_date, r.race_date, r.is_sprint]),
    ).toEqual(
      CALENDAR.map((r) => [r.round, r.name, r.slug, r.start_date, r.race_date, r.is_sprint]),
    );
  });
  it("have the line-up's drivers", () => {
    const rows = table<{
      code: string;
      name: string;
      number: number;
      team_id: string;
      is_reserve: boolean;
    }>("drivers").filter((d) => !d.is_reserve);
    const lines = readFileSync("actors/f1-model/lineup_2027.csv", "utf8").trim().split("\n");
    expect(
      rows
        .map((d) => [teams.find((t) => t.id === d.team_id)?.name, d.code, d.name, d.number])
        .sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    ).toEqual(
      lines
        .slice(1)
        .map((line) => line.split(","))
        .map(([team, , code, name, number]) => [team, code, name, Number(number)])
        .sort((a, b) => String(a[1]).localeCompare(String(b[1]))),
    );
  });
});

// The command as it is run, with Jolpica replaced: it answers what jolpica.json has for the path, or an empty list.
const STUB = `
import { appendFileSync, readFileSync } from "node:fs";
const has = JSON.parse(readFileSync("jolpica.json", "utf8"));
globalThis.fetch = async (url) => {
  const { origin, pathname } = new URL(url);
  appendFileSync("asked", origin + pathname + "\\n");
  if (origin !== "https://api.jolpi.ca") throw new Error("asked " + url);
  if (process.env.DOWN) return new Response("down", { status: 503 });
  const list = has[pathname.replace("/ergast/f1/2027", "").replace(".json", "")] ?? [];
  return Response.json({ MRData: {
    total: String(list.length + (process.env.MORE ? 1 : 0)),
    RaceTable: { Races: list }, DriverTable: { Drivers: list }, ConstructorTable: { Constructors: list },
  } });
};`;
type Lists = Record<string, object[]>;
const races = CALENDAR.map((r) => ({
  season: "2027",
  round: String(r.round),
  raceName: r.name,
  Circuit: { circuitId: r.circuit_id, Location: { lat: "0", long: "0" } },
  date: r.race_date,
  FirstPractice: { date: r.start_date },
  ...(r.is_sprint ? { Sprint: { date: r.start_date } } : {}),
}));
const lineup = (): Lists => {
  const ids = [...new Set(LINEUP.flatMap((d) => d.teams))];
  const people = (ds: SeasonDriver[]) =>
    ds.map((d) => {
      const [givenName = "", ...rest] = d.name.split(" ");
      return {
        driverId: d.driver_id,
        code: d.code,
        permanentNumber: String(d.number),
        givenName,
        familyName: rest.join(" "),
      };
    });
  return {
    "/drivers": people(LINEUP),
    "/constructors": ids.map((constructorId) => ({ constructorId })),
    ...Object.fromEntries(
      ids.map((id) => [
        `/constructors/${id}/drivers`,
        people(LINEUP.filter((d) => d.teams.includes(id))),
      ]),
    ),
  };
};
function check(lists: Lists, env: Record<string, string> = {}, args: string[] = []) {
  const cwd = mkdtempSync(path.join(tmpdir(), "season-"));
  mkdirSync(path.join(cwd, "actors"));
  symlinkSync(path.resolve("actors/f1-model"), path.join(cwd, "actors/f1-model"));
  writeFileSync(path.join(cwd, "stub.ts"), STUB);
  writeFileSync(path.join(cwd, "jolpica.json"), JSON.stringify(lists));
  const ran = spawnSync(
    "bun",
    ["--preload", "./stub.ts", path.resolve("scripts/weekend/check-season.ts"), ...args],
    { cwd, encoding: "utf8", env: { PATH: process.env["PATH"], PAUSE_MS: "0", ...env } },
  );
  return { status: ran.status, stdout: ran.stdout, stderr: ran.stderr };
}

describe("check-season.ts", () => {
  it("says so when Jolpica has nothing for the season yet, and exits 75", () => {
    expect(check({})).toEqual({
      status: 75,
      stdout:
        "calendar: not compared, Jolpica has no 2027 races yet\n" +
        "line-up: not compared, Jolpica has no 2027 drivers yet\n",
      stderr: "",
    });
  });
  it("exits 0 only when both were compared and are the same", () => {
    expect(check({ "/races": races, ...lineup() })).toEqual({
      status: 0,
      stdout:
        "calendar: the same as Jolpica's (24 races)\n" +
        "line-up: the same as Jolpica's (22 drivers)\n",
      stderr: "",
    });
  });
  it("exits 75 when only the calendar is out, and it is the same", () => {
    const ran = check({ "/races": races });
    expect(ran.status).toBe(75);
    expect(ran.stdout).toBe(
      "calendar: the same as Jolpica's (24 races)\n" +
        "line-up: not compared, Jolpica has no 2027 drivers yet\n",
    );
  });
  it("lists the differences and exits 1", () => {
    const lists = lineup();
    lists["/drivers"] = [
      ...(lists["/drivers"] ?? []),
      { driverId: "ocon", givenName: "Esteban", familyName: "Ocon" },
    ];
    lists["/constructors/haas/drivers"] = [{ driverId: "bearman" }, { driverId: "ocon" }];
    const ran = check({ "/races": races.slice(1).map((r) => ({ ...r })), ...lists });
    expect(ran.status).toBe(1);
    expect(ran.stdout).toBe(
      "calendar: 1 difference from Jolpica's (23 races)\n" +
        "  round 1, Bahrain Grand Prix: Jolpica has no race at bahrain\n" +
        "line-up: the same as Jolpica's (23 drivers), as far as it could be compared\n" +
        "  Jolpica does not have yet: team (1)\n" +
        "  Jolpica also has, which is normal for reserves and practice drivers: Esteban Ocon (ocon, haas)\n",
    );
  });
  it("notices a team that the line-up does not have, and a driver with two teams", () => {
    const lists = lineup();
    lists["/constructors"] = [...(lists["/constructors"] ?? []), { constructorId: "andretti" }];
    lists["/constructors/andretti/drivers"] = [{ driverId: "bearman" }];
    const ran = check({ "/races": races, ...lists });
    expect(ran.status).toBe(1);
    expect(ran.stdout).toBe(
      "calendar: the same as Jolpica's (24 races)\n" +
        "line-up: 1 difference from Jolpica's (22 drivers)\n" +
        "  andretti: 0 drivers in the line-up, not 2\n" +
        "  Check which team is the current one: Oliver Bearman (haas and andretti, here haas)\n",
    );
  });
  it("fails when Jolpica cannot be asked or does not send the whole list", () => {
    const down = check({}, { DOWN: "1" });
    expect(down.status).toBe(1);
    expect(down.stderr).toMatch(/^https:\/\/api\.jolpi\.ca\/ergast\/f1\/2027.* -> HTTP 503\n$/);
    const cut = check({ "/races": races }, { MORE: "1" });
    expect(cut.status).toBe(1);
    expect(cut.stderr).toContain("sent 24 of 25");
  });
  it("takes no arguments", () => {
    const ran = check({}, {}, ["2026"]);
    expect(ran.status).toBe(2);
    expect(ran.stderr).toContain("usage: check-season.ts");
  });
});
