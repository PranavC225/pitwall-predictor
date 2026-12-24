import { DriverLink, TeamLink } from "@/components/entity-links";
import { useMutation, useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Play, RotateCcw } from "lucide-react";
import { useMemo, useState } from "react";
import { z } from "zod";
import { EmptyState } from "@/components/page-bits";
import { LapChart, type ChartDriver } from "@/components/lap-chart";
import { OddsRow } from "@/components/odds-row";
import { PlanEditor } from "@/components/plan-editor";
import { MissingData, RouteNotFound } from "@/components/route-states";
import { RunModelButton } from "@/components/run-model-button";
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
import { nextRound, pad2, STAGE_LABEL, todayISO } from "@/lib/format";
import { defaultStage, isStage, STAGES, type Stage } from "@/lib/model";
import { raceSimulationInputs, simulateInWorker } from "@/lib/use-simulate";
import {
  calendarQuery,
  driversQuery,
  raceQuery,
  type DriverLite,
  type RaceDetail,
} from "@/lib/queries";
import { loadSimSettings } from "@/lib/sim-settings";
import type { Stint } from "@/lib/sim-engine";
import {
  baselineRain,
  lapProblem,
  MAX_SIMS,
  planProblem,
  RAIN_INTENSITIES,
  startingPlan,
  STRATEGIES,
} from "@/lib/simulate-core";

