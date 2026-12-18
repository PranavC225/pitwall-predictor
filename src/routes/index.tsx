import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { formatDistanceToNow, parseISO } from "date-fns";
import { EmptyState } from "@/components/page-bits";
import { CircuitOutline } from "@/components/circuit-outline";
import { RouteError, RouteNotFound } from "@/components/route-states";
import { RunModelButton } from "@/components/run-model-button";
import { dateRange, nextRound, pad2, pct, STAGE_LABEL, todayISO } from "@/lib/format";
import { isModelVersion, STAGES } from "@/lib/model";
import { calendarQuery, driversQuery } from "@/lib/queries";

export const Route = createFileRoute("/")({
  loader: async ({ context }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(calendarQuery),
      context.queryClient.ensureQueryData(driversQuery),
    ]);
  },
  head: () => ({
    meta: [
      { title: "2027 season calendar — Pitwall 2027" },
      {
        name: "description",
        content:
          "All 24 rounds of the 2027 Formula 1 season with sprint weekends and the model's favourite for each race.",
      },
      { property: "og:title", content: "2027 season calendar — Pitwall 2027" },
      {
        property: "og:description",
        content:
          "All 24 rounds of the 2027 Formula 1 season with sprint weekends and the model's favourite for each race.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: SeasonPage,
  errorComponent: RouteError,
  notFoundComponent: RouteNotFound,
});

function SeasonPage() {
  const { data: cal } = useSuspenseQuery(calendarQuery);
  const { data: drivers } = useSuspenseQuery(driversQuery);
  const driverById = new Map(drivers.map((d) => [d.id, d]));
  const next = nextRound(cal.races, todayISO());
  const sprints = cal.races.filter((r) => r.is_sprint).length;

  // Only the Python model's odds count here: the favourite at the latest stage it has sent.
  const favouriteFor = (raceId: string) => {
    for (const stage of [...STAGES].reverse()) {
      const fav = cal.favourites.find(
        (f) => f.race_id === raceId && f.stage === stage && isModelVersion(f.model_version),
      );
      const driver = fav ? driverById.get(fav.driver_id) : undefined;
      if (fav && driver) return { fav, driver, stage };
    }
    return null;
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

      {cal.races.length === 0 && (
        <EmptyState className="mt-8" title="No races stored yet">
          The 2027 calendar appears here once it has been loaded.
        </EmptyState>
      )}
      <ol className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {cal.races.map((race) => {
          const f = favouriteFor(race.id);
          const isNext = race.round === next;
          return (
            <li key={race.id}>
              <Link
                to="/race/$round"
                params={{ round: String(race.round) }}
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
                    accent={f?.driver.team.color}
                    label={`${race.circuit.name} outline`}
                    className="h-14 w-20 shrink-0"
                  />
                </div>
                <div className="mt-4 flex items-center justify-between gap-2 border-t border-border pt-3">
                  <span className="label-caps">Favourite</span>
                  {f ? (
                    <span
                      className="flex min-w-0 items-center gap-2"
                      title={`${STAGE_LABEL[f.stage] ?? f.stage} prediction`}
                    >
                      <span
                        className="size-2.5 shrink-0 rounded-[1px]"
                        style={{ backgroundColor: f.driver.team.color }}
                        aria-hidden
                      />
                      <span className="num text-sm font-semibold">{f.driver.code}</span>
                      <span className="truncate text-xs text-muted-foreground">
                        {f.driver.team.short_name}
                      </span>
                      <span className="num text-sm">{pct(f.fav.p_win)}</span>
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">No model odds yet</span>
                  )}
                </div>
              </Link>
            </li>
          );
        })}
      </ol>
      <p className="mt-6 max-w-3xl text-xs text-muted-foreground">
        Favourite = highest win probability at the latest stage the model has sent odds for. Circuit
        outlines are stylised sketches, not surveyed track maps.
      </p>
    </div>
  );
}
