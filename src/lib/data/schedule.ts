import { z } from "zod";
import { csvRows } from "./csv";

// When each round's sessions run: data/schedule/<season>.json, written by scripts/weekend/schedule.ts and read by
// the weekend scripts, which must know when a race has started (docs/work/PRA-59-static-race-weekends.md). The
// app's tables hold dates only. Until Jolpica publishes a season's schedule the times are estimates.

/** What the times of a round are worked out for. */
export type CalendarRace = { season: number; round: number; slug: string; race_date: string };

/** actors/f1-model/calendar_<season>.csv; `circuit_id` is Jolpica's name for the circuit. */
export function parseCalendar(csv: string) {
  return csvRows(csv, "calendar").map((cell) => {
    const sprint = cell("is_sprint");
    if (sprint !== "true" && sprint !== "false")
      throw new Error(`calendar ${cell.line}: is_sprint ${sprint}`);
    const laps = Number(cell("laps"));
    if (!Number.isInteger(laps) || laps < 1)
      throw new Error(`calendar ${cell.line}: laps ${cell("laps")}`);
    return {
      season: Number(cell("season")),
      round: Number(cell("round")),
      name: cell("name"),
      slug: cell("app_slug"),
      start_date: cell("start_date"),
      race_date: cell("race_date"),
      is_sprint: sprint === "true",
      circuit_id: cell("circuit_id"),
      laps,
    };
  });
}

type When = { date: string; time?: string };
/** The fields used of a race in Jolpica's schedule (<season>.json). Times are UTC, such as "13:00:00Z". */
export type JolpicaRace = When & {
  season: string;
  round: string;
  raceName: string;
  Circuit: { circuitId: string; Location: { lat: string; long: string } };
  FirstPractice?: When;
  Qualifying?: When;
  /** Only there on a sprint weekend. */
  Sprint?: When;
};

const utc = z.iso.datetime({ offset: false });
const isTimeZone = (tz: string): boolean => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};
const roundSchema = z
  .strictObject({
    round: z.number().int().min(1),
    slug: z.string().min(1),
    lat: z.number().min(-90).max(90),
    lon: z.number().min(-180).max(180),
    timezone: z.string().refine(isTimeZone, "unknown time zone"),
    practice: utc,
    qualifying: utc,
    race: utc,
    source: z.string().regex(/^(jolpica|estimate [0-9]{4})$/),
  })
  .refine((r) => r.practice < r.qualifying && r.qualifying < r.race, "sessions out of order");
const scheduleSchema = z.strictObject({
  season: z.number().int(),
  rounds: z.array(roundSchema),
});
/** Start times (UTC) and place of one round; `source` is "jolpica" or "estimate <season it copies>". */
export type RoundTimes = z.infer<typeof roundSchema>;
export type Schedule = z.infer<typeof scheduleSchema>;

export function parseSchedule(body: unknown): Schedule {
  const p = scheduleSchema.safeParse(body);
  if (!p.success) {
    const rounds = (body as { rounds?: { round?: unknown }[] } | null)?.rounds;
    const where = (path: PropertyKey[]) =>
      path[0] === "rounds" && typeof path[1] === "number"
        ? `round ${rounds?.[path[1]]?.round} ${path.slice(2).join(".")}`.trim()
        : path.join(".") || "file";
    throw new Error(
      `schedule: ${p.error.issues.map((i) => `${where(i.path)}: ${i.message}`).join("; ")}`,
    );
  }
  const seen = new Set<number>();
  for (const { round } of p.data.rounds) {
    if (seen.has(round)) throw new Error(`schedule: round ${round} is there twice`);
    seen.add(round);
  }
  return p.data;
}

/** The wall clock at a place, to the minute. */
export function localTime(at: string, timeZone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(new Date(at));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return {
    date: `${get("year")}-${get("month")}-${get("day")}`,
    time: `${get("hour")}:${get("minute")}`,
  };
}

const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");