const searchSchema = z.object({
  round: z.number().optional().catch(undefined),
  stage: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/lab")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ round: search.round }),
  loader: async ({ context, deps }) => {
    const [cal] = await Promise.all([
      context.queryClient.ensureQueryData(calendarQuery),
      context.queryClient.ensureQueryData(driversQuery),
    ]);
    const wanted = deps.round;
    const round =
      cal.races.some((r) => r.round === wanted) && wanted !== undefined
        ? wanted
        : nextRound(cal.races, todayISO());
    await context.queryClient.ensureQueryData(raceQuery(round));
    return { round };
  },
  head: () => ({
    meta: [
      { title: "Strategy lab — Pitwall 2027" },
      {
        name: "description",
        content:
          "Set pit strategies, rain and safety-car chances for any 2027 race and watch the win and podium odds move.",
      },
      { property: "og:title", content: "Strategy lab — Pitwall 2027" },
      {
        property: "og:description",
        content:
          "Set pit strategies, rain and safety-car chances for any 2027 race and watch the win and podium odds move.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: LabPage,
  notFoundComponent: RouteNotFound,
});

function LabPage() {
  const { round } = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data: cal } = useSuspenseQuery(calendarQuery);
  const { data: drivers } = useSuspenseQuery(driversQuery);
  const { data: detail } = useSuspenseQuery(raceQuery(round));
  // Open on a stage that has stored odds to start from.
  const stage: Stage = isStage(search.stage)
    ? search.stage
    : defaultStage(new Set(detail.predictions.map((p) => p.stage)), false);

  // Without the weather the lab would start from the wrong rain chance and not say so.
  const missing = detail.missing.filter((part) => part === "weather");

  return (
    <div className="page">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label-caps">Strategy lab</p>
          <h1 className="page-title mt-1">What if?</h1>
          <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
            Pick a race, set each driver's strategy and the race conditions, then run the simulator
            to see how the odds move from the stored prediction.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3 max-sm:w-full">
          <div className="max-sm:w-full">
            <label htmlFor="lab-race" className="label-caps">
              Race
            </label>
            <Select
              value={String(round)}
              onValueChange={(v) =>
                void navigate({ to: ".", search: (prev) => ({ ...prev, round: Number(v) }) })
              }
            >
              <SelectTrigger id="lab-race" className="mt-1 w-full sm:w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {cal.races.map((r) => (
                  <SelectItem key={r.id} value={String(r.round)}>
                    <span className="num text-muted-foreground">R{pad2(r.round)}</span> {r.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="max-sm:w-full">
            <label htmlFor="lab-stage" className="label-caps">
              Starting from
            </label>
            <Select
              value={stage}
              onValueChange={(v) =>
                void navigate({ to: ".", search: (prev) => ({ ...prev, stage: v }) })
              }
            >
              <SelectTrigger id="lab-stage" className="mt-1 w-full sm:w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STAGES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {STAGE_LABEL[s]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>
      <MissingData missing={missing} queryKey={raceQuery(round).queryKey} />
      <Lab key={`${round}-${stage}`} detail={detail} drivers={drivers} stage={stage} />
    </div>
  );
}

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
          className="num w-32"
          placeholder={blank}
          disabled={laps === null}
          min={2}
          max={laps === null ? undefined : laps - 1}
          value={value ?? ""}
          onChange={(e) => onChange(e.target.value === "" ? null : e.target.valueAsNumber)}
        />
      </div>
      {problem && (
        <p role="alert" className="mt-1 text-right text-xs">
          {problem}
        </p>
      )}
    </div>
  );
}

const N_SIMS = [1000, 2000, MAX_SIMS];

function Lab({
  detail,
  drivers,
  stage,
}: {
  detail: RaceDetail;
  drivers: DriverLite[];
  stage: Stage;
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
  const [strategies, setStrategies] = useState<Record<string, string>>({});
  const [rainSet, setRain] = useState<number | null>(null);
  const [scSet, setSc] = useState<number | null>(null);
  const [rainFrom, setRainFrom] = useState<number | null>(null);
  // Choosing when it rains means it rains, unless the user has set the chance.
  const rain = rainSet ?? (rainFrom === null ? defaultRain : 100);
  const sc = scSet ?? defaultSc ?? 0;
  const [nSims, setNSims] = useState(2000);
  const [plans, setPlans] = useState<Record<string, Stint[]>>({});
  const [intensity, setIntensity] = useState(1);
  const [scLap, setScLap] = useState<number | null>(null);
  const simSettings = settings.data ?? null;
  const laps = simSettings?.laps ?? null;
  const invalid =
    laps !== null &&
    (Object.values(plans).some((p) => planProblem(p, laps)) ||
      [rainFrom, scLap].some((lap) => lap !== null && lapProblem(lap, laps)));

  const sim = useMutation({
    mutationFn: async () => {
      if (!inputs) throw new Error("Simulator settings not loaded");
      return simulateInWorker(inputs, {
        strategies,
        stints: plans,
        rain_prob: rain / 100,
        rain_from: rainFrom ?? undefined,
        rain_intensity: intensity,
        sc_prob: sc / 100,
        sc_lap: scLap ?? undefined,
        n_sims: nSims,
      });
    },
  });
  const noSimulator = settings.isSuccess && settings.data === null;

  const driverById = new Map(drivers.map((d) => [d.id, d]));
  const baseline = detail.predictions
    .filter((p) => p.stage === stage && p.variant === "base")
    .sort((a, b) => b.p_win - a.p_win);
  const result = sim.data ? new Map(sim.data.odds.map((r) => [r.driver_id, r])) : null;
  const shown = baseline.map((b) => {
    const r = result?.get(b.driver_id);
    return {
      base: b,
      pWin: r?.p_win ?? b.p_win,
      pPodium: r?.p_podium ?? b.p_podium,
      simulated: !!r,
    };
  });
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
  const movers = result
    ? [...shown].sort((a, b) => b.pWin - b.base.p_win - (a.pWin - a.base.p_win))
    : [];
  const up = movers[0];
  const down = movers[movers.length - 1];

  const reset = () => {
    setStrategies({});
    setRain(null);
    setSc(null);
    setPlans({});
    setRainFrom(null);
    setIntensity(1);
    setScLap(null);
    sim.reset();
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
          sim.mutate();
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
                    {n.toLocaleString("en-GB")}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex gap-2">
            <Button
              type="submit"
              className="flex-1"
              disabled={sim.isPending || !inputs || noSimulator || invalid}
            >
              <Play className="size-3.5" aria-hidden />
              {sim.isPending ? "Simulating…" : "Run simulation"}
            </Button>
            <Button type="button" variant="outline" onClick={reset}>
              <RotateCcw className="size-3.5" aria-hidden /> Reset
            </Button>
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
                    {laps !== null && <SelectItem value="custom">Custom plan</SelectItem>}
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
          <h2 id="sim-heading" className="section-title">
            {detail.race.name}
          </h2>
          <p className="text-xs text-muted-foreground" aria-live="polite">
            {result
              ? "Simulated odds. The thin marker on each bar is the stored prediction; arrows show the change in points."
              : `Showing the stored ${STAGE_LABEL[stage]} prediction. Run a simulation to see it move.`}
          </p>
        </div>
        {result && up && down && (
          <div className="mt-3 grid gap-3 sm:grid-cols-2" data-testid="sim-movers">
            {[
              { label: "Biggest gain", row: up },
              { label: "Biggest loss", row: down },
            ].map(({ label, row }) => {
              const d = driverById.get(row.base.driver_id);
              const diff = (row.pWin - row.base.p_win) * 100;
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
                    <span className="num text-sm">
                      {diff >= 0 ? "+" : "−"}
                      {Math.abs(diff).toFixed(1)} pts
                    </span>
                  </span>
                </div>
              );
            })}
          </div>
        )}
        {sim.data?.race && <LapChart race={sim.data.race} drivers={chartDrivers} />}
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
        <p className="mt-3 px-1 text-xs text-muted-foreground">
          Each run simulates the race lap by lap twice with the same random draws, once as stored
          and once with your changes, and moves the stored prediction by the difference. Simulated
          races run in your browser.
        </p>
      </section>
    </div>
  );
}
