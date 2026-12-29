import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { DriverLink } from "@/components/entity-links";
import { Button } from "@/components/ui/button";
import type { DriverLite } from "@/lib/queries";
import {
  BEST_SIMS,
  PRESETS,
  STRATEGIES,
  type LabParams,
  type SimulationInputs,
  type StrategyGains,
} from "@/lib/simulate-core";
import { compareInWorkers } from "@/lib/use-simulate";

/** Places gained, signed, to one decimal. */
function places(gain: number): string {
  const text = Math.abs(gain).toFixed(1);
  if (text === "0.0") return text;
  return `${gain > 0 ? "+" : "−"}${text}`;
}

const labelOf = (id: string) => STRATEGIES.find((s) => s.id === id)?.label ?? id;

/** The settings the comparison uses, as text: all but the number of races, which it fixes itself. */
const settingsText = ({ n_sims: _, ...rest }: LabParams) => JSON.stringify(rest);

/** Every driver's preset strategies tried one at a time under the lab's settings. */
export function StrategyComparison({
  inputs,
  params,
  drivers,
  disabled,
}: {
  inputs: SimulationInputs | null;
  params: LabParams;
  /** In the order of the rows. */
  drivers: DriverLite[];
  disabled: boolean;
}) {
  // Reset and leaving the page both unmount this, which stops a running comparison.
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []);
  const comparison = useMutation({
    mutationFn: async (asked: LabParams) => {
      if (!inputs) throw new Error("Simulator settings not loaded");
      running.current = new AbortController();
      return compareInWorkers(inputs, asked, running.current.signal);
    },
  });
  // The last finished comparison stays on screen while the next one runs.
  const [shown, setShown] = useState<{ settings: string; rows: StrategyGains[] } | null>(null);
  const stale = shown !== null && shown.settings !== settingsText(params);
  const byCode = new Map(shown?.rows.map((r) => [r.code, r]));
  const margin = Math.max(0, ...(shown?.rows ?? []).flatMap((r) => r.gains.map((g) => g.margin)));
  const races = BEST_SIMS.toLocaleString("en-GB");

  return (
    <section className="mt-6" aria-labelledby="best-strategy-heading">
      <div className="flex flex-wrap items-center justify-between gap-3 px-1">
        <h2 id="best-strategy-heading" className="section-title">
          Best strategy per driver
        </h2>
        {/* As with the lab's run button: only marked disabled while it runs, so it keeps keyboard focus. */}
        <Button
          type="button"
          variant="outline"
          className="aria-disabled:opacity-60"
          disabled={disabled || !inputs}
          aria-disabled={comparison.isPending || undefined}
          onClick={() => {
            if (comparison.isPending) return;
            comparison.mutate(params, {
              onSuccess: (rows) => setShown({ settings: settingsText(params), rows }),
            });
          }}
        >
          {comparison.isPending ? "Comparing…" : "Compare strategies"}
        </Button>
      </div>
      <p className="mt-2 px-1 text-xs text-muted-foreground">
        Tries each preset strategy for one driver at a time, {races} simulated races each, under the
        conditions set in the controls. Rivals keep the strategies set there; the driver's own
        setting is left out. If several drivers change at once, the best can be another.
      </p>
      <p
        aria-live="polite"
        className={comparison.isPending || stale ? "mt-2 px-1 text-sm" : "sr-only"}
      >
        {comparison.isPending
          ? "Comparing the strategies of every driver. This can take several seconds."
          : stale
            ? "Out of date: the settings changed after this comparison."
            : comparison.isSuccess
              ? "Done."
              : ""}
      </p>
      {comparison.isError && (
        <p role="alert" className="mt-2 px-1 text-sm">
          The comparison didn't run. Reload the page and try again.
        </p>
      )}
      {shown && (
        <>
          <div
            className="panel mt-3 overflow-x-auto"
            role="region"
            aria-label="Best strategy table, scrolls sideways"
            tabIndex={0}
          >
            <table className="w-full min-w-[36rem] text-sm" aria-labelledby="best-strategy-heading">
              <thead>
                <tr className="border-b border-border text-left text-xs text-muted-foreground">
                  <th scope="col" className="px-3 py-2 font-medium">
                    Driver
                  </th>
                  <th scope="col" className="px-3 py-2 font-medium">
                    Best
                  </th>
                  {PRESETS.map((p) => (
                    <th key={p.id} scope="col" className="px-3 py-2 text-right font-medium">
                      {p.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {drivers.map((d) => {
                  const row = byCode.get(d.code);
                  if (!row) return null;
                  return (
                    <tr key={d.id} className="border-b border-border last:border-0">
                      <th scope="row" className="px-3 py-1.5 text-left">
                        <span className="flex items-center gap-2">
                          <span
                            className="h-5 w-1 shrink-0 rounded-[1px]"
                            style={{ backgroundColor: d.team.color }}
                            aria-hidden
                          />
                          <DriverLink code={d.code} className="num font-semibold">
                            {d.code}
                          </DriverLink>
                        </span>
                      </th>
                      <td className="px-3 py-1.5">
                        {row.best.length > 0 ? (
                          row.best.map(labelOf).join(" or ")
                        ) : (
                          <span className="text-muted-foreground">No clear gain</span>
                        )}
                      </td>
                      {row.gains.map((g) => (
                        <td
                          key={g.id}
                          className={`num px-3 py-1.5 text-right ${
                            row.best.includes(g.id) ? "font-semibold" : "text-muted-foreground"
                          }`}
                        >
                          {places(g.gain)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 px-1 text-xs text-muted-foreground">
            Places gained (+) or lost (−) in the average finish against the driver's standard
            strategy, which draws a plan from past races. A strategy is named best only when its
            gain is larger than chance alone can make with four strategies tried for that driver (at
            most about {margin.toFixed(2)} places in this table, less for some drivers). Of those,
            the ones that chance cannot tell apart are named together.
          </p>
        </>
      )}
    </section>
  );
}
