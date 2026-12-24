import { memo, useCallback, useMemo, useRef, useState, type PointerEvent } from "react";
import { PlaybackControls } from "@/components/playback-controls";
import { CarMark, TrackDrawing } from "@/components/track-drawing";
import { Slider } from "@/components/ui/slider";
import { axisLabels, lapCorners, type Corner, type PlacedCorner } from "@/lib/corners";
import {
  brakingZones,
  distanceAt,
  gapLine,
  gapTicks,
  lapNote,
  lapTime,
  lineColors,
  missingStretches,
  partsNote,
  stretches,
  timeGap,
  valuesAt,
  type GapLine,
  type Pair,
  type QualiLap,
  type QualiSession,
  type TraceValues,
} from "@/lib/quali";
import { trackMap } from "@/lib/replay";
import { compoundLabel } from "@/lib/simulate-core";
import type { Track } from "@/lib/tracks";
import { usePlayback, type SpeedState } from "@/lib/use-playback";

const SPEEDS = [1, 2, 5, 10];
const DASH = "6 3"; // the second driver's lines, whatever their colour

const metresText = (metres: number) => `${Math.round(metres).toLocaleString("en-GB")} m`;

/** Two laps of one session: both cars on the map, their official times, and their car data over the lap. */
export function QualiCompare({
  session,
  points,
  corners: placed,
  pair,
  speed,
}: {
  session: QualiSession;
  points: Track["points"];
  corners: PlacedCorner[];
  pair: Pair;
  speed: SpeedState;
}) {
  const { length, track } = session;
  const map = useMemo(() => trackMap(points, track), [points, track]);
  const corners = useMemo(() => lapCorners(placed, points, track), [placed, points, track]);
  const colors = useMemo(() => lineColors(pair), [pair]);
  const laps = useMemo(() => [pair.a, pair.b], [pair]);
  const [pointed, setPointed] = useState<number | null>(null); // metres from the line
  const cars = useRef<(SVGGElement | null)[]>([]);
  const cursors = useRef<(SVGGElement | null)[]>([]);

  const translate = useCallback(
    (metres: number) => {
      const [x, y] = map.place(metres / length);
      return `translate(${x.toFixed(1)} ${y.toFixed(1)})`;
    },
    [map, length],
  );
  const placeCars = useCallback(
    (time: number) =>
      laps.forEach((lap, i) => {
        const metres = distanceAt(lap, time);
        cars.current[i]?.setAttribute("transform", translate(metres));
        cursors.current[i]?.setAttribute("transform", `translate(${chartX(metres / length)} 0)`);
      }),
    [laps, length, translate],
  );
  const duration = Math.max(pair.a.time, pair.b.time);
  const playback = usePlayback(duration, placeCars, speed);
  const { time, seek, scrub } = playback;

  return (
    <>
      <div className="mt-4 grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <section
          className="panel p-3 sm:p-4"
          aria-label="Both laps on the map"
          data-testid="quali-player"
        >
          <TrackDrawing
            map={map}
            corners={corners}
            label={`${pair.a.name} and ${pair.b.name} on the track, both laps started together.`}
          >
            {pointed !== null && (
              <circle
                className="fill-none stroke-foreground [r:34px] sm:[r:18px]"
                transform={translate(pointed)}
                strokeWidth="2"
                vectorEffect="non-scaling-stroke"
                data-testid="pointed-place"
              />
            )}
            {laps.map((lap, i) => (
              <CarMark
                key={lap.code}
                ref={(g) => {
                  cars.current[i] = g;
                }}
                transform={translate(0)}
                code={lap.code}
                title={`${lap.name}, ${lap.team}`}
                color={colors[i]!}
                named={i === 0 ? "above" : "below"}
              />
            ))}
          </TrackDrawing>
          <Slider
            className="mt-3 py-2"
            aria-label="Time since the start of the lap"
            aria-valuetext={`${time.toFixed(1)} seconds`}
            min={0}
            max={Math.ceil(duration * 10)}
            step={1}
            value={[time * 10]}
            onValueChange={([tenths]) => seek((tenths ?? 0) / 10)}
            {...scrub}
          />
          <PlaybackControls playback={playback} speeds={SPEEDS}>
            <p className="num ml-auto text-xs text-muted-foreground">{time.toFixed(1)} s</p>
          </PlaybackControls>
        </section>
        <Times laps={laps} colors={colors} note={partsNote(pair)} />
      </div>
      <Traces
        session={session}
        corners={corners}
        pair={pair}
        laps={laps}
        colors={colors}
        pointed={pointed}
        onPoint={setPointed}
        cursors={cursors}
      />
    </>
  );
}

