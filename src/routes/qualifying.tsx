import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { format, parseISO } from "date-fns";
import { useMemo, useState } from "react";
import { z } from "zod";
import { EmptyState, PageSkeleton } from "@/components/page-bits";
import { QualiCompare } from "@/components/quali-compare";
import { RaceSelect } from "@/components/race-select";
import { RouteNotFound } from "@/components/route-states";
import { CornerNote } from "@/components/track-drawing";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { PlacedCorner } from "@/lib/corners";
import { qualiIndexQuery, qualiQuery } from "@/lib/data/quali";
import {
  choosePair,
  leftOutLaps,
  raceProblem,
  type QualiIndex,
  type QualiLap,
  type QualiSession,
} from "@/lib/quali";
import { cleanRaceKey, raceKey } from "@/lib/replay";
import type { Track } from "@/lib/tracks";
import { usePageTitle } from "@/lib/use-page-title";
import type { SpeedState } from "@/lib/use-playback";

const searchSchema = z.object({
  // Coerced, because the router reads a value like 2024 or 44 as a number.
  race: z.coerce.string().transform(cleanRaceKey).optional(),
  a: z.coerce.string().toUpperCase().optional(),
  b: z.coerce.string().toUpperCase().optional(),
});
const DESCRIPTION =
  "Compare two drivers' fastest qualifying laps from 2023 on: speed, throttle and brake over the lap, with both cars on the circuit outline.";

