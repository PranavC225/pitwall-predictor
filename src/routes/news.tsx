import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { TeamLink } from "@/components/entity-links";
import { EmptyState } from "@/components/page-bits";
import { NewsSource } from "@/components/news-source";
import { RouteNotFound } from "@/components/route-states";
import { buttonVariants } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { pad2, utcDateTime } from "@/lib/format";
import { filterNews, groupNews, newsFilterSearch, type NewsFilter } from "@/lib/news-filter";
import { newsQuery } from "@/lib/queries";
import { cn } from "@/lib/utils";

const description =
  "Team-by-team Formula 1 news, upgrades and reliability updates, with sources and clearly labelled sample items.";

export const Route = createFileRoute("/news")({
  validateSearch: newsFilterSearch,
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
  notFoundComponent: RouteNotFound,
});

const ALL = "all";
const typeLabel = (type: string) =>
  `${type.charAt(0).toUpperCase()}${type.slice(1).replaceAll("_", " ")}`;
const count = (n: number, noun: string) => (
  <>
    <span className="num text-foreground">{n}</span> {n === 1 ? noun : `${noun}s`}
  </>
);

function FilterSelect({
  field,
  label,
  all,
  options,
}: {
  field: keyof NewsFilter;
  label: string;
  /** The choice that filters nothing. */
  all: string;
  options: { value: string; label: string }[];
}) {
  const filter = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <div className="max-sm:w-full">
      <label htmlFor={`news-${field}`} className="label-caps">
        {label}
      </label>
      <Select
        value={filter[field] ?? ALL}
        onValueChange={(value) =>
          void navigate({
            to: ".",
            search: (prev) => ({ ...prev, [field]: value === ALL ? undefined : value }),
            resetScroll: false,
          })
        }
      >
        <SelectTrigger id={`news-${field}`} className="mt-1 w-full sm:w-48">
          {/* A choice from the address that the list does not have. */}
          <SelectValue>
            {filter[field] !== undefined && !options.some((o) => o.value === filter[field])
              ? `Unknown: ${filter[field]}`
              : undefined}
          </SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>{all}</SelectItem>
          {options.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function NewsPage() {
  const { data: items } = useSuspenseQuery(newsQuery);
  const filter = Route.useSearch();
  const shown = filterNews(items, filter);
  const filtered = Object.values(filter).some((choice) => choice !== undefined);
  const clear = (
    <Link
      to="/news"
      search={{}}
      resetScroll={false}
      className={buttonVariants({ variant: "outline" })}
    >
      Clear filter
    </Link>
  );

  return (
    <div className="page">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label-caps">News</p>
          <h1 className="page-title mt-1">Team news</h1>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Every stored item, grouped by team. Newest first within each team.
          </p>
        </div>
        <p className="label-caps text-muted-foreground" role="status">
          {filtered && items.length > 0 && (
            <>
              <span className="num text-foreground">{shown.length}</span> of{" "}
            </>
          )}
          {count(items.length, "item")} · {count(shown.filter((n) => n.is_sample).length, "sample")}
        </p>
      </div>
      <p className="mb-4 mt-6 text-xs text-muted-foreground">
        Each item moves one rating of a driver or a team: its size says how far, and the confidence
        scales that down. The “With news” odds of a race use these, and several reports of one story
        count once. Bad news for one can help a rival: “Helps” names who gains, at most half as
        much. Greyed-out items labelled “Sample” are made-up placeholders, not reporting; they never
        count.
      </p>
      {items.length > 0 && (
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <FilterSelect
            field="team"
            label="Team"
            all="All teams"
            options={groupNews(items).map(({ id, team }) => ({
              value: id,
              label: team?.name ?? "General news",
            }))}
          />
          <FilterSelect
            field="type"
            label="Type"
            all="All types"
            options={[...new Set(items.map((n) => n.type))]
              .sort()
              .map((type) => ({ value: type, label: typeLabel(type) }))}
          />
          <FilterSelect
            field="kind"
            label="Real or sample"
            all="Both"
            options={[
              { value: "real", label: "Real news" },
              { value: "sample", label: "Samples" },
            ]}
          />
          {filtered && shown.length > 0 && clear}
        </div>
      )}
      {items.length === 0 ? (
        <EmptyState title="No news stored yet">
          News will appear here once it has been saved for a race.
        </EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState title="No news matches this filter" action={clear}>
          Choose another team or type, or show all of it again.
        </EmptyState>
      ) : (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          {groupNews(shown).map(({ id, team, items: news }) => (
            <section
              key={id}
              className="panel overflow-hidden"
              aria-label={team?.name ?? "General news"}
            >
              <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
                <h2 className="section-title flex min-w-0 items-center gap-2">
                  {team && (
                    <span
                      className="h-5 w-1 shrink-0 rounded-[1px]"
                      style={{ backgroundColor: team.color }}
                      aria-hidden
                    />
                  )}
                  {team ? <TeamLink name={team.name}>{team.name}</TeamLink> : "General news"}
                </h2>
                <span className="num shrink-0 text-xs text-muted-foreground">
                  {news.length} {news.length === 1 ? "item" : "items"}
                </span>
              </div>
              <div className="divide-y divide-border">
                {news.map((n) => (
                  <article
                    key={n.id}
                    data-testid="news-item"
                    data-sample={n.is_sample}
                    className={cn("min-w-0 p-4", n.is_sample && "sample-item")}
                  >
                    <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      <time dateTime={n.published_at} className="num">
                        {utcDateTime(n.published_at)}
                      </time>
                      {n.is_sample && <span className="chip label-caps">Sample</span>}
                    </div>
                    <h3
                      className={cn(
                        "font-sans text-sm font-semibold leading-snug",
                        n.is_sample && "text-muted-foreground",
                      )}
                    >
                      {n.headline}
                    </h3>
                    <p
                      className="mt-1 line-clamp-2 text-sm text-muted-foreground sm:line-clamp-1"
                      title={n.summary}
                    >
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
                      {n.gainers && n.gainers.length > 0 && (
                        <div className="flex gap-1">
                          <dt>Helps</dt>
                          <dd className="text-foreground">{n.gainers.join(", ")}</dd>
                        </div>
                      )}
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
