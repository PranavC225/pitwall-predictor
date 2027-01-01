import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { format, parseISO } from "date-fns";
import { useMemo, useState } from "react";
import { z } from "zod";
import { EmptyState } from "@/components/page-bits";
import { RacePlayer } from "@/components/race-replay";
import { RaceSelect } from "@/components/race-select";
import { RouteNotFound } from "@/components/route-states";
import { CornerNote } from "@/components/track-drawing";
import { Button } from "@/components/ui/button";
import type { PlacedCorner } from "@/lib/corners";
import { REPLAYS, replayQuery } from "@/lib/data/replay";
import {
  cleanRaceKey,
  raceKey,
  simulatedCars,
  type ReplayRace,
  type SimulatedRace,
} from "@/lib/replay";
import { compoundLabel } from "@/lib/simulate-core";
import { usePageTitle } from "@/lib/use-page-title";
import type { SpeedState } from "@/lib/use-playback";
import { simulatePastInWorker } from "@/lib/use-simulate";

const searchSchema = z.object({
  // Coerced, because the router reads a value like 2024 or 44 as a number.
  race: z.coerce.string().transform(cleanRaceKey).optional(),
  view: z.coerce.string().optional(),
});
const VIEWS = [
  { view: undefined, label: "Actual race" },
  { view: "simulated", label: "Simulated race" },
];
const COVERED = `Replays cover ${REPLAYS.races[0]?.season} to ${REPLAYS.races.at(-1)?.season}. Later races are not in the app yet.`;
const DESCRIPTION =
  "Watch any race since 2023 again on its circuit outline, with safety cars, red flags and pit stops, and compare it with the simulator's version.";

export const Route = createFileRoute("/replay")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ race: search.race }),
  loader: async ({ context, deps }) => {
    // The loader is part of the main bundle: load the list of races only on this page.
    const data = await import("@/lib/data/replay");
    const latest = data.REPLAYS.races.at(-1);
    const key = deps.race ?? (latest ? raceKey(latest) : "");
    await context.queryClient.ensureQueryData(data.replayQuery(key));
    return { key };
  },
  head: () => ({
    meta: [
      { title: "Race replay — Pitwall 2027" },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: "Race replay — Pitwall 2027" },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: ReplayPage,
  notFoundComponent: RouteNotFound,
});

function ReplayPage() {
  const { key } = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data } = useSuspenseQuery(replayQuery(key));
  const leftOut = REPLAYS.left_out.find((r) => raceKey(r) === key);
  const simulated = search.view === "simulated" && !!data?.race.sim;
  usePageTitle(
    data
      ? `${data.race.name} ${data.race.season} ${simulated ? "simulated race" : "replay"}`
      : "Race replay",
  );
  // Held here, so that they stay when another race is chosen.
  const speed = useState(30);
  const [followed, setFollowed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (code: string) =>
    setFollowed((now) => {
      const next = new Set(now);
      if (!next.delete(code)) next.add(code);
      return next;
    });

  return (
    <div className="page">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label-caps">Race replay</p>
          <h1 className="page-title mt-1">
            {data ? `${data.race.name} ${data.race.season}` : "Past races"}
          </h1>
          {data && (
            <p className="num mt-1.5 text-sm text-muted-foreground">
              {simulated
                ? `Simulated · ${data.race.sim!.laps} laps · one typical race of 2,000, not what happened`
                : `${format(parseISO(data.race.date), "d MMM yyyy")} · ${data.race.laps} laps`}
            </p>
          )}
          {data && <p className="mt-1 text-xs text-muted-foreground">{COVERED}</p>}
        </div>
        <RaceSelect
          id="replay-race"
          races={REPLAYS.races}
          value={data ? key : ""}
          onChange={(race) => void navigate({ to: ".", search: (prev) => ({ ...prev, race }) })}
        />
      </div>
      {data ? (
        <RaceView
          key={key}
          race={data.race}
          points={data.points}
          corners={data.corners}
          simulated={simulated}
          speed={speed}
          followed={followed}
          onToggle={toggle}
        />
      ) : (
        <EmptyState className="mt-4" title="No replay of this race">
          {leftOut && `The lap data of the ${leftOut.season} ${leftOut.name} is incomplete. `}
          {COVERED} Pick another race from the list.
        </EmptyState>
      )}
    </div>
  );
}

