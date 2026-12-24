import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import {
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { z } from "zod";
import { EmptyState } from "@/components/page-bits";
import { RouteNotFound } from "@/components/route-states";
import { pad2, scoringStarts } from "@/lib/format";
import { defaultStage, isStage, type Stage, STAGES } from "@/lib/model";
import { calendarQuery, scoresQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";

const searchSchema = z.object({
  metric: z.string().optional().catch(undefined),
  stage: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/scoreboard")({
  validateSearch: searchSchema,
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(scoresQuery),
      context.queryClient.ensureQueryData(calendarQuery),
    ]);
  },
  head: () => ({
    meta: [
      { title: "Scoreboard — Pitwall 2027" },
      {
        name: "description",
        content:
          "Brier scores per race and prediction stage for the Pitwall model, its news-adjusted version, the championship-order and grid baselines and the bookmakers, scored on real results only.",
      },
      { property: "og:title", content: "Scoreboard — Pitwall 2027" },
      {
        property: "og:description",
        content:
          "Brier scores per race and prediction stage for the Pitwall model, its news-adjusted version, the championship-order and grid baselines and the bookmakers, scored on real results only.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ScoreboardPage,
  notFoundComponent: RouteNotFound,
});

// `stages`: where a source is scored. The grid and the bookmakers only exist after qualifying
// and are listed at every stage; the championship order is the baseline before qualifying.
const SOURCES = [
  { id: "model", label: "Model", stroke: "var(--chart-1)", dash: undefined, staged: true },
  { id: "news", label: "Model + news", stroke: "var(--chart-1)", dash: "9 3 2 3", staged: true },
  {
    id: "championship",
    label: "Championship order",
    stroke: "var(--chart-3)",
    dash: "12 4",
    staged: true,
  },
  { id: "grid", label: "Grid baseline", stroke: "var(--chart-2)", dash: "6 4", staged: false },
  { id: "bookmaker", label: "Bookmakers", stroke: "var(--chart-2)", dash: "1 4", staged: false },
] as const;
type SourceId = (typeof SOURCES)[number]["id"];

const STAGE_LABEL: Record<Stage, string> = {
  pre_season: "Pre-season",
  race_week: "Race week",
  post_quali: "Post-quali",
};

function ScoreboardPage() {
  const search = Route.useSearch();
  const metric = search.metric === "podium" ? "podium" : "win";
  const { data } = useSuspenseQuery(scoresQuery);
  const scored = new Set(data.scores.filter((s) => s.source === "model").map((s) => s.stage));
  // Without a choice in the address, open the latest stage that has something to show.
  const stage: Stage = isStage(search.stage) ? search.stage : defaultStage(scored, true);
  const { data: cal } = useSuspenseQuery(calendarQuery);

  // The championship order is only a baseline before qualifying; after it, the grid takes over.
  const sources = SOURCES.filter((s) => s.id !== "championship" || stage !== "post_quali");
  const first = cal.races[0];
  const rows = cal.races
    .map((race) => {
      const values: Partial<Record<SourceId, number>> = {};
      for (const s of data.scores) {
        if (s.race_id !== race.id) continue;
        const src = sources.find((x) => x.id === s.source);
        // Model sources follow the chosen stage; the baselines only exist after qualifying.
        if (src && s.stage === (src.staged ? stage : "post_quali"))
          values[src.id] = metric === "win" ? s.brier_win : s.brier_podium;
      }
      return { race, values };
    })
    .filter((r) => Object.keys(r.values).length > 0);

  const zero = (): Record<SourceId, number> => ({
    model: 0,
    news: 0,
    championship: 0,
    grid: 0,
    bookmaker: 0,
  });
  const running = zero();
  const counts = zero();
  const chart = rows.map((r) => {
    // A source only has a point at races it was scored for: a missing score is not a zero.
    const point: Partial<Record<SourceId, number>> = {};
    for (const s of sources) {
      const v = r.values[s.id];
      if (v === undefined) continue;
      running[s.id] += v;
      counts[s.id] += 1;
      point[s.id] = running[s.id];
    }
    return { round: `R${pad2(r.race.round)}`, name: r.race.name, ...point };
  });
  const totals = { ...running };
  // "Best" only compares sources scored on every listed race.
  const complete = sources.filter((s) => counts[s.id] === rows.length);
  const bestTotal = complete.length > 1 ? Math.min(...complete.map((s) => totals[s.id])) : NaN;
  const f = (v: number | undefined) => (v === undefined ? "—" : v.toFixed(4));

  return (
    <div className="page">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label-caps">Scoreboard</p>
          <h1 className="page-title mt-1">Who called it best?</h1>
          <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">
            Brier score per race: the average squared gap between each driver's predicted
            probability and what happened. Lower is better; 0 is perfect.
          </p>
        </div>
        <div className="flex flex-wrap gap-2 max-sm:w-full">
          <nav
            className="panel grid grid-cols-3 gap-1 p-1 max-sm:w-full sm:flex"
            aria-label="Prediction stage"
          >
            {STAGES.map((st) => (
              <Link
                key={st}
                to="."
                from={Route.fullPath}
                search={(prev) => ({ ...prev, stage: st })}
                replace={st === stage}
                aria-current={stage === st ? "page" : undefined}
                className="seg"
              >
                {STAGE_LABEL[st]}
              </Link>
            ))}
          </nav>
          <nav
            className="panel grid grid-cols-2 gap-1 p-1 max-sm:w-full sm:flex"
            aria-label="Scored outcome"
          >
            {(["win", "podium"] as const).map((m) => (
              <Link
                key={m}
                to="."
                from={Route.fullPath}
                search={(prev) => ({ ...prev, metric: m })}
                replace={m === metric}
                aria-current={metric === m ? "page" : undefined}
                className="seg"
              >
                {m === "win" ? "Race win" : "Podium"}
              </Link>
            ))}
          </nav>
        </div>
      </div>

      {rows.length === 0 ? (
        <EmptyState
          className="mt-6"
          title={
            <span data-testid="scoring-starts">
              {!data.hasResults && first ? scoringStarts(first) : "No races scored yet"}
            </span>
          }
        >
          {data.hasResults
            ? "Scores appear here once the model has been re-run after a result is entered."
            : "Only real race results are scored. Each race is added once its result is entered."}
        </EmptyState>
      ) : (
        <>
          <dl
            className={cn(
              "mt-6 grid gap-3 sm:grid-cols-2",
              sources.length > 4 ? "lg:grid-cols-5" : "lg:grid-cols-4",
            )}
          >
            {sources.map((s) => (
              <div key={s.id} className="panel p-4">
                <dt className="flex items-center gap-2">
                  <svg width="28" height="6" aria-hidden>
                    <line
                      x1="0"
                      y1="3"
                      x2="28"
                      y2="3"
                      stroke={s.stroke}
                      strokeWidth="2"
                      strokeDasharray={s.dash}
                    />
                  </svg>
                  <span className="label-caps">{s.label}</span>
                </dt>
                <dd className="mt-2 flex items-baseline gap-2">
                  <span className="num text-2xl xl:text-3xl" data-testid={`total-${s.id}`}>
                    {counts[s.id] > 0 ? totals[s.id].toFixed(4) : "—"}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {counts[s.id] > 0
                      ? `total over ${counts[s.id]} ${counts[s.id] === 1 ? "race" : "races"}`
                      : "not scored at this stage yet"}
                    {counts[s.id] === rows.length && totals[s.id] === bestTotal ? " · best" : ""}
                  </span>
                </dd>
              </div>
            ))}
          </dl>

          <section className="panel mt-4 p-4" aria-labelledby="running-heading">
            <h2 id="running-heading" className="label-caps">
              Running total · {STAGE_LABEL[stage]}
            </h2>
            <div
              className="mt-3 h-72 w-full"
              role="img"
              aria-label={`Running total of Brier scores by round, one line per source. Each line has its own dash pattern; the numbers are in the Per race table below.`}
            >
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={chart} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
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
                    stroke="var(--muted-foreground)"
                    tickLine={false}
                    axisLine={false}
                    fontSize={11}
                    fontFamily="var(--font-mono)"
                    width={52}
                    tickFormatter={(v: number) => v.toFixed(2)}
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
                    formatter={(v: number) => v.toFixed(4)}
                  />
                  {sources.map((s) => (
                    <Line
                      key={s.id}
                      type="monotone"
                      dataKey={s.id}
                      name={s.label}
                      stroke={s.stroke}
                      strokeWidth={2}
                      {...(s.dash ? { strokeDasharray: s.dash } : {})}
                      dot={{ r: 2.5, fill: "var(--background)" }}
                      isAnimationActive={false}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </div>
          </section>

          <section className="panel mt-4" aria-labelledby="per-race-heading">
            <h2 id="per-race-heading" className="label-caps p-4 pb-0">
              Per race
            </h2>
            <div
              className="mt-3 overflow-x-auto"
              role="region"
              aria-label="Per race scores, scrolls sideways"
              tabIndex={0}
            >
              <table className="w-full min-w-[42rem] text-sm">
                <thead>
                  <tr className="border-b border-border text-left">
                    <th scope="col" className="label-caps px-4 py-2 font-normal">
                      Rd
                    </th>
                    <th scope="col" className="label-caps px-4 py-2 font-normal">
                      Race
                    </th>
                    {sources.map((s) => (
                      <th
                        key={s.id}
                        scope="col"
                        className="label-caps px-4 py-2 text-right font-normal"
                      >
                        {s.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => {
                    const best = Math.min(...sources.map((s) => r.values[s.id] ?? Infinity));
                    return (
                      <tr key={r.race.id} className="border-b border-border last:border-b-0">
                        <td className="num px-4 py-2 text-muted-foreground">
                          {pad2(r.race.round)}
                        </td>
                        <td className="px-4 py-2">
                          <Link
                            to="/race/$round"
                            params={{ round: String(r.race.round) }}
                            className="underline-offset-4 hover:underline"
                          >
                            {r.race.name}
                          </Link>
                        </td>
                        {sources.map((s) => {
                          const v = r.values[s.id];
                          return (
                            <td
                              key={s.id}
                              className={cn(
                                "num px-4 py-2 text-right",
                                v === best
                                  ? "font-semibold text-foreground"
                                  : "text-muted-foreground",
                              )}
                            >
                              {f(v)}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">
              Bold marks the best score in each race.{" "}
              {stage === "post_quali"
                ? ""
                : "Championship order is the baseline before qualifying: odds from each driver's championship position before the race (last season's final order before the first race). "}{" "}
              Model and Model + news show the {STAGE_LABEL[stage]} prediction, and only where the
              model has sent odds for that stage. Grid baseline (odds from grid slot alone) and
              Bookmakers only exist after qualifying, so they stay the same at every stage.
            </p>
          </section>
        </>
      )}
    </div>
  );
}