/** The moment a place's clock shows this date and time. */
export function utcTime(date: string, time: string, timeZone: string): string {
  const wanted = Date.parse(`${date}T${time}:00Z`);
  let at = wanted;
  // Twice: the first correction can cross a clock change.
  for (let i = 0; i < 2; i++) {
    const shown = localTime(iso(at), timeZone);
    at += wanted - Date.parse(`${shown.date}T${shown.time}:00Z`);
  }
  return iso(at);
}

const DAY = 24 * 60 * 60 * 1000;
const addDays = (date: string, days: number) =>
  iso(Date.parse(`${date}T00:00:00Z`) + days * DAY).slice(0, 10);

/**
 * The race to take each circuit's times from: the newest one with a start time. `seasons` runs from the calendar's own
 * season back; an older one is asked for only while a circuit is missing. When a season has two races at a circuit
 * (2020, 2021), the one nearest to our date in the year counts.
 */
export async function newestRaces(
  circuits: { circuit_id: string; race_date: string }[],
  seasons: number[],
  getSeason: (season: number) => Promise<JolpicaRace[]>,
): Promise<Map<string, JolpicaRace>> {
  const found = new Map<string, JolpicaRace>();
  const missing = () => circuits.filter((c) => !found.has(c.circuit_id));
  for (const season of seasons) {
    const wanted = missing();
    if (wanted.length === 0) break;
    const races = await getSeason(season);
    for (const { circuit_id, race_date } of wanted) {
      const daysOff = (r: JolpicaRace) =>
        Math.abs(Date.parse(race_date.slice(0, 4) + r.date.slice(4)) - Date.parse(race_date));
      const [race] = races
        .filter((r) => r.Circuit.circuitId === circuit_id)
        .sort((a, b) => daysOff(a) - daysOff(b));
      if (race?.time) found.set(circuit_id, race);
    }
  }
  if (missing().length)
    throw new Error(
      `no race with a start time at ${missing()
        .map((c) => c.circuit_id)
        .join(", ")} from ${seasons[0]} back to ${seasons.at(-1)}`,
    );
  return found;
}

/**
 * A round's session times from a race in Jolpica's schedule: the season's own race as published, or an earlier
 * season's race at the same circuit moved to this calendar's date. The moved race keeps its local clock times, so
 * a clock change between the two dates does not shift it. A session without a time (Jolpica has none before 2022,
 * and may publish a season's race times first) gets the usual one: qualifying a day before the race at the same hour, first practice two days before at 13:30.
 */
export function roundTimes(race: CalendarRace, from: JolpicaRace, timezone: string): RoundTimes {
  if (!from.time)
    throw new Error(`round ${race.round}: ${from.season} has no start time for ${race.slug}`);
  const own = Number(from.season) === race.season;
  const start = `${from.date}T${from.time}`;
  // By UTC dates: the calendar's race_date is Jolpica's, which is a day ahead of a Saturday night in Las Vegas.
  const days = own ? 0 : (Date.parse(race.race_date) - Date.parse(from.date)) / DAY;
  const move = (at: string) => {
    const local = localTime(at, timezone);
    return utcTime(addDays(local.date, days), local.time, timezone);
  };
  const session = (when: When | undefined, daysBefore: number, usual?: string) => {
    if (when?.time) return move(`${when.date}T${when.time}`);
    const local = localTime(start, timezone);
    return utcTime(addDays(local.date, days - daysBefore), usual ?? local.time, timezone);
  };
  return {
    round: race.round,
    slug: race.slug,
    lat: Number(from.Circuit.Location.lat),
    lon: Number(from.Circuit.Location.long),
    timezone,
    practice: session(from.FirstPractice, 2, "13:30"),
    qualifying: session(from.Qualifying, 1),
    race: move(start),
    source: own ? "jolpica" : `estimate ${from.season}`,
  };
}

/** A round's times, or an error naming the command that writes them. */
export function timesOf(schedule: Schedule, season: number, round: number): RoundTimes {
  const times =
    schedule.season === season ? schedule.rounds.find((r) => r.round === round) : undefined;
  if (!times)
    throw new Error(
      `no session times for ${season} round ${round}: run scripts/weekend/schedule.ts`,
    );
  return times;
}