function RaceView({
  race,
  points,
  corners,
  simulated,
  ...choices
}: {
  race: ReplayRace;
  points: [number, number][];
  corners: PlacedCorner[];
  simulated: boolean;
  speed: SpeedState;
  followed: ReadonlySet<string>;
  onToggle: (code: string) => void;
}) {
  const simulation = useQuery({
    queryKey: ["replay-sim", raceKey(race)],
    queryFn: () => simulatePastInWorker(race),
    enabled: simulated,
    staleTime: Infinity,
  });
  const result = simulated ? simulation.data : null;
  const run = useMemo(() => {
    if (!simulated) return race;
    return result ? simulatedCars(race, result) : null;
  }, [race, simulated, result]);

  return (
    <>
      {race.sim && (
        <nav
          className="mt-4 grid grid-cols-2 gap-1 max-sm:w-full sm:flex"
          aria-label="Actual or simulated race"
        >
          {VIEWS.map(({ view, label }) => (
            <Link
              key={label}
              to="."
              from={Route.fullPath}
              search={(prev) => ({ ...prev, view })}
              replace={simulated === (view === "simulated")}
              className="seg"
              activeOptions={{ exact: true }}
            >
              {label}
            </Link>
          ))}
        </nav>
      )}
      {simulated && simulation.isError ? (
        <div className="panel mt-4 p-4 text-sm" role="alert">
          <p>The simulation did not finish.</p>
          <Button className="mt-3" variant="outline" onClick={() => void simulation.refetch()}>
            Run it again
          </Button>
        </div>
      ) : (
        <RacePlayer
          run={run}
          track={race.track}
          points={points}
          corners={corners}
          waiting="Simulating 2,000 races…"
          {...choices}
        />
      )}
      <Results race={race} simulated={result ?? null} />
      <Notes race={race} />
    </>
  );
}

