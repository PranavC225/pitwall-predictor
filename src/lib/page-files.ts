import { teamSlug } from "@/lib/format";
import {
  driverMeta,
  labMeta,
  NEWS_META,
  NEXT_RACE_META,
  type PageMeta,
  QUALIFYING_META,
  raceMeta,
  REPLAY_META,
  SCOREBOARD_META,
  SEASON_META,
  teamMeta,
} from "@/lib/page-meta";

/** The picture of a shared link, in public/ (scripts/static/check/og-image.mjs). */
export const PICTURE = {
  file: "og.png",
  width: 1200,
  height: 630,
  alt: "Pitwall 2027: F1 race predictions, next to the outline of a circuit",
};

interface SiteData {
  races: { round: number; name: string }[];
  drivers: { code: string; name: string; team_id: string; is_reserve: boolean }[];
  teams: { id: string; name: string }[];
}

/** The static site's pages and the file each one is served from. GitHub Pages answers /race/7 with race/7.html; an
 * address without a file gets 404.html, with status 404. */
export function pageFiles({ races, drivers, teams }: SiteData) {
  const files: { file: string; meta: PageMeta }[] = [
    { file: "index.html", meta: SEASON_META },
    { file: "lab.html", meta: labMeta() },
    { file: "news.html", meta: NEWS_META },
    { file: "qualifying.html", meta: QUALIFYING_META },
    { file: "replay.html", meta: REPLAY_META },
    { file: "scoreboard.html", meta: SCOREBOARD_META },
    // Not race.html: /race is answered with the folder race/.
    { file: "race/index.html", meta: NEXT_RACE_META },
  ];
  for (const race of races)
    files.push({ file: `race/${race.round}.html`, meta: raceMeta(race.name) });
  for (const team of teams) {
    const mine = drivers
      .filter((d) => d.team_id === team.id)
      .sort((a, b) => a.code.localeCompare(b.code));
    for (const d of mine)
      files.push({ file: `driver/${d.code}.html`, meta: driverMeta(d.name, team.name) });
    if (mine.length > 0)
      files.push({
        file: `team/${teamSlug(team.name)}.html`,
        meta: teamMeta(
          team.name,
          mine.filter((d) => !d.is_reserve).map((d) => d.name),
        ),
      });
  }
  return files;
}

const ESCAPED: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#x27;",
};
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPED[c] ?? c);

/** The app's shell with a page's own title and description, and the picture, in its head. The shell is rendered for
 * the home page, so without this every page would call itself the season calendar until the app runs. */
export function pageHtml(shell: string, { title, description }: PageMeta, pictureUrl: string) {
  const end = shell.indexOf("</head>");
  if (end < 0) throw new Error("no </head> in the shell");
  let head = shell.slice(0, end);
  const put = (name: string, old: RegExp, tag: string) => {
    const found = head.match(old)?.length ?? 0;
    if (found !== 1) throw new Error(`${found} ${name} tags in the shell's head, expected 1`);
    head = head.replace(old, () => tag);
  };
  const meta = (key: string, value: string) => `<meta ${key} content="${escape(value)}"/>`;
  put("<title>", /<title>[^<]*<\/title>/g, `<title>${escape(title)}</title>`);
  const tags: [name: string, key: string, value: string][] = [
    ["description", 'name="description"', description],
    ["og:title", 'property="og:title"', title],
    ["og:description", 'property="og:description"', description],
  ];
  for (const [name, key, value] of tags)
    put(name, new RegExp(`<meta ${key} content="[^"]*"/>`, "g"), meta(key, value));
  head +=
    meta('property="og:image"', pictureUrl) +
    meta('property="og:image:width"', String(PICTURE.width)) +
    meta('property="og:image:height"', String(PICTURE.height)) +
    meta('property="og:image:alt"', PICTURE.alt);
  return head + shell.slice(end);
}