export const Route = createFileRoute("/qualifying")({
  validateSearch: searchSchema,
  head: () => ({
    meta: [
      { title: "Qualifying comparison — Pitwall 2027" },
      { name: "description", content: DESCRIPTION },
      { property: "og:title", content: "Qualifying comparison — Pitwall 2027" },
      { property: "og:description", content: DESCRIPTION },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: QualifyingPage,
  notFoundComponent: RouteNotFound,
});

function QualifyingPage() {
  const index = useQuery(qualiIndexQuery);
  if (index.data) return <Sessions index={index.data} />;
  if (index.isPending) return <PageSkeleton />;
  return (
    <div className="page">
      <h1 className="page-title">Qualifying</h1>
      <LoadError what="the list of sessions" retry={() => void index.refetch()} />
    </div>
  );
}

function LoadError({ what, retry }: { what: string; retry: () => void }) {
  return (
    <div className="panel mt-4 p-4 text-sm" role="alert">
      <p>Could not load {what}.</p>
      <Button type="button" variant="outline" className="mt-3" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}

function Sessions({ index }: { index: QualiIndex }) {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const key = search.race ?? raceKey(index.races.at(-1)!);
  const problem = raceProblem(index, key);
  const race = index.races.find((r) => raceKey(r) === key);
  const { data, isPending, refetch } = useQuery({ ...qualiQuery(key), enabled: !problem });
  const speed = useState(2);
  const pair = data && choosePair(data.session, search.a, search.b);
  const drivers = pair && typeof pair !== "string" ? `${pair.a.code} and ${pair.b.code}, ` : "";
  usePageTitle(race ? `${drivers}${race.name} ${race.season} qualifying` : "Qualifying comparison");

  return (
    <div className="page">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label-caps">Qualifying comparison</p>
          <h1 className="page-title mt-1">
            {race ? `${race.name} ${race.season}` : "Past qualifying"}
          </h1>
          {race && (
            <p className="num mt-1.5 text-sm text-muted-foreground">
              Race day {format(parseISO(race.date), "d MMM yyyy")}
            </p>
          )}
        </div>
        <RaceSelect
          id="quali-race"
          races={index.races}
          value={race ? key : ""}
          onChange={(next) =>
            void navigate({ to: ".", search: (prev) => ({ ...prev, race: next }) })
          }
        />
      </div>
      {problem ? (
        <EmptyState className="mt-4" title="No laps to compare">
          {problem} Pick another race from the list.
        </EmptyState>
      ) : data ? (
        <Laps
          key={key}
          session={data.session}
          points={data.points}
          corners={data.corners}
          speed={speed}
        />
      ) : isPending ? (
        <div className="panel mt-4 min-h-screen p-4" role="status" aria-busy="true">
          <span className="text-sm text-muted-foreground">Loading the laps…</span>
        </div>
      ) : (
        <LoadError what="this session" retry={() => void refetch()} />
      )}
      <Notes index={index} />
    </div>
  );
}

function Laps({
  session,
  points,
  corners,
  speed,
}: {
  session: QualiSession;
  points: Track["points"];
  corners: PlacedCorner[];
  speed: SpeedState;
}) {
  const { a, b } = Route.useSearch();
  const navigate = Route.useNavigate();
  const pair = useMemo(() => choosePair(session, a, b), [session, a, b]);
  const known = (code: string | undefined) => session.laps.find((l) => l.code === code)?.code;
  const shown =
    typeof pair === "string" ? { a: known(a), b: known(b) } : { a: pair.a.code, b: pair.b.code };

  // The address always names both, and picking the other driver swaps the two.
  const choose = (side: "a" | "b", code: string) => {
    const other = side === "a" ? "b" : "a";
    const kept = shown[other] === code ? shown[side] : shown[other];
    void navigate({ to: ".", search: (prev) => ({ ...prev, [side]: code, [other]: kept }) });
  };
  return (
    <>
      <div className="mt-4 grid gap-3 sm:flex">
        <DriverSelect
          id="quali-a"
          label="First driver"
          laps={session.laps}
          value={shown.a}
          onChange={(code) => choose("a", code)}
        />
        <DriverSelect
          id="quali-b"
          label="Second driver"
          laps={session.laps}
          value={shown.b}
          onChange={(code) => choose("b", code)}
        />
      </div>
      {session.left_out.length > 0 && (
        <p className="mt-2 max-w-3xl text-xs text-muted-foreground">
          Not in the lists: {leftOutLaps(session).join(" ")}
        </p>
      )}
      {typeof pair === "string" ? (
        <EmptyState className="mt-4" title="No laps to compare">
          {pair} Pick two drivers from the lists.
        </EmptyState>
      ) : (
        <QualiCompare
          key={`${pair.a.code}-${pair.b.code}`}
          session={session}
          points={points}
          corners={corners}
          pair={pair}
          speed={speed}
        />
      )}
    </>
  );
}

function DriverSelect({
  id,
  label,
  laps,
  value,
  onChange,
}: {
  id: string;
  label: string;
  laps: QualiLap[];
  value: string | undefined;
  onChange: (code: string) => void;
}) {
  return (
    <div>
      <label htmlFor={id} className="label-caps">
        {label}
      </label>
      <Select value={value ?? ""} onValueChange={onChange}>
        <SelectTrigger id={id} className="mt-1 w-full sm:w-64">
          <SelectValue placeholder="Choose a driver" />
        </SelectTrigger>
        <SelectContent>
          {laps.map((lap) => (
            <SelectItem key={lap.code} value={lap.code}>
              <span className="num text-muted-foreground">{lap.code}</span> {lap.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function Notes({ index }: { index: QualiIndex }) {
  return (
    <section
      className="mt-4 max-w-3xl space-y-2 text-xs text-muted-foreground"
      aria-label="About this comparison"
    >
      <p>
        Each driver's fastest qualifying lap in the timing data. The two laps were driven at
        different times; here they start together, and each car moves in its own lap time. A star
        marks a lap time that matches no official qualifying time. The gap between the cars on the
        map is not measured.
      </p>
      <p>
        The car data has about four samples a second, one every 22 m at 300 km/h, with holes of up
        to 2 s. Do not read exact braking points from it. A car's place on the track is good to
        about 30 m. Where the car data stood still, for up to 25 s in the worst lap, the lines have
        a gap.
      </p>
      {index.left_out.length > 0 && (
        <p>{index.left_out.map((r) => raceProblem(index, raceKey(r))).join(" ")}</p>
      )}
      <CornerNote />
      <p>
        Lap times, car data and positions from{" "}
        <a className="underline hover:text-foreground" href="https://openf1.org">
          OpenF1
        </a>
        , {index.licence}. Official times and places from{" "}
        <a className="underline hover:text-foreground" href="https://github.com/jolpica/jolpica-f1">
          Jolpica
        </a>
        .
      </p>
    </section>
  );
}
