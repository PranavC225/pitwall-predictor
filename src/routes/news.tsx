import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { TeamLink } from "@/components/entity-links";
import { EmptyState } from "@/components/page-bits";
import { NewsSource } from "@/components/news-source";
import { RouteNotFound } from "@/components/route-states";
import { StaffNews } from "@/components/staff-news";
import { buttonVariants } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { pad2, utcDateTime } from "@/lib/format";
import { STAFF_NEWS } from "@/lib/model";
import {
  filterNews,
  groupNews,
  newsPageSearch,
  staffStories,
  type NewsFilter,
} from "@/lib/news-filter";
import { newsQuery, type NewsFeedRow } from "@/lib/queries";
import { cn } from "@/lib/utils";

const description =
  "Team-by-team Formula 1 news: upgrades, reliability updates, staff changes and rumours, with sources and clearly labelled sample items.";

export const Route = createFileRoute("/news")({
  validateSearch: newsPageSearch,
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
const count = (n: number, noun: string, nouns = `${noun}s`) => (
  <>
    <span className="num text-foreground">{n}</span> {n === 1 ? noun : nouns}
  </>
);

function FilterSelect({
  field,
  label,
  all,
  options,
  known = options,
}: {
  field: keyof NewsFilter;
  label: string;
  /** The choice that filters nothing. */
  all: string;
  options: { value: string; label: string }[];
  /** Every choice that has a name, when the open section does not offer them all. */
  known?: { value: string; label: string }[];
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
              ? (known.find((o) => o.value === filter[field])?.label ?? `Unknown: ${filter[field]}`)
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

const SECTIONS = [
  { section: undefined, title: "Team news" },
  { section: "staff", title: "Staff and rumours" },
] as const;

/** The top of either section: its title, what it shows, how much of it, and the way to the other one. */
function SectionHeader({ about, shown }: { about: string; shown: ReactNode }) {
  const { section, team } = Route.useSearch();
  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label-caps">News</p>
          <h1 className="page-title mt-1">
            {SECTIONS.find((one) => one.section === section)?.title}
          </h1>
          <p className="mt-1.5 text-sm text-muted-foreground">{about}</p>
        </div>
        <p className="label-caps text-muted-foreground" role="status">
          {shown}
        </p>
      </div>
      <nav
        className="panel mt-6 grid grid-cols-2 gap-1 p-1 sm:flex sm:w-fit"
        aria-label="News section"
      >
        {SECTIONS.map((one) => (
          <Link
            key={one.title}
            to="/news"
            search={one.section === section ? true : { section: one.section, team }}
            replace={one.section === section}
            resetScroll={false}
            activeOptions={{ exact: true }}
            aria-current={one.section === section ? "page" : undefined}
            className="seg"
          >
            {one.title}
          </Link>
        ))}
      </nav>
    </>
  );
}

const ClearFilter = ({ section }: { section?: "staff" }) => (
  <Link
    to="/news"
    search={{ section }}
    resetScroll={false}
    className={buttonVariants({ variant: "outline" })}
  >
    Clear filter
  </Link>
);

const teamOptions = (items: NewsFeedRow[]) =>
  groupNews(items).map(({ id, team }) => ({ value: id, label: team?.name ?? "General news" }));

/** The section's own news, and the teams of all the news, so that a team chosen in one keeps its name in the other. */
type SectionProps = { items: NewsFeedRow[]; teams: { value: string; label: string }[] };

function NewsPage() {
  const { data } = useSuspenseQuery(newsQuery);
  const { section } = Route.useSearch();
  const teams = teamOptions(data);
  return (
    <div className="page">
      {section === "staff" ? (
        <StaffSection items={data.filter((n) => n.type === STAFF_NEWS)} teams={teams} />
      ) : (
        <TeamNews items={data.filter((n) => n.type !== STAFF_NEWS)} teams={teams} />
      )}
    </div>
  );
}

function StaffSection({ items, teams }: SectionProps) {
  // The only choice this section offers: a type or a kind left in the address does nothing here.
  const { team } = Route.useSearch();
  const all = staffStories(items);
  const stories = staffStories(filterNews(items, { team }));
  const filtered = team !== undefined;
  return (
    <>
      <SectionHeader
        about="People who join or leave the teams, and the talk about who might. Newest first."
        shown={
          <>
            {filtered && all.length > 0 && (
              <>
                <span className="num text-foreground">{stories.length}</span> of{" "}
              </>
            )}
            {count(all.length, "story", "stories")}
          </>
        }
      />
      <p className="mb-4 mt-4 text-xs text-muted-foreground">
        These stories do not change the odds. New people do not change the car for the next race,
        though they can matter later in the season. “Confirmed” comes from the team, the FIA or
        Formula 1. “Reported” is an outlet’s own reporting. “Rumour” is talk that may turn out to be
        wrong.
      </p>
      {all.length > 0 && (
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <FilterSelect
            field="team"
            label="Team"
            all="All teams"
            options={teamOptions(items)}
            known={teams}
          />
          {filtered && stories.length > 0 && <ClearFilter section="staff" />}
        </div>
      )}
      {all.length === 0 ? (
        <EmptyState title="No staff news or rumours stored yet">
          Stories will appear here once the news has been collected again.
        </EmptyState>
      ) : stories.length === 0 ? (
        <EmptyState title="No news matches this filter" action={<ClearFilter section="staff" />}>
          Choose another team, or show all of it again.
        </EmptyState>
      ) : (
        <StaffNews stories={stories} />
      )}
    </>
  );
}

function TeamNews({ items, teams }: SectionProps) {
  const { team, type, kind } = Route.useSearch();
  const shown = filterNews(items, { team, type, kind });
  const filtered = [team, type, kind].some((choice) => choice !== undefined);
  return (
    <>
      <SectionHeader
        about="Every stored item, grouped by team. Newest first within each team."
        shown={
          <>
            {filtered && items.length > 0 && (
              <>
                <span className="num text-foreground">{shown.length}</span> of{" "}
              </>
            )}
            {count(items.length, "item")} ·{" "}
            {count(shown.filter((n) => n.is_sample).length, "sample")}
          </>
        }
      />
      <p className="mb-4 mt-4 text-xs text-muted-foreground">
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
            options={teamOptions(items)}
            known={teams}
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
          {filtered && shown.length > 0 && <ClearFilter />}
        </div>
      )}
      {items.length === 0 ? (
        <EmptyState title="No news stored yet">
          News will appear here once it has been saved for a race.
        </EmptyState>
      ) : shown.length === 0 ? (
        <EmptyState title="No news matches this filter" action={<ClearFilter />}>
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
    </>
  );
}
