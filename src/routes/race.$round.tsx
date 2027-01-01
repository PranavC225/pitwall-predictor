import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link, notFound } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, FlaskConical } from "lucide-react";
import { z } from "zod";
import { CircuitOutline } from "@/components/circuit-outline";
import { DriverLink, TeamLink } from "@/components/entity-links";
import { FetchNewsButton } from "@/components/fetch-news-button";
import { EmptyState } from "@/components/page-bits";
import { PythonCheck } from "@/components/python-check";
import { ResultEntry } from "@/components/result-entry";
import { OddsRow, type FactorChip, type NewsNote } from "@/components/odds-row";
import { RaceNews, type NewsTarget } from "@/components/race-news";
import { MissingData, RouteNotFound } from "@/components/route-states";
import { Button } from "@/components/ui/button";
import { WeatherCard } from "@/components/weather-card";
import {
  arrivalPassed,
  dateRange,
  FACTOR_LABEL,
  FACTOR_UNIT,
  factorLabel,
  pad2,
  pct,
  outlookRound,
  sinceStage,
  stageArrival,
  stageName,
  todayISO,
  utcDateTime,
} from "@/lib/format";
import {
  defaultStage,
  isFactor,
  isModelVersion,
  isStage,
  isVariant,
  NEWS_CAP,
  newsAdjustment,
  newsApplies,
  previousStageWithOdds,
  STAGES,
  type Stage,
} from "@/lib/model";
import { newsForRace, newsReaches, newsStoriesForRace } from "@/lib/news-stories";
import { calendarQuery, driversQuery, raceQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";

const searchSchema = z.object({
  stage: z.string().optional().catch(undefined),
  variant: z.string().optional().catch(undefined),
});

export const Route = createFileRoute("/race/$round")({
  validateSearch: searchSchema,
  loader: async ({ context, params }) => {
    const round = Number(params.round);
    if (!Number.isInteger(round) || round < 1) throw notFound();
    const [detail] = await Promise.all([
      context.queryClient.ensureQueryData(raceQuery(round)),
      context.queryClient.ensureQueryData(driversQuery),
      context.queryClient.ensureQueryData(calendarQuery),
    ]);
    return { name: detail.race.name, round };
  },
  head: ({ loaderData }) => {
    if (!loaderData)
      return { meta: [{ title: "Race — Pitwall 2027" }, { name: "robots", content: "noindex" }] };
    const title = `${loaderData.name} 2027 odds — Pitwall 2027`;
    const description = `Win and podium probabilities for every driver at the 2027 ${loaderData.name}, by prediction stage, with the factors behind them and the weekend weather.`;
    return {
      meta: [
        { title },
        { name: "description", content: description },
        { property: "og:title", content: title },
        { property: "og:description", content: description },
        { property: "og:type", content: "website" },
        { name: "twitter:card", content: "summary_large_image" },
      ],
    };
  },
  component: RacePage,
  notFoundComponent: RouteNotFound,
});

function RacePage() {
  const { round } = Route.useLoaderData();
  const search = Route.useSearch();
  const { data } = useSuspenseQuery(raceQuery(round));
  const { data: drivers } = useSuspenseQuery(driversQuery);
  const { data: cal } = useSuspenseQuery(calendarQuery);
  const { race, factors, weather, news, grid } = data;
  // 2027 pages show the Python model's odds only; stored placeholder odds are ignored here.
  const predictions = data.predictions.filter((p) => isModelVersion(p.model_version));
  const stagesWithOdds = new Set(predictions.map((p) => p.stage));

  const hasGrid = grid.some((g) => g.grid_position !== null);
  const stage: Stage = isStage(search.stage) ? search.stage : defaultStage(stagesWithOdds, hasGrid);
  const variant = isVariant(search.variant) ? search.variant : "base";
  const stageIdx = STAGES.indexOf(stage);
  // Arrows compare with the nearest earlier stage the model has sent, never with a placeholder.
  const prevStage = previousStageWithOdds(stagesWithOdds, stage);

  const driverById = new Map(drivers.map((d) => [d.id, d]));
  const current = predictions.filter((p) => p.stage === stage && p.variant === variant);
  const previous = new Map(
    predictions
      .filter((p) => p.stage === prevStage && p.variant === variant)
      .map((p) => [p.driver_id, p]),
  );

  const factorsByPrediction = new Map<string, typeof factors>();
  for (const f of factors) {
    const list = factorsByPrediction.get(f.prediction_id) ?? [];
    list.push(f);
    factorsByPrediction.set(f.prediction_id, list);
  }
  // The Python model's factors are stored once, on the base odds; "With news" shows the same ones.
  const baseIdByDriver = new Map(
    predictions
      .filter((p) => p.stage === stage && p.variant === "base")
      .map((p) => [p.driver_id, p.id]),
  );
  const fromModel = isModelVersion(current[0]?.model_version);
  const chipsFor = (p: (typeof current)[number]): FactorChip[] =>
    (
      factorsByPrediction.get(p.id) ??
      factorsByPrediction.get(baseIdByDriver.get(p.driver_id) ?? "") ??
      []
    )
      .map((f) => {
        const mean = f.field_mean ?? 0;
        const delta = f.contribution - mean;
        if (!fromModel)
          return {
            label: factorLabel(f.factor),
            delta,
            title: `Rating ${f.value.toFixed(2)} × weight ${f.weight.toFixed(2)} = ${f.contribution.toFixed(3)} (field average ${mean.toFixed(3)})`,
          };
        const unit = FACTOR_UNIT[f.factor];
        const raw =
          f.raw_value === null ? "unknown, filled in" : String(Number(f.raw_value.toFixed(4)));
        return {
          label: factorLabel(f.factor),
          delta,
          text: `${delta >= 0 ? "+" : "−"}${Math.abs(delta).toFixed(2)}`,
          title: `Value ${raw}${unit ? ` (${unit})` : ""}. Adds ${f.contribution.toFixed(3)} to the log-odds of winning; field average ${mean.toFixed(3)}.`,
        };
      })
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, 3);

  const rows = [...current].sort((a, b) => b.p_win - a.p_win);
  const maxWin = Math.max(0.01, ...rows.map((r) => r.p_win));
  const madeAt = (s: string) =>
    predictions.find((p) => p.stage === s && p.variant === "base")?.generated_at;
  const nameOf = (s: string) => stageName(s, race, madeAt(s), cal);
  /** The stages still to come: the other ones without odds, and race week while its odds are from before it. */
  const pendingStages = STAGES.filter(
    (s) =>
      !arrivalPassed(s, race, todayISO()) &&
      ((s !== stage && !stagesWithOdds.has(s)) ||
        (s === "race_week" && outlookRound(race, madeAt(s), cal))),
  );
  const favourite = rows[0] ? driverById.get(rows[0].driver_id) : undefined;
  const producedBy = rows[0]
    ? { version: rows[0].model_version, at: rows[0].generated_at ?? rows[0].created_at }
    : null;
  const prevRace = cal.races.find((r) => r.round === round - 1);
  const nextRace = cal.races.find((r) => r.round === round + 1);
  const stories = newsStoriesForRace(news, race.id, stage);
  const laterStories = newsStoriesForRace(news, race.id, "post_quali").length - stories.length;
  const samples = news.filter((n) => n.is_sample && newsReaches(n, stage));
  const newsFor = (driverId: string, teamId: string): { notes: NewsNote[]; capped: boolean } => {
    const totals = new Map<string, number>();
    const notes: NewsNote[] = [];
    for (const n of newsForRace(news, race.id, stage)) {
      if (!isFactor(n.factor) || !newsApplies(n, driverId, teamId)) continue;
      const effect = newsAdjustment(n);
      if (effect === 0) continue;
      totals.set(n.factor, (totals.get(n.factor) ?? 0) + effect);
      notes.push({
        id: n.id,
        headline: n.headline,
        factorLabel: FACTOR_LABEL[n.factor] ?? n.factor,
        effect,
        sourceName: n.source_name,
        sourceUrl: n.source_url,
      });
    }
    const capped = [...totals.values()].some((v) => Math.abs(v) > NEWS_CAP + 1e-9);
    return { notes, capped };
  };
  const targetName = (n: NewsTarget) => {
    if (n.driver_id) {
      const d = driverById.get(n.driver_id);
      return d ? <DriverLink code={d.code}>{d.name}</DriverLink> : "Driver";
    }
    const team = drivers.find((d) => d.team.id === n.team_id)?.team;
    return team ? <TeamLink name={team.name}>{team.name}</TeamLink> : "Team";
  };

  return (
    <div className="page">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="num text-sm text-muted-foreground">
              R{pad2(race.round)} / {cal.races.length}
            </span>
            <span className="num text-sm text-muted-foreground">
              · {dateRange(race.start_date, race.race_date)} 2027
            </span>
            {race.is_sprint && (
              <span className="chip label-caps border-foreground/40 text-foreground">Sprint</span>
            )}
          </div>
          <h1 className="page-title mt-1">{race.name}</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            {race.circuit.name} · {race.circuit.location}, {race.circuit.country}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button asChild variant="outline" size="sm">
            <Link to="/lab" search={{ round: race.round }}>
              <FlaskConical className="size-3.5" aria-hidden /> Strategy lab
            </Link>
          </Button>
          {prevRace ? (
            <Button asChild variant="outline" size="icon" className="size-9">
              <Link
                to="/race/$round"
                params={{ round: String(round - 1) }}
                aria-label={`Previous round: ${prevRace.name}`}
              >
                <ChevronLeft className="size-4" />
              </Link>
            </Button>
          ) : null}
          {nextRace ? (
            <Button asChild variant="outline" size="icon" className="size-9">
              <Link
                to="/race/$round"
                params={{ round: String(round + 1) }}
                aria-label={`Next round: ${nextRace.name}`}
              >
                <ChevronRight className="size-4" />
              </Link>
            </Button>
          ) : null}
        </div>
      </div>

      <PythonCheck />
      <ResultEntry race={race} drivers={drivers} />

      <MissingData missing={data.missing} queryKey={raceQuery(round).queryKey} />

      <div className="mt-6 grid gap-4 lg:grid-cols-[20rem_minmax(0,1fr)]">
        <aside className="grid content-start gap-4 sm:grid-cols-2 lg:grid-cols-1">
          <section className="panel p-4" aria-labelledby="circuit-heading">
            <h2 id="circuit-heading" className="label-caps">
              Circuit
            </h2>
            <CircuitOutline
              points={race.circuit.outline_points}
              accent={favourite?.team.color}
              label={`${race.circuit.name} outline`}
              className="mx-auto mt-2 aspect-[16/10] w-full max-w-sm"
              detailed
            />
            <dl className="mt-3 grid grid-cols-3 gap-2 border-t border-border pt-3">
              <div>
                <dt className="label-caps">Length</dt>
                <dd className="num text-base">{race.circuit.length_km.toFixed(3)} km</dd>
              </div>
              <div>
                <dt className="label-caps">Laps</dt>
                <dd className="num text-base">{race.circuit.laps}</dd>
              </div>
              <div>
                <dt className="label-caps">Turns</dt>
                <dd className="num text-base">{race.circuit.turns}</dd>
              </div>
            </dl>
            <p className="mt-3 text-xs text-muted-foreground">
              Outline from bacinger/f1-circuits (MIT), drawn in the favourite's team colour.
            </p>
          </section>

          <WeatherCard weather={weather} climatology={race.circuit.rain_prob_base} />

          <section className="panel p-4 sm:col-span-2 lg:col-span-1" aria-labelledby="news-heading">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 id="news-heading" className="label-caps">
                News in the model
              </h2>
              <FetchNewsButton raceId={race.id} />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              News last fetched:{" "}
              <span className="num text-foreground" data-testid="news-fetched-at">
                {race.news_fetched_at ? utcDateTime(race.news_fetched_at) : "never"}
              </span>
            </p>
            <RaceNews
              stories={stories}
              samples={samples}
              applied={variant === "news"}
              hasOdds={rows.length > 0}
              target={targetName}
              stage={stage}
              later={laterStories}
            />
          </section>
        </aside>

        <section className="min-w-0" aria-labelledby="odds-heading">
          <div className="panel flex flex-wrap items-center justify-between gap-1 p-1">
            <nav
              className="grid grid-cols-3 gap-1 max-sm:w-full sm:flex"
              aria-label="Prediction stage"
            >
              {STAGES.map((s) => (
                <Link
                  key={s}
                  to="."
                  from={Route.fullPath}
                  search={(prev) => ({ ...prev, stage: s })}
                  replace={s === stage}
                  className="seg"
                  aria-current={s === stage ? "page" : undefined}
                >
                  {nameOf(s)}
                </Link>
              ))}
            </nav>
            <nav
              className="grid grid-cols-2 gap-1 max-sm:w-full sm:flex"
              aria-label="Prediction variant"
            >
              <Link
                to="."
                from={Route.fullPath}
                search={(prev) => ({ ...prev, variant: "base" })}
                replace={variant === "base"}
                className="seg"
                aria-current={variant === "base" ? "page" : undefined}
              >
                Base
              </Link>
              <Link
                to="."
                from={Route.fullPath}
                search={(prev) => ({ ...prev, variant: "news" })}
                replace={variant === "news"}
                className="seg"
                aria-current={variant === "news" ? "page" : undefined}
              >
                With news
              </Link>
            </nav>
          </div>
          <p className="mt-2 px-1 text-xs text-muted-foreground">
            Base: the model's odds. With news: the same odds, moved by the news items on this page.
            {pendingStages.map((s) => ` ${stageArrival(s, race)}.`)}
          </p>
          <p className="sr-only" role="status">
            {nameOf(stage)}, {variant === "news" ? "with news" : "base"}:{" "}
            {rows[0] && favourite
              ? `${favourite.name} is the favourite at ${pct(rows[0].p_win)} to win.`
              : `${stageArrival(stage, race)}.`}
          </p>

          <div className="mt-4 px-1">
            <h2 id="odds-heading" className="section-title">
              Win &amp; podium odds
            </h2>
            {rows[0] && favourite && (
              <p className="mt-1 text-sm">
                Favourite: {favourite.name}, with a{" "}
                <span className="num">{pct(rows[0].p_win)}</span> chance to win.
              </p>
            )}
            {rows.length > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                The numbers are chances in percent. Win bars are scaled to the favourite; podium
                bars run from 0 to 100%.{" "}
                {prevStage
                  ? `Arrows: change in percentage points ${sinceStage(nameOf(prevStage))}.`
                  : "No earlier model odds to compare."}{" "}
                Chips: the three factors that set a driver most apart from the average driver; plus
                helps, minus hurts{fromModel ? " (in log-odds of winning)." : "."}
                {variant === "news" ? " News that moved a driver is listed under their row." : ""}
              </p>
            )}
          </div>
          {producedBy && (
            <p className="mt-1 px-1 text-xs text-muted-foreground" data-testid="model-version">
              Model: <span className="num text-foreground">{producedBy.version}</span> · generated{" "}
              <span className="num text-foreground">{utcDateTime(producedBy.at)}</span>
              {fromModel && variant === "news" ? " · news applied by the app" : ""}
            </p>
          )}
          {rows.length === 0 ? (
            <EmptyState
              className="mt-3"
              data-testid="stage-pending"
              title={stageArrival(stage, race)}
            >
              The model has not sent {nameOf(stage)} odds for this race yet.
            </EmptyState>
          ) : (
            <ol className="panel mt-3">
              {rows.map((p, i) => {
                const d = driverById.get(p.driver_id);
                if (!d) return null;
                const prev = previous.get(p.driver_id);
                const moved = variant === "news" ? newsFor(d.id, d.team.id) : undefined;
                return (
                  <OddsRow
                    key={p.driver_id}
                    rank={i + 1}
                    code={d.code}
                    name={d.name}
                    team={d.team.short_name}
                    teamName={d.team.name}
                    color={d.team.color}
                    pWin={p.p_win}
                    pPodium={p.p_podium}
                    maxWin={maxWin}
                    dWin={prev ? p.p_win - prev.p_win : null}
                    dPodium={prev ? p.p_podium - prev.p_podium : null}
                    deltaLabel={prevStage ? sinceStage(nameOf(prevStage)) : ""}
                    chips={chipsFor(p)}
                    news={moved?.notes}
                    newsCapped={moved?.capped}
                  />
                );
              })}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
