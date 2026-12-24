import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { formatDistanceToNow, parseISO } from "date-fns";
import { Fragment } from "react";
import { EmptyState } from "@/components/page-bits";
import { CircuitOutline } from "@/components/circuit-outline";
import { RouteNotFound } from "@/components/route-states";
import { RunModelButton } from "@/components/run-model-button";
import { SeasonOutlook } from "@/components/season-outlook";
import { dateRange, nextRound, pad2, pct, STAGE_LABEL, todayISO } from "@/lib/format";
import { expectedTotals, latestStageOdds } from "@/lib/model";
import { calendarQuery, driversQuery, seasonOddsQuery } from "@/lib/queries";

const DESCRIPTION =
  "All 24 rounds of the 2027 Formula 1 season with sprint weekends, each race's three most likely winners and each driver's expected wins and podiums.";

export const Route = createFileRoute("/")({
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(calendarQuery),
      context.queryClient.ensureQueryData(driversQuery),
      context.queryClient.ensureQueryData(seasonOddsQuery),
    ]);
  },
  head: () => ({
    meta: [
      { title: "2027 season calendar — Pitwall 2027" },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: "2027 season calendar — Pitwall 2027" },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: SeasonPage,
  notFoundComponent: RouteNotFound,
});

function SeasonPage() {
  const { data: cal } = useSuspenseQuery(calendarQuery);
  const { data: drivers } = useSuspenseQuery(driversQuery);
  const { data: seasonOdds } = useSuspenseQuery(seasonOddsQuery);
  const driverById = new Map(drivers.map((d) => [d.id, d]));
  const next = nextRound(cal.races, todayISO());
  const sprints = cal.races.filter((r) => r.is_sprint).length;

  // Only the Python model's odds count here, each race at the latest stage it has sent.
  const latest = latestStageOdds(seasonOdds);
  const topFor = (raceId: string) => {
    const race = latest.get(raceId);
    if (!race) return null;
    const top = race.odds.flatMap((o) => {
      const driver = driverById.get(o.driver_id);
      return driver ? [{ driver, p_win: o.p_win }] : [];
    });
    return top.length ? { stage: race.stage, top: top.slice(0, 3) } : null;
  };

  return (
    <div className="page">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label-caps">Season overview</p>
          <h1 className="page-title mt-1">2027 calendar</h1>
        </div>
        <dl className="flex flex-wrap items-end gap-x-8 gap-y-3">
          <div>
            <dt className="label-caps">Rounds</dt>
            <dd className="num text-2xl">{cal.races.length}</dd>
          </div>
          <div>
            <dt className="label-caps">Sprints</dt>
            <dd className="num text-2xl">{sprints}</dd>
          </div>
          <div>
            <dt className="label-caps">Model</dt>
            <dd className="num text-sm">
              {cal.lastRun ? (
                <>
                  {cal.lastRun.model_version}
                  <span className="text-muted-foreground">
                    {" "}
                    · received{" "}
                    {formatDistanceToNow(parseISO(cal.lastRun.created_at), { addSuffix: true })}
                  </span>
                </>
              ) : (
                <span className="text-muted-foreground">no odds received yet</span>
              )}
            </dd>
          </div>
          <RunModelButton label={cal.lastRun ? "Re-run model" : "Run model"} />
        </dl>
      </div>

      <SeasonOutlook totals={expectedTotals(latest)} drivers={driverById} races={latest.size} />

      {cal.races.length === 0 && (
        <EmptyState className="mt-8" title="No races stored yet">
          The 2027 calendar appears here once it has been loaded.
        </EmptyState>
      )}
      <ol className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {cal.races.map((race) => {
          const odds = topFor(race.id);
          const fav = odds?.top[0];
          const isNext = race.round === next;
          return (
            <li key={race.id}>
              <Link
                to="/race/$round"
                params={{ round: String(race.round) }}
                aria-label={[
                  race.name,
                  `round ${race.round}`,
                  dateRange(race.start_date, race.race_date),
                  race.is_sprint && "sprint weekend",
                  isNext && "next race",
                ]
                  .filter(Boolean)
                  .join(", ")}
                aria-describedby={`card-odds-${race.round}`}
                className="panel group flex h-full flex-col p-4 transition-colors hover:border-foreground/30 hover:bg-accent/40 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="num text-xs text-muted-foreground">R{pad2(race.round)}</span>
                    {race.is_sprint && (
                      <span className="chip label-caps border-foreground/40 text-foreground">
                        Sprint
                      </span>
                    )}
                    {isNext && (
                      <span className="chip label-caps border-primary bg-primary text-primary-foreground">
                        Next
                      </span>
                    )}
                  </div>
                  <span className="num text-xs text-muted-foreground">
                    {dateRange(race.start_date, race.race_date)}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3">
                  <div className="min-w-0">
                    <h2 className="section-title truncate">
                      {race.name.replace(" Grand Prix", "")}
                    </h2>
                    <p className="truncate text-xs text-muted-foreground">
                      {race.circuit.name} · {race.circuit.location}
                    </p>
                  </div>
                  <CircuitOutline
                    points={race.circuit.outline_points}
                    accent={fav?.driver.team.color}
                    label={`${race.circuit.name} outline`}
                    className="h-14 w-20 shrink-0"
                  />
                </div>
                <div className="mt-4 border-t border-border pt-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="label-caps">Win odds</span>
                    {odds && (
                      <span className="text-xs text-muted-foreground">
                        {STAGE_LABEL[odds.stage] ?? odds.stage}
                      </span>
                    )}
                  </div>
                  {odds && fav ? (
                    <>
                      <p
                        id={`card-odds-${race.round}`}
                        className="num mt-1.5 flex flex-wrap gap-x-1.5 text-sm"
                      >
                        {odds.top.map((d, i) => (
                          <Fragment key={d.driver.id}>
                            {i > 0 && (
                              <span className="text-muted-foreground" aria-hidden>
                                ·
                              </span>
                            )}
                            <span className={i === 0 ? "font-semibold" : undefined}>
                              {d.driver.code} {pct(d.p_win, 0)}
                            </span>
                          </Fragment>
                        ))}
                      </p>
                      <div className="mt-2 flex h-1.5 gap-[2px]" aria-hidden>
                        <span
                          className="rounded-l-[2px]"
                          style={{
                            width: `${fav.p_win * 100}%`,
                            backgroundColor: fav.driver.team.color,
                          }}
                        />
                        <span className="flex-1 rounded-r-[2px] bg-foreground/15" />
                      </div>
                    </>
                  ) : (
                    <p
                      id={`card-odds-${race.round}`}
                      className="mt-1.5 text-xs text-muted-foreground"
                    >
                      No model odds yet
                    </p>
                  )}
                </div>
              </Link>
            </li>
          );
        })}
      </ol>
      <p className="mt-6 max-w-3xl text-xs text-muted-foreground">
        Win odds: the three most likely winners at the latest stage the model has sent odds for. The
        bar is the favourite&apos;s share of the win chance against the rest of the field. Circuit
        outlines from bacinger/f1-circuits (MIT).
      </p>
    </div>
  );
}
