import type { trackMap } from "@/lib/replay";

const PAD = 60;

/** A circuit's outline with its start line; `children` are drawn on it in the map's own coordinates. */
export function TrackDrawing({
  map,
  label,
  children,
}: {
  map: ReturnType<typeof trackMap>;
  label: string;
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
      {children}
    </svg>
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
