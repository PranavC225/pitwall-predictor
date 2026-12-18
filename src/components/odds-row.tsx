import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DriverLink, TeamLink } from "@/components/entity-links";
import { NewsSource } from "@/components/news-source";
import { pct } from "@/lib/format";
import { cn } from "@/lib/utils";

export function useTween(target: number, ms = 800): number {
  const [value, setValue] = useState(target);
  const current = useRef(target);
  useEffect(() => {
    const start = current.current;
    if (start === target) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      current.current = target;
      setValue(target);
      return;
    }
    const t0 = performance.now();
    let raf = 0;
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / ms);
      const eased = 1 - Math.pow(1 - k, 3);
      const v = start + (target - start) * eased;
      current.current = v;
      setValue(v);
      if (k < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return value;
}

export function AnimatedPct({ value, className }: { value: number; className?: string }) {
  const v = useTween(value);
  // Decide "<0.1%" from the real value, not from a frame of the animation.
  return <span className={cn("num", className)}>{value < 0.001 ? pct(value) : pct(v)}</span>;
}

/** Change in percentage points versus a reference (previous stage or baseline). */
export function Delta({ value, label }: { value: number | null; label: string }) {
  if (value === null) {
    return (
      <span
        className="num w-14 text-right text-xs text-muted-foreground/50"
        aria-label={`${label}: no earlier value`}
      >
        —
      </span>
    );
  }
  const pp = value * 100;
  const flat = Math.abs(pp) < 0.05;
  const Icon = flat ? Minus : pp > 0 ? ArrowUp : ArrowDown;
  return (
    <span
      className={cn(
        "num inline-flex w-14 items-center justify-end gap-0.5 text-xs",
        flat ? "text-muted-foreground/60" : pp > 0 ? "text-foreground" : "text-muted-foreground",
      )}
      aria-label={`${label}: ${flat ? "no change" : `${pp > 0 ? "up" : "down"} ${Math.abs(pp).toFixed(1)} points`}`}
    >
      <Icon className="size-3" aria-hidden />
      {Math.abs(pp).toFixed(1)}
    </span>
  );
}

function Bar({
  value,
  scale,
  color,
  ghost,
  thin,
}: {
  value: number;
  scale: number;
  color: string;
  ghost?: number | undefined;
  thin?: boolean;
}) {
  const w = Math.max(0, Math.min(100, (value / scale) * 100));
  return (
    <div
      className={cn(
        "relative w-full overflow-hidden rounded-[2px] bg-track",
        thin ? "h-1.5" : "h-3",
      )}
    >
      <div
        className="h-full rounded-[2px] transition-[width] duration-700 ease-out motion-reduce:transition-none"
        style={{ width: `${w}%`, backgroundColor: color, opacity: thin ? 0.55 : 1 }}
      />
      {ghost !== undefined && (
        <div
          className="absolute inset-y-0 w-px bg-foreground/70"
          style={{ left: `${Math.max(0, Math.min(100, (ghost / scale) * 100))}%` }}
          aria-hidden
        />
      )}
    </div>
  );
}

export interface FactorChip {
  label: string;
  delta: number;
  /** The number to show; defaults to the delta in points (x100, one decimal). */
  text?: string | undefined;
  title: string;
}

export interface NewsNote {
  id: string;
  headline: string;
  factorLabel: string;
  effect: number;
  sourceName: string | null;
  sourceUrl: string | null;
  sample: boolean;
}

const signed = (v: number, digits: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(digits)}`;

export function OddsRow({
  rank,
  code,
  name,
  team,
  teamName,
  color,
  pWin,
  pPodium,
  maxWin,
  dWin,
  dPodium,
  deltaLabel,
  baseline,
  chips,
  news,
  newsCapped,
}: {
  rank: number;
  code: string;
  name: string;
  team: string;
  /** The team's full name: its page address comes from it. */
  teamName: string;
  color: string;
  pWin: number;
  pPodium: number;
  maxWin: number;
  dWin: number | null;
  dPodium: number | null;
  deltaLabel: string;
  baseline?: { pWin: number; pPodium: number } | undefined;
  chips?: FactorChip[] | undefined;
  news?: NewsNote[] | undefined;
  /** True when this driver's news total hit the cap on at least one factor. */
  newsCapped?: boolean | undefined;
}) {
  return (
    <li
      className="grid grid-cols-[1.75rem_minmax(0,1fr)] items-center gap-x-3 gap-y-2 border-b border-border px-3 py-2.5 last:border-b-0 md:grid-cols-[1.75rem_10.5rem_minmax(0,1fr)] xl:grid-cols-[1.75rem_10.5rem_minmax(0,1fr)_20rem]"
      data-testid={`odds-row-${code}`}
    >
      <span className="num text-xs text-muted-foreground">{String(rank).padStart(2, "0")}</span>
      <div className="flex min-w-0 items-center gap-2.5">
        <span
          className="h-8 w-1 shrink-0 rounded-[1px]"
          style={{ backgroundColor: color }}
          aria-hidden
        />
        <div className="min-w-0">
          <div className="num text-sm font-semibold leading-tight">
            <DriverLink code={code}>{code}</DriverLink>
          </div>
          <div className="truncate text-xs text-muted-foreground">
            <DriverLink code={code}>{name}</DriverLink> ·{" "}
            <TeamLink name={teamName}>{team}</TeamLink>
          </div>
        </div>
      </div>
      <div className="col-span-2 grid gap-1.5 md:col-span-1">
        <div className="grid grid-cols-[2rem_minmax(0,1fr)_3.75rem_3.5rem] items-center gap-2">
          <span className="label-caps">Win</span>
          <Bar value={pWin} scale={maxWin} color={color} ghost={baseline?.pWin} />
          <AnimatedPct value={pWin} className="text-right text-sm" />
          <Delta value={dWin} label={`Win odds ${deltaLabel}`} />
        </div>
        <div className="grid grid-cols-[2rem_minmax(0,1fr)_3.75rem_3.5rem] items-center gap-2">
          <span className="label-caps">Pod</span>
          <Bar value={pPodium} scale={1} color={color} ghost={baseline?.pPodium} thin />
          <AnimatedPct value={pPodium} className="text-right text-xs text-muted-foreground" />
          <Delta value={dPodium} label={`Podium odds ${deltaLabel}`} />
        </div>
      </div>
      {chips && (
        <ul
          className="col-span-2 flex flex-wrap gap-1.5 md:col-start-2 xl:col-span-1 xl:col-start-auto xl:justify-end"
          aria-label={`Top factors for ${code}`}
        >
          {chips.map((c) => (
            <li
              key={c.label}
              title={c.title}
              className="inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-[2px] border border-border bg-muted/50 px-1.5 py-0.5 text-[0.6875rem]"
            >
              <span className="truncate text-muted-foreground">{c.label}</span>
              <span
                className={cn("num", c.delta >= 0 ? "text-foreground" : "text-muted-foreground")}
              >
                {c.text ?? `${c.delta >= 0 ? "+" : "−"}${Math.abs(c.delta * 100).toFixed(1)}`}
              </span>
            </li>
          ))}
        </ul>
      )}
      {news && news.length > 0 && (
        <ul
          className="col-span-2 space-y-1 border-t border-border/60 pt-2 md:col-start-2 md:col-end-[-1]"
          aria-label={`News that moved ${code}`}
        >
          {news.map((n) => (
            <li
              key={n.id}
              className={`text-xs leading-snug text-muted-foreground${n.sample ? " opacity-60" : ""}`}
            >
              {n.sample && <span className="label-caps">Sample · </span>}
              <span className="text-foreground">{n.headline}</span>
              {" · "}
              {n.factorLabel} <span className="num text-foreground">{signed(n.effect, 3)}</span>
              {" · "}
              <NewsSource name={n.sourceName} url={n.sourceUrl} sample={n.sample} />
            </li>
          ))}
          {newsCapped && (
            <li className="text-xs text-muted-foreground">
              Combined news effect is capped at <span className="num">±0.10</span> per factor.
            </li>
          )}
        </ul>
      )}
    </li>
  );
}
