import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { DriverLink, TeamLink } from "@/components/entity-links";
import { FACTOR_UNIT, factorLabel, pad2, pct } from "@/lib/format";
import { frequentFactors } from "@/lib/model";
import type { DriverLite, RaceLite, SeasonOdds } from "@/lib/queries";

// Scale tops whose quarter steps are round percentages.
const CEILINGS = [0.02, 0.04, 0.08, 0.12, 0.2, 0.4, 0.6, 0.8, 1];
/** The top of the chart's scale for these odds: the first round value at or above the highest one. */
export function oddsCeiling(odds: SeasonOdds["odds"]): number {
  const top = Math.max(0, ...odds.map((o) => Math.max(o.p_win, o.p_podium)));
  return CEILINGS.find((c) => c >= top) ?? 1;
}

function OddsChart({
  driver,
  races,
  odds,
  yMax,
}: {
  driver: DriverLite;
  races: RaceLite[];
  odds: SeasonOdds["odds"];
  yMax: number;
}) {
  const byRace = new Map(odds.map((o) => [o.race_id, o]));
  const data = races.map((r) => {
    const o = byRace.get(r.id);
    return { round: r.round, win: o?.p_win ?? null, podium: o?.p_podium ?? null };
  });
  const nameByRound = new Map(races.map((r) => [r.round, r.name]));
  const color = driver.team.color;
  return (
    <div
      className="mt-3 h-64 w-full"
      role="img"
      aria-label={`${driver.name}: pre-season win and podium odds for ${odds.length} of ${races.length} races. Win is the solid line with dots, podium the dashed line; the numbers are in the table below.`}
      data-testid={`odds-chart-${driver.code}`}
    >
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid stroke="var(--border)" vertical={false} />
          <XAxis
            dataKey="round"
            stroke="var(--muted-foreground)"
            tickLine={false}
            axisLine={false}
            fontSize={11}
            fontFamily="var(--font-mono)"
          />
          <YAxis
            domain={[0, yMax]}
            stroke="var(--muted-foreground)"
            tickLine={false}
            axisLine={false}
            fontSize={11}
            fontFamily="var(--font-mono)"
            width={44}
            ticks={[0, 1, 2, 3, 4].map((i) => (yMax * i) / 4)}
            tickFormatter={(v: number) => `${Number((v * 100).toFixed(1))}%`}
          />
          <Tooltip
            cursor={{ stroke: "var(--border)" }}
            contentStyle={{
              background: "var(--popover)",
              border: "1px solid var(--border)",
              borderRadius: 4,
              fontFamily: "var(--font-mono)",
              fontSize: 12,
            }}
            labelStyle={{ color: "var(--muted-foreground)" }}
            itemStyle={{ color: "var(--foreground)" }}
            labelFormatter={(round: number) => `R${pad2(round)} · ${nameByRound.get(round) ?? ""}`}
            formatter={(v: number) => pct(v)}
          />
          <Line
            type="monotone"
            dataKey="podium"
            name="Podium"
            stroke={color}
            strokeOpacity={0.6}
            strokeWidth={2}
            strokeDasharray="5 4"
            dot={false}
            isAnimationActive={false}
          />
          <Line
            type="monotone"
            dataKey="win"
            name="Win"
            stroke={color}
            strokeWidth={2}
            dot={{ r: 2.5, fill: "var(--background)" }}
            isAnimationActive={false}
          />
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** The chart's numbers as a table, for reading without the lines or their colour. */
function OddsTable({
  driver,
  races,
  odds,
}: {
  driver: DriverLite;
  races: RaceLite[];
  odds: SeasonOdds["odds"];
}) {
  const byRace = new Map(odds.map((o) => [o.race_id, o]));
  return (
    <details className="mt-2 text-xs" data-testid={`odds-table-${driver.code}`}>
      <summary className="cursor-pointer rounded-[2px] py-1 text-muted-foreground hover:text-foreground">
        Show these odds as a table
      </summary>
      <div
        className="mt-2 max-h-72 overflow-y-auto border-t border-border"
        role="region"
        aria-label={`${driver.name}: pre-season odds table, scrolls`}
        tabIndex={0}
      >
        <table className="w-full text-left">
          <caption className="sr-only">
            {driver.name}: pre-season win and podium odds by round
          </caption>
          <thead>
            <tr className="border-b border-border">
              <th scope="col" className="label-caps py-1.5 pr-2 font-normal">
                Rd
              </th>
              <th scope="col" className="label-caps py-1.5 pr-2 font-normal">
                Race
              </th>
              <th scope="col" className="label-caps py-1.5 pr-2 text-right font-normal">
                Win
              </th>
              <th scope="col" className="label-caps py-1.5 text-right font-normal">
                Podium
              </th>
            </tr>
          </thead>
          <tbody>
            {races.map((r) => {
              const o = byRace.get(r.id);
              return (
                <tr key={r.id} className="border-b border-border last:border-b-0">
                  <td className="num py-1.5 pr-2 text-muted-foreground">{pad2(r.round)}</td>
                  <td className="max-w-0 truncate py-1.5 pr-2">
                    {r.name.replace(" Grand Prix", "")}
                  </td>
                  <td className="num py-1.5 pr-2 text-right">{o ? pct(o.p_win) : "—"}</td>
                  <td className="num py-1.5 text-right">{o ? pct(o.p_podium) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** One driver: who he is, his pre-season odds over the season, and his most frequent top factors. */
export function DriverProfile({
  driver,
  races,
  season,
  yMax,
  linked,
}: {
  driver: DriverLite;
  races: RaceLite[];
  /** Pre-season odds and factors; rows of other drivers are ignored. */
  season: SeasonOdds;
  /** Top of the chart's scale, so charts shown side by side compare. */
  yMax: number;
  /** Link the driver's name to his page (on the team page). */
  linked?: boolean;
}) {
  const odds = season.odds.filter((o) => o.driver_id === driver.id);
  const factors = frequentFactors(season.factors.filter((f) => f.driver_id === driver.id));
  const color = driver.team.color;
  return (
    <section
      className="panel min-w-0 p-4"
      aria-label={driver.name}
      data-testid={`driver-profile-${driver.code}`}
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3">
        <span className="h-10 w-1 rounded-[1px]" style={{ backgroundColor: color }} aria-hidden />
        <div className="min-w-0">
          <h2 className="section-title truncate">
            {linked ? <DriverLink code={driver.code}>{driver.name}</DriverLink> : driver.name}
          </h2>
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span className="num">{driver.code}</span>
            {driver.is_reserve && (
              <span
                className="chip label-caps border-foreground/40 text-foreground"
                data-testid="reserve-badge"
              >
                Reserve
              </span>
            )}
          </p>
        </div>
        <span className="num text-3xl text-muted-foreground" aria-label={`Number ${driver.number}`}>
          {driver.number}
        </span>
      </div>

      <dl className="mt-4 grid grid-cols-3 gap-2 border-t border-border pt-3">
        <div className="min-w-0">
          <dt className="label-caps">Team</dt>
          <dd className="truncate text-sm">
            <TeamLink name={driver.team.name}>{driver.team.name}</TeamLink>
          </dd>
        </div>
        <div>
          <dt className="label-caps">Number</dt>
          <dd className="num text-sm">{driver.number}</dd>
        </div>
        <div>
          <dt className="label-caps">2026 championship</dt>
          <dd className="num text-sm" data-testid="last-season-position">
            {driver.last_season_position === null ? (
              <span className="text-muted-foreground">Not classified</span>
            ) : (
              `P${driver.last_season_position}`
            )}
          </dd>
        </div>
      </dl>

      <div className="mt-4 border-t border-border pt-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="label-caps">Pre-season odds by round</h3>
          <p className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <span className="h-0.5 w-4" style={{ backgroundColor: color }} aria-hidden /> Win
            </span>
            <span className="flex items-center gap-1.5">
              <span
                className="w-4 border-t-2 border-dashed opacity-60"
                style={{ borderColor: color }}
                aria-hidden
              />{" "}
              Podium
            </span>
          </p>
        </div>
        {odds.length === 0 ? (
          <p className="mt-3 py-10 text-center text-sm text-muted-foreground">
            The model has sent no pre-season odds for {driver.name}.
          </p>
        ) : (
          <>
            <OddsChart driver={driver} races={races} odds={odds} yMax={yMax} />
            <OddsTable driver={driver} races={races} odds={odds} />
            {odds.length < races.length && (
              <p className="mt-2 text-xs text-muted-foreground">
                Odds stored for <span className="num">{odds.length}</span> of{" "}
                <span className="num">{races.length}</span> races; the line has gaps elsewhere.
              </p>
            )}
          </>
        )}
      </div>

      <div className="mt-4 border-t border-border pt-3">
        <h3 className="label-caps">Most frequent top factors</h3>
        {factors.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No factors stored.</p>
        ) : (
          <ol className="mt-2 divide-y divide-border" aria-label={`Top factors for ${driver.code}`}>
            {factors.map((f) => (
              <li
                key={f.factor}
                className="grid grid-cols-[minmax(0,1fr)_auto_3.5rem] items-baseline gap-3 py-1.5 text-sm"
                title={FACTOR_UNIT[f.factor]}
              >
                <span className="truncate">{factorLabel(f.factor)}</span>
                <span className="num text-xs text-muted-foreground">
                  {f.count} of {odds.length} races
                </span>
                <span className="num text-right">
                  {f.mean >= 0 ? "+" : "−"}
                  {Math.abs(f.mean).toFixed(2)}
                </span>
              </li>
            ))}
          </ol>
        )}
        <p className="mt-2 text-xs text-muted-foreground">
          How often a factor is among the top factors stored for a race, and its average
          contribution to the log-odds of winning in those races.
        </p>
      </div>
    </section>
  );
}
