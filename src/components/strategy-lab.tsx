import { DriverLink, TeamLink } from "@/components/entity-links";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Play, RotateCcw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/page-bits";
import { LapChart, type ChartDriver } from "@/components/lap-chart";
import { OddsRow } from "@/components/odds-row";
import { PlanEditor } from "@/components/plan-editor";
import { RunModelButton } from "@/components/run-model-button";
import { StrategyComparison } from "@/components/strategy-comparison";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import {
  DEFAULT_SETUP,
  N_SIMS,
  setupText,
  writeSetup,
  type LabSetup,
  type LabSetupSearch,
} from "@/lib/lab-setup";
import type { Stage } from "@/lib/model";
import { raceSimulationInputs, simulateInWorker } from "@/lib/use-simulate";
import type { DriverLite, RaceDetail } from "@/lib/queries";
import { loadSimSettings } from "@/lib/sim-settings";
import { LONG_FIRST_LAPS, presetPlan, UNDERCUT_LAPS, type Stint } from "@/lib/sim-engine";
import {
  baselineRain,
  compoundLabel,
  isBaseline,
  lapProblem,
  planProblem,
  RAIN_INTENSITIES,
  startingPlan,
  STRATEGIES,
  type LabParams,
  type LabResult,
} from "@/lib/simulate-core";

/** A lap the user may choose or leave blank. */
function LapInput({
  id,
  label,
  blank,
  value,
  laps,
  onChange,
}: {
  id: string;
  label: string;
  blank: string; // what happens with no lap chosen
  value: number | null;
  laps: number | null;
  onChange: (lap: number | null) => void;
}) {
  const problem = value !== null && laps !== null ? lapProblem(value, laps) : null;
  return (
    <div>
      <div className="flex items-center justify-between gap-3">
        <label htmlFor={id} className="text-sm">
          {label}
        </label>
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          className="num w-32 aria-invalid:border-foreground"
          placeholder={blank}
          aria-invalid={problem !== null || undefined}
          aria-describedby={problem ? `${id}-problem` : undefined}
          disabled={laps === null}
          min={2}
          max={laps === null ? undefined : laps - 1}
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value === "" ? null : e.target.valueAsNumber)}
        />
      </div>
      {problem && (
        <p role="alert" id={`${id}-problem`} className="mt-1 text-right text-xs">
          {problem}
        </p>
      )}
    </div>
  );
}

/** How long the controls must rest before the setup is reported: a slider changes many times a second. */
const REPORT_AFTER_MS = 300;

const count = (n: number) => n.toLocaleString("en-GB");

/** A change in win odds in percentage points, signed. */
const points = (change: number) => `${change >= 0 ? "+" : "−"}${Math.abs(change * 100).toFixed(1)}`;

const planText = (plan: Stint[]) =>
  plan
    .map(([lap, c], i) =>
      i === 0 ? compoundLabel(c) : `${compoundLabel(c)} from about lap ${lap}`,
    )
    .join(", then ");

