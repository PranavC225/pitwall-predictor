// Pure rules for turning searched news into news_events rows. Shared by the fetch job and the tests.
import { z } from "zod";
import {
  FACTORS,
  NEWS_DIRECTIONS,
  NEWS_SIZES,
  NEWS_TYPES,
  STAFF_NEWS,
  STORED_NEWS_TYPES,
  type NewsStage,
} from "./model";

/** The AI only picks a label; these fixed values are what gets stored. */
export const NEWS_CONFIDENCE = { rumour: 0.3, reported: 0.6, confirmed: 0.9 } as const;
export const NEWS_CONFIDENCE_LABELS = ["rumour", "reported", "confirmed"] as const;

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
  date: string | null;
}

/** What the AI may return for one cited item: labels and text only, never a number. */
export const aiNewsItem = z.object({
  source_url: z.string(),
  source_name: z.string(),
  driver_code: z.string().nullable(),
  type: z.enum(NEWS_TYPES),
  size: z.enum(NEWS_SIZES),
  direction: z.enum(NEWS_DIRECTIONS),
  factor: z.enum(FACTORS),
  confidence: z.enum(NEWS_CONFIDENCE_LABELS),
  headline: z.string(),
  summary: z.string(),
});

/** The same where staff news is asked for too. */
export const aiNewsItemOrStaff = aiNewsItem.extend({ type: z.enum(STORED_NEWS_TYPES) });

/**
 * Staff news never counts in the odds, so its labels are fixed: a guess at them would only keep two reports of one
 * story apart.
 */
const STAFF_LABELS = { size: "small", direction: "none", factor: "team_pace" } as const;

export interface NewsEventInsert {
  race_id: string;
  team_id: string;
  driver_id: string | null;
  type: string;
  size: string;
  direction: string;
  factor: string;
  confidence: number;
  headline: string;
  summary: string;
  source_name: string;
  source_url: string;
  published_at: string;
  stage: NewsStage;
  is_sample: false;
}

export function httpUrl(raw: string): string | null {
  try {
    const u = new URL(raw.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

function clip(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

function publishedAt(date: string | null, fallback: string): string {
  if (!date) return fallback;
  const t = Date.parse(date);
  return Number.isNaN(t) ? fallback : new Date(t).toISOString();
}

/**
 * Builds the rows for one team from what the AI returned.
 * Drops anything without a source URL, with a URL the search did not return,
 * with a value outside the allowed labels, or repeated within the batch.
 * One URL gives one row: the first item, but staff news only when no other item has it, because
 * the other types can move the odds.
 */
export function buildNewsRows(input: {
  raceId: string;
  teamId: string;
  drivers: { id: string; code: string }[];
  results: SearchResult[];
  items: unknown[];
  now: string;
  stage?: NewsStage;
  /** Whether staff news was asked for; without it a staff item is dropped. */
  staff?: boolean;
}): { rows: NewsEventInsert[]; dropped: number } {
  const cited = new Map<string, SearchResult>();
  for (const r of input.results) {
    const url = httpUrl(r.url);
    if (url && !cited.has(url)) cited.set(url, r);
  }
  const rows: NewsEventInsert[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  const isStaff = (raw: unknown) => (raw as { type?: unknown } | null)?.type === STAFF_NEWS;
  const items = [
    ...input.items.filter((raw) => !isStaff(raw)),
    ...input.items.filter((raw) => isStaff(raw)),
  ];
  for (const raw of items) {
    const parsed = input.staff ? aiNewsItemOrStaff.safeParse(raw) : aiNewsItem.safeParse(raw);
    const url = parsed.success ? httpUrl(parsed.data.source_url) : null;
    const source = url ? cited.get(url) : undefined;
    if (!parsed.success || !url || !source || seen.has(url)) {
      dropped += 1;
      continue;
    }
    const item =
      parsed.data.type === STAFF_NEWS ? { ...parsed.data, ...STAFF_LABELS } : parsed.data;
    const headline = clip(item.headline, 160);
    if (!headline) {
      dropped += 1;
      continue;
    }
    seen.add(url);
    rows.push({
      race_id: input.raceId,
      team_id: input.teamId,
      driver_id: input.drivers.find((d) => d.code === item.driver_code)?.id ?? null,
      type: item.type,
      size: item.size,
      direction: item.direction,
      factor: item.factor,
      confidence: NEWS_CONFIDENCE[item.confidence],
      headline,
      summary: clip(item.summary, 300),
      source_name: clip(item.source_name, 80) || new URL(url).hostname.replace(/^www\./, ""),
      source_url: url,
      published_at: publishedAt(source.date, input.now),
      stage: input.stage ?? "race_week",
      is_sample: false,
    });
  }
  return { rows, dropped };
}

const newsKey = (r: { source_url: string | null; team_id: string | null }) =>
  `${r.team_id ?? ""}|${r.source_url ?? ""}`;

/** Leaves out rows whose (source_url, team_id) is already stored. */
export function skipExistingNews<T extends { source_url: string; team_id: string }>(
  rows: T[],
  existing: { source_url: string | null; team_id: string | null }[],
): { fresh: T[]; skipped: number } {
  const have = new Set(existing.map(newsKey));
  const fresh: T[] = [];
  for (const r of rows) {
    const k = newsKey(r);
    if (have.has(k)) continue;
    have.add(k);
    fresh.push(r);
  }
  return { fresh, skipped: rows.length - fresh.length };
}
