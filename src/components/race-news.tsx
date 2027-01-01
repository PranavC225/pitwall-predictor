import { Fragment, type ReactNode } from "react";
import { NewsSource } from "@/components/news-source";
import { FACTOR_LABEL, STAGE_LABEL } from "@/lib/format";
import { NEWS_CAP, newsAdjustment, type Stage } from "@/lib/model";
import { newsGains, newsInGrid } from "@/lib/news-gains";
import type { NewsStory } from "@/lib/news-stories";
import type { NewsRow } from "@/lib/queries";
import { cn } from "@/lib/utils";

const NEWS_TYPE_LABEL: Record<string, string> = {
  upgrade: "Upgrade",
  penalty: "Penalty",
  reliability: "Reliability",
  driver_change: "Driver change",
  other: "Other",
};

/** Whom a news effect is about. */
export type NewsTarget = Pick<NewsRow, "team_id" | "driver_id">;

const signed = (effect: number) => `${effect >= 0 ? "+" : "−"}${Math.abs(effect).toFixed(3)}`;

/** One report: its headline, what it moves and by how much, who gains from it, and where it came from. */
function Report({
  item,
  target,
  inGrid = false,
}: {
  item: NewsRow;
  target: (item: NewsTarget) => ReactNode;
  /** A penalty after qualifying: the starting grid brings it into the odds, so the story does not count. */
  inGrid?: boolean;
}) {
  const struck = item.is_sample || inGrid;
  const number = cn("num", struck ? "line-through" : "text-foreground");
  const gains = newsGains(item);
  return (
    <>
      <p className="text-sm leading-snug">{item.headline}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        {target(item)} · {FACTOR_LABEL[item.factor] ?? item.factor}{" "}
        <span className={number}>{signed(newsAdjustment(item))}</span> ·{" "}
        {NEWS_TYPE_LABEL[item.type] ?? item.type}, {item.size}, confidence{" "}
        <span className="num">{item.confidence.toFixed(2)}</span> · from{" "}
        {STAGE_LABEL[item.stage] ?? item.stage}
      </p>
      {gains.length > 0 && (
        <p className="mt-1 text-xs text-muted-foreground" data-testid="news-gains">
          Helps{" "}
          {gains.map((gain, i) => (
            <Fragment key={gain.id}>
              {i > 0 && ", "}
              {target(gain)} <span className={number}>{signed(newsAdjustment(gain))}</span>
            </Fragment>
          ))}
        </p>
      )}
      {inGrid && (
        <p className="mt-1 text-xs text-muted-foreground">
          Not counted: grid penalties come into these odds with the official starting grid.
        </p>
      )}
      <p className="mt-1 text-xs text-muted-foreground">
        <NewsSource name={item.source_name} url={item.source_url} sample={item.is_sample} />
      </p>
    </>
  );
}

/** The news of a race at one stage: each story once, then the made-up samples, which never count. */
export function RaceNews({
  stories,
  samples,
  applied,
  hasOdds,
  target,
  stage,
  later,
}: {
  stories: NewsStory<NewsRow>[];
  samples: NewsRow[];
  /** Whether the page shows the odds with news. */
  applied: boolean;
  hasOdds: boolean;
  target: (item: NewsTarget) => ReactNode;
  /** The stage of the odds shown. */
  stage: Stage;
  /** How many stories of this race count only from a later stage on. */
  later: number;
}) {
  const counts = stories.some(({ lead }) => !newsInGrid(lead, stage));
  return (
    <>
      {stories.length === 0 && samples.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No news items apply at this stage.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {stories.map(({ lead, repeats }) => (
            <li key={lead.id} className="border-l border-border pl-3">
              <Report item={lead} target={target} inGrid={newsInGrid(lead, stage)} />
              {repeats.length > 0 && (
                <details className="mt-1 text-xs text-muted-foreground">
                  <summary className="cursor-pointer rounded-[2px] py-1 hover:text-foreground">
                    {repeats.length === 1
                      ? "1 more report of this story, not counted again"
                      : `${repeats.length} more reports of this story, not counted again`}
                  </summary>
                  <ul className="mt-1 space-y-2">
                    {repeats.map((n) => (
                      <li key={n.id}>
                        <p className="leading-snug">{n.headline}</p>
                        <NewsSource name={n.source_name} url={n.source_url} sample={false} />
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          ))}
          {samples.map((n) => (
            <li
              key={n.id}
              className="sample-item border-l border-dashed border-border pl-3"
              data-sample="true"
            >
              <p className="label-caps mb-1">Sample · not counted</p>
              <Report item={n} target={target} />
            </li>
          ))}
        </ul>
      )}
      {stories.length === 0 && later > 0 && (
        <p className="mt-2 text-xs text-muted-foreground" data-testid="news-later">
          {later === 1
            ? "1 story is stored for this race. It counts from a later stage on; the News page lists it."
            : `${later} stories are stored for this race. They count from a later stage on; the News page lists them.`}
        </p>
      )}
      <p className="mt-3 text-xs text-muted-foreground">
        {!hasOdds
          ? ""
          : !counts
            ? "No real news counts at this stage, so the “With news” odds equal the ones without. "
            : applied
              ? "These are applied to the odds shown. "
              : "Switch to “With news” to apply these to the odds. "}
        Each story counts once, however many reports there are, and moves a rating by its size ×
        confidence; together they can move one factor by at most{" "}
        <span className="num">±{NEWS_CAP.toFixed(2)}</span> per driver. Those who gain from a
        rival’s bad news get at most half of what it costs the rival.
        {samples.length > 0 ? " Samples are made up and never count." : ""}
      </p>
    </>
  );
}