export function StrategyLab({
  detail,
  drivers,
  stage,
  stageName,
  setup = DEFAULT_SETUP,
  onSetupChange,
}: {
  detail: RaceDetail;
  drivers: DriverLite[];
  stage: Stage;
  /** What the page calls the stage's odds. */
  stageName: string;
  /** What the controls start at. */
  setup?: LabSetup | undefined;
  /** Called with the setup, as an address holds it, once the controls rest after a change. */
  onSetupChange?: ((setup: LabSetupSearch) => void) | undefined;
}) {
  const settings = useQuery({
    queryKey: ["sim-settings", detail.race.round, stage],
    queryFn: () => loadSimSettings(2027, detail.race.round, stage),
    staleTime: Infinity,
  });
  const inputs = useMemo(
    () => (settings.isSuccess ? raceSimulationInputs(detail, drivers, stage, settings.data) : null),
    [settings.isSuccess, settings.data, detail, drivers, stage],
  );
  // The controls start at the what-ifs' baseline, where the odds are the stored prediction.
  const defaultRain = Math.round(
    baselineRain(detail.weather, detail.race.circuit.rain_prob_base) * 100,
  );
  const defaultSc = inputs ? Math.round(inputs.baseline.sc_prob * 100) : null;
  const [strategies, setStrategies] = useState(setup.strategies);
  const [rainSet, setRain] = useState(setup.rain);
  const [scSet, setSc] = useState(setup.sc);
  const [rainFrom, setRainFrom] = useState(setup.rainFrom);
  // Choosing when it rains means it rains, unless the user has set the chance.
  const untouchedRain = rainFrom === null ? defaultRain : 100;
  const rain = rainSet ?? untouchedRain;
  const sc = scSet ?? defaultSc ?? 0;
  const [nSims, setNSims] = useState(setup.nSims);
  const [plans, setPlans] = useState(setup.plans);
  const [intensity, setIntensity] = useState(setup.intensity);
  const [scLap, setScLap] = useState(setup.scLap);
  const simSettings = settings.data ?? null;
  const laps = simSettings?.laps ?? null;
  const invalid =
    laps !== null &&
    (Object.values(plans).some((p) => planProblem(p, laps)) ||
      [rainFrom, scLap].some((lap) => lap !== null && lapProblem(lap, laps)));

  const current = setupText(
    writeSetup({
      strategies,
      plans,
      rain: rainSet === untouchedRain ? null : rainSet,
      rainFrom,
      intensity,
      sc: scSet === defaultSc ? null : scSet,
      scLap,
      nSims,
    }),
  );
  const reported = useRef(setupText(writeSetup(setup)));
  // The page passes a new function each time it renders, which must not start the wait again.
  const report = useRef(onSetupChange);
  useEffect(() => {
    report.current = onSetupChange;
  });
  useEffect(() => {
    if (current === reported.current) return;
    const timer = setTimeout(() => {
      reported.current = current;
      report.current?.(JSON.parse(current) as LabSetupSearch);
    }, REPORT_AFTER_MS);
    return () => clearTimeout(timer);
  }, [current]);

  const sim = useMutation({
    mutationFn: async (params: LabParams) => {
      if (!inputs) throw new Error("Simulator settings not loaded");
      return simulateInWorker(inputs, params);
    },
  });
  // The last finished run with the settings it was for: it stays on screen while the next one runs.
  const [run, setRun] = useState<{ params: LabParams; result: LabResult } | null>(null);
  const [resets, setResets] = useState(0);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const noSimulator = settings.isSuccess && settings.data === null;

  const driverById = new Map(drivers.map((d) => [d.id, d]));
  const baseline = detail.predictions
    .filter((p) => p.stage === stage && p.variant === "base")
    .sort((a, b) => b.p_win - a.p_win);
  const result = run ? new Map(run.result.odds.map((r) => [r.driver_id, r])) : null;
  const shown = baseline
    .map((b) => {
      const r = result?.get(b.driver_id);
      return {
        base: b,
        pWin: r?.p_win ?? b.p_win,
        pPodium: r?.p_podium ?? b.p_podium,
        simulated: !!r,
      };
    })
    .sort((a, b) => b.pWin - a.pWin);
  const maxWin = Math.max(0.01, ...shown.map((s) => Math.max(s.pWin, s.base.p_win)));
  // A reserve only takes part where he has odds.
  const field = drivers.filter((d) => !d.is_reserve || baseline.some((b) => b.driver_id === d.id));
  const ordered = [...field].sort(
    (a, b) => a.team.sort_order - b.team.sort_order || a.code.localeCompare(b.code),
  );
  const chartDrivers = new Map<string, ChartDriver>(
    ordered.map((d, i) => [
      d.code,
      {
        code: d.code,
        name: d.name,
        color: d.team.color,
        dashed: ordered[i - 1]?.team.name === d.team.name,
      },
    ]),
  );

  // Only what differs from the baseline, always in the same order, so two settings compare as text.
  const params: LabParams = {
    strategies: Object.fromEntries(
      ordered.flatMap((d) => {
        const s = strategies[d.code];
        return s && s !== "standard" && !plans[d.code] ? [[d.code, s]] : [];
      }),
    ),
    stints: Object.fromEntries(
      ordered.flatMap((d) => {
        const plan = plans[d.code];
        return plan ? [[d.code, plan]] : [];
      }),
    ),
    rain_prob: rain / 100,
    rain_from: rainFrom ?? undefined,
    rain_intensity: intensity,
    sc_prob: sc / 100,
    sc_lap: scLap ?? undefined,
    n_sims: nSims,
  };
  const stale = run !== null && JSON.stringify(run.params) !== JSON.stringify(params);

  // A change that chance alone can make is not named as a gain or a loss.
  const margin = run?.result.margin ?? 0;
  const threshold = Math.max(margin, 0.0005);
  const chance = Math.max(0.1, margin * 100).toFixed(1);
  const movers = (result ? shown : [])
    .map((s) => ({
      driver: driverById.get(s.base.driver_id),
      change: s.pWin - s.base.p_win,
    }))
    .sort((a, b) => b.change - a.change);
  const first = movers[0];
  const last = movers[movers.length - 1];
  const up = first && first.change > threshold ? first : null;
  const down = last && last.change < -threshold ? last : null;
  let noChange: string | null = null;
  if (run && inputs && !up && !down) {
    if (isBaseline(run.params, inputs.baseline)) {
      noChange = "No change: nothing is set differently from the stored prediction.";
    } else if (margin === 0) {
      noChange = "No change: these settings made no difference in any simulated race.";
    } else {
      noChange = `No driver's win odds moved by more than chance: about ±${chance} points with ${count(run.params.n_sims)} races.`;
    }
  }
  let status = "";
  if (sim.isPending) {
    status = `Simulating ${count(sim.variables.n_sims)} races…`;
  } else if (run && !sim.isError) {
    status = stale
      ? "The settings changed after this run. Run it again to update the results."
      : [
          "Done.",
          noChange,
          up && `${up.driver?.code} gains most: ${points(up.change)} points of win odds.`,
          down &&
            `${down.driver?.code} loses most: ${points(down.change)} points${up ? "" : " of win odds"}.`,
        ]
          .filter(Boolean)
          .join(" ");
  }

  const reset = () => {
    setStrategies(DEFAULT_SETUP.strategies);
    setRain(DEFAULT_SETUP.rain);
    setSc(DEFAULT_SETUP.sc);
    setPlans(DEFAULT_SETUP.plans);
    setRainFrom(DEFAULT_SETUP.rainFrom);
    setIntensity(DEFAULT_SETUP.intensity);
    setScLap(DEFAULT_SETUP.scLap);
    setNSims(DEFAULT_SETUP.nSims);
    sim.reset();
    setRun(null);
    setResets((n) => n + 1);
  };
  const setStrategy = (code: string, value: string) => {
    if (value === "custom") {
      if (simSettings) setPlans((prev) => ({ ...prev, [code]: startingPlan(simSettings) }));
      return;
    }
    setPlans(({ [code]: _, ...rest }) => rest);
    setStrategies((prev) => ({ ...prev, [code]: value }));
  };

  if (baseline.length === 0) {
    return (
      <EmptyState
        className="mt-6"
        title="No stored prediction to start from"
        action={<RunModelButton label="Run model" />}
      >
        This race has no odds stored for this stage yet. Pick another stage, or come back once they
        arrive.
      </EmptyState>
    );
  }

  return (
    <div className="mt-6 grid gap-4 lg:grid-cols-[24rem_minmax(0,1fr)]">
      <form
        className="grid content-start gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (sim.isPending) return;
          sim.mutate(params, { onSuccess: (result) => setRun({ params, result }) });
        }}
      >
        <section className="panel space-y-5 p-4" aria-labelledby="conditions-heading">
          <h2 id="conditions-heading" className="label-caps">
            Race conditions
          </h2>
          <div>
            <div className="flex items-baseline justify-between">
              <label id="rain-label" className="text-sm">
                Chance of rain
              </label>
              <span className="num text-lg">{rain}%</span>
            </div>
            <Slider
              className="mt-2"
              aria-labelledby="rain-label"
              aria-valuetext={`${rain}%`}
              value={[rain]}
              min={0}
              max={100}
              step={1}
              onValueChange={(v) => setRain(v[0] ?? 0)}
            />
          </div>
          <LapInput
            id="rain-from"
            label="Rain starts on lap"
            blank="Any lap"
            value={rainFrom}
            laps={laps}
            onChange={setRainFrom}
          />
          {rain === 0 && rainFrom !== null && (
            <p className="text-xs text-muted-foreground">
              With a 0% chance it never rains, whatever lap is set.
            </p>
          )}
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="rain-intensity" className="text-sm">
              Rain intensity
            </label>
            <Select
              value={String(intensity)}
              disabled={laps === null}
              onValueChange={(v) => setIntensity(Number(v))}
            >
              <SelectTrigger id="rain-intensity" className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RAIN_INTENSITIES.map((r) => (
                  <SelectItem key={r.value} value={String(r.value)}>
                    {r.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <p className="text-xs text-muted-foreground">
            In the wet every car changes to intermediates, whatever its plan.
          </p>
          <div>
            <div className="flex items-baseline justify-between">
              <label id="sc-label" className="text-sm">
                Chance of a safety car
              </label>
              <span className="num text-lg">{defaultSc === null ? "—" : `${sc}%`}</span>
            </div>
            <Slider
              className="mt-2"
              aria-labelledby="sc-label"
              aria-valuetext={`${sc}%`}
              disabled={defaultSc === null}
              value={[sc]}
              min={0}
              max={100}
              step={1}
              onValueChange={(v) => setSc(v[0] ?? 0)}
            />
          </div>
          <LapInput
            id="sc-lap"
            label="Safety car on lap"
            blank="None set"
            value={scLap}
            laps={laps}
            onChange={setScLap}
          />
          <p className="text-xs text-muted-foreground">
            A chosen lap adds a safety car to every race, on top of any the chance draws.
          </p>
          <div className="flex items-center justify-between gap-3">
            <label htmlFor="nsims" className="text-sm">
              Simulated races
            </label>
            <Select value={String(nSims)} onValueChange={(v) => setNSims(Number(v))}>
              <SelectTrigger id="nsims" className="num w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {N_SIMS.map((n) => (
                  <SelectItem key={n} value={String(n)} className="num">
                    {count(n)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <div className="flex gap-2">
              {/* While a run is on, the button is only marked disabled: it keeps keyboard focus. */}
              <Button
                type="submit"
                className="flex-1 aria-disabled:opacity-60"
                disabled={!inputs || noSimulator || invalid}
                aria-disabled={sim.isPending || undefined}
              >
                <Play className="size-3.5" aria-hidden />
                {sim.isPending ? "Simulating…" : "Run simulation"}
              </Button>
              <Button type="button" variant="outline" onClick={reset}>
                <RotateCcw className="size-3.5" aria-hidden /> Reset
              </Button>
            </div>
            <p role="status" className={status ? "mt-2 text-sm" : undefined}>
              {status}
            </p>
            {run && !sim.isPending && (
              <Button
                type="button"
                variant="outline"
                className="mt-2 w-full lg:hidden"
                onClick={() => {
                  resultsHeading.current?.focus({ preventScroll: true });
                  resultsHeading.current?.scrollIntoView();
                }}
              >
                See the results
              </Button>
            )}
          </div>
          {invalid && (
            <p className="text-sm text-muted-foreground">
              Correct the laps marked in the controls to run the simulation.
            </p>
          )}
          {noSimulator && (
            <p className="text-sm text-muted-foreground">
              The race simulator has no settings for this race and stage yet, so the odds stay as
              stored.
            </p>
          )}
          {(sim.isError || settings.isError) && (
            <p role="alert" className="text-sm text-foreground">
              The simulation didn't run. Reload the page and try again.
            </p>
          )}
        </section>

        <section className="panel p-4" aria-labelledby="strategy-heading">
          <div className="flex items-center justify-between gap-3">
            <h2 id="strategy-heading" className="label-caps">
              Strategies
            </h2>
            <Select
              onValueChange={(v) => {
                setPlans({});
                setStrategies(Object.fromEntries(field.map((d) => [d.code, v])));
              }}
            >
              <SelectTrigger
                className="h-8 w-40 text-xs"
                aria-label="Set all drivers to a strategy"
              >
                <SelectValue placeholder="Set all to…" />
              </SelectTrigger>
              <SelectContent>
                {STRATEGIES.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {simSettings && (
            <p className="mt-2 text-xs text-muted-foreground">
              One-stop is {planText(presetPlan(simSettings, 1))}. Two-stop is{" "}
              {planText(presetPlan(simSettings, 2))}. Early undercut stops {UNDERCUT_LAPS} laps
              earlier than the plan drawn, long first stint {LONG_FIRST_LAPS} laps later. Standard
              draws a plan from past races for each simulated race.
            </p>
          )}
          <ul className="mt-3 grid gap-1.5">
            {ordered.map((d) => (
              <li key={d.id} className="grid grid-cols-[minmax(0,1fr)_10rem] items-center gap-2">
                <span className="flex min-w-0 items-center gap-2">
                  <span
                    className="h-5 w-1 shrink-0 rounded-[1px]"
                    style={{ backgroundColor: d.team.color }}
                    aria-hidden
                  />
                  <DriverLink code={d.code} className="num text-sm font-semibold">
                    {d.code}
                  </DriverLink>
                  <TeamLink name={d.team.name} className="truncate text-xs text-muted-foreground">
                    {d.team.short_name}
                  </TeamLink>
                </span>
                <Select
                  value={plans[d.code] ? "custom" : (strategies[d.code] ?? "standard")}
                  onValueChange={(v) => setStrategy(d.code, v)}
                >
                  <SelectTrigger className="h-8 text-xs" aria-label={`Strategy for ${d.name}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STRATEGIES.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.label}
                      </SelectItem>
                    ))}
                    {(laps !== null || plans[d.code]) && (
                      <SelectItem value="custom">Custom plan</SelectItem>
                    )}
                  </SelectContent>
                </Select>
                {plans[d.code] && laps !== null && (
                  <div className="col-span-2">
                    <PlanEditor
                      name={d.name}
                      plan={plans[d.code] ?? []}
                      laps={laps}
                      problem={planProblem(plans[d.code] ?? [], laps)}
                      onChange={(plan) => setPlans((prev) => ({ ...prev, [d.code]: plan }))}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </section>
      </form>

      <section className="min-w-0" aria-labelledby="sim-heading">
        <div className="flex flex-wrap items-baseline justify-between gap-2 px-1">
          <h2
            id="sim-heading"
            ref={resultsHeading}
            tabIndex={-1}
            className="section-title scroll-mt-20"
          >
            {detail.race.name}
          </h2>
          <p className="text-xs text-muted-foreground">
            {result
              ? "Simulated odds, best first. The thin marker on each bar is the stored prediction; arrows show the change in percentage points."
              : `Showing the stored ${stageName} prediction. Run a simulation to see it move.`}
          </p>
        </div>
        {stale && (
          <p className="mt-2 px-1 text-sm">Out of date: the settings changed after this run.</p>
        )}
        {noChange && <p className="panel mt-3 p-3 text-sm">{noChange}</p>}
        {(up || down) && (
          <div className="mt-3 grid gap-3 sm:grid-cols-2" data-testid="sim-movers">
            {[
              { label: "Biggest gain", row: up },
              { label: "Biggest loss", row: down },
            ].map(({ label, row }) => {
              if (!row) return null;
              const d = row.driver;
              return (
                <div key={label} className="panel flex items-center justify-between gap-3 p-3">
                  <span className="label-caps">{label}</span>
                  <span className="flex items-center gap-2">
                    <span
                      className="size-2.5 rounded-[1px]"
                      style={{ backgroundColor: d?.team.color }}
                      aria-hidden
                    />
                    <span className="num text-sm font-semibold">{d?.code}</span>
                    <span className="num text-sm">{points(row.change)} pts</span>
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {run && (up || down) && margin > 0 && (
          <p className="mt-2 px-1 text-xs text-muted-foreground">
            Changes under about {chance} percentage points can be chance with{" "}
            {count(run.params.n_sims)} simulated races.
          </p>
        )}
        <ol className="panel mt-3">
          {shown.map((s, i) => {
            const d = driverById.get(s.base.driver_id);
            if (!d) return null;
            return (
              <OddsRow
                key={d.id}
                rank={i + 1}
                code={d.code}
                name={d.name}
                team={d.team.short_name}
                teamName={d.team.name}
                color={d.team.color}
                pWin={s.pWin}
                pPodium={s.pPodium}
                maxWin={maxWin}
                dWin={s.simulated ? s.pWin - s.base.p_win : null}
                dPodium={s.simulated ? s.pPodium - s.base.p_podium : null}
                deltaLabel="versus the stored prediction"
                baseline={
                  s.simulated ? { pWin: s.base.p_win, pPodium: s.base.p_podium } : undefined
                }
              />
            );
          })}
        </ol>
        {run?.result.race && <LapChart race={run.result.race} drivers={chartDrivers} />}
        <p className="mt-3 px-1 text-xs text-muted-foreground">
          Each run simulates the race lap by lap twice with the same random draws, once as stored
          and once with your changes, and moves the stored prediction by the difference. The
          simulator ranks drivers in its own way, so the example race and the average finishes can
          differ from the stored odds: only the difference between the two runs is used. Simulated
          races run in your browser.
        </p>
        <StrategyComparison
          key={resets}
          inputs={inputs}
          params={params}
          drivers={baseline.flatMap((b) => driverById.get(b.driver_id) ?? [])}
          disabled={noSimulator || invalid}
        />
      </section>
    </div>
  );
}
