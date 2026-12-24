import { z } from "zod";
import { teamSlug } from "@/lib/format";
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
