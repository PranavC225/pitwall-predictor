import { memo } from "react";
import { mapLabels, type Corner } from "@/lib/corners";
import { startMark, type TrackMap } from "@/lib/replay";

const PAD = 60;

// The map is a fraction of its size on a phone, so its text is larger there.
const TEXT = [
  { size: 34, shown: "sm:hidden" },
  { size: 20, shown: "max-sm:hidden" },
];

const CornerNumbers = memo(function CornerNumbers({
  map,
  corners,
}: {
  map: TrackMap;
  corners: Corner[];
}) {
  return TEXT.map(({ size, shown }) => (
    <g
      key={size}
      className={`num fill-muted-foreground ${shown}`}
      fontSize={size}
      textAnchor="middle"
      data-testid="corner-numbers"
    >
      {mapLabels(map, corners, size, PAD).map(({ label, x, y }) => (
        <text key={label} x={x.toFixed(1)} y={(y + size * 0.36).toFixed(1)}>
          {label}
        </text>
      ))}
    </g>
  ));
});

/** A circuit's outline with its start line and corner numbers; `children` are drawn on it in the map's coordinates. */
export function TrackDrawing({
  map,
  corners,
  label,
  children,
}: {
  map: TrackMap;
  corners: Corner[];
  label: string;
  children: React.ReactNode;
}) {
  // The start line, square to the track, and an arrow beside it in racing direction. The corner numbers keep clear of
  // them by the points in startMark(), so a change of these paths needs one there.
  const { x, y, angle } = startMark(map);
  return (
    <svg
      viewBox={`${-PAD} ${-PAD} ${map.width + 2 * PAD} ${map.height + 2 * PAD}`}
      className="mt-2 max-h-[65vh] w-full"
      role="img"
      aria-label={label}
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
      <CornerNumbers map={map} corners={corners} />
      {children}
    </svg>
  );
}

/** Where the corner numbers come from, for the notes of a page with a map. */
export function CornerNote() {
  return (
    <p>
      The corner numbers are not official. This project placed them by hand on the track outline,
      with the help of the cars' speed and, for the doubtful bends, of published track guides. They
      can differ from the official map at chicanes and slight bends. A label like 6-8 stands for
      several corners. The number of corners at each circuit is from{" "}
      <a className="underline hover:text-foreground" href="https://github.com/f1db/f1db">
        f1db
      </a>
      , CC BY 4.0.
    </p>
  );
}

/** A car on the map, with its code above or below the dot; `children` are drawn under the dot. */
export function CarMark({
  code,
  title,
  color,
  named,
  children,
  ...group
}: {
  code: string;
  title: string;
  color: string;
  named?: "above" | "below" | false;
} & Omit<React.ComponentProps<"g">, "color">) {
  return (
    <g data-car={code} {...group}>
      <title>{title}</title>
      {children}
      <circle
        className="stroke-card [r:22px] sm:[r:11px]"
        style={{ fill: color }}
        strokeWidth="1.5"
        vectorEffect="non-scaling-stroke"
      />
      {named && (
        <text
          className="num fill-foreground stroke-card text-[46px] font-semibold sm:text-[24px]"
          strokeWidth="6"
          paintOrder="stroke"
          textAnchor="middle"
          dy={named === "above" ? "-1.1em" : "1.75em"}
        >
          {code}
        </text>
      )}
    </g>
  );
}
