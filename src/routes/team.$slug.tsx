import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { DriverProfile, oddsCeiling } from "@/components/driver-profile";
import { NotFoundPanel, RouteError } from "@/components/route-states";
import { teamSlug } from "@/lib/format";
import { calendarQuery, driversQuery, preSeasonOddsQuery, type DriverLite } from "@/lib/queries";

/** A team's drivers: the line-up first, then reserves, each by code. */
const teamDrivers = (drivers: DriverLite[], slug: string) =>
  drivers
    .filter((d) => teamSlug(d.team.name) === slug.toLowerCase())
    .sort((a, b) => Number(a.is_reserve) - Number(b.is_reserve) || a.code.localeCompare(b.code));

export const Route = createFileRoute("/team/$slug")({
  loader: async ({ context, params }) => {
    const [drivers] = await Promise.all([
      context.queryClient.ensureQueryData(driversQuery),
      context.queryClient.ensureQueryData(calendarQuery),
    ]);
    const mine = teamDrivers(drivers, params.slug);
    const team = mine[0]?.team;
    if (!team) throw notFound();
    await context.queryClient.ensureQueryData(preSeasonOddsQuery(mine.map((d) => d.id)));
    return {
      name: team.name,
      drivers: mine.filter((d) => !d.is_reserve).map((d) => d.name),
    };
  },
  head: ({ loaderData }) => {
    if (!loaderData)
      return { meta: [{ title: "Team — Pitwall 2027" }, { name: "robots", content: "noindex" }] };
    const title = `${loaderData.name} — Pitwall 2027`;
    const description = `${loaderData.name} in 2027: ${loaderData.drivers.join(" and ")} side by side, with pre-season win and podium odds for every race.`;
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
  component: TeamPage,
  errorComponent: RouteError,
  notFoundComponent: TeamNotFound,
});

function TeamNotFound() {
  return (
    <NotFoundPanel
      label="Not on the entry list"
      title="Team not found"
      text="No 2027 team has that address."
    />
  );
}

function TeamPage() {
  const { slug } = Route.useParams();
  const { data: drivers } = useSuspenseQuery(driversQuery);
  const { data: cal } = useSuspenseQuery(calendarQuery);
  const mine = teamDrivers(drivers, slug);
  const team = mine[0]?.team;
  if (!team) throw notFound();
  const { data: season } = useSuspenseQuery(preSeasonOddsQuery(mine.map((d) => d.id)));
  const lineup = mine.filter((d) => !d.is_reserve);
  const reserves = mine.filter((d) => d.is_reserve);
  // One scale for the whole team, so the charts compare.
  const yMax = oddsCeiling(season.odds);

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-6 sm:px-6 sm:py-8">
      <p className="label-caps">
        Team · <span className="num">{team.short_name}</span>
      </p>
      <h1 className="mt-1 flex items-center gap-3 text-4xl font-semibold uppercase leading-none sm:text-5xl">
        <span
          className="h-9 w-1.5 shrink-0 rounded-[1px]"
          style={{ backgroundColor: team.color }}
          aria-hidden
        />
        {team.name}
      </h1>
      <div className="mt-6 grid items-start gap-4 lg:grid-cols-2">
        {lineup.map((d) => (
          <DriverProfile
            key={d.id}
            driver={d}
            races={cal.races}
            season={season}
            yMax={yMax}
            linked
          />
        ))}
      </div>
      {reserves.length > 0 && (
        <section className="mt-8" aria-labelledby="reserves-heading">
          <h2 id="reserves-heading" className="text-2xl font-semibold uppercase">
            Reserves
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            Stand-ins named for a race. They are not part of the season line-up.
          </p>
          <div className="mt-3 grid items-start gap-4 lg:grid-cols-2">
            {reserves.map((d) => (
              <DriverProfile
                key={d.id}
                driver={d}
                races={cal.races}
                season={season}
                yMax={yMax}
                linked
              />
            ))}
          </div>
        </section>
      )}
      <p className="mt-4 px-1 text-xs text-muted-foreground">
        Both charts share one scale. Odds are the model's pre-season odds, before any news.
      </p>
    </div>
  );
}
