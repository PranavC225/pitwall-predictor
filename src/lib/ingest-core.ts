// Pure checks for the prediction ingest (docs/predictions-ingest.md, "Validation rules").
import { Validator, type Schema } from "@cfworker/json-schema";
import schema from "../../docs/predictions-ingest.schema.json";
import type { Stage } from "./model";

// A type alias, not an interface, so it can be passed to the database as JSON.
export type IngestFactor = {
  factor: string;
  raw_value: number | null;
  value: number;
  weight: number;
  contribution: number;
  field_mean: number;
};
export interface IngestDriver {
  driver_code: string;
  p_win: number;
  p_podium: number;
  factors: IngestFactor[];
}
export interface IngestBody {
  season: number;
  round: number;
  stage: Stage;
  model_version: string;
  generated_at: string;
  drivers: IngestDriver[];
}

export interface IngestContext {
  /** Whether `season` and `round` name a race in the races table. */
  raceFound: boolean;
  /** Driver codes on the season's line-up (the drivers table). */
  lineup: string[];
}

export type IngestCheck = { ok: true; data: IngestBody } | { ok: false; errors: string[] };

const validator = new Validator(schema as unknown as Schema, "2020-12", false);
// Wrapper keywords only repeat what the errors beneath them say.
const WRAPPERS = new Set(["properties", "items", "$ref", "additionalProperties"]);

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

function schemaErrors(body: unknown): string[] {
  const res = validator.validate(body);
  if (res.valid) return [];
  const out = new Set<string>();
  for (const e of res.errors) {
    if (WRAPPERS.has(e.keyword) && e.keyword !== "additionalProperties") continue;
    const at = e.instanceLocation.replace(/^#\/?/, "") || "body";
    out.add(`Rule 1 (schema): ${at}: ${e.error}`);
  }
  if (out.size === 0) out.add("Rule 1 (schema): the body does not match the schema.");
  return [...out];
}

/** Season and round as sent, when both are whole numbers; used to look the race up. */
export function ingestRaceKey(body: unknown): { season: number; round: number } | null {
  if (!isObj(body)) return null;
  const season = body["season"];
  const round = body["round"];
  return Number.isInteger(season) && Number.isInteger(round)
    ? { season: season as number, round: round as number }
    : null;
}

/**
 * Checks a request against every validation rule and returns all failures, not just the first.
 * Rules 2 to 8 are checked on whatever part of the body is readable, even when the schema fails.
 */
export function validateIngest(body: unknown, ctx: IngestContext): IngestCheck {
  const errors = schemaErrors(body);
  const key = ingestRaceKey(body);
  if (key && !ctx.raceFound) {
    errors.push(`Rule 2 (race): no race for season ${key.season}, round ${key.round}.`);
  }

  const drivers =
    isObj(body) && Array.isArray(body["drivers"]) ? body["drivers"].filter(isObj) : [];
  if (drivers.length > 0) {
    // Rule 3: every line-up driver exactly once.
    const counts = new Map<string, number>();
    for (const d of drivers) {
      const code = d["driver_code"];
      if (typeof code === "string") counts.set(code, (counts.get(code) ?? 0) + 1);
    }
    const lineup = new Set(ctx.lineup);
    const repeated = [...counts].filter(([, n]) => n > 1).map(([c]) => c);
    const missing = ctx.lineup.filter((c) => !counts.has(c));
    const outside = [...counts.keys()].filter((c) => !lineup.has(c));
    if (repeated.length) errors.push(`Rule 3 (line-up): repeated: ${repeated.sort().join(", ")}.`);
    if (missing.length) errors.push(`Rule 3 (line-up): missing: ${missing.sort().join(", ")}.`);
    if (outside.length)
      errors.push(`Rule 3 (line-up): not on the line-up: ${outside.sort().join(", ")}.`);

    let sumWin = 0;
    let sumPodium = 0;
    let allWin = true;
    let allPodium = true;
    for (const d of drivers) {
      const who = typeof d["driver_code"] === "string" ? d["driver_code"] : "a driver";
      const w = d["p_win"];
      const p = d["p_podium"];
      // Rule 4: strictly between 0 and 1.
      if (isNum(w)) {
        sumWin += w;
        if (!(w > 0 && w < 1))
          errors.push(`Rule 4 (probabilities): ${who} p_win ${w} is not strictly between 0 and 1.`);
      } else allWin = false;
      if (isNum(p)) {
        sumPodium += p;
        if (!(p > 0 && p < 1))
          errors.push(
            `Rule 4 (probabilities): ${who} p_podium ${p} is not strictly between 0 and 1.`,
          );
      } else allPodium = false;
      // Rule 7: a win is a podium.
      if (isNum(w) && isNum(p) && p < w - 1e-9)
        errors.push(`Rule 7 (podium covers win): ${who} p_podium ${p} is below p_win ${w}.`);
      // Rule 8: contribution = value x weight; factor names unique per driver.
      const factors = Array.isArray(d["factors"]) ? d["factors"].filter(isObj) : [];
      const names = new Set<string>();
      for (const f of factors) {
        const name = typeof f["factor"] === "string" ? f["factor"] : "?";
        if (names.has(name)) errors.push(`Rule 8 (factors): ${who} repeats factor ${name}.`);
        names.add(name);
        const v = f["value"];
        const wt = f["weight"];
        const c = f["contribution"];
        if (isNum(v) && isNum(wt) && isNum(c) && Math.abs(c - v * wt) > 1e-6)
          errors.push(
            `Rule 8 (factors): ${who} ${name} contribution ${c} is not value × weight (${v * wt}).`,
          );
      }
    }
    // Rules 5 and 6: sums over the field.
    if (allWin && Math.abs(sumWin - 1) > 1e-6)
      errors.push(`Rule 5 (win sums to 1): p_win sums to ${sumWin}.`);
    if (allPodium && Math.abs(sumPodium - 3) > 1e-6)
      errors.push(`Rule 6 (podium sums to 3): p_podium sums to ${sumPodium}.`);
  }

  return errors.length > 0 ? { ok: false, errors } : { ok: true, data: body as IngestBody };
}

/** The bearer token from an Authorization header, or null. */
export function bearerToken(header: string | null | undefined): string | null {
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header ?? "");
  return m?.[1] ?? null;
}
