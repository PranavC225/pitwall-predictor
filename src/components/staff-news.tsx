import { TeamLink } from "@/components/entity-links";
import { NewsSource } from "@/components/news-source";
import { utcDateTime } from "@/lib/format";
import { certaintyOf, type Certainty } from "@/lib/news-filter";
import type { NewsStory } from "@/lib/news-stories";
import type { NewsFeedRow } from "@/lib/queries";
import { cn } from "@/lib/utils";

const CERTAINTY_LABEL: Record<Certainty, string> = {
  confirmed: "Confirmed",
  reported: "Reported",
  rumour: "Rumour",
};

const Source = ({ item }: { item: NewsFeedRow }) => (
  <NewsSource name={item.source_name} url={item.source_url} sample={item.is_sample} />
);

/** Staff changes and rumours, one list for all teams: how sure each one is, and who says so. */
export function StaffNews({ stories }: { stories: NewsStory<NewsFeedRow>[] }) {
  return (
    <div className="panel divide-y divide-border overflow-hidden">
      {stories.map(({ lead, repeats }) => {
        const certainty = certaintyOf(lead.confidence);
        return (
          <article
            key={lead.id}
            data-testid="staff-story"
            className={cn("min-w-0 p-4", lead.is_sample && "sample-item")}
          >
            <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-2 text-xs text-muted-foreground">
              <span
                className={cn(
                  "chip label-caps",
                  certainty === "confirmed" && "text-foreground",
                  certainty === "rumour" && "border-dashed",
                )}
              >
                {CERTAINTY_LABEL[certainty]}
              </span>
              {lead.is_sample && <span className="chip label-caps">Sample</span>}
              <span className="flex items-center gap-2 text-foreground">
                {lead.team && (
                  <span
                    className="h-4 w-1 shrink-0 rounded-[1px]"
                    style={{ backgroundColor: lead.team.color }}
                    aria-hidden
                  />
                )}
                {lead.team ? (
                  <TeamLink name={lead.team.name}>{lead.team.name}</TeamLink>
                ) : (
                  "General news"
                )}
              </span>
              <time dateTime={lead.published_at} className="num">
                {utcDateTime(lead.published_at)}
              </time>
            </div>
            <h2 className="font-sans text-sm font-semibold leading-snug">{lead.headline}</h2>
            {lead.summary && (
              <p className="mt-1 max-w-prose text-sm text-muted-foreground">{lead.summary}</p>
            )}
            <div className="mt-2 text-xs text-muted-foreground">
              <Source item={lead} />
              {repeats.length > 0 && (
                <details className="mt-1">
                  <summary className="cursor-pointer rounded-[2px] py-1 hover:text-foreground">
                    {repeats.length === 1
                      ? "1 more report of this story"
                      : `${repeats.length} more reports of this story`}
                  </summary>
                  <ul className="mt-1 space-y-2">
                    {repeats.map((item) => (
                      <li key={item.id}>
                        {item.headline} · <Source item={item} />
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
