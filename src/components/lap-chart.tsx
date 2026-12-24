import { useMemo, useState, type PointerEvent } from "react";
import { compoundLabel, type LabRace } from "@/lib/simulate-core";

export interface ChartDriver {
  code: string;
  name: string;
  color: string;
  dashed: boolean; // the second driver of a team, whose colour is the same
}

const WIDTH = 760;
const LEFT = 52;
const RIGHT = 100;
const TOP = 34;
const ROW = 20;
const BOTTOM = 26;

type RaceDriver = LabRace["drivers"][number];

/** Consecutive laps as [first, last] pairs. */
function spans(laps: number[]): [number, number][] {
  const out: [number, number][] = [];
  for (const lap of laps) {
    const last = out[out.length - 1];
    if (last && lap === last[1] + 1) last[1] = lap;
    else out.push([lap, lap]);
  }
  return out;
}

/** Average places gained or lost against the baseline; a negative change is further up. */
function changeText(change: number): string {
  if (Math.abs(change) < 0.05) return "0.0";
  return `${change < 0 ? "▲" : "▼"} ${Math.abs(change).toFixed(1)}`;
}
function changeWords(change: number): string {
  if (Math.abs(change) < 0.05) return "no change";
  return `${Math.abs(change).toFixed(1)} places ${change < 0 ? "up" : "down"}`;
}

const retired = (d: RaceDriver, laps: number) => d.positions.length <= laps;
const planText = (d: RaceDriver) =>
  [compoundLabel(d.start), ...d.stops.map((s) => `${compoundLabel(s.compound)} (${s.lap})`)].join(
    ", ",
  );

