import { addDays, format, parseISO, startOfWeek } from "date-fns";

/** A probability as a percentage. Anything above zero that would round to nothing reads "<0.1%". */
export function pct(v: number, digits = 1): string {
  const smallest = 10 ** -digits;
  if (v > 0 && v * 100 < smallest) return `<${smallest.toFixed(digits)}%`;
  return `${(v * 100).toFixed(digits)}%`;
}
/** A team's address under /team/: its name in lower case with dashes ("Red Bull Racing" -> "red-bull-racing"). */
export const teamSlug = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
export const pad2 = (n: number) => String(n).padStart(2, "0");

export function dateRange(start: string, end: string): string {
  const a = parseISO(start);
  const b = parseISO(end);
  return a.getMonth() === b.getMonth()
    ? `${format(a, "d")}–${format(b, "d MMM")}`
    : `${format(a, "d MMM")} – ${format(b, "d MMM")}`;
}

export const STAGE_LABEL: Record<string, string> = {
  pre_season: "Pre-season",
  race_week: "Race week",
  post_quali: "Post-quali",
};
const raceWeekStarts = (race: { start_date: string }) =>
  startOfWeek(parseISO(race.start_date), { weekStartsOn: 1 });
/**
 * From the season's third result on, each result gives every later race new race-week odds, ahead of its own race week.
 * The round after which these were made, or null when they are from race week itself.
 */
export function outlookRound(
  race: { start_date: string },
  madeAt: string | null | undefined,
  cal: {
    races: readonly { id: string; round: number; race_date: string }[];
    scoredRaceIds: readonly string[];
  },
): number | null {
  if (!madeAt) return null;
  const made = new Date(madeAt).toISOString().slice(0, 10);
  if (made >= format(raceWeekStarts(race), "yyyy-MM-dd")) return null;
  const driven = cal.races.filter((r) => r.race_date <= made && cal.scoredRaceIds.includes(r.id));
  return Math.max(0, ...driven.map((r) => r.round)) || null;
}
/** A stage's name for a visitor: "After round 3" for a later race's odds, "Race week" from its race week on. */
export function stageName(stage: string, ...made: Parameters<typeof outlookRound>): string {
  const round = stage === "race_week" ? outlookRound(...made) : null;
  return round ? `After round ${round}` : (STAGE_LABEL[stage] ?? stage);
}
/** What a change in the odds counts from: "since Pre-season", "since round 3". */
export const sinceStage = (name: string) => `since ${name.replace(/^After /, "")}`;
/** The day a stage's odds are due: the Monday before the weekend, or qualifying's, the day before the race. */
const arrivalDay = (stage: string, race: { start_date: string; race_date: string }) =>
  stage === "race_week" ? raceWeekStarts(race) : addDays(parseISO(race.race_date), -1);
/** Whether the day a stage's odds were due has passed, so that its date is no news any more. */
export const arrivalPassed = (
  stage: string,
  race: { start_date: string; race_date: string },
  today: string,
) => stage !== "pre_season" && format(arrivalDay(stage, race), "yyyy-MM-dd") < today;
/** What a stage shows while the model has not sent its odds: when they are due, from the race's own dates. */
export function stageArrival(stage: string, race: { start_date: string; race_date: string }) {
  const day = format(arrivalDay(stage, race), "EEEE d MMMM yyyy");
  if (stage === "race_week") return `Race-week odds arrive on ${day}`;
  if (stage === "post_quali") return `Post-qualifying odds arrive after qualifying on ${day}`;
  return "Pre-season odds have not arrived yet";
}

/** What the scoreboard says until the season's first real result exists. */
export const scoringStarts = (first: { name: string; race_date: string }) =>
  `Scoring starts after the ${first.name} on ${format(parseISO(first.race_date), "EEEE d MMMM yyyy")}`;

/** Labels for the built-in heuristic's factors and for every factor the Python model sends
 *  (docs/predictions-ingest.md, "Factor names and labels", feature round r3). */
