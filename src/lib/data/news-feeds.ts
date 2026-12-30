// The stories in free F1 news feeds, RSS or Atom. scripts/weekend/news.ts fetches them.
import type { SearchResult } from "@/lib/news-core";
import type { NewsTeam } from "@/lib/news-prompt";

export const NEWS_FEEDS = [
  "https://www.formula1.com/en/latest/all.xml",
  "https://www.racefans.net/feed/",
  "https://www.autosport.com/rss/f1/news/",
  "https://www.motorsport.com/rss/f1/news/",
  "https://www.the-race.com/rss/",
  "https://www.skysports.com/rss/12433",
  "https://feeds.bbci.co.uk/sport/formula1/rss.xml",
  "https://www.planetf1.com/feed",
  "https://racingnews365.com/feed/news.xml",
];

/** As much of a story as the app's own news search returns. */
const SNIPPET = 1500;
const DAYS = 7;
/** Eight times the largest feed's size. */
const LARGEST_MB = 5;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  hellip: "…",
};

const decode = (text: string): string =>
  text.replace(/&(?:#(\d+)|#x([\da-f]+)|([a-z]+));/gi, (all, dec, hex, name) => {
    if (name) return Object.hasOwn(ENTITIES, name) ? (ENTITIES[String(name)] ?? all) : all;
    const code = dec ? Number(dec) : parseInt(String(hex), 16);
    return code <= 0x10ffff ? String.fromCodePoint(code) : all;
  });

/** CDATA as the escaped text it stands for, so that no tag in it is taken for one of the feed's own. */
const escapeCdata = (xml: string): string =>
  xml.replace(/<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)/g, (_, text) =>
    String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
  );

/**
 * What is inside each element of that name. Anyone can put anything in a feed, so this and the patterns here read a
 * stretch of text once: an unclosed tag ends the search, and no tag has a `<` in it.
 */
function* elements(xml: string, name: string): Generator<string> {
  const open = new RegExp(`<${name}(?:\\s[^<>]*)?(?<!/)>`, "g");
  while (open.exec(xml)) {
    const end = xml.indexOf(`</${name}>`, open.lastIndex);
    if (end < 0) return;
    yield xml.slice(open.lastIndex, end);
    open.lastIndex = end;
  }
}

/** What an element holds, as the feed's author wrote it: text, or HTML. Null when the item has no such element. */
function element(item: string, name: string): string | null {
  const [body] = elements(item, name);
  return body === undefined ? null : decode(body);
}

const plain = (html: string): string =>
  decode(
    html.replace(/<(script|style)\b(?:(?!<\1\b)[\s\S])*?<\/\1>/gi, " ").replace(/<[^<>]*>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();

/** The page's address without the marks of the feed it came from: the same story must have the same address. */
function pageUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  for (const name of [...url.searchParams.keys()])
    if (/^(utm|at)_/.test(name)) url.searchParams.delete(name);
  url.hash = "";
  return url.href;
}

/** RSS has the address as text, Atom as the href of the link to the page. */
function link(item: string): string {
  const text = element(item, "link");
  if (text) return text;
  const links = [...item.matchAll(/<link\s[^<>]*>/g)].map((m) => m[0]);
  const page =
    links.find((l) => /\srel="alternate"/.test(l)) ?? links.find((l) => !/\srel=/.test(l));
  return decode(/\shref="([^"]*)"/.exec(page ?? "")?.[1] ?? "");
}

function date(item: string): string | null {
  const raw =
    element(item, "pubDate") ??
    element(item, "published") ??
    element(item, "updated") ??
    element(item, "dc:date");
  const at = new Date(raw?.trim() ?? "");
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** The stories of one feed. Something that is no feed has none. */
export function parseFeed(xml: string): SearchResult[] {
  const stories = new Map<string, SearchResult>();
  const feed = escapeCdata(xml);
  for (const item of [...elements(feed, "item"), ...elements(feed, "entry")]) {
    const title = plain(element(item, "title") ?? "");
    const url = pageUrl(link(item));
    if (!title || !url || stories.has(url)) continue;
    const text =
      element(item, "description") ??
      element(item, "summary") ??
      element(item, "content:encoded") ??
      element(item, "content") ??
      "";
    stories.set(url, { title, url, snippet: plain(text).slice(0, SNIPPET), date: date(item) });
  }
  return [...stories.values()];
}

/** The last seven days' stories. An undated one stays: a feed holds only new ones. A future date becomes now. */
export function recentStories(stories: SearchResult[], now: Date): SearchResult[] {
  const from = now.getTime() - DAYS * 24 * 3600_000;
  return stories
    .filter((s) => s.date === null || Date.parse(s.date) >= from)
    .map((s) =>
      s.date !== null && Date.parse(s.date) > now.getTime() ? { ...s, date: now.toISOString() } : s,
    );
}

const unaccented = (text: string): string => text.normalize("NFD").replace(/\p{M}/gu, "");

/** The stories that name the team as the press does (Red Bull, Haas), or one of its drivers by surname. */
export function storiesAbout(team: NewsTeam, stories: SearchResult[]): SearchResult[] {
  const names = [
    team.name.replace(/ (Racing|F1 Team)$/, ""),
    ...team.drivers.map((d) => d.name.split(" ").at(-1) ?? d.name),
  ].map((n) => unaccented(n).replace(/[$()*+./?[\\\]^{|}]/g, "\\$&"));
  const named = new RegExp(`(?<![\\p{L}\\p{N}])(?:${names.join("|")})(?![\\p{L}\\p{N}])`, "u");
  return stories.filter((s) => named.test(unaccented(`${s.title}\n${s.snippet}`)));
}

/** The answer's text; one that goes on past any feed's size is given up. */
async function readText(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = (await reader?.read()) ?? { done: true };
    if (done || !value) return text + decoder.decode();
    size += value.length;
    if (size > LARGEST_MB * 1e6) {
      await reader?.cancel();
      throw new Error(`more than ${LARGEST_MB} MB`);
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** All feeds' stories. A feed that cannot be read, or has none, is a warning; when that is all of them, an error. */
export async function fetchStories(
  http: (url: string, init: RequestInit) => Promise<Response>,
  warn: (message: string) => void,
): Promise<SearchResult[]> {
  const read = async (url: string): Promise<SearchResult[]> => {
    try {
      const res = await http(url, {
        headers: { "User-Agent": "f1-news/1.0" },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const stories = parseFeed(await readText(res));
      if (stories.length === 0) throw new Error("no stories in it");
      return stories;
    } catch (e) {
      warn(`${url}: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  };
  const stories = (await Promise.all(NEWS_FEEDS.map(read))).flat();
  if (stories.length === 0) throw new Error("no news feed could be read");
  return stories;
}
