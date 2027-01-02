import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { pageFiles, pageHtml, PICTURE } from "@/lib/page-files";
import { labMeta, metaTags, raceMeta } from "@/lib/page-meta";

const read = (name: string) => JSON.parse(readFileSync(`public/data/${name}.json`, "utf8"));
const files = pageFiles({
  races: read("races"),
  drivers: read("drivers"),
  teams: read("teams"),
});
const names = files.map((f) => f.file);

const shell = (description = "Home") =>
  `<!DOCTYPE html><html><head><meta charSet="utf-8"/><title>Home</title>` +
  `<meta name="description" content="${description}"/><meta property="og:title" content="Home"/>` +
  `<meta property="og:description" content="Home"/></head><body><title>Home</title></body></html>`;
const picture = "https://example.org/site/og.png";

describe("the files of the static site", () => {
  it("gives every race, driver and team a file named after its address", () => {
    expect(names.filter((n) => /^race\/\d+\.html$/.test(n))).toHaveLength(24);
    expect(names).toEqual(
      expect.arrayContaining([
        "index.html",
        "lab.html",
        "race/index.html",
        "race/7.html",
        "driver/LEC.html",
        "team/red-bull-racing.html",
      ]),
    );
    expect(new Set(names).size).toBe(names.length);
  });

  it("gives no two pages the same title or description", () => {
    expect(new Set(files.map((f) => f.meta.title)).size).toBe(files.length);
    expect(new Set(files.map((f) => f.meta.description)).size).toBe(files.length);
  });

  // GitHub Pages answers /race with the folder race/ when there is one, not with race.html.
  it("has no page next to a folder of the same name", () => {
    for (const name of names)
      expect(names.filter((n) => n.startsWith(name.replace(/\.html$/, "/")))).toEqual([]);
  });

  it("names a team's race drivers in the order of the team page, and leaves out a team without drivers", () => {
    const driver = (code: string, team_id: string, is_reserve = false) => ({
      code,
      name: `Driver ${code}`,
      team_id,
      is_reserve,
    });
    const teams = pageFiles({
      races: [],
      drivers: [driver("ZZZ", "a"), driver("AAA", "a"), driver("BBB", "a", true)],
      teams: [
        { id: "a", name: "Team A" },
        { id: "b", name: "Team B" },
      ],
    }).filter((f) => f.file.startsWith("team/"));
    expect(teams.map((t) => t.file)).toEqual(["team/team-a.html"]);
    expect(teams[0]?.meta.description).toContain("Driver AAA and Driver ZZZ side by side");
  });
});

describe("a page's file", () => {
  it("has the page's own tags and the picture in its head, and the shell's body", () => {
    const html = pageHtml(shell(), raceMeta("Bahrain Grand Prix"), picture);
    const [head = "", body] = html.split("</head>");
    expect(head).toContain("<title>Bahrain Grand Prix 2027 odds — Pitwall 2027</title>");
    expect(head).toContain(
      '<meta property="og:title" content="Bahrain Grand Prix 2027 odds — Pitwall 2027"/>',
    );
    expect(head.match(/at the 2027 Bahrain Grand Prix, by prediction stage/g)).toHaveLength(2);
    expect(head).toContain(`<meta property="og:image" content="${picture}"/>`);
    expect(head).not.toContain("Home");
    expect(body).toBe("<body><title>Home</title></body></html>");
  });

  it("escapes names and keeps a dollar sign as it is", () => {
    const html = pageHtml(shell(), { title: `A & "B" <$&>`, description: "it's" }, picture);
    expect(html).toContain("<title>A &amp; &quot;B&quot; &lt;$&amp;&gt;</title>");
    expect(html).toContain('<meta name="description" content="it&#x27;s"/>');
  });

  it("fails on a shell it does not know", () => {
    const meta = labMeta();
    expect(() => pageHtml("<html></html>", meta, picture)).toThrow("no </head>");
    expect(() => pageHtml(shell().replace("<title>Home</title>", ""), meta, picture)).toThrow(
      "0 <title> tags",
    );
    const twice = shell().replace("</head>", '<meta name="description" content="x"/></head>');
    expect(() => pageHtml(twice, meta, picture)).toThrow("2 description tags");
  });

  it("names the picture's real size", () => {
    const png = readFileSync(`public/${PICTURE.file}`);
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([PICTURE.width, PICTURE.height]);
  });
});

describe("a route's tags", () => {
  it("say the same in the title and in the preview", () => {
    const tags = metaTags(labMeta("Monaco Grand Prix"));
    expect(tags[0]).toEqual({ title: "Monaco Grand Prix strategy lab — Pitwall 2027" });
    expect(tags).toContainEqual({
      property: "og:title",
      content: "Monaco Grand Prix strategy lab — Pitwall 2027",
    });
  });
});
