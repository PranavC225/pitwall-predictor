// Pure checks for the results ingest (docs/results-ingest.md, "Validation rules"), shared by
// POST /api/admin/results and the admin's manual entry form.
import { Validator, type Schema } from "@cfworker/json-schema";
import schema from "../../docs/results-ingest.schema.json";
import {
  lineupErrors,
  reserveErrors,
  reserveTeams,
  type LineupDriver,
  type Reserve,
} from "./lineup-core";

export const RESULT_STATUSES = ["finished", "dnf", "dns", "dsq"] as const;
export type ResultStatus = (typeof RESULT_STATUSES)[number];
export const RESULT_SESSIONS = ["race", "sprint"] as const;
export type ResultSession = (typeof RESULT_SESSIONS)[number];

/** The 2025+ points tables; there is no fastest-lap point. */
export const SESSION_POINTS: Record<ResultSession, readonly number[]> = {
  race: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1],
  sprint: [8, 7, 6, 5, 4, 3, 2, 1],
};
/**
 * A race stopped early: the leader ran at least two laps but under 25 %, 25 to under 50 %, 50 to under 75 % of the
 * distance (FIA 2027 Formula 1 Regulations, Section A, issue 1, Article A2.2.1). A sprint has no such scale: it gives
 * full points, or none under 50 %.
 */
export const REDUCED_RACE_POINTS: readonly (readonly number[])[] = [
  [6, 4, 3, 2, 1],
  [13, 10, 8, 6, 5, 4, 3, 2, 1],
  [19, 14, 12, 10, 8, 6, 4, 3, 2, 1],
];
/** Full points for a classified position; 0 outside the points and when not classified. */
export function pointsFor(session: ResultSession, finishPosition: number | null): number {
  return finishPosition === null ? 0 : (SESSION_POINTS[session][finishPosition - 1] ?? 0);
}

// A type alias, not an interface, so it can be passed to the database as JSON.
export type ResultEntry = {
  driver_code: string;
  grid: number | null;
  finish_position: number | null;
  status: ResultStatus;
  points: number;
};
export interface ResultsBody {
  season: number;
  round: number;
  race: ResultEntry[];
  sprint?: ResultEntry[];
  reserves?: Reserve[];
}
export interface ResultsContext {
  /** Whether `season` and `round` name a race in the races table. */
  raceFound: boolean;
  /** races.is_sprint of that race. */
  isSprint: boolean;
  /** The season line-up: drivers that are not reserves, with their team's name. */
  lineup: LineupDriver[];
}
export type ResultsCheck = { ok: true; data: ResultsBody } | { ok: false; errors: string[] };

