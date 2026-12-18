import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { TeamLink } from "@/components/entity-links";
import { NewsSource } from "@/components/news-source";
import { RouteError, RouteNotFound } from "@/components/route-states";
import { pad2, utcDateTime } from "@/lib/format";
import { newsQuery, type NewsFeedRow } from "@/lib/queries";
import { cn } from "@/lib/utils";

const description =
  "Team-by-team Formula 1 news, upgrades and reliability updates, with sources and clearly labelled sample items.";

export const Route = createFileRoute("/news")({
  loader: ({ context }) => context.queryClient.ensureQueryData(newsQuery),
  head: () => ({
    meta: [
      { title: "News — Pitwall 2027" },
      { name: "description", content: description },
      { property: "og:title", content: "News — Pitwall 2027" },
      { property: "og:description", content: description },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: NewsPage,
  errorComponent: RouteError,
  notFoundComponent: RouteNotFound,
});

function NewsPage() {
  const { data: items } = useSuspenseQuery(newsQuery);
  const groups = new Map<string, { team: NewsFeedRow["team"]; items: NewsFeedRow[] }>();
  for (const item of items) {
    const key = item.team_id ?? "general";
    const group = groups.get(key);
    if (group) group.items.push(item);
    else groups.set(key, { team: item.team, items: [item] });
  }
  const ordered = [...groups.values()].sort(
    (a, b) => (a.team?.sort_order ?? Infinity) - (b.team?.sort_order ?? Infinity),
  );

  return (
    <div className="mx-auto max-w-[1400px] px-4 py-8 sm:px-6">
      <div className="mb-8 flex flex-wrap items-end justify-between gap-4 border-b border-border pb-6">
        <div>
          <p className="label-caps text-muted-foreground">Pitwall intelligence</p>
          <h1 className="mt-1 font-display text-4xl font-semibold uppercase">News</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Every stored item, grouped by team. Newest first within each team.
          </p>
        </div>
        <p className="label-caps text-muted-foreground">
          <span className="num text-foreground">{items.length}</span> items ·{" "}
          <span className="num text-foreground">{items.filter((n) => n.is_sample).length}</span>{" "}
          samples
        </p>
      </div>
      <p className="mb-6 text-xs text-muted-foreground">
        Greyed-out items labelled “Sample” are made-up placeholders, not reporting.
      </p>
      {items.length === 0 ? (
        <div className="panel p-8 text-center">
          <h2 className="font-display text-2xl">No news stored yet</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            News will appear here once it has been saved for a race.
          </p>
        </div>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-2">
          {ordered.map(({ team, items: news }) => (
            <section
              key={news[0]?.team_id ?? "general"}
              className="panel overflow-hidden"
              aria-label={team?.name ?? "General news"}
            >
              <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
                <h2 className="flex items-center gap-2 font-display text-xl font-semibold uppercase">
                  {team && (
                    <span className="h-4 w-1" style={{ backgroundColor: team.color }} aria-hidden />
                  )}
                  {team ? <TeamLink name={team.name}>{team.name}</TeamLink> : "General news"}
                </h2>
                <span className="num text-xs text-muted-foreground">{news.length} items</span>
              </div>
              <div className="divide-y divide-border">
                {news.map((n) => (
                  <article
                    key={n.id}
                    data-testid="news-item"
                    data-sample={n.is_sample}
                    className={cn("min-w-0 p-4", n.is_sample && "opacity-60")}
                  >
                    <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <time dateTime={n.published_at} className="num">
                        {utcDateTime(n.published_at)}
                      </time>
                      {n.is_sample && (
                        <span className="label-caps rounded-[2px] border border-border px-1.5 py-0.5">
                          Sample
                        </span>
                      )}
                    </div>
                    <h3
                      className={cn(
                        "text-sm font-semibold leading-relaxed",
                        n.is_sample && "text-muted-foreground",
                      )}
                    >
                      {n.headline}
                    </h3>
                    <p className="mt-1 truncate text-sm text-muted-foreground" title={n.summary}>
                      {n.summary || "No summary provided."}
                    </p>
                    <dl className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <div className="flex gap-1">
                        <dt>Type</dt>
                        <dd className="text-foreground">{n.type.replaceAll("_", " ")}</dd>
                      </div>
                      <div className="flex gap-1">
                        <dt>Size</dt>
                        <dd className="text-foreground">{n.size}</dd>
                      </div>
                      <div className="flex gap-1">
                        <dt>Direction</dt>
                        <dd className="text-foreground">{n.direction ?? "Not set"}</dd>
                      </div>
                      <div className="flex gap-1">
                        <dt>Confidence</dt>
                        <dd className="num text-foreground">{Math.round(n.confidence * 100)}%</dd>
                      </div>
                    </dl>
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
                      <span>
                        {n.race ? (
                          n.race.season === 2027 ? (
                            <Link
                              to="/race/$round"
                              params={{ round: String(n.race.round) }}
                              className="underline underline-offset-4 hover:no-underline"
                            >
                              R{pad2(n.race.round)} · {n.race.name}
                            </Link>
                          ) : (
                            n.race.name
                          )
                        ) : n.race_id ? (
                          "Race unavailable"
                        ) : (
                          "Season-wide · all races"
                        )}
                      </span>
                      <NewsSource name={n.source_name} url={n.source_url} sample={n.is_sample} />
                    </div>
                  </article>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
