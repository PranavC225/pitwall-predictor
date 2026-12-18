import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, notFound } from "@tanstack/react-router";
import { DriverProfile, oddsCeiling } from "@/components/driver-profile";
import { DriverLink, TeamLink } from "@/components/entity-links";
import { NotFoundPanel, RouteError } from "@/components/route-states";
import { calendarQuery, driversQuery, preSeasonOddsQuery, type DriverLite } from "@/lib/queries";

const findDriver = (drivers: DriverLite[], code: string) =>
  drivers.find((d) => d.code.toLowerCase() === code.toLowerCase());

export const Route = createFileRoute("/driver/$code")({
  loader: async ({ context, params }) => {
    const [drivers] = await Promise.all([
      context.queryClient.ensureQueryData(driversQuery),
      context.queryClient.ensureQueryData(calendarQuery),
    ]);
    const driver = findDriver(drivers, params.code);
    if (!driver) throw notFound();
    await context.queryClient.ensureQueryData(preSeasonOddsQuery([driver.id]));
    return { name: driver.name, team: driver.team.name };
  },
  head: ({ loaderData }) => {
    if (!loaderData)
      return { meta: [{ title: "Driver — Pitwall 2027" }, { name: "robots", content: "noindex" }] };
    const title = `${loaderData.name} — Pitwall 2027`;
    const description = `${loaderData.name} (${loaderData.team}) in 2027: pre-season win and podium odds for every race and the factors that most often drive them.`;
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
  component: DriverPage,
  errorComponent: RouteError,
  notFoundComponent: DriverNotFound,
});

function DriverNotFound() {
  return (
    <NotFoundPanel
      label="Not on the entry list"
      title="Driver not found"
      text="No 2027 driver has that code."
    />
  );
}

function DriverPage() {
  const { code } = Route.useParams();
  const { data: drivers } = useSuspenseQuery(driversQuery);
  const { data: cal } = useSuspenseQuery(calendarQuery);
  const driver = findDriver(drivers, code);
  if (!driver) throw notFound();
  const { data: season } = useSuspenseQuery(preSeasonOddsQuery([driver.id]));
  const others = drivers
    .filter((d) => d.team.id === driver.team.id && d.id !== driver.id)
    .sort((a, b) => Number(a.is_reserve) - Number(b.is_reserve) || a.code.localeCompare(b.code));

  return (
    <div className="mx-auto max-w-[900px] px-4 py-6 sm:px-6 sm:py-8">
      <p className="label-caps">
        {driver.is_reserve ? "Reserve driver" : "Driver"} ·{" "}
        <TeamLink name={driver.team.name}>{driver.team.name}</TeamLink>
      </p>
      <h1 className="mt-1 text-4xl font-semibold uppercase leading-none sm:text-5xl">
        {driver.name}
      </h1>
      <div className="mt-6">
        <DriverProfile
          driver={driver}
          races={cal.races}
          season={season}
          yMax={oddsCeiling(season.odds)}
        />
      </div>
      {others.length > 0 && (
        <p className="mt-4 px-1 text-sm text-muted-foreground">
          Also at {driver.team.name}:{" "}
          {others.map((d, i) => (
            <span key={d.id}>
              {i > 0 && ", "}
              <DriverLink code={d.code} className="text-foreground">
                {d.name}
              </DriverLink>
              {d.is_reserve && " (reserve)"}
            </span>
          ))}
        </p>
      )}
    </div>
  );
}