const validator = new Validator(schema as unknown as Schema, "2020-12", false);
const WRAPPERS = new Set(["properties", "items", "$ref"]);

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function schemaErrors(body: unknown): string[] {
  const res = validator.validate(body);
  if (res.valid) return [];
  const out = new Set<string>();
  for (const e of res.errors) {
    if (WRAPPERS.has(e.keyword)) continue;
    const at = e.instanceLocation.replace(/^#\/?/, "") || "body";
    out.add(`Rule 1 (schema): ${at}: ${e.error}`);
  }
  if (out.size === 0) out.add("Rule 1 (schema): the body does not match the schema.");
  return [...out];
}

/** Whether every driver has the points of one official reduced scale; one different value and the full table counts. */
function onReducedScale(entries: Record<string, unknown>[]): boolean {
  return REDUCED_RACE_POINTS.some((scale) =>
    entries.every(({ finish_position: finish, points }) => {
      const due = isNum(finish) ? (scale[finish - 1] ?? 0) : 0;
      return isNum(points) && Math.abs(points - due) <= 1e-9;
    }),
  );
}

/** Rules 4 to 8 for one session's list, on whatever part of it is readable. */
function sessionErrors(
  session: ResultSession,
  list: unknown,
  ctx: ResultsContext,
  reserves: ReadonlyMap<string, string>,
  reducedPoints: boolean,
): string[] {
  const entries = Array.isArray(list) ? list.filter(isObj) : [];
  if (entries.length === 0) return [];
  const errors: string[] = [];
  const codes: string[] = [];
  for (const e of entries) if (typeof e["driver_code"] === "string") codes.push(e["driver_code"]);
  errors.push(...lineupErrors(`Rule 4 (line-up, ${session})`, codes, ctx.lineup, reserves));

  const duplicates = (values: number[]) =>
    [...new Set(values.filter((v, i) => values.indexOf(v) !== i))].sort((a, b) => a - b);
  // Rule 5: classified positions are unique and start at 1; gaps are allowed.
  const finishes = entries.map((e) => e["finish_position"]).filter(isNum);
  const dupFinish = duplicates(finishes);
  if (dupFinish.length)
    errors.push(
      `Rule 5 (classified positions, ${session}): position ${dupFinish.join(", ")} is given more than once.`,
    );
  if (finishes.length === 0)
    errors.push(`Rule 5 (classified positions, ${session}): no driver is classified.`);
  else if (Math.min(...finishes) !== 1)
    errors.push(
      `Rule 5 (classified positions, ${session}): the best position is ${Math.min(...finishes)}, not 1.`,
    );
  // Rule 6: grid slots are unique; several pit-lane starters all have null.
  const dupGrid = duplicates(entries.map((e) => e["grid"]).filter(isNum));
  if (dupGrid.length)
    errors.push(`Rule 6 (grid, ${session}): slot ${dupGrid.join(", ")} is given more than once.`);

  const stoppedEarly = session === "race" && onReducedScale(entries);
  for (const e of entries) {
    const who = typeof e["driver_code"] === "string" ? e["driver_code"] : "a driver";
    const finish = e["finish_position"];
    const classified = isNum(finish) && Number.isInteger(finish) && finish >= 1;
    const points = e["points"];
    // Rule 7: points follow the table for the position, or the whole race follows one reduced scale.
    if (!stoppedEarly && isNum(points) && (classified || finish === null)) {
      const full = pointsFor(session, classified ? finish : null);
      if (reducedPoints) {
        if (points < 0 || points > full + 1e-9)
          errors.push(
            `Rule 7 (points, reduced scale, ${session}): ${who} has ${points} points; ${
              classified ? `position ${finish}` : "an unclassified driver"
            } scores at most ${full}.`,
          );
      } else if (Math.abs(points - full) > 1e-9)
        errors.push(
          `Rule 7 (points, ${session}): ${who} has ${points} points; ${
            classified ? `position ${finish}` : "an unclassified driver"
          } scores ${full}.`,
        );
    }
    // Rule 8: status agrees with position.
    const status = e["status"];
    if (status === "finished" && finish === null)
      errors.push(`Rule 8 (status, ${session}): ${who} is finished without a finish_position.`);
    if ((status === "dns" || status === "dsq") && finish !== null && finish !== undefined)
      errors.push(`Rule 8 (status, ${session}): ${who} is ${status} but has a finish_position.`);
  }
  return errors;
}

function drivenCodes(...lists: unknown[]): Set<string> {
  const out = new Set<string>();
  for (const list of lists)
    if (Array.isArray(list))
      for (const e of list)
        if (isObj(e) && typeof e["driver_code"] === "string") out.add(e["driver_code"]);
  return out;
}

/** Season and round as sent, when both are whole numbers; used to look the race up. */
export function resultsRaceKey(body: unknown): { season: number; round: number } | null {
  if (!isObj(body)) return null;
  const season = body["season"];
  const round = body["round"];
  return Number.isInteger(season) && Number.isInteger(round)
    ? { season: season as number, round: round as number }
    : null;
}

/**
 * Checks a results request against every validation rule and returns all failures.
 * Rules 2 to 8 are checked on whatever part of the body is readable, even when the schema fails.
 */
export function validateResults(body: unknown, ctx: ResultsContext): ResultsCheck {
  const errors = schemaErrors(body);
  const key = resultsRaceKey(body);
  if (key && !ctx.raceFound)
    errors.push(`Rule 2 (race): no race for season ${key.season}, round ${key.round}.`);
  if (isObj(body)) {
    const hasSprint = body["sprint"] !== undefined;
    if (ctx.raceFound && hasSprint !== ctx.isSprint)
      errors.push(
        ctx.isSprint
          ? "Rule 3 (sprint): this is a sprint weekend, but the request has no sprint list."
          : "Rule 3 (sprint): this is not a sprint weekend, but the request has a sprint list.",
      );
    const reserves = reserveTeams(body["reserves"]);
    errors.push(
      ...reserveErrors(
        "Rule 4 (line-up)",
        body["reserves"],
        ctx.lineup,
        drivenCodes(body["race"], body["sprint"]),
        "race or sprint",
      ),
    );
    for (const session of RESULT_SESSIONS)
      errors.push(...sessionErrors(session, body[session], ctx, reserves, false));
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, data: body as ResultsBody };
}

export interface ManualResultInput {
  season: number;
  round: number;
  session: ResultSession;
  entries: unknown;
  reserves?: unknown;
  /** The admin ticked "reduced points": rule 7 allows any points up to the full table. */
  reducedPoints: boolean;
}
export type ManualCheck =
  { ok: true; entries: ResultEntry[]; reserves: Reserve[] } | { ok: false; errors: string[] };

/**
 * The manual entry form saves one session at a time through the same rules as the endpoint.
 * Two differences: the other session is left as stored (so rule 3 only refuses a sprint on a
 * weekend without one), and with `reducedPoints` rule 7 accepts any points up to the full ones.
 */
export function validateManualResult(input: ManualResultInput, ctx: ResultsContext): ManualCheck {
  const hasReserves = Array.isArray(input.reserves) && input.reserves.length > 0;
  // The session shape is the same for race and sprint, so the list is checked as the schema's `race`.
  const body = {
    season: input.season,
    round: input.round,
    race: input.entries,
    ...(hasReserves ? { reserves: input.reserves } : {}),
  };
  const errors = schemaErrors(body).map((e) =>
    input.session === "sprint" ? e.replace(/: race(\/|:)/, ": sprint$1") : e,
  );
  if (!ctx.raceFound)
    errors.push(`Rule 2 (race): no race for season ${input.season}, round ${input.round}.`);
  else if (input.session === "sprint" && !ctx.isSprint)
    errors.push("Rule 3 (sprint): this is not a sprint weekend, so it has no sprint result.");
  errors.push(
    ...reserveErrors(
      "Rule 4 (line-up)",
      input.reserves,
      ctx.lineup,
      drivenCodes(input.entries),
      `the ${input.session} result`,
    ),
    ...sessionErrors(
      input.session,
      input.entries,
      ctx,
      reserveTeams(input.reserves),
      input.reducedPoints,
    ),
  );
  return errors.length > 0
    ? { ok: false, errors }
    : {
        ok: true,
        entries: input.entries as ResultEntry[],
        reserves: hasReserves ? (input.reserves as Reserve[]) : [],
      };
}
