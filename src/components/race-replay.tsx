import { Pause, Play, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Slider } from "@/components/ui/slider";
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

const SPEEDS = [1, 10, 30, 60];
const STEP = 5; // seconds a key press moves the slider
const REFRESH_MS = 250; // how often the text follows the cars while playing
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
function gapText({ state, gap, lapsDown }: FrameCar, first: boolean): string {
  if (state === "out") return "Out";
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
  waiting,
}: {
  run: ReplayRun | null;
  track: ReplayTrack;
  points: Track["points"];
  waiting: string; // shown while there is no run yet
}) {
  const map = useMemo(() => trackMap(points, track), [points, track]);
  const replay = useMemo(() => run && prepareReplay(run, pathLength(points)), [run, points]);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(30);
  const [followed, setFollowed] = useState<ReadonlySet<string>>(new Set());
  // Another race, or its simulated version, waits for Play at the time that was shown.
  const [shown, setShown] = useState(run);
  if (run !== shown) {
    setShown(run);
    setPlaying(false);
  }
  // The cars move every animation frame, past React; `time` follows a few times a second for everything in text.
  const clock = useRef(0);
  const dots = useRef(new Map<string, SVGGElement>());

  const translate = useCallback(
    (progress: number) => {
      const [x, y] = map.place(progress);
      return `translate(${x.toFixed(1)} ${y.toFixed(1)})`;
    },
    [map],
  );
  const placeCars = useCallback(() => {
    for (const { car, progress } of replay?.at(clock.current).order ?? [])
      dots.current.get(car.code)?.setAttribute("transform", translate(progress));
  }, [replay, translate]);
  const seek = (t: number) => {
    clock.current = Math.min(Math.max(t, 0), replay?.duration ?? 0);
    setTime(clock.current);
  };

  // A simulated race can be shorter than the actual one.
  if (replay && time > replay.duration) setTime(replay.duration);
  useLayoutEffect(() => {
    clock.current = Math.min(clock.current, replay?.duration ?? Infinity);
    placeCars();
  }, [replay, time, placeCars]);

  useEffect(() => {
    if (!playing || !replay) return;
    let [last, refreshed] = [performance.now(), 0];
    let request = requestAnimationFrame(function tick(now) {
      // A tab in the background gets no frames: carry on from where it stopped, without a jump.
      const passed = Math.min(Math.max(now - last, 0), 100) / 1000;
      last = now;
      clock.current = Math.min(clock.current + passed * speed, replay.duration);
      placeCars();
      const over = clock.current === replay.duration;
      if (over || now - refreshed > REFRESH_MS) {
        refreshed = now;
        setTime(clock.current);
      }
      if (over) setPlaying(false);
      else request = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(request);
  }, [playing, replay, speed, placeCars]);

  const frame = useMemo(() => replay?.at(time), [replay, time]);
  // Only where each car starts: React leaves the attribute alone from then on, and placeCars moves it.
  const grid = useMemo(
    () => new Map(replay?.at(0).order.map((r) => [r.car.code, translate(r.progress)])),
    [replay, translate],
  );
  // The front of the grid is drawn last, on top.
  const cars = useMemo(
    () => (run ? [...run.cars].sort((a, b) => gridSlot(b, run) - gridSlot(a, run)) : []),
    [run],
  );
  const ended = !!replay && time >= replay.duration;
  const lapText = frame && run ? `Lap ${frame.lap} of ${run.laps}` : "";
  const inPits = frame?.order.filter((r) => r.state === "pit").map((r) => r.car.code) ?? [];
  const toggle = (code: string) =>
    setFollowed((now) => {
      const next = new Set(now);
      if (!next.delete(code)) next.add(code);
      return next;
    });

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

        <TrackDrawing map={map}>
          {cars.map((car) => {
            const state = frame?.order.find((r) => r.car === car)?.state;
            const marked = followed.has(car.code);
            const named = (marked || frame?.order[0]?.car === car) && state !== "finished";
            return (
              <g
                key={car.code}
                ref={(g) => {
                  if (g) dots.current.set(car.code, g);
                  else dots.current.delete(car.code);
                }}
                transform={grid.get(car.code)}
                visibility={state === "out" ? "hidden" : undefined}
                data-car={car.code}
              >
                <title>{`${car.name}, ${car.team}`}</title>
                {marked && (
                  <circle
                    className="fill-none stroke-foreground [r:34px] sm:[r:18px]"
                    strokeWidth="2"
                    vectorEffect="non-scaling-stroke"
                  />
                )}
                <circle
                  className="stroke-card [r:22px] sm:[r:11px]"
                  style={{ fill: car.color }}
                  strokeWidth="1.5"
                  vectorEffect="non-scaling-stroke"
                />
                {named && (
                  <text
                    className="num fill-foreground stroke-card text-[46px] font-semibold sm:text-[24px]"
                    strokeWidth="6"
                    paintOrder="stroke"
                    textAnchor="middle"
                    dy="-1.1em"
                  >
                    {car.code}
                  </text>
                )}
              </g>
            );
          })}
        </TrackDrawing>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            disabled={!replay}
            onClick={() => {
              if (ended) seek(0);
              setPlaying(!playing);
            }}
          >
            {playing ? (
              <Pause aria-hidden />
            ) : ended ? (
              <RotateCcw aria-hidden />
            ) : (
              <Play aria-hidden />
            )}
            {playing ? "Pause" : ended ? "Play again" : "Play"}
          </Button>
          <div className="flex gap-1" role="group" aria-label="Speed">
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                className="seg"
                aria-pressed={s === speed}
                onClick={() => setSpeed(s)}
              >
                {s}×
              </button>
            ))}
          </div>
          <p className="num ml-auto text-xs text-muted-foreground">
            {inPits.length > 0 && `In the pits: ${inPits.join(", ")}`}
          </p>
        </div>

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
        />
        {replay && run && <Timeline run={run} replay={replay} time={time} onSeek={seek} />}
      </section>

      <section className="panel p-3" aria-labelledby="running-order">
        <h2 id="running-order" className="label-caps">
          Running order
        </h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Select drivers to mark them on the map.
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
                onClick={() => toggle(row.car.code)}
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

