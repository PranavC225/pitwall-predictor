import { describe, expect, it, vi } from "vitest";
import {
  fetchStories,
  NEWS_FEEDS,
  parseFeed,
  recentStories,
  storiesAbout,
} from "@/lib/data/news-feeds";

// AC-11 of docs/work/PRA-59-static-race-weekends.md: the stories in the free F1 feeds. The feeds below are cut down
// from what the real ones looked like in December 2026.
const rss = (items: string) =>
  `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>F1 news</title>` +
  `<link>https://example.com/</link>${items}</channel></rss>`;

describe("a news feed", () => {
  it("reads an RSS item: text without markup, the link without its campaign, the date", () => {
    const stories = parseFeed(
      rss(`<item>
        <title><![CDATA["Like Pogacar" – Verstappen jokes]]></title>
        <link>https://www.autosport.com/f1/news/verstappen/10885470/?utm_source=RSS&amp;utm_medium=referral&amp;id=7</link>
        <description><![CDATA[He has mastered the game.<br>Pierre Gasly agreed.<a class='more' href='https://x.y/'>Keep reading</a>]]></description>
        <pubDate>Tue, 29 Dec 2026 17:21:13 GMT</pubDate>
      </item>`),
    );
    expect(stories).toEqual([
      {
        title: '"Like Pogacar" – Verstappen jokes',
        url: "https://www.autosport.com/f1/news/verstappen/10885470/?id=7",
        snippet: "He has mastered the game. Pierre Gasly agreed. Keep reading",
        date: "2026-12-29T17:21:13.000Z",
      },
    ]);
  });

  it("decodes entities, in plain text and inside markup", () => {
    const [a, b] = parseFeed(
      rss(`<item><title>Ferrari &#8216;approached Horner&#x2019; &#8211; report | F1 &amp; more</title>
        <link>https://a.example/1</link>
        <description>&lt;p&gt;New&amp;nbsp;floor &amp;#8211; confirmed&lt;/p&gt;</description></item>
        <item><title><![CDATA[Haas&#8217; new wing]]></title><link>https://a.example/2</link></item>`),
    );
    expect(a?.title).toBe("Ferrari ‘approached Horner’ – report | F1 & more");
    expect(a?.snippet).toBe("New floor – confirmed");
    expect(b?.title).toBe("Haas’ new wing");
    expect(b?.snippet).toBe("");
  });

  it("keeps an item without a date, and one with a date nobody can read, as undated", () => {
    const stories = parseFeed(
      rss(`<item><title>A</title><link>https://a.example/1</link></item>
        <item><title>B</title><link>https://a.example/2</link><pubDate>yesterday</pubDate></item>`),
    );
    expect(stories.map((s) => s.date)).toEqual([null, null]);
  });

  it("reads an Atom entry, by its published time and its page's link", () => {
    const stories =
      parseFeed(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>News</title>
      <entry xmlns:xhtml="http://www.w3.org/1999/xhtml">
        <title type="html"><![CDATA[Audi brings a new floor]]></title>
        <summary type="html"><![CDATA[Audi's first upgrade.]]></summary>
        <published>2026-12-29T22:00:00+01:00</published>
        <updated>2026-12-30T18:21:30+01:00</updated>
        <link rel="self" href="https://a.example/feed/1"/>
        <link rel="alternate" type="text/html" href="https://a.example/audi-floor"/>
        <id>https://a.example/audi-floor</id>
      </entry></feed>`);
    expect(stories).toEqual([
      {
        title: "Audi brings a new floor",
        url: "https://a.example/audi-floor",
        snippet: "Audi's first upgrade.",
        date: "2026-12-29T21:00:00.000Z",
      },
    ]);
  });

  it("takes the full text when there is no description, and cuts a long one", () => {
    const [story] = parseFeed(
      rss(`<item><title>A</title><link>https://a.example/1</link>
        <content:encoded><![CDATA[<img src="x.jpg"><p>${"word ".repeat(1000)}</p>]]></content:encoded></item>`),
    );
    expect(story?.snippet.startsWith("word word")).toBe(true);
    expect(story?.snippet).toHaveLength(1500);
  });

  it("drops an item without a title or a web link, and a link seen before", () => {
    const stories = parseFeed(
      rss(`<item><title>A</title><link>javascript:alert(1)</link></item>
        <item><title>B</title></item>
        <item><link>https://a.example/1</link></item>
        <item><title>C</title><link>https://a.example/2?utm_source=a</link></item>
        <item><title>C again</title><link>https://a.example/2?utm_source=b</link></item>`),
    );
    expect(stories.map((s) => s.title)).toEqual(["C"]);
  });

  it("takes what is inside CDATA as text, even when it looks like the feed's own markup", () => {
    const [first, ...rest] = parseFeed(
      rss(
        `<item><title>One</title><description><![CDATA[a </item><item><title>Fake</title>` +
          `<link>https://made.up/</link></item> z]]></description><link>https://a.example/1</link></item>`,
      ),
    );
    expect(first?.url).toBe("https://a.example/1");
    expect(rest).toEqual([]);
  });

  it("leaves an entity it does not know, whatever JavaScript has under that name", () => {
    const [story] = parseFeed(
      rss(
        `<item><title>A &constructor; &toString; B</title><link>https://a.example/1</link></item>`,
      ),
    );
    expect(story?.title).toBe("A &constructor; &toString; B");
  });

  it.each([
    ["title", "<title>"],
    ["item", "<item>"],
    ["CDATA", "<![CDATA["],
    ["script", "&lt;script&gt;"],
    ["tag", "&lt;a "],
    ["link", "<link "],
    ["bracket", "<"],
    ["entity", "&amp;"],
  ])("reads a feed full of an unclosed %s without hanging", (_what, piece) => {
    const junk = piece.repeat(Math.ceil(1_000_000 / piece.length));
    const start = Date.now();
    parseFeed(rss(`<item><description>${junk}</description></item>`));
    parseFeed(rss(`<item>${junk}</item>`));
    parseFeed(junk);
    // A second at most; reading each stretch again for every piece took minutes.
    expect(Date.now() - start).toBeLessThan(10_000);
  });

  it("finds nothing in a page that is no feed", () => {
    expect(parseFeed("<!doctype html><html><title>Not found</title></html>")).toEqual([]);
  });
});

const story = (title: string, over: { snippet?: string; date?: string | null } = {}) => ({
  title,
  url: `https://a.example/${encodeURIComponent(title)}`,
  snippet: "",
  date: "2027-03-10T09:00:00.000Z",
  ...over,
});

describe("the stories worth asking about", () => {
  it("are those of the last seven days, and the undated ones", () => {
    const now = new Date("2027-03-11T12:00:00Z");
    const stories = [
      story("new"),
      story("a week", { date: "2027-03-04T12:00:00.000Z" }),
      story("older", { date: "2027-03-04T11:59:59.000Z" }),
      story("undated", { date: null }),
    ];
    expect(recentStories(stories, now).map((s) => s.title)).toEqual(["new", "a week", "undated"]);
  });

  it("have no date in the future: a feed can announce one", () => {
    const now = new Date("2027-03-11T12:00:00Z");
    const [s] = recentStories([story("tonight", { date: "2027-03-11T21:00:00.000Z" })], now);
    expect(s?.date).toBe("2027-03-11T12:00:00.000Z");
  });

  const titles = (name: string, drivers: string[], stories: ReturnType<typeof story>[]) =>
    storiesAbout({ name, drivers: drivers.map((d) => ({ code: "XXX", name: d })) }, stories).map(
      (s) => s.title,
    );

  it("name the team, in the title or the text", () => {
    const stories = [
      story("Red Bull finds a fix"),
      story("Paddock notes", { snippet: "A new wing for Red Bull." }),
      story("Racing Bulls finds a fix"),
      story("Haas brings a new floor"),
    ];
    expect(titles("Red Bull Racing", [], stories)).toEqual([
      "Red Bull finds a fix",
      "Paddock notes",
    ]);
    expect(titles("Racing Bulls", [], stories)).toEqual(["Racing Bulls finds a fix"]);
    expect(titles("Haas F1 Team", [], stories)).toEqual(["Haas brings a new floor"]);
  });

  it("or one of its drivers, with or without accents", () => {
    const stories = [story("Pérez gets a penalty"), story("Hülkenberg out"), story("Norris wins")];
    expect(titles("Cadillac", ["Sergio Perez"], stories)).toEqual(["Pérez gets a penalty"]);
    expect(titles("Audi", ["Nico Hülkenberg"], stories)).toEqual(["Hülkenberg out"]);
  });

  it("but not a word that only contains the name", () => {
    expect(titles("Audi", [], [story("Saudi Arabian GP preview"), story("Audi's plan")])).toEqual([
      "Audi's plan",
    ]);
  });
});

describe("fetching the feeds", () => {
  const feed = (n: number) =>
    new Response(rss(`<item><title>S${n}</title><link>https://a.example/${n}</link></item>`));

  it("asks them all, by a plain name, and goes on without one that fails or is empty", async () => {
    const warn = vi.fn();
    const http = vi.fn((url: string, _init: RequestInit) => {
      const n = NEWS_FEEDS.indexOf(url);
      if (n === 0) return Promise.resolve(new Response("no", { status: 403 }));
      if (n === 1) return Promise.reject(new Error("timed out"));
      if (n === 2) return Promise.resolve(new Response("<html></html>"));
      return Promise.resolve(feed(n));
    });
    const stories = await fetchStories(http, warn);
    expect(stories.map((s) => s.title)).toEqual(NEWS_FEEDS.slice(3).map((_, i) => `S${i + 3}`));
    expect(new Headers(http.mock.calls[0]?.[1].headers).get("user-agent")).toBe("f1-news/1.0");
    expect(warn.mock.calls.flat()).toEqual([
      `${NEWS_FEEDS[0]}: HTTP 403`,
      `${NEWS_FEEDS[1]}: timed out`,
      `${NEWS_FEEDS[2]}: no stories in it`,
    ]);
  });

  it("stops reading a feed that does not end", async () => {
    const warn = vi.fn();
    let sent = 0;
    const endless = () =>
      new Response(
        new ReadableStream({
          pull(to) {
            sent += 1;
            if (sent > 1000) throw new Error("read all of it");
            to.enqueue(new TextEncoder().encode("<item>".repeat(20_000)));
          },
        }),
      );
    const stories = await fetchStories(
      (url) => Promise.resolve(url === NEWS_FEEDS[0] ? endless() : feed(1)),
      warn,
    );
    expect(stories).toHaveLength(NEWS_FEEDS.length - 1);
    expect(warn.mock.calls).toEqual([[`${NEWS_FEEDS[0]}: more than 5 MB`]]);
  });

  it("fails when none can be read", async () => {
    await expect(
      fetchStories(
        () => Promise.resolve(new Response("", { status: 500 })),
        () => {},
      ),
    ).rejects.toThrow(/no news feed/);
  });
});
