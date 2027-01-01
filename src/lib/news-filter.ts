import { z } from "zod";
import { teamSlug } from "@/lib/format";
import { NEWS_CONFIDENCE } from "@/lib/news-core";
import { newsStories, type NewsStory } from "@/lib/news-stories";
import type { NewsFeedRow } from "@/lib/queries";

// The router reads ?team=2 as a number: that is a choice too, though one that no item has.
const optional = z.coerce.string().optional().catch(undefined);

/** The filter in the address. A choice that is not there shows everything. */
export const newsFilterSearch = z.object({
  /** The team as its page's address names it, or "general" for news of no team. */
  team: optional,
  type: optional,
  kind: optional,
});
export type NewsFilter = z.infer<typeof newsFilterSearch>;

/** The News page's address: the filter, and which section is open. Without one it is the team news. */
export const newsPageSearch = newsFilterSearch.extend({
  section: z.enum(["staff"]).optional().catch(undefined),
});

export const GENERAL = "general";
const teamOf = (item: NewsFeedRow) => (item.team ? teamSlug(item.team.name) : GENERAL);
const kindOf = (item: NewsFeedRow) => (item.is_sample ? "sample" : "real");

/** A choice that no item has, such as a mistyped team, matches nothing: it is not ignored. */
export const filterNews = (items: NewsFeedRow[], { team, type, kind }: NewsFilter) =>
  items.filter(
    (item) =>
      (team === undefined || team === teamOf(item)) &&
      (type === undefined || type === item.type) &&
      (kind === undefined || kind === kindOf(item)),
  );

export interface NewsGroup {
  id: string;
  team: NewsFeedRow["team"];
  items: NewsFeedRow[];
}

/** The items by team, in the teams' order, with the news of no team last. */
export function groupNews(items: NewsFeedRow[]): NewsGroup[] {
  const groups = new Map<string, NewsGroup>();
  for (const item of items) {
    const id = teamOf(item);
    const group = groups.get(id);
    if (group) group.items.push(item);
    else groups.set(id, { id, team: item.team, items: [item] });
  }
  return [...groups.values()].sort(
    (a, b) => (a.team?.sort_order ?? Infinity) - (b.team?.sort_order ?? Infinity),
  );
}

export const CERTAINTIES = ["confirmed", "reported", "rumour"] as const;
export type Certainty = (typeof CERTAINTIES)[number];

/** How sure a stored story is, in the word the model chose from. */
export function certaintyOf(confidence: number): Certainty {
  return CERTAINTIES.find((c) => confidence >= NEWS_CONFIDENCE[c]) ?? "rumour";
}

const time = (story: NewsStory<NewsFeedRow>) => Date.parse(story.lead.published_at);

/**
 * The staff section's stories, newest first. Only reports that are equally sure are folded together, so that a
 * rumour is never hidden under a confirmed report, nor the other way round.
 */
export function staffStories(items: NewsFeedRow[]): NewsStory<NewsFeedRow>[] {
  return CERTAINTIES.flatMap((c) =>
    newsStories(items.filter((item) => certaintyOf(item.confidence) === c)),
  ).sort((a, b) => time(b) - time(a));
}