function Results({ race, simulated }: { race: ReplayRace; simulated: SimulatedRace | null }) {
  const cars = [...race.cars].sort((a, b) => a.finish - b.finish);
  const inSimulation = new Map(simulated?.drivers.map((d) => [d.code, d]));
  return (
    <section
      className="panel mt-3 p-4"
      aria-labelledby="replay-results"
      data-testid="replay-results"
    >
      <h2 id="replay-results" className="section-title">
        {simulated ? "Actual against simulated" : "Result"}
      </h2>
      {simulated && (
        <p className="mt-1 max-w-3xl text-xs text-muted-foreground">
          The replay shows one typical race of the 2,000 simulated. The average is over all of them.
        </p>
      )}
      <div className="mt-3 overflow-x-auto">
        <table className="w-full min-w-[40rem] text-left text-xs">
          <thead className="text-muted-foreground">
            <tr>
              <th className="py-1 pr-3 font-normal">Driver</th>
              <th className="py-1 pr-3 font-normal">Grid</th>
              <th className="py-1 pr-3 font-normal">{simulated ? "Actual finish" : "Finish"}</th>
              {simulated && (
                <>
                  <th className="py-1 pr-3 font-normal">Simulated finish</th>
                  <th className="py-1 pr-3 font-normal">Average simulated finish</th>
                </>
              )}
              <th className="py-1 pr-3 font-normal">
                {simulated ? "Actual tyres (stop lap)" : "Tyres (stop lap)"}
              </th>
            </tr>
          </thead>
          <tbody>
            {cars.map((car) => {
              const sim = inSimulation.get(car.code);
              const classified = car.status === "Finished" || car.status === "Lapped";
              return (
                <tr key={car.code} className="border-t border-border">
                  <th scope="row" className="whitespace-nowrap py-1 pr-3 font-normal">
                    <span
                      className="mr-2 inline-block h-3 w-1 align-middle"
                      style={{ backgroundColor: car.color }}
                      aria-hidden
                    />
                    {car.name}
                  </th>
                  <td className="num py-1 pr-3">
                    {car.grid || (car.times.length > 0 ? "Pit lane" : "—")}
                  </td>
                  <td className="num py-1 pr-3">
                    {car.finish}
                    {!classified && <span className="text-muted-foreground"> {car.status}</span>}
                  </td>
                  {simulated && (
                    <>
                      <td className="num py-1 pr-3">{sim?.finish ?? "—"}</td>
                      <td className="num py-1 pr-3">{sim?.meanFinish.toFixed(1) ?? "—"}</td>
                    </>
                  )}
                  <td className="num py-1 pr-3">
                    {[
                      compoundLabel(car.start),
                      ...car.stops.map((s) => `${compoundLabel(s.compound)} (${s.lap})`),
                    ].join(", ")}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Notes({ race }: { race: ReplayRace }) {
  const stoppages = race.events.filter((e) => e.stopped);
  const minutes = Math.round(stoppages.reduce((sum, e) => sum + e.stopped!, 0) / 60);
  const noLap = race.cars.filter((c) => c.times.length === 0).map((c) => c.name);
  return (
    <section
      className="mt-4 max-w-3xl space-y-2 text-xs text-muted-foreground"
      aria-label="About this replay"
    >
      <p>
        Positions on the track are worked out from each car's lap times, not from GPS: cars cross
        the line at the recorded time and slow for the corners in between. The table gives the
        official result, which includes penalties and disqualifications, so it can differ from the
        order on the road.
      </p>
      {noLap.length > 0 && (
        <p>
          Without a completed lap there is no time to place a car by, so{" "}
          {new Intl.ListFormat("en-GB").format(noLap)} {noLap.length > 1 ? "are" : "is"} shown as
          out from the start and not on the map.
        </p>
      )}
      {stoppages.length > 0 && (
        <p>
          {stoppages.length > 1
            ? `The race was stopped ${stoppages.length} times under a red flag, for ${minutes} minutes in total.`
            : `The race was stopped for ${minutes} minutes under a red flag.`}{" "}
          That time is cut from the clock.
        </p>
      )}
      <p>
        {race.sim
          ? "The simulated race is set up from that weekend's qualifying and from earlier races, with two exceptions: the effect of fuel on lap time is estimated from all races at a circuit, later ones too, and until 2026 the number of laps at a circuit's first race since 2023 is the number that race ran. It is a dry race with the simulator's own strategies and safety cars, so it shows how the race could have gone and not a forecast."
          : "There is no simulated version: too little had been raced by then to set up the simulator."}
      </p>
      {race.sim && race.sim.laps !== race.laps && (
        <p>
          The simulated race runs over {race.sim.laps} laps,{" "}
          {race.season < 2027
            ? "the most in an earlier race here since 2023"
            : "the scheduled distance"}
          . The race itself ran {race.laps}.
        </p>
      )}
      {REPLAYS.left_out.map((r) => (
        <p key={raceKey(r)}>
          The {r.season} {r.name} is not in the list because the lap data is incomplete.
        </p>
      ))}
      <CornerNote />
      <p>
        Lap times, stops and race control messages from{" "}
        <a className="underline hover:text-foreground" href="https://openf1.org">
          OpenF1
        </a>
        , {race.licence}. Grid and results from{" "}
        <a className="underline hover:text-foreground" href="https://github.com/jolpica/jolpica-f1">
          Jolpica
        </a>
        .
      </p>
    </section>
  );
}
