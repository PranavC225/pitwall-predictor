import type { ReactNode } from "react";
import { NewsSource } from "@/components/news-source";
import { FACTOR_LABEL, STAGE_LABEL } from "@/lib/format";
import { NEWS_CAP, newsAdjustment } from "@/lib/model";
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

/** One report: its headline, what it moves and by how much, and where it came from. */
function Report({ item, target }: { item: NewsRow; target: ReactNode }) {
  const effect = newsAdjustment(item);
  return (
    <>
      <p className="text-sm leading-snug">{item.headline}</p>
      <p className="mt-1 text-xs text-muted-foreground">
        {target} · {FACTOR_LABEL[item.factor] ?? item.factor}{" "}
        <span className={cn("num", item.is_sample ? "line-through" : "text-foreground")}>
          {effect >= 0 ? "+" : "−"}
          {Math.abs(effect).toFixed(3)}
        </span>{" "}
        · {NEWS_TYPE_LABEL[item.type] ?? item.type}, {item.size}, confidence{" "}
        <span className="num">{item.confidence.toFixed(2)}</span> · from{" "}
        {STAGE_LABEL[item.stage] ?? item.stage}
      </p>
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
}: {
  stories: NewsStory<NewsRow>[];
  samples: NewsRow[];
  /** Whether the page shows the odds with news. */
  applied: boolean;
  hasOdds: boolean;
  target: (item: NewsRow) => ReactNode;
}) {
  const counts = stories.length > 0;
  return (
    <>
      {!counts && samples.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">No news items apply at this stage.</p>
      ) : (
        <ul className="mt-3 space-y-3">
          {stories.map(({ lead, repeats }) => (
            <li key={lead.id} className="border-l border-border pl-3">
              <Report item={lead} target={target(lead)} />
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
              <Report item={n} target={target(n)} />
            </li>
          ))}
        </ul>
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
        <span className="num">±{NEWS_CAP.toFixed(2)}</span> per driver.
        {samples.length > 0 ? " Samples are made up and never count." : ""}
      </p>
    </>
  );
}