const PAD = 60;

function TrackDrawing({
  map,
  children,
}: {
  map: ReturnType<typeof trackMap>;
  children: React.ReactNode;
}) {
  // The start line, square to the track, and an arrow beside it in racing direction.
  const [x, y] = map.place(0);
  const [ahead, behind] = [map.place(0.004), map.place(-0.004)];
  const angle = (Math.atan2(ahead[1] - behind[1], ahead[0] - behind[0]) * 180) / Math.PI;
  return (
    <svg
      viewBox={`${-PAD} ${-PAD} ${map.width + 2 * PAD} ${map.height + 2 * PAD}`}
      className="mt-2 max-h-[65vh] w-full"
      role="img"
      aria-label="Cars on the track. The running order lists the same cars as text."
    >
      <path
        d={map.path}
        fill="none"
        stroke="var(--track)"
        strokeWidth="16"
        strokeLinejoin="round"
      />
      <path
        d={map.path}
        fill="none"
        stroke="var(--muted-foreground)"
        strokeWidth="1"
        vectorEffect="non-scaling-stroke"
      />
      <g
        transform={`translate(${x} ${y}) rotate(${angle})`}
        className="stroke-foreground"
        fill="none"
      >
        <path d="M0,-18V18" strokeWidth="3" vectorEffect="non-scaling-stroke" />
        <path d="M4,34H40M30,26L40,34L30,42" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
      </g>
      {children}
    </svg>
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
  const [pointed, setPointed] = useState<number | null>(null);
  const share = (t: number) => `${(Math.min(t, duration) / duration) * 100}%`;
  const timeAt = (e: React.MouseEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    return Math.min(Math.max((e.clientX - box.left) / box.width, 0), 1) * duration;
  };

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
    pointed !== null && Math.abs(stop.at - pointed) < duration * 0.012;
  const nearby = stops.placed.filter(near);
  const summary = [
    ...run.events.map((e) => `${EVENT_NAME[e.type]} at ${clockText(e.from)}`),
    `${replay.stops.length} pit stops`,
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
        onPointerMove={(e) => setPointed(timeAt(e))}
        onPointerLeave={() => setPointed(null)}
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
          : "Dots are pit stops in team colours, numbers are laps. Point at a dot to read it, click to go there."}
      </p>
    </div>
  );
}
