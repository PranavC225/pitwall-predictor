// The line-up and reserves rule shared by both ingest contracts
// (docs/predictions-ingest.md rule 3, docs/results-ingest.md rule 4).

export interface LineupDriver {
  code: string;
  /** The team's name on the season line-up (teams.name). */
  team: string;
}
export type Reserve = {
  driver_code: string;
  full_name: string;
  team: string;
  driver_number: number;
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The `reserves` list of a request as far as it is readable: code -> team named. */
export function reserveTeams(reserves: unknown): Map<string, string> {
  const out = new Map<string, string>();
  if (!Array.isArray(reserves)) return out;
  for (const r of reserves) {
    if (!isObj(r)) continue;
    const code = r["driver_code"];
    const team = r["team"];
    if (typeof code === "string" && typeof team === "string" && !out.has(code)) out.set(code, team);
  }
  return out;
}

/**
 * The entries of `reserves` that are reserves. A line-up driver in it drives for another team
 * that weekend: the check needs his name there, but he is stored already, under his own team.
 */
export function offLineup(reserves: Reserve[], lineup: LineupDriver[]): Reserve[] {
  const onLineup = new Set(lineup.map((d) => d.code));
  return reserves.filter((r) => !onLineup.has(r.driver_code));
}

/**
 * The reserves half of the rule: every reserve drives (is in `driven`), names a team of the
 * season line-up, is not on the line-up for that team, and is listed once. A line-up driver who
 * is named for another team drives for it that weekend.
 */
export function reserveErrors(
  rule: string,
  reserves: unknown,
  lineup: LineupDriver[],
  driven: ReadonlySet<string>,
  drivenWhere: string,
): string[] {
  if (!Array.isArray(reserves)) return [];
  const errors: string[] = [];
  const teamOf = new Map(lineup.map((d) => [d.code, d.team]));
  const teams = new Set(teamOf.values());
  const seen = new Set<string>();
  for (const r of reserves) {
    if (!isObj(r)) continue;
    const code = r["driver_code"];
    const team = r["team"];
    if (typeof code !== "string") continue;
    if (seen.has(code)) errors.push(`${rule}: reserve ${code} is listed more than once.`);
    seen.add(code);
    if (typeof team === "string" && teamOf.get(code) === team)
      errors.push(`${rule}: reserve ${code} is on the season line-up.`);
    if (typeof team === "string" && !teams.has(team))
      errors.push(`${rule}: reserve ${code} names a team that is not on the line-up: ${team}.`);
    if (!driven.has(code)) errors.push(`${rule}: reserve ${code} is not in ${drivenWhere}.`);
  }
  return errors;
}

/**
 * The drivers half of the rule, for one list of driver codes: each appears once, is on the
 * line-up or named in `reserves`, and every team has exactly two drivers, a driver counting for
 * the team `reserves` gives him, else for his line-up team.
 */
export function lineupErrors(
  rule: string,
  codes: string[],
  lineup: LineupDriver[],
  reserves: ReadonlyMap<string, string>,
): string[] {
  const errors: string[] = [];
  const counts = new Map<string, number>();
  for (const c of codes) counts.set(c, (counts.get(c) ?? 0) + 1);
  const teamOf = new Map(lineup.map((d) => [d.code, d.team]));
  const repeated = [...counts].filter(([, n]) => n > 1).map(([c]) => c);
  const teamFor = (c: string) => reserves.get(c) ?? teamOf.get(c);
  const outside = [...counts.keys()].filter((c) => teamFor(c) === undefined);
  if (repeated.length) errors.push(`${rule}: repeated: ${repeated.sort().join(", ")}.`);
  if (outside.length)
    errors.push(`${rule}: not on the line-up or in reserves: ${outside.sort().join(", ")}.`);

  const byTeam = new Map<string, string[]>();
  for (const d of lineup) if (!byTeam.has(d.team)) byTeam.set(d.team, []);
  for (const c of counts.keys()) {
    const team = teamFor(c);
    if (team !== undefined) byTeam.get(team)?.push(c);
  }
  for (const [team, drivers] of [...byTeam].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (drivers.length === 2) continue;
    const absent = lineup.filter((d) => d.team === team && !counts.has(d.code)).map((d) => d.code);
    errors.push(
      `${rule}: ${team} has ${drivers.length} driver${drivers.length === 1 ? "" : "s"}${
        drivers.length ? ` (${drivers.sort().join(", ")})` : ""
      }, not two${absent.length ? `; missing: ${absent.sort().join(", ")}` : ""}.`,
    );
  }
  return errors;
}