/** Every driver's position after each lap of one simulated race. */
export function LapChart({
  race,
  drivers,
}: {
  race: LabRace;
  drivers: ReadonlyMap<string, ChartDriver>;
}) {
  const [active, setActive] = useState<{ code: string; lap: number } | null>(null);
  const { laps } = race;
  const n = race.drivers.length;
  const height = TOP + n * ROW + BOTTOM;
  const x = (lap: number) => LEFT + (lap / laps) * (WIDTH - LEFT - RIGHT);
  const y = (position: number) => TOP + (position - 0.5) * ROW;
  const cars = useMemo(() => spans(race.safetyCar), [race.safetyCar]);
  const ticks = Array.from({ length: Math.floor(laps / 10) }, (_, k) => (k + 1) * 10).filter(
    (lap) => lap === laps || laps - lap > 4,
  );
  if (ticks[ticks.length - 1] !== laps) ticks.push(laps);

  const conditions = [
    race.rainFrom === null ? "dry" : `rain from lap ${race.rainFrom}`,
    cars.length === 0
      ? "no safety car"
      : `safety car on ${cars.map(([a, b]) => (a === b ? `lap ${a}` : `laps ${a}–${b}`)).join(", ")}`,
  ].join(", ");

  const point = (e: PointerEvent<SVGSVGElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * WIDTH;
    const py = ((e.clientY - box.top) / box.height) * height;
    const lap = Math.min(
      laps,
      Math.max(0, Math.round(((px - LEFT) / (WIDTH - LEFT - RIGHT)) * laps)),
    );
    const row = (py - TOP) / ROW + 0.5;
    // Past the last lap the pointer is on the labels, which are in finishing order.
    const onLabels = px > WIDTH - RIGHT + 6;
    let best: string | null = null;
    let gap = Infinity;
    for (const d of race.drivers) {
      const at = onLabels ? d.finish : d.positions[lap];
      if (at !== undefined && Math.abs(at - row) < gap) {
        gap = Math.abs(at - row);
        best = d.code;
      }
    }
    setActive(best ? { code: best, lap } : null);
  };

  const shown = active && race.drivers.find((d) => d.code === active.code);
  const readout = () => {
    if (!active || !shown) return "Point at or tap a line to follow one driver.";
    const lap = Math.min(active.lap, shown.positions.length - 1);
    const tyre = shown.stops.filter((s) => s.lap <= lap).pop()?.compound ?? shown.start;
    const place = `${lap === 0 ? "grid" : `lap ${lap}`}: P${shown.positions[lap]} on ${compoundLabel(tyre).toLowerCase()} tyres`;
    const out = retired(shown, laps) ? `, retired after lap ${shown.positions.length - 1}` : "";
    return `${drivers.get(shown.code)?.name ?? shown.code}, ${place}${out}. Average finish ${shown.meanFinish.toFixed(1)}, ${changeWords(shown.change)}.`;
  };

  return (
    <section className="panel mt-3 p-4" aria-labelledby="lap-chart-heading" data-testid="lap-chart">
      <h3 id="lap-chart-heading" className="label-caps">
        One simulated race, lap by lap
      </h3>
      <p className="mt-1 text-xs text-muted-foreground">
        Of all the simulated races, the one that finished closest to the average order: {conditions}
        . It is an example, not a forecast. Arrows show each driver's change in average finish over
        every simulated race, in places, against the race without your changes.
      </p>
      <p className="num mt-2 min-h-8 text-xs">{readout()}</p>
      <p className="mt-1 text-xs text-muted-foreground sm:hidden">
        Swipe the chart sideways to see all of it.
      </p>
      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${WIDTH} ${height}`}
          className="block w-full min-w-[40rem] text-foreground"
          role="img"
          aria-label={`Positions by lap in one simulated race: ${conditions}. The table below has the same race.`}
          onPointerMove={point}
          onPointerDown={point}
          onPointerLeave={() => setActive(null)}
        >
          <g className="fill-muted-foreground" fontSize={10}>
            <text x={LEFT - 8} y={TOP - 5} textAnchor="end">
              Grid
            </text>
            <text x={WIDTH - RIGHT + 8} y={TOP - 5}>
              Finish
            </text>
            <text x={WIDTH - 2} y={TOP - 5} textAnchor="end">
              Change
            </text>
          </g>
          {cars.map(([a, b]) => (
            <g key={a}>
              <rect
                x={x(a - 1)}
                y={TOP}
                width={x(b) - x(a - 1)}
                height={n * ROW}
                fill="currentColor"
                opacity={0.09}
              />
              <text
                x={(x(a - 1) + x(b)) / 2}
                y={TOP - 5}
                textAnchor="middle"
                fontSize={10}
                className="fill-muted-foreground"
              >
                SC
              </text>
            </g>
          ))}
          {race.rainFrom !== null && (
            <g className="text-muted-foreground">
              <line
                x1={x(race.rainFrom - 1)}
                x2={x(laps)}
                y1={TOP - 20}
                y2={TOP - 20}
                stroke="currentColor"
                strokeWidth={2}
                strokeDasharray="2 4"
              />
              <text
                x={x(race.rainFrom - 1) - 5}
                y={TOP - 17}
                textAnchor="end"
                fontSize={10}
                fill="currentColor"
              >
                Rain
              </text>
            </g>
          )}
          {ticks.map((lap) => (
            <g key={lap}>
              <line
                x1={x(lap)}
                x2={x(lap)}
                y1={TOP}
                y2={TOP + n * ROW}
                stroke="currentColor"
                opacity={0.08}
              />
              <text
                x={x(lap)}
                y={TOP + n * ROW + 16}
                textAnchor="middle"
                fontSize={10}
                className="num fill-muted-foreground"
              >
                {lap === laps ? `Lap ${lap}` : lap}
              </text>
            </g>
          ))}
          {active && (
            <line
              x1={x(active.lap)}
              x2={x(active.lap)}
              y1={TOP}
              y2={TOP + n * ROW}
              stroke="currentColor"
              opacity={0.35}
            />
          )}
          {race.drivers.map((d) => {
            const look = drivers.get(d.code);
            const lastLap = d.positions.length - 1;
            const lastPosition = d.positions[lastLap] ?? d.finish;
            return (
              <g key={d.code} opacity={active && active.code !== d.code ? 0.2 : 1}>
                <text
                  x={LEFT - 8}
                  y={y(d.positions[0] ?? d.finish) + 3.5}
                  textAnchor="end"
                  fontSize={11}
                  fill="currentColor"
                  className="num"
                >
                  <tspan className="fill-muted-foreground">{d.positions[0]}</tspan> {d.code}
                </text>
                <polyline
                  points={d.positions.map((p, lap) => `${x(lap)},${y(p)}`).join(" ")}
                  fill="none"
                  stroke={look?.color ?? "currentColor"}
                  strokeWidth={2}
                  strokeLinejoin="round"
                  strokeDasharray={look?.dashed ? "6 3" : undefined}
                />
                {d.stops.map((s) => (
                  <circle
                    key={s.lap}
                    cx={x(s.lap)}
                    cy={y(d.positions[s.lap] ?? lastPosition)}
                    r={3.5}
                    fill={look?.color ?? "currentColor"}
                    className="stroke-card"
                    strokeWidth={1.5}
                  />
                ))}
                {lastLap < laps && (
                  <path
                    d={`M ${x(lastLap) - 4} ${y(lastPosition) - 4} l 8 8 m 0 -8 l -8 8`}
                    stroke="currentColor"
                    strokeWidth={1.5}
                  />
                )}
                <text
                  x={WIDTH - RIGHT + 8}
                  y={y(d.finish) + 3.5}
                  fontSize={11}
                  fill="currentColor"
                  className="num"
                >
                  <tspan className="fill-muted-foreground">
                    {lastLap < laps ? "out" : d.finish}
                  </tspan>{" "}
                  {d.code}
                </text>
                <text
                  x={WIDTH - 2}
                  y={y(d.finish) + 3.5}
                  textAnchor="end"
                  fontSize={11}
                  className="num fill-muted-foreground"
                >
                  {changeText(d.change)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Dots are pit stops, crosses are retirements. The dashed line is a team's second driver.
      </p>
      <details className="mt-3 text-xs">
        <summary className="cursor-pointer">Show as a table</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[32rem] text-left">
            <thead className="text-muted-foreground">
              <tr>
                <th className="py-1 pr-3 font-normal">Finish</th>
                <th className="py-1 pr-3 font-normal">Driver</th>
                <th className="py-1 pr-3 font-normal">Grid</th>
                <th className="py-1 pr-3 font-normal">Tyres (lap fitted)</th>
                <th className="py-1 pr-3 text-right font-normal">Average finish</th>
                <th className="py-1 text-right font-normal">Change</th>
              </tr>
            </thead>
            <tbody>
              {race.drivers.map((d) => (
                <tr key={d.code} className="border-t border-border">
                  <td className="num py-1 pr-3">
                    {retired(d, laps) ? `Out, lap ${d.positions.length - 1}` : d.finish}
                  </td>
                  <td className="num py-1 pr-3 font-semibold">{d.code}</td>
                  <td className="num py-1 pr-3">{d.positions[0]}</td>
                  <td className="py-1 pr-3">{planText(d)}</td>
                  <td className="num py-1 pr-3 text-right">{d.meanFinish.toFixed(1)}</td>
                  <td className="num py-1 text-right" aria-label={changeWords(d.change)}>
                    {changeText(d.change)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
