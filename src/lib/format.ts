import { format, parseISO } from "date-fns";

export const pct = (v: number, digits = 1) => `${(v * 100).toFixed(digits)}%`;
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
export const FACTOR_LABEL: Record<string, string> = {
  team_pace: "Car pace",
  driver_skill: "Driver",
  experience: "Experience",
  track_fit: "Track fit",
  weather_fit: "Weather",
  grid_position: "Grid slot",
};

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
