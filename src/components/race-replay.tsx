import { useCallback, useMemo, useRef, useState } from "react";
import { PlaybackControls } from "@/components/playback-controls";
import { CarMark, TrackDrawing } from "@/components/track-drawing";
import { Slider } from "@/components/ui/slider";
import { lapCorners, type PlacedCorner } from "@/lib/corners";
import {
  gridSlot,
  placeInRows,
  prepareReplay,
  shownTo,
  trackMap,
  type FrameCar,
  type Replay,
  type ReplayEvent,
  type ReplayRun,
  type ReplayStop,
  type ReplayTrack,
} from "@/lib/replay";
import { compoundLabel } from "@/lib/simulate-core";
import { pathLength, type Track } from "@/lib/tracks";
import { usePlayback, type SpeedState } from "@/lib/use-playback";

const SPEEDS = [1, 10, 30, 60];
const STEP = 5; // seconds a key press moves the slider
const PIT_ROWS = 6;
const EVENT_NAME = { sc: "Safety car", vsc: "Virtual safety car", red: "Red flag" };
const EVENT_SHORT = { sc: "SC", vsc: "VSC", red: "Red" };
const EVENT_FILL = { sc: "bg-foreground/15", vsc: "bg-foreground/5", red: "bg-foreground/30" };

function clockText(t: number): string {
  const [h, m, s] = [Math.floor(t / 3600), Math.floor(t / 60) % 60, Math.floor(t) % 60];
  const two = (v: number) => String(v).padStart(2, "0");
  return h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`;
}
const eventText = (e: ReplayEvent) =>
  e.stopped
    ? `${EVENT_NAME[e.type]}: race stopped for ${Math.round(e.stopped / 60)} min, cut from the clock`
    : EVENT_NAME[e.type];
function gapText({ car, state, gap, lapsDown }: FrameCar, first: boolean): string {
  if (state === "out") return `Out, lap ${car.times.length + 1}`;
  if (state === "pit") return "Pit";
  if (first) return "Leader";
  if (gap === null) return "—";
  return lapsDown ? `+${lapsDown} lap${lapsDown > 1 ? "s" : ""}` : `+${gap.toFixed(1)}`;
}

/** A race on its track outline: the cars, the clock, what happened when, and the running order. */
export function RacePlayer({
  run,
  track,
  points,
  corners: placed,
  waiting,
  speed,
  followed,
  onToggle,
}: {
  run: ReplayRun | null;
  track: ReplayTrack;
  points: Track["points"];
  corners: PlacedCorner[];
  waiting: string; // shown while there is no run yet
  speed: SpeedState;
  followed: ReadonlySet<string>; // the codes of the drivers marked on the map
  onToggle: (code: string) => void;
}) {
  const map = useMemo(() => trackMap(points, track), [points, track]);
  const corners = useMemo(() => lapCorners(placed, points, track), [placed, points, track]);
  const replay = useMemo(() => run && prepareReplay(run, pathLength(points)), [run, points]);
  const dots = useRef(new Map<string, SVGGElement>());

  const translate = useCallback(
    (progress: number) => {
      const [x, y] = map.place(progress);
      return `translate(${x.toFixed(1)} ${y.toFixed(1)})`;
    },
    [map],
  );
  const placeCars = useCallback(
    (t: number) => {
      for (const { car, progress } of replay?.at(t).order ?? [])
        dots.current.get(car.code)?.setAttribute("transform", translate(progress));
    },
    [replay, translate],
  );
  const playback = usePlayback(replay?.duration, placeCars, speed);
  const { time, seek, pause, scrub } = playback;
  // Another race, or its simulated version, waits for Play at the time that was shown.
  const [shown, setShown] = useState(run);
  if (run !== shown) {
    setShown(run);
    pause();
  }

  const frame = useMemo(() => replay?.at(time), [replay, time]);
  // Only where each car starts: React leaves the attribute alone from then on, and placeCars moves it.
  const grid = useMemo(
    () => new Map(replay?.at(0).order.map((r) => [r.car.code, translate(r.progress)])),
    [replay, translate],
  );
  // The front of the grid is drawn last, on top. At the flag, where all cars stop, the winner is.
  const leader = frame?.order[0];
  const winner = leader?.state === "finished" ? leader.car : undefined;
  const gridOrder = useMemo(
    () => (run ? [...run.cars].sort((a, b) => gridSlot(b, run) - gridSlot(a, run)) : []),
    [run],
  );
  const cars = winner ? [...gridOrder.filter((car) => car !== winner), winner] : gridOrder;
  const lapText = frame && run ? `Lap ${frame.lap} of ${run.laps}` : "";
  const inPits = frame?.order.filter((r) => r.state === "pit").map((r) => r.car.code) ?? [];

  return (
    <div className="mt-4 grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_17rem]">
      <section className="panel p-3 sm:p-4" aria-label="Race replay" data-testid="race-player">
        <div className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-1">
          <p className="num text-lg">{lapText || waiting}</p>
          {replay && <p className="num text-sm text-muted-foreground">{clockText(time)}</p>}
          <div className="flex flex-wrap gap-2" aria-live="polite">
            {frame?.events.map((e) => (
              <p key={`${e.type}-${e.from}`} className="chip">
                {eventText(e)}
              </p>
            ))}
          </div>
        </div>

        <TrackDrawing
          map={map}
          corners={corners}
          label="Cars on the track. The running order lists the same cars as text."
        >
          {cars.map((car) => {
            const state = frame?.order.find((r) => r.car === car)?.state;
            const marked = followed.has(car.code);
            const named = leader?.car === car || (marked && state !== "finished");
            return (
              <CarMark
                key={car.code}
                ref={(g) => {
                  if (g) dots.current.set(car.code, g);
                  else dots.current.delete(car.code);
                }}
                transform={grid.get(car.code)}
                visibility={state === "out" ? "hidden" : undefined}
                code={car.code}
                title={`${car.name}, ${car.team}`}
                color={car.color}
                named={named && "above"}
              >
                {marked && (
                  <circle
                    className="fill-none stroke-foreground [r:34px] sm:[r:18px]"
                    strokeWidth="2"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
              </CarMark>
            );
          })}
        </TrackDrawing>

        <PlaybackControls playback={playback} speeds={SPEEDS} disabled={!replay}>
          <p className="num ml-auto text-xs text-muted-foreground">
            {inPits.length > 0 && `In the pits: ${inPits.join(", ")}`}
          </p>
        </PlaybackControls>

        <Slider
          className="mt-3 py-2"
          aria-label="Race time"
          aria-valuetext={`${lapText}, ${clockText(time)}`}
          disabled={!replay}
          min={0}
          max={replay ? Math.ceil(replay.duration / STEP) * STEP : STEP}
          step={STEP}
          value={[time]}
          onValueChange={([t]) => seek(t ?? 0)}
          {...scrub}
        />
        {replay && run && <Timeline run={run} replay={replay} time={time} onSeek={seek} />}
      </section>

      <section className="panel p-3" aria-labelledby="running-order">
        <h2 id="running-order" className="label-caps">
          Running order
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          The order on the road: penalties after the race can change the result. Select drivers to
          mark them on the map.
        </p>
        <ol className="mt-2 text-xs" data-testid="running-order">
          {frame?.order.map((row, i) => (
            <li key={row.car.code} className="border-t border-border">
              <button
                type="button"
                className={`grid w-full grid-cols-[1.5rem_0.25rem_2.75rem_1fr_auto] items-center gap-x-2 px-1 py-1 text-left hover:bg-accent aria-pressed:bg-accent ${
                  row.state === "out" ? "text-muted-foreground" : ""
                }`}
                aria-pressed={followed.has(row.car.code)}
                title={`${row.car.name}, ${row.car.team}`}
                onClick={() => onToggle(row.car.code)}
              >
                <span className="num text-right text-muted-foreground">{i + 1}</span>
                <span className="h-3.5" style={{ backgroundColor: row.car.color }} aria-hidden />
                <span className="num font-semibold">{row.car.code}</span>
                <span className="text-muted-foreground">
                  {row.state !== "out" && compoundLabel(row.tyre)}
                </span>
                <span className="num">{gapText(row, i === 0)}</span>
              </button>
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}

/** What happened when: neutralised periods as bands, pit stops as dots, laps as ticks. */
function Timeline({
  run,
  replay,
  time,
  onSeek,
}: {
  run: ReplayRun;
  replay: Replay;
  time: number;
  onSeek: (t: number) => void;
}) {
  const { duration } = replay;
  const [pointed, setPointed] = useState<{ at: number; reach: number } | null>(null);
  const share = (t: number) => `${(Math.min(t, duration) / duration) * 100}%`;
  const timeAt = (e: React.MouseEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return Math.min(Math.max((e.clientX - box.left) / box.width, 0), 1) * duration;
  };
  // A finger is wider than a mouse pointer, and what it touched stays readable after it is lifted.
  const point = (e: React.PointerEvent<HTMLElement>) =>
    setPointed({ at: timeAt(e), reach: duration * (e.pointerType === "mouse" ? 0.012 : 0.03) });

  // Marks that would touch go in rows below each other. The gaps are as wide as a dot and a label on a phone.
  const stops = useMemo(
    () => placeInRows(replay.stops, duration * 0.014, PIT_ROWS),
    [replay, duration],
  );
  const labels = useMemo(
    () =>
      placeInRows(
        run.events.map((e) => ({ ...e, at: e.from })),
        duration * 0.08,
      ),
    [run, duration],
  );
  const dotsTop = 0.5 + labels.rows * 0.875;
  const ticks = useMemo(
    () =>
      Array.from({ length: Math.floor(run.laps / 10) }, (_, i) => (i + 1) * 10).map((lap) => ({
        lap,
        at: Math.min(...run.cars.map((c) => c.times[lap - 1] ?? Infinity)),
      })),
    [run],
  );
  const near = (stop: ReplayStop) =>
    pointed !== null && Math.abs(stop.at - pointed.at) < pointed.reach;
  const nearby = stops.placed.filter(near);
  const summary = [
    ...run.events.map((e) => `${EVENT_NAME[e.type]} at ${clockText(e.from)}`),
    `${replay.stops.length} pit stops, listed in the results table below`,
  ].join(", ");

  return (
    <div className="mx-2 text-[0.6875rem] text-muted-foreground" data-testid="replay-timeline">
      {/* Clicking is a shortcut for the pointer: the slider above does the same from the keyboard. */}
      <div
        role="img"
        aria-label={summary}
        className="relative cursor-pointer border-b border-border"
        style={{ height: `${dotsTop + 0.125 + Math.max(stops.rows, 1) * 0.625}rem` }}
        onClick={(e) => onSeek(timeAt(e))}
        onPointerDown={point}
        onPointerMove={point}
        onPointerLeave={(e) => e.pointerType === "mouse" && setPointed(null)}
      >
        {labels.placed.map((e) => (
          <div
            key={`${e.type}-${e.from}`}
            className={`absolute inset-y-0 min-w-1 border-l border-muted-foreground ${EVENT_FILL[e.type]}`}
            style={{ left: share(e.from), width: share(Math.min(shownTo(e), duration) - e.from) }}
          >
            <span className="num absolute left-1" style={{ top: `${0.125 + e.row * 0.875}rem` }}>
              {EVENT_SHORT[e.type]}
            </span>
          </div>
        ))}
        {stops.placed.map((s, i) => (
          <span
            key={`${s.code}-${s.lap}-${i}`}
            className={`absolute size-2 -translate-x-1/2 rounded-full ring-1 ${near(s) ? "ring-foreground" : "ring-card"}`}
            style={{
              left: share(s.at),
              top: `${dotsTop + s.row * 0.625}rem`,
              backgroundColor: s.color,
            }}
          />
        ))}
        <span className="absolute inset-y-0 w-px bg-foreground" style={{ left: share(time) }} />
      </div>
      <div className="num relative h-4" aria-hidden>
        {ticks.map(({ lap, at }) => (
          <span key={lap} className="absolute -translate-x-1/2" style={{ left: share(at) }}>
            {lap}
          </span>
        ))}
      </div>
      <p className="mt-1 min-h-8">
        {nearby.length > 0
          ? nearby.map((s) => `${s.code} lap ${s.lap}, ${compoundLabel(s.compound)}`).join(" · ")
          : "Dots are pit stops in team colours, numbers are laps. Point at a dot to read it. A click or tap goes to that moment."}
      </p>
    </div>
  );
}
