import { useMemo } from "react";

type Pt = [number, number];

function parse(points: string): Pt[] {
  const out: Pt[] = [];
  for (const pair of points.trim().split(/\s+/)) {
    const [x, y] = pair.split(",").map(Number);
    if (x !== undefined && y !== undefined && Number.isFinite(x) && Number.isFinite(y))
      out.push([x, y]);
  }
  return out;
}

/** Closed Catmull-Rom spline through the points, as an SVG path. */
function toPath(pts: Pt[]): string {
  const n = pts.length;
  if (n < 3) return "";
  const at = (i: number): Pt => pts[((i % n) + n) % n] ?? [0, 0];
  const f = (v: number) => v.toFixed(2);
  let d = `M ${f(at(0)[0])} ${f(at(0)[1])}`;
  for (let i = 0; i < n; i++) {
    const p0 = at(i - 1);
    const p1 = at(i);
    const p2 = at(i + 1);
    const p3 = at(i + 2);
    const c1: Pt = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const c2: Pt = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    d += ` C ${f(c1[0])} ${f(c1[1])}, ${f(c2[0])} ${f(c2[1])}, ${f(p2[0])} ${f(p2[1])}`;
  }
  return `${d} Z`;
}

export function CircuitOutline({
  points,
  accent,
  label,
  className,
  detailed = false,
}: {
  points: string;
  accent?: string | undefined;
  label: string;
  className?: string;
  detailed?: boolean;
}) {
  const { d, viewBox, start } = useMemo(() => {
    const pts = parse(points);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const pad = 7;
    const minX = Math.min(...xs) - pad;
    const minY = Math.min(...ys) - pad;
    const w = Math.max(...xs) - Math.min(...xs) + pad * 2;
    const h = Math.max(...ys) - Math.min(...ys) + pad * 2;
    return {
      d: toPath(pts),
      viewBox: `${minX} ${minY} ${w} ${h}`,
      start: pts[0] ?? ([0, 0] as Pt),
    };
  }, [points]);
  if (!d) return null;
  return (
    <svg
      viewBox={viewBox}
      role="img"
      aria-label={label}
      className={className}
      preserveAspectRatio="xMidYMid meet"
    >
      <path
        d={d}
        fill="none"
        stroke="var(--track)"
        strokeWidth={detailed ? 3.4 : 3}
        strokeLinejoin="round"
      />
      <path
        d={d}
        fill="none"
        stroke={accent ?? "var(--foreground)"}
        strokeWidth={detailed ? 1 : 1.2}
        strokeLinejoin="round"
        opacity={accent ? 1 : 0.8}
      />
      {detailed && (
        <>
          <circle
            cx={start[0]}
            cy={start[1]}
            r={2.2}
            fill="var(--background)"
            stroke="var(--foreground)"
            strokeWidth={0.8}
          />
          <text
            x={start[0] + 3.5}
            y={start[1] - 3}
            fontSize={3.2}
            fill="var(--muted-foreground)"
            fontFamily="var(--font-mono)"
          >
            S/F
          </text>
        </>
      )}
    </svg>
  );
}