/** How a driver's line looks in the charts. */
function LineKey({ color, dashed }: { color: string; dashed: boolean }) {
  return (
    <svg viewBox="0 0 24 4" className="mr-2 inline-block h-1 w-6 align-middle" aria-hidden>
      <path
        d="M0,2H24"
        style={{ stroke: color }}
        strokeWidth="2"
        strokeDasharray={dashed ? DASH : undefined}
      />
    </svg>
  );
}

/** Lap and sector times from the timing data, and what kind of lap each one is. */
function Times({
  laps,
  colors,
  note: parts,
}: {
  laps: QualiLap[];
  colors: [string, string];
  note: string | null;
}) {
  const [a, b] = laps as [QualiLap, QualiLap];
  const rows = [
    ...a.sectors.map((time, i) => ({ label: `Sector ${i + 1}`, a: time, b: b.sectors[i]! })),
    { label: "Lap", a: a.time, b: b.time },
  ];
  // Only a whole lap can be checked against the official times.
  const star = (row: string, ...of: QualiLap[]) =>
    row === "Lap" && of.some((lap) => !lap.part) ? "*" : "";
  return (
    <section className="panel p-4" aria-labelledby="quali-times" data-testid="quali-times">
      <h2 id="quali-times" className="section-title">
        Lap times
      </h2>
      <table className="mt-3 w-full text-right text-xs">
        <thead className="text-muted-foreground">
          <tr>
            <td />
            {laps.map((lap, i) => (
              <th key={lap.code} scope="col" className="py-1 pl-3 font-normal">
                <LineKey color={colors[i]!} dashed={i === 1} />
                <span className="num text-foreground">{lap.code}</span>
              </th>
            ))}
            <th scope="col" className="py-1 pl-3 font-normal">
              Gap
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row.label}
              className={`border-t border-border ${row.label === "Lap" ? "font-semibold" : ""}`}
            >
              <th scope="row" className="py-1.5 text-left font-normal text-muted-foreground">
                {row.label}
              </th>
              <td className="num py-1.5 pl-3">
                {lapTime(row.a)}
                {star(row.label, a)}
              </td>
              <td className="num py-1.5 pl-3">
                {lapTime(row.b)}
                {star(row.label, b)}
              </td>
              <td className="num py-1.5 pl-3">
                {timeGap(row.b - row.a)}
                {star(row.label, a, b)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-muted-foreground">
        From the timing data. A plus sign means {b.code} was slower.
      </p>
      {parts && <p className="mt-2 text-xs">{parts}</p>}
      {star("Lap", a, b) && (
        <p className="mt-1 text-xs text-muted-foreground">
          * Not matched to an official qualifying time.
        </p>
      )}
      <dl className="mt-4 space-y-3 border-t border-border pt-3 text-xs">
        {laps.map((lap) => {
          const note = lapNote(lap);
          return (
            <div key={lap.code}>
              <dt>
                {lap.name} <span className="text-muted-foreground">{lap.team}</span>
              </dt>
              <dd className="mt-0.5 text-muted-foreground">
                {[
                  lap.position === null ? "No position" : `Qualified P${lap.position}`,
                  lap.part && `lap from ${lap.part}`,
                  lap.compound && `${compoundLabel(lap.compound).toLowerCase()} tyres`,
                ]
                  .filter(Boolean)
                  .join(", ")}
                {note && <span className="mt-0.5 block text-foreground">{note}</span>}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

// The four charts share one drawing, and so one distance axis.
const [WIDTH, HEIGHT] = [760, 467];
const [LEFT, RIGHT] = [44, 16];
const SPEED = { top: 46, height: 150, max: 360, ticks: [0, 100, 200, 300] };
const THROTTLE = { top: 222, height: 60, max: 100, ticks: [0, 50, 100] };
const BRAKE = { top: 306, row: 10, step: 14 };
const GAP = { top: 354, height: 70 };
const BOTTOM = GAP.top + GAP.height;

/** Where a share of the lap is on the distance axis. */
const chartX = (share: number) => +(LEFT + share * (WIDTH - LEFT - RIGHT)).toFixed(1);

const valuesText = (values: TraceValues | null) =>
  values
    ? `${Math.round(values.speed)} km/h, throttle ${Math.round(values.throttle)} %, brake ${values.braking ? "on" : "off"}`
    : "no car data here";

const Traces = memo(function Traces({
  session,
  corners,
  pair,
  laps,
  colors,
  pointed,
  onPoint,
  cursors,
}: {
  session: QualiSession;
  corners: Corner[];
  pair: Pair;
  laps: QualiLap[];
  colors: [string, string];
  pointed: number | null;
  onPoint: (metres: number | null) => void;
  cursors: React.RefObject<(SVGGElement | null)[]>;
}) {
  const { length, sectors } = session;
  const gap = useMemo(() => gapLine(pair, session), [pair, session]);
  const gapHere = pointed === null ? null : gap.at(pointed);
  const names = laps.map((lap) => lap.name).join(" and ");
  const holes = laps.flatMap((lap) => {
    const parts = missingStretches(lap).map(
      ([from, to]) => `${metresText(from)} to ${metresText(to)}`,
    );
    return parts.length ? `No car data for ${lap.name} from ${parts.join(" and from ")}.` : [];
  });
  const point = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * WIDTH;
    onPoint(Math.min(Math.max((x - LEFT) / (WIDTH - LEFT - RIGHT), 0), 1) * length);
  };
  return (
    <section className="panel mt-3 p-4" aria-labelledby="quali-traces" data-testid="quali-traces">
      <h2 id="quali-traces" className="section-title">
        Speed, throttle, brake and time gap
      </h2>
      <p
        className="num mt-2 min-h-8 text-xs text-muted-foreground sm:min-h-4"
        data-testid="quali-place"
      >
        {pointed === null
          ? "Point at the charts to read both drivers' values at one place."
          : `${metresText(pointed)} from the line, sector ${1 + sectors.filter((end) => pointed >= end).length}, ${gapHere === null ? "time gap not known" : `time gap ${timeGap(gapHere, 2)} s`}`}
      </p>
      <ul className="mt-1 text-xs">
        {laps.map((lap, i) => (
          <li key={lap.code} className="sm:flex">
            <span className="block w-56 shrink-0">
              <LineKey color={colors[i]!} dashed={i === 1} />
              <span className="num">{lap.code}</span> {lap.name}
            </span>
            <span className="num block min-h-4">
              {pointed !== null && valuesText(valuesAt(lap, pointed))}
            </span>
          </li>
        ))}
      </ul>
      {holes.length > 0 && (
        <p className="mt-2 text-xs">{holes.join(" ")} The lines have a gap there.</p>
      )}
      {gap.notes.length > 0 && <p className="mt-2 text-xs">{gap.notes.join(" ")}</p>}
      <p className="mt-2 text-xs text-muted-foreground">
        About four samples a second: too few to compare exact braking points. The time gap comes
        from the speeds and the official sector times: good to about 0.1 s, less exact in slow
        corners. A plus sign means {pair.b.code} is behind.
        <span className="sm:hidden"> Swipe the charts sideways to see the whole lap.</span>
      </p>
      <div className="mt-2 overflow-x-auto">
        <svg
          viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
          className="block w-full min-w-[40rem] cursor-crosshair touch-pan-x touch-pan-y"
          role="img"
          aria-label={`Speed, throttle and brake of ${names} over the lap, and the time gap between them. The table below has the same values.`}
          onPointerMove={point}
          onPointerDown={point}
          // A finger that lifts leaves too: its last place stays, so that the values can be read.
          onPointerLeave={(e) => e.pointerType === "mouse" && onPoint(null)}
        >
          <ChartFrame session={session} corners={corners} codes={laps.map((lap) => lap.code)} />
          {laps.map((lap, i) => (
            <LapLines key={lap.code} lap={lap} length={length} color={colors[i]!} row={i} />
          ))}
          <GapChart gap={gap} length={length} behind={pair.b.code} />
          {pointed !== null && (
            <path
              d={`M${chartX(pointed / length)},${SPEED.top}V${BOTTOM}`}
              className="stroke-foreground"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          )}
          {laps.map((lap, i) => (
            <g
              key={lap.code}
              ref={(g) => {
                cursors.current[i] = g;
              }}
              transform={`translate(${LEFT} 0)`}
              data-cursor={lap.code}
            >
              <path
                d={`M0,${14 + i * 11}V${BOTTOM}`}
                style={{ stroke: colors[i] }}
                strokeWidth="1"
                strokeDasharray={i === 1 ? DASH : undefined}
                vectorEffect="non-scaling-stroke"
              />
              <text
                y={10 + i * 11}
                textAnchor="middle"
                className="num fill-foreground stroke-card text-[10px] lg:text-[8px]"
                strokeWidth="3"
                paintOrder="stroke"
              >
                {lap.code}
              </text>
            </g>
          ))}
        </svg>
      </div>
      <TraceTable laps={laps} gap={gap} length={length} />
    </section>
  );
});

const ChartFrame = memo(function ChartFrame({
  session: { length, sectors },
  corners,
  codes,
}: {
  session: QualiSession;
  corners: Corner[];
  codes: string[];
}) {
  const km = Array.from({ length: Math.floor(length / 1000) + 1 }, (_, k) => k);
  const ends = [0, ...sectors, length];
  return (
    <g className="num fill-muted-foreground text-[10px] lg:text-[8px]">
      {[
        { ...SPEED, title: "Speed, km/h" },
        { ...THROTTLE, title: "Throttle, %" },
      ].map(({ top, height, max, ticks, title }) => (
        <g key={title}>
          <text x={LEFT} y={top - 7}>
            {title}
          </text>
          {ticks.map((tick) => {
            const y = top + height * (1 - tick / max);
            return (
              <g key={tick}>
                <path d={`M${LEFT},${y}H${WIDTH - RIGHT}`} stroke="var(--grid-line)" />
                <text x={LEFT - 6} y={y + 3} textAnchor="end">
                  {tick}
                </text>
              </g>
            );
          })}
        </g>
      ))}
      <text x={LEFT} y={BRAKE.top - 7}>
        Brake, on or off
      </text>
      {codes.map((code, i) => (
        <text key={code} x={LEFT - 6} y={BRAKE.top + i * BRAKE.step + 9} textAnchor="end">
          {code}
        </text>
      ))}
      {sectors.map((end) => (
        <path
          key={end}
          d={`M${chartX(end / length)},${SPEED.top}V${HEIGHT}`}
          stroke="var(--border)"
        />
      ))}
      {corners.length > 0 && (
        <g data-testid="corner-axis">
          <text x={LEFT - 6} y={BOTTOM + 17} textAnchor="end">
            Turn
          </text>
          <path
            d={corners.map(({ at }) => `M${chartX(at)},${BOTTOM}v5`).join("")}
            stroke="currentColor"
            vectorEffect="non-scaling-stroke"
          />
          {axisLabels(corners, chartX, 10).map(({ label, x }) => (
            <text key={label} x={x} y={BOTTOM + 17} textAnchor="middle">
              {label}
            </text>
          ))}
        </g>
      )}
      {km.map((k) => (
        <text key={k} x={chartX((k * 1000) / length)} y={BOTTOM + 29} textAnchor="middle">
          {k === 0 ? "0 km" : k}
        </text>
      ))}
      {ends.slice(1).map((end, i) => (
        <text
          key={end}
          x={chartX((ends[i]! + end) / 2 / length)}
          y={BOTTOM + 41}
          textAnchor="middle"
        >
          Sector {i + 1}
        </text>
      ))}
    </g>
  );
});

const LapLines = memo(function LapLines({
  lap,
  length,
  color,
  row,
}: {
  lap: QualiLap;
  length: number;
  color: string;
  row: number;
}) {
  const parts = stretches(lap);
  const x = (metres: number) => chartX(metres / length);
  const line = (values: number[], { top, height, max }: typeof SPEED) =>
    parts
      .map(([first, last]) => {
        const at = (i: number) =>
          `${x(lap.d[i]!)},${(top + height * (1 - values[i]! / max)).toFixed(1)}`;
        return `M${Array.from({ length: last - first + 1 }, (_, k) => at(first + k)).join("L")}`;
      })
      .join("");
  const top = BRAKE.top + row * BRAKE.step;
  return (
    <g style={{ stroke: color }} fill="none" strokeWidth="2" strokeLinejoin="round">
      {[line(lap.speed, SPEED), line(lap.throttle, THROTTLE)].map((d, i) => (
        <path
          key={i}
          d={d}
          strokeDasharray={row === 1 ? DASH : undefined}
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {/* A thin line where there is car data, so that "no data" does not look like "not braking". */}
      <path
        d={parts
          .map(([first, last]) => `M${x(lap.d[first]!)},${top + BRAKE.row / 2}H${x(lap.d[last]!)}`)
          .join("")}
        strokeWidth="1"
      />
      {brakingZones(lap).map(([from, to]) => (
        <rect
          key={from}
          x={x(from)}
          y={top}
          width={Math.max(x(to) - x(from), 1)}
          height={BRAKE.row}
          style={{ fill: color }}
          stroke="none"
        />
      ))}
    </g>
  );
});

const GapChart = memo(function GapChart({
  gap: { parts },
  length,
  behind,
}: {
  gap: GapLine;
  length: number;
  behind: string;
}) {
  const ticks = gapTicks(parts.flat().map(([, seconds]) => seconds));
  const [low, high] = [ticks[0]!, ticks.at(-1)!];
  const y = (seconds: number) =>
    +(GAP.top + (GAP.height * (high - seconds)) / (high - low)).toFixed(1);
  return (
    <g>
      <g className="num fill-muted-foreground text-[10px] lg:text-[8px]">
        <text x={LEFT} y={GAP.top - 7}>
          {`Time gap, s: above 0, ${behind} is behind`}
        </text>
        {ticks.map((tick) => (
          <g key={tick}>
            <path
              d={`M${LEFT},${y(tick)}H${WIDTH - RIGHT}`}
              stroke={tick === 0 ? "currentColor" : "var(--grid-line)"}
            />
            <text x={LEFT - 6} y={y(tick) + 3} textAnchor="end">
              {timeGap(tick, 1)}
            </text>
          </g>
        ))}
      </g>
      <path
        d={parts
          .map(
            (part) =>
              `M${part.map(([metres, seconds]) => `${chartX(metres / length)},${y(seconds)}`).join("L")}`,
          )
          .join("")}
        className="fill-none stroke-foreground"
        strokeWidth="2"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        data-testid="gap-line"
      />
    </g>
  );
});

const TraceTable = memo(function TraceTable({
  laps,
  gap,
  length,
}: {
  laps: QualiLap[];
  gap: GapLine;
  length: number;
}) {
  const places = Array.from({ length: Math.floor(length / 100) + 1 }, (_, k) => k * 100);
  return (
    <details className="mt-3 text-xs">
      <summary className="cursor-pointer text-muted-foreground">
        The same values as a table, every 100 m
      </summary>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[38rem] text-right">
          <thead className="text-muted-foreground">
            <tr>
              <th scope="col" rowSpan={2} className="py-1 text-left align-bottom font-normal">
                From the line
              </th>
              {laps.map((lap) => (
                <th key={lap.code} scope="colgroup" colSpan={3} className="py-1 pl-3 font-normal">
                  <span className="num text-foreground">{lap.code}</span>
                </th>
              ))}
              <th scope="col" rowSpan={2} className="py-1 pl-3 align-bottom font-normal">
                Gap, s
              </th>
            </tr>
            <tr>
              {laps.flatMap((lap) =>
                ["km/h", "Throttle", "Brake"].map((title) => (
                  <th key={lap.code + title} scope="col" className="py-1 pl-3 font-normal">
                    {title}
                  </th>
                )),
              )}
            </tr>
          </thead>
          <tbody>
            {places.map((metres) => {
              const seconds = gap.at(metres);
              return (
                <tr key={metres} className="border-t border-border">
                  <th scope="row" className="num py-1 text-left font-normal">
                    {metresText(metres)}
                  </th>
                  {laps.map((lap) => {
                    const values = valuesAt(lap, metres);
                    return values ? (
                      [
                        Math.round(values.speed),
                        `${Math.round(values.throttle)} %`,
                        values.braking ? "on" : "off",
                      ].map((value, i) => (
                        <td key={`${lap.code}${i}`} className="num py-1 pl-3">
                          {value}
                        </td>
                      ))
                    ) : (
                      <td key={lap.code} colSpan={3} className="py-1 pl-3 text-muted-foreground">
                        no car data
                      </td>
                    );
                  })}
                  <td className="num py-1 pl-3">
                    {seconds === null ? "not known" : timeGap(seconds, 2)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
});