export const FACTOR_LABEL: Record<string, string> = {
  team_pace: "Car pace",
  driver_skill: "Driver",
  experience: "Experience",
  track_fit: "Track fit",
  weather_fit: "Weather",
  grid_position: "Grid slot",
  team_quali_gap_pct: "Team qualifying gap",
  team_race_pace_delta_pct: "Team race pace gap",
  team_pit_lane_s: "Team pit-lane time",
  team_dnf_rate: "Team retirement rate",
  team_dnf_rate_season: "Team retirement rate this season",
  team_race_minus_quali_pct: "Race pace against qualifying pace",
  driver_h2h_quali: "Qualifying record against teammate",
  driver_h2h_race: "Race record against teammate",
  driver_positions_gained: "Places gained in races",
  driver_log_starts_since_2018: "Race experience",
  driver_starts_here_since_2018: "Starts at this circuit",
  driver_has_raced_here: "Has raced here before",
  driver_seasons_since_2018: "Seasons in F1",
  is_rookie: "Rookie",
  track_pole_win_rate: "Pole wins often here",
  track_positions_changed: "Places change a lot here",
  track_grid_finish_corr: "Hard to overtake here",
  track_dnf_rate: "Retirements common here",
  track_sc_rate: "Safety cars common here",
  champ_position: "Championship position",
  champ_points_share: "Share of championship points",
  driver_last3_finish: "Recent finishes",
  team_gap_trend: "Team qualifying trend",
  grid: "Grid position",
  quali_gap_pct: "Qualifying gap to pole",
  front_row: "Starts on the front row",
  pole_x_track_pole_win: "On pole where pole often wins",
  grid_x_overtake: "Grid position where overtaking is hard",
  team_fp_longrun_delta_pct: "Practice long-run pace",
};
/** Units of the Python model's factors, for the chip tooltips. */
export const FACTOR_UNIT: Record<string, string> = {
  team_quali_gap_pct: "% behind the fastest team, last 5 races",
  team_race_pace_delta_pct: "% behind the fastest team, last 5 races",
  team_pit_lane_s: "seconds per stop, last 5 races",
  team_dnf_rate: "share of starts, this regulation era",
  team_dnf_rate_season: "share of starts; last season's at an opener",
  team_race_minus_quali_pct: "percentage points; positive = slower in races",
  driver_h2h_quali: "share of sessions ahead",
  driver_h2h_race: "share of races ahead",
  driver_positions_gained: "places, grid to finish",
  driver_log_starts_since_2018: "log(1 + starts since 2018)",
  driver_starts_here_since_2018: "starts since 2018",
  driver_has_raced_here: "1 or 0",
  driver_seasons_since_2018: "seasons since 2018",
  is_rookie: "1 or 0",
  track_pole_win_rate: "share of races won from pole",
  track_positions_changed: "mean places changed per driver",
  track_grid_finish_corr: "grid-to-finish rank correlation",
  track_dnf_rate: "share of starters",
  track_sc_rate: "share of races",
  champ_position: "position before the race",
  champ_points_share: "share of all points so far",
  driver_last3_finish: "mean finish, last 3 races",
  team_gap_trend: "change in gap per race; negative = closing in",
  grid: "position; pit-lane start = back",
  quali_gap_pct: "% behind pole",
  front_row: "1 or 0",
  pole_x_track_pole_win: "pole × pole win rate here",
  grid_x_overtake: "log(grid) × overtaking difficulty",
  team_fp_longrun_delta_pct: "% behind the fastest team this weekend",
};

const MISSING_PREFIX = "missing:";
const featureOf = (name: string) =>
  name.startsWith(MISSING_PREFIX) ? name.slice(MISSING_PREFIX.length) : name;

export const isKnownFactor = (name: string) => Object.hasOwn(FACTOR_LABEL, featureOf(name));

const warned = new Set<string>();
/**
 * The label for a factor name. `missing:<feature>` reads "<label> unknown".
 * A name with no label is shown as sent and logged once: it means the model changed.
 */
export function factorLabel(name: string): string {
  const feature = featureOf(name);
  if (!Object.hasOwn(FACTOR_LABEL, feature)) {
    if (!warned.has(name)) {
      warned.add(name);
      console.warn(`[pitwall] factor without a label: ${name}`);
    }
    return name;
  }
  const label = FACTOR_LABEL[feature] ?? name;
  return feature === name ? label : `${label} unknown`;
}

/** Round of the next race on or after today; the last round once the season is over. */
export function nextRound(races: { round: number; race_date: string }[], today: string): number {
  const upcoming = races.find((r) => r.race_date >= today);
  return upcoming?.round ?? races[races.length - 1]?.round ?? 1;
}
export const todayISO = () => new Date().toISOString().slice(0, 10);

const UTC_DATE_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
/** A timestamp as "16 Dec 2026, 16:45 UTC": the same text on the server and in any browser. */
export const utcDateTime = (iso: string) => `${UTC_DATE_TIME.format(new Date(iso))} UTC`;
