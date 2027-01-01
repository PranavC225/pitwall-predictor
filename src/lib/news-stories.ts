import {
  NEWS_SIZE_VALUE,
  STAFF_NEWS,
  STAGES,
  isStage,
  type NewsItem,
  type NewsSize,
  type Stage,
} from "./model";
import { newsGains, newsInGrid, type NewsHelp } from "./news-gains";

/** What it takes to tell whether two news items report the same story. */
export type StoryItem = NewsItem & {
  id: string;
  team_id: string | null;
  driver_id: string | null;
  type: string;
  headline: string;
  summary: string | null;
  published_at: string;
};

/** One story: the report that counts, and the other reports of it, which do not. */
export type NewsStory<T> = { lead: T; repeats: T[] };

/** Two reports are the same story from this many telling words in common ... */
const MIN_SHARED = 2;
/** ... when those are at least this share of the shorter report's telling words. */
const MIN_OVERLAP = 0.15;

/**
 * Words that say nothing about which story it is: grammar, reporting, any team's name, and what
 * every story about a car upgrade says.
 */
const COMMON = new Set(
  (
    "a an and are as at be been but by for from has have in into is it its of on or out than that " +
    "the their this to was were while will with without after before although not no yet rather " +
    "could would should may around ahead upcoming " +
    "say says said report reports reported reportedly confirm confirmed confirms plan plans " +
    "planned expected remains given existing current new " +
    "f1 formula race racing season team car cars run use used uses using performance development " +
    "benefit red bull bulls aston martin haas audi ferrari mercedes mclaren williams alpine " +
    "cadillac honda " +
    "upgrade upgrades upgraded update updates updated package packages part parts aero " +
    "aerodynamic test tests tested testing bring brings introduce introduces introduced improve " +
    "improves improved improvement step first second early late weekend grand prix"
  ).split(" "),
);
/** The same for staff news: the jobs and the comings and goings, which every story about a team's people has. */
const STAFF_COMMON = new Set(
  (
    "principal boss chief head lead leader leadership technical sporting racing director manager management " +
    "engineer engineers engineering executive ceo staff senior figure figures duo man role roles job position post " +
    "duties candidate candidates contract contracts deal deals term years year two three many former next old " +
    "replacement replace replaces replaced successor interim vacant " +
    "appoint appoints appointed appointment hire hires hired sign signs signed extend extends extended extension " +
    "extensions stay stays join joins joined joining arrive arrives arrival return returns " +
    "leave leaves left leaving depart departs departed departure exit exits resign resigns resigned resignation " +
    "quit quits fire fires fired step steps stepped down move moves moved " +
    "talk talks link links linked approach approached consider considers considered wanted interest rumour rumours " +
    "rumor rumors he she his her him who"
  ).split(" "),
);
/** A headline that says something is not so. "No longer" is left out: it reports a change. */
const DENIAL =
  /\b(not|never|deny|denie[sd]|denials?|reject(s|ed)?|refus(es?|ed|al)|rul(es?|ed) out|turn(s|ed)? down|no(?! longer))\b|n['’]t\b/i;
const SAME_WORD: Record<string, string> = {
  monocoque: "chassis",
  tub: "chassis",
  powertrain: "engine",
  power: "engine",
  unit: "engine",
};

function tellingWords(n: StoryItem): Set<string> {
  // This season and the next are in almost every report; a year further out is a detail.
  const year = Number(n.published_at.slice(0, 4));
  const seasons = new Set([String(year), String(year + 1)]);
  const out = new Set<string>();
  // Summaries of staff news name the same few people in every story, so only the headline tells.
  const text = n.type === STAFF_NEWS ? n.headline : `${n.headline} ${n.summary ?? ""}`;
  for (const w of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (w.length < 3 || COMMON.has(w) || seasons.has(w)) continue;
    if (n.type === STAFF_NEWS && STAFF_COMMON.has(w)) continue;
    const cut = w.replace(/(ings?|ed|es|s)$/, "");
    const stem = cut.length < 3 ? w : cut;
    out.add(SAME_WORD[w] ?? SAME_WORD[stem] ?? stem);
  }
  return out;
}

function sameStory(a: StoryItem, b: StoryItem, words: Map<StoryItem, Set<string>>): boolean {
  if (
    a.team_id !== b.team_id ||
    a.type !== b.type ||
    a.direction !== b.direction ||
    a.factor !== b.factor ||
    (a.driver_id !== null && b.driver_id !== null && a.driver_id !== b.driver_id)
  )
    return false;
  // A driver's contract and that driver's engineer share the driver's name, and a claim and its
  // denial share every name.
  if (
    a.type === STAFF_NEWS &&
    (a.driver_id !== b.driver_id || DENIAL.test(a.headline) !== DENIAL.test(b.headline))
  )
    return false;
  const wa = words.get(a) ?? new Set();
  const wb = words.get(b) ?? new Set();
  let shared = 0;
  for (const w of wa) if (wb.has(w)) shared += 1;
  return shared >= MIN_SHARED && shared / Math.min(wa.size, wb.size) >= MIN_OVERLAP;
}

/**
 * The report that counts comes first: a report on the whole team, because it covers what a
 * report on one driver says; then the surest, the biggest and the newest.
 */
function byWeight(a: StoryItem, b: StoryItem): number {
  const size = (n: StoryItem) => NEWS_SIZE_VALUE[n.size as NewsSize] ?? 0;
  return (
    Number(a.driver_id !== null) - Number(b.driver_id !== null) ||
    b.confidence - a.confidence ||
    size(b) - size(a) ||
    Date.parse(b.published_at) - Date.parse(a.published_at) ||
    a.id.localeCompare(b.id)
  );
}

/**
 * Groups news items into stories. Two items are the same story when they are about the same
 * team, type of news, direction and factor, not about two different drivers, and their headline
 * and summary share enough telling words; a report also joins through another report of the story.
 * Staff news is stricter: only the headlines are compared, both must be about the same driver or
 * about none, a denial is not the same story as the claim, and a report joins when it matches every
 * report of the story, so that one naming two people does not make one story of both.
 * Stories come in the order of the item that counts.
 */
export function newsStories<T extends StoryItem>(items: T[]): NewsStory<T>[] {
  const words = new Map<StoryItem, Set<string>>(items.map((n) => [n, tellingWords(n)]));
  const order = new Map(items.map((n, i) => [n, i]));
  const at = (n: T) => order.get(n) ?? 0;
  const left = new Set(items);
  const stories: NewsStory<T>[] = [];
  for (const first of items) {
    if (!left.delete(first)) continue;
    const reports = [first];
    // `reports` grows while it is walked, so reports of reports are found too.
    for (const known of reports)
      for (const n of left)
        if (
          sameStory(known, n, words) &&
          (n.type !== STAFF_NEWS || reports.every((r) => sameStory(r, n, words)))
        ) {
          left.delete(n);
          reports.push(n);
        }
    const lead = reports.reduce((a, b) => (byWeight(b, a) < 0 ? b : a));
    stories.push({
      lead,
      repeats: reports.filter((n) => n !== lead).sort((a, b) => at(a) - at(b)),
    });
  }
  return stories.sort((a, b) => at(a.lead) - at(b.lead));
}

/** Whether an item is out by a stage: it was stored for this stage or an earlier one. */
export function newsReaches(item: { stage: string }, stage: Stage): boolean {
  return (isStage(item.stage) ? STAGES.indexOf(item.stage) : 1) <= STAGES.indexOf(stage);
}

/**
 * The stories that count for one race at one stage: real news of this race or of the whole
 * season, from this stage or an earlier one. Sample items and staff news never count.
 */
export function newsStoriesForRace<
  T extends StoryItem & { race_id: string | null; is_sample: boolean; stage: string },
>(items: T[], raceId: string, stage: Stage): NewsStory<T>[] {
  return newsStories(
    items.filter(
      (n) =>
        !n.is_sample &&
        n.type !== STAFF_NEWS &&
        (!n.race_id || n.race_id === raceId) &&
        newsReaches(n, stage),
    ),
  );
}

/**
 * The news items that move the odds of one race at one stage: one report per story, and after it one item for each of
 * those who gain from it. After qualifying a penalty does not count: the grid brings it in.
 */
export function newsForRace<
  T extends StoryItem & {
    race_id: string | null;
    is_sample: boolean;
    stage: string;
    helps?: NewsHelp[] | null | undefined;
  },
>(items: T[], raceId: string, stage: Stage): T[] {
  return newsStoriesForRace(items, raceId, stage)
    .map((s) => s.lead)
    .filter((n) => !newsInGrid(n, stage))
    .flatMap((n) => [n, ...newsGains(n)]);
}
