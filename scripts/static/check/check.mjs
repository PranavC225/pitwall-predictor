// Loads every route of the static build in Chromium, each as a fresh deep link, and fails on any server-function
// call or request that is not one of the site's own files (docs/MIGRATION.md, step 3). Run by scripts/static/check.sh.
//   node scripts/static/check/check.mjs [site dir, default dist/client]
import { readdir, readFile, stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { chromium } from "playwright";

const SITE = path.resolve(process.argv[2] ?? "dist/client");
const BASE = process.env.STATIC_BASE ?? "/pitwall-predictor/";
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".ttf": "font/ttf",
  ".woff2": "font/woff2",
  ".txt": "text/plain",
  ".png": "image/png",
  ".ico": "image/x-icon",
};
// Text that only an error or not-found page shows (src/routes/__root.tsx, src/lib/data/util.ts).
const BROKEN = [
  "Page not found",
  "Could not load",
  "This page didn't load",
  "Something went wrong",
];

// GitHub Pages, roughly: files under the base path; /lab serves lab.html; a folder serves its index.html, after a
// redirect to the address with a slash at the end; anything else gets 404.html with status 404.
async function serve(req, res) {
  const url = new URL(req.url, "http://localhost");
  const send = async (file, status) => {
    const body = await readFile(file);
    res.writeHead(status, {
      "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
    });
    res.end(body);
  };
  if (!url.pathname.startsWith(BASE)) {
    res.writeHead(404).end();
    return;
  }
  let file = path.join(SITE, decodeURIComponent(url.pathname.slice(BASE.length)));
  if (!file.startsWith(SITE)) {
    res.writeHead(403).end();
    return;
  }
  try {
    const found = await stat(file).catch(() => null);
    if (found?.isDirectory()) {
      if (!url.pathname.endsWith("/")) {
        res.writeHead(301, { location: `${url.pathname}/${url.search}` }).end();
        return;
      }
      file = path.join(file, "index.html");
    } else if (!found) file += ".html";
    await send(file, 200);
  } catch {
    await send(path.join(SITE, "404.html"), 404);
  }
}

// The app's page routes, from the generated route tree: every full path except server routes under /api/.
async function routePaths() {
  const tree = await readFile("src/routeTree.gen.ts", "utf8");
  const union = tree.match(/fullPaths:\s*((?:\|\s*'[^']*'\s*)+)/);
  if (!union) throw new Error("no fullPaths union in src/routeTree.gen.ts");
  return [...union[1].matchAll(/'([^']*)'/g)]
    .map((m) => m[1])
    .filter((p) => !p.startsWith("/api/"));
}

// Values for each route parameter, from the shipped data. A parameter without a source fails the check, so a
// new route with a new parameter gets one added here.
async function paramValues() {
  const table = async (name) =>
    JSON.parse(await readFile(path.join(SITE, "data", `${name}.json`), "utf8"));
  const races = (await table("races")).filter((r) => r.season === 2027);
  const drivers = await table("drivers");
  const teams = await table("teams");
  // teamSlug in src/lib/format.ts: teams have no slug column.
  const teamSlug = (name) =>
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  return {
    round: races.map((r) => String(r.round)),
    code: drivers.map((d) => d.code),
    slug: teams.map((t) => teamSlug(t.name)),
  };
}

function expand(route, values) {
  const params = [...route.matchAll(/\$(\w+)/g)].map((m) => m[1]);
  if (params.length === 0) return [route];
  const [first] = params;
  if (!values[first])
    throw new Error(`route ${route}: no values for $${first}; add a source in paramValues()`);
  return values[first].flatMap((v) => expand(route.replace(`$${first}`, v), values));
}

// A server function behind a click is invisible to page loads, so the source is checked too: every component
// that calls useServerFn must be exported through adminOnly() (hidden in the static build) or be useSimulate.
async function serverFnUsers(dir = "src") {
  const bad = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!["src/test", "src/routes/api"].includes(file)) bad.push(...(await serverFnUsers(file)));
    } else if (/\.tsx?$/.test(file) && !file.endsWith(".functions.ts")) {
      const text = await readFile(file, "utf8");
      if (
        text.includes("useServerFn(") &&
        !text.includes("adminOnly(") &&
        file !== "src/lib/use-simulate.ts"
      )
        bad.push(file);
    }
  }
  return bad;
}
const unguarded = await serverFnUsers();
if (unguarded.length) {
  console.log(`FAIL server functions called outside adminOnly(): ${unguarded.join(", ")}`);
  process.exit(1);
}

const server = http.createServer((req, res) =>
  serve(req, res).catch(() => res.writeHead(500).end()),
);
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const origin = `http://127.0.0.1:${server.address().port}`;
const values = await paramValues();
const routes = (await routePaths()).flatMap((r) => expand(r, values));

// The nav item each page should mark active (labels from NAV in src/components/app-header.tsx). Driver and
// team pages have no item of their own.
const NAV_FOR = {
  "": "Season",
  race: "Race",
  lab: "Strategy lab",
  replay: "Replay",
  qualifying: "Qualifying",
  scoreboard: "Scoreboard",
  news: "News",
};
function activeNav(route) {
  const label = NAV_FOR[route.replace(/[?#].*/, "").split("/")[1]];
  return label ? [label] : [];
}

const browser = await chromium.launch();
const failures = [];
const checked = [];

// What a search engine or a chat app reads: the tags of a head, without running the app.
const HEAD_TAGS = {
  description: 'meta[name="description"]',
  "og:title": 'meta[property="og:title"]',
  "og:description": 'meta[property="og:description"]',
  "og:image": 'meta[property="og:image"]',
  "twitter:card": 'meta[name="twitter:card"]',
  robots: 'meta[name="robots"]',
};
const headOf = (page) =>
  page.evaluate(
    (tags) =>
      Object.fromEntries(
        Object.entries(tags).map(([name, selector]) => [
          name,
          [...new Set([...document.querySelectorAll(selector)].map((m) => m.content))],
        ]),
      ),
    HEAD_TAGS,
  );

// These show the next race or the newest one, which the file written at build time cannot name: the app's title does.
const TITLE_IN_APP = {
  "/lab": /^.+ Grand Prix strategy lab — Pitwall 2027$/,
  "/race/": /^.+ Grand Prix 2027 odds — Pitwall 2027$/,
  "/replay": /^.+ Grand Prix \d{4} replay — Pitwall 2027$/,
  "/qualifying": /^.+ Grand Prix \d{4} qualifying — Pitwall 2027$/,
};
// On these two the other tags name the race as well.
const TAGS_IN_APP = ["/lab", "/race/"];
// Where the site is served (scripts/static/pages.ts): a shared link needs the picture's full address.
const SITE_ORIGIN = process.env.SITE_ORIGIN ?? "https://pranavc225.github.io";

// Every page is a file of its own with status 200, its own title and description and a picture for shared links;
// the app then shows the same title and description.
const served = new Map();
async function checkFile(route) {
  const problems = [];
  const page = await browser.newPage({ javaScriptEnabled: false });
  try {
    return await readFileHead(page, route, problems);
  } catch (e) {
    problems.push(e.message);
    return null;
  } finally {
    await page.close();
    if (problems.length) failures.push({ route: `${route} (the file)`, problems });
  }
}
async function readFileHead(page, route, problems) {
  const res = await page.goto(`${origin}${BASE}${route.replace(/^\//, "")}`);
  if (res.status() !== 200) problems.push(`status ${res.status()}`);
  if (res.request().redirectedFrom()) problems.push(`answered with a redirect to ${res.url()}`);
  const head = { ...(await headOf(page)), title: [await page.title()] };
  for (const name of ["title", "description", "og:title", "og:description", "og:image"])
    if (head[name].length !== 1 || !head[name][0])
      problems.push(`${head[name].length} different ${name} tags in the file`);
  if (head.title[0] !== head["og:title"][0]) problems.push("og:title is not the page's title");
  if (head.description[0] !== head["og:description"][0])
    problems.push("og:description is not the page's description");
  if (head["twitter:card"].join() !== "summary_large_image")
    problems.push(`twitter:card: ${head["twitter:card"].join() || "none"}`);
  if (head.robots.length) problems.push(`robots: ${head.robots.join()}`);
  const image = head["og:image"][0];
  if (image) {
    const { pathname } = new URL(image, origin);
    if (!image.startsWith(`${SITE_ORIGIN}/`))
      problems.push(`og:image is not an address on ${SITE_ORIGIN}: ${image}`);
    const picture = await page.request.get(origin + pathname);
    if (picture.status() !== 200 || picture.headers()["content-type"] !== "image/png")
      problems.push(`og:image: ${picture.status()} for ${pathname}`);
  }
  for (const [other, title] of served)
    if (title === head.title[0]) problems.push(`same title as ${other}: ${title}`);
  served.set(route, head.title[0]);
  return head;
}

// The app keeps the file's tags it agrees with and adds its own next to those it does not.
async function sameHead(page, route, file) {
  const shown = await headOf(page);
  const title = await page.title();
  if (shown.robots.length) throw new Error(`robots: ${shown.robots.join()}`);
  const named = TITLE_IN_APP[route];
  if (named ? !named.test(title) : file && title !== file.title[0])
    throw new Error(`title: ${title}; the file says ${file?.title[0]}`);
  if (!file || TAGS_IN_APP.includes(route)) return; // without a file it is already reported
  for (const name of ["description", "og:title", "og:description"])
    if (shown[name].length !== 1 || shown[name][0] !== file[name][0])
      throw new Error(`${name}: ${shown[name].join(" | ")}; the file says ${file[name][0]}`);
}
async function check(route, act) {
  const page = await browser.newPage();
  const problems = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.origin !== origin) problems.push(`request to another host: ${req.url()}`);
    else if (url.pathname.includes("/_serverFn") || url.pathname.includes("/api/"))
      problems.push(`server call: ${url.pathname}`);
    else if (!url.pathname.startsWith(BASE))
      problems.push(`request outside ${BASE}: ${url.pathname}`);
    else if (
      ["fetch", "xhr"].includes(req.resourceType()) &&
      !url.pathname.startsWith(`${BASE}data/`)
    )
      problems.push(`data request outside ${BASE}data/: ${url.pathname}`);
  });
  page.on("response", (res) => {
    if (res.request().resourceType() !== "document" && res.status() >= 400)
      problems.push(`${res.status()} for ${new URL(res.url()).pathname}`);
  });
  page.on("requestfailed", (req) =>
    problems.push(`failed: ${req.url()} (${req.failure()?.errorText})`),
  );
  page.on("pageerror", (err) => problems.push(`page error: ${err.message}`));
  const url = `${origin}${BASE}${route.replace(/^\//, "")}`;
  page.on("console", (msg) => {
    if (msg.type() !== "error") return;
    problems.push(`console error: ${msg.text()}`);
  });
  try {
    await page.goto(url, { waitUntil: "networkidle", timeout: 30_000 });
    if (act) await act(page);
    const text = await page.locator("body").innerText();
    for (const marker of BROKEN) if (text.includes(marker)) problems.push(`page shows "${marker}"`);
    if (text.trim().length < 50) problems.push("page is empty");
    const active = await page
      .locator('nav[aria-label="Main"] a[data-status="active"]')
      .evaluateAll((links) => links.map((a) => a.textContent.trim()));
    const want = activeNav(route);
    if (active.join(" | ") !== want.join(" | "))
      problems.push(
        `active nav item: ${active.join(" | ") || "none"}, expected ${want.join(" | ") || "none"}`,
      );
    // The logo links home but is not a nav item: no "active" class, and aria-current only on the home page.
    const logo = await page.locator('header a[aria-label="Pitwall 2027 home"]').evaluate((a) => ({
      active: a.classList.contains("active"),
      current: a.getAttribute("aria-current"),
    }));
    if (logo.active) problems.push('logo link has the "active" class');
    const home = route.replace(/[?#].*/, "") === "/";
    if ((logo.current === "page") !== home)
      problems.push(
        `logo link aria-current: ${logo.current ?? "none"} on ${home ? "" : "not "}the home page`,
      );
  } catch (err) {
    problems.push(String(err.message ?? err).split("\n")[0]);
  }
  await page.close();
  checked.push(route);
  if (problems.length) failures.push({ route, problems: [...new Set(problems)] });
}

// The map numbers its corners from the first to the last, and the notes say who placed them.
async function expectCornerNumbers(page, last) {
  const labels = await page
    .getByTestId("corner-numbers")
    .filter({ visible: true })
    .locator("text")
    .allTextContents();
  if (labels[0]?.split("-")[0] !== "1" || !labels.at(-1).endsWith(`${last}`))
    throw new Error(`the map numbers the corners ${labels.join(" ") || "not at all"}`);
  await page.getByText(/^The corner numbers are not official\./).waitFor();
}

// A few at a time, each in a browser context of its own; the checks further down click and measure, one by one.
const waiting = [...routes];
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let route = waiting.shift(); route; route = waiting.shift()) {
      const file = await checkFile(route);
      await check(route, (page) => sameHead(page, route, file));
    }
  }),
);
// From one page to the next the title follows, whichever file the visit started from.
await check("/race/7#next", async (page) => {
  const before = await page.title();
  await page.getByRole("link", { name: "Scoreboard" }).first().click();
  await page.waitForURL("**/scoreboard");
  await page.waitForFunction((title) => document.title !== title, before);
  if (!(await page.title()).startsWith("Scoreboard"))
    throw new Error(`the title after a click on Scoreboard: ${await page.title()}`);
  await page.goBack();
  await page.waitForFunction((title) => document.title === title, before);
});
// An address without a file has status 404. It still loads the app, which says so unless it knows the page by
// another spelling (/driver/ham).
for (const route of ["/race/99", "/driver/XXX", "/nothing-here"]) {
  const page = await browser.newPage();
  const res = await page.goto(`${origin}${BASE}${route.slice(1)}`, { waitUntil: "networkidle" });
  const text = await page.locator("body").innerText();
  const problems = [];
  if (res.status() !== 404) problems.push(`status ${res.status()}, expected 404`);
  if (!/not found|no .*race/i.test(text)) problems.push("page does not say it was not found");
  await page.close();
  checked.push(route);
  if (problems.length) failures.push({ route, problems });
}
// Shared links carry tracking parameters or a hash; the home page must still mark Season active.
const extra = ["/?utm_source=linkedin", "/?trk=x", "/#main", "/race"];
for (const route of extra) await check(route);
// The strategy lab simulates in the browser: running it must not call a server.
await check("/lab#simulate", async (page) => {
  await page.getByRole("button", { name: "Run simulation" }).click();
  await page.getByText("Simulated odds").first().waitFor({ timeout: 15_000 });
  // The lab's own controls: a custom plan, rain and a safety car on chosen laps, then the lap chart.
  const run = page.getByRole("button", { name: "Run simulation" });
  await page.getByLabel("Rain starts on lap").fill("20");
  await page.getByLabel("Safety car on lap", { exact: true }).fill("999");
  if (!(await run.isDisabled())) throw new Error("the lab runs with a safety car after the race");
  await page.getByLabel("Safety car on lap", { exact: true }).fill("12");
  await page
    .getByLabel(/^Strategy for /)
    .first()
    .click();
  await page.getByRole("option", { name: "Custom plan" }).click();
  await page.getByLabel(/^Lap of stop 1 for /).fill("999");
  await page
    .getByRole("group", { name: /^Custom plan for / })
    .getByRole("alert")
    .waitFor();
  if (!(await run.isDisabled())) throw new Error("the lab runs with a stop after the race");
  await page.getByLabel(/^Lap of stop 1 for /).fill("8");
  await run.click();
  await page.getByTestId("lap-chart").getByText("rain from lap 20").waitFor({ timeout: 15_000 });
  // Every driver's strategies compared in several workers; the number of races in the controls is not part of it.
  await page.getByRole("button", { name: "Compare strategies" }).click();
  const best = page.getByRole("table", { name: "Best strategy per driver" });
  await best.waitFor({ timeout: 60_000 });
  const compared = await best.locator("tbody tr").count();
  const listed = await page.getByTestId(/^odds-row-/).count();
  if (compared !== listed) throw new Error(`${compared} of ${listed} drivers have a best strategy`);
  const outOfDate = page.getByText("Out of date: the settings changed after this comparison.");
  await page.getByLabel("Simulated races").click();
  await page.getByRole("option", { name: "5,000" }).click();
  if (await outOfDate.count())
    throw new Error("the number of races puts the comparison out of date");
  await page.getByLabel("Safety car on lap", { exact: true }).fill("13");
  await outOfDate.waitFor();
});
// A linked past race opens on that race, names what happens at the chosen time, and is simulated in the browser.
await check("/replay?race=2024-05", async (page) => {
  await page.getByRole("heading", { name: "Chinese Grand Prix 2024" }).waitFor();
  const player = page.getByTestId("race-player");
  await expectCornerNumbers(page, 16);
  const slider = player.getByRole("slider", { name: "Race time" });
  await slider.focus();
  for (let i = 0; i < 45; i++) await slider.press("PageUp"); // 50 seconds each
  await player.getByText("Virtual safety car", { exact: true }).waitFor();
  const car = player.locator('[data-car="VER"]');
  const before = await car.getAttribute("transform");
  await player.getByRole("button", { name: "Play" }).click();
  await page.waitForTimeout(500);
  await player.getByRole("button", { name: "Pause" }).click();
  if ((await car.getAttribute("transform")) === before) throw new Error("the cars do not move");
  const shown = page
    .getByRole("navigation", { name: "Actual or simulated race" })
    .locator('[aria-current="page"]');
  const expectShown = async (name) => {
    const names = await shown.allTextContents();
    if (names.join() !== name)
      throw new Error(`"${names.join()}" is marked as shown, not "${name}"`);
  };
  await expectShown("Actual race");
  // The other version of the race waits for Play.
  await player.getByRole("button", { name: "Play" }).click();
  await page.getByRole("link", { name: "Simulated race" }).click();
  await page
    .getByRole("heading", { name: "Actual against simulated" })
    .waitFor({ timeout: 15_000 });
  await expectShown("Simulated race");
  await player.getByText(/^Lap \d+ of 56$/).waitFor();
  await player.getByRole("button", { name: "Play" }).waitFor();
});
// A race that has no replay is not replaced by another one.
await check("/replay?race=2025-06", async (page) => {
  await page.getByText("The lap data of the 2025 Miami Grand Prix is incomplete.").waitFor();
  await page.getByRole("combobox", { name: "Race" }).getByText("Choose a race").waitFor();
});
// Two named laps: their official times, both cars moving, and the values where the pointer is.
await check("/qualifying?race=2024-08&a=LEC&b=PIA", async (page) => {
  await page.getByRole("heading", { name: "Monaco Grand Prix 2024" }).waitFor();
  const times = page.getByTestId("quali-times").getByRole("row", { name: /^Lap / });
  const text = (await times.locator("td").allTextContents()).join(" ");
  if (text !== "1:10.270 1:10.424 +0.154") throw new Error(`the lap times read "${text}"`);
  const traces = page.getByTestId("quali-traces");
  await expectCornerNumbers(page, 19);
  const axis = await traces.getByTestId("corner-axis").locator("text").allTextContents();
  if (!axis.includes("1") || !axis.at(-1).endsWith("19"))
    throw new Error(`the charts mark the corners ${axis.join(" ")}`);
  const moving = ["LEC", "PIA"].flatMap((code) => [
    page.locator(`[data-car="${code}"]`),
    traces.locator(`[data-cursor="${code}"]`),
  ]);
  const places = () => Promise.all(moving.map((g) => g.getAttribute("transform")));
  const before = await places();
  await page.getByRole("button", { name: "Play" }).click();
  await page.waitForTimeout(500);
  await page.getByRole("button", { name: "Pause" }).click();
  if ((await places()).some((place, i) => place === before[i]))
    throw new Error("the cars or their marks in the charts do not move");
  await traces.getByRole("img").hover();
  await traces.getByText(/^1,5\d\d m from the line, sector 2, time gap [+−]?\d\.\d\d s$/).waitFor();
  if ((await traces.getByText(/^\d+ km\/h, throttle \d+ %, brake (on|off)$/).count()) !== 2)
    throw new Error("the charts do not read out both drivers' values");
  await page.getByTestId("pointed-place").waitFor();
  await page.getByText("The same values as a table, every 100 m").click();
  const row = page.getByRole("row", { name: /^1,500 m / });
  const cells = (await row.locator("td").allTextContents()).join(" ");
  if (!/^\d+ \d+ % (on|off) \d+ \d+ % (on|off) [+−]?\d\.\d\d$/.test(cells))
    throw new Error(`the table's row at 1,500 m reads "${cells}"`);
});
// A lap time that was deleted is marked in the table, with the official best beside it.
await check("/qualifying?race=2023-01&a=GAS&b=VER", async (page) => {
  const times = page.getByTestId("quali-times");
  const cells = times.getByRole("row", { name: /^Lap / }).locator("td");
  const text = (await cells.allTextContents()).join(" ");
  if (text !== "1:31.818* 1:29.708 −2.110*") throw new Error(`the lap times read "${text}"`);
  await times.getByText("* Not matched to an official qualifying time.").waitFor();
  await times.getByText(/This lap time was deleted\. Official best: 1:32\.181\./).waitFor();
});
// A session or a driver that is not there is named, not replaced by another one.
await check("/qualifying?race=2025-17", async (page) => {
  await page
    .getByText(/^The 2025 Azerbaijan Grand Prix is left out: .* Pick another race from the list\.$/)
    .waitFor();
  await page.getByRole("combobox", { name: "Race" }).getByText("Choose a race").waitFor();
});
await check("/qualifying?race=2024-08&a=XXX", async (page) => {
  await page.getByText(/^XXX has no lap in this session\./).waitFor();
  await page.getByRole("combobox", { name: "First driver" }).getByText("Choose a driver").waitFor();
});
// The router reads a value that looks like a number as one.
await check("/qualifying?race=2024-08&a=44", async (page) => {
  await page.getByText(/^44 has no lap in this session\./).waitFor();
});
for (const route of ["/qualifying?race=2024", "/replay?race=2024"])
  await check(route, async (page) => {
    await page.getByRole("combobox", { name: "Race" }).getByText("Choose a race").waitFor();
  });
// Back undoes a choice made on a page instead of leaving it, and picking what is already shown adds no step.
for (const [route, group, shown, other] of [
  ["/race/1?stage=pre_season", "Prediction stage", "Pre-season", "Race week"],
  ["/race/1", "Prediction variant", "Base", "With news"],
  ["/scoreboard?stage=post_quali", "Prediction stage", "Post-quali", "Race week"],
  ["/scoreboard", "Scored outcome", "Race win", "Podium"],
  ["/replay?race=2024-05", "Actual or simulated race", "Actual race", "Simulated race"],
])
  await check(route, async (page) => {
    const choices = page.getByRole("navigation", { name: group });
    const expectChosen = (name) =>
      choices
        .locator('[aria-current="page"]')
        .getByText(name, { exact: true })
        .waitFor({ timeout: 5_000 })
        .catch(() => {
          throw new Error(`"${name}" is not the choice shown under "${group}"`);
        });
    await expectChosen(shown);
    const steps = await page.evaluate(() => history.length);
    await choices.getByRole("link", { name: shown, exact: true }).click();
    await choices.getByRole("link", { name: other, exact: true }).click();
    await expectChosen(other);
    await page.goBack();
    await expectChosen(shown);
    const added = (await page.evaluate(() => history.length)) - steps;
    if (added !== 1)
      throw new Error(`${added} steps in the history for one choice under "${group}"`);
  });
// The lab's setup is in the address: it opens as given, follows the controls, and Back returns to it.
await check(
  "/lab?round=14&stage=pre_season&cars=NOR_0S-20H.VER_undercut&rain=80&rainlap=12",
  async (page) => {
    const strategy = (driver) => page.getByRole("combobox", { name: `Strategy for ${driver}` });
    const rainFrom = page.locator("#rain-from");
    const expectSetup = async (lap) => {
      await strategy("Lando Norris").getByText("Custom plan").waitFor();
      await strategy("Max Verstappen").getByText("Undercut").waitFor();
      if ((await rainFrom.inputValue()) !== lap)
        throw new Error(`the rain does not start on ${lap}`);
    };
    const inAddress = (wanted) =>
      page
        .waitForURL((url) => url.search === wanted, { timeout: 5_000 })
        .catch(() => {
          throw new Error(`the address has ${new URL(page.url()).search}, not ${wanted}`);
        });
    const changed = "?round=14&stage=pre_season&cars=NOR_0S-20H.VER_undercut&rain=80&rainlap=15";
    await expectSetup("12");
    const steps = await page.evaluate(() => history.length);
    await rainFrom.fill("15");
    await inAddress(changed);
    await expectSetup("15");
    if ((await page.evaluate(() => history.length)) !== steps)
      throw new Error("a change of the setup added a step to the history");
    await page.getByRole("combobox", { name: "Race", exact: true }).click();
    await page.getByRole("option", { name: /^R15 / }).click();
    await inAddress("?stage=pre_season&round=15");
    await strategy("Max Verstappen").getByText("Standard").waitFor();
    await page.goBack();
    await inAddress(changed);
    await expectSetup("15");
    await page.getByRole("button", { name: "Reset" }).click();
    await inAddress("?round=14&stage=pre_season");
  },
);
await check("/lab", async (page) => {
  await page.locator("#rain-from").fill("9");
  await page.waitForURL(/\/lab\?round=\d+&stage=\w+&rainlap=9$/, { timeout: 5_000 });
});
// The news filter is in the address: it opens as given, and Back undoes one choice at a time.
await check("/news?team=ferrari&type=upgrade", async (page) => {
  const inAddress = (wanted) =>
    page
      .waitForURL((url) => url.search === wanted, { timeout: 5_000 })
      .catch(() => {
        throw new Error(`the address has ${new URL(page.url()).search}, not ${wanted}`);
      });
  const teams = async () =>
    (await page.locator("section h2").allTextContents()).map((t) => t.trim());
  if ((await teams()).join() !== "Ferrari") throw new Error(`it shows ${await teams()}`);
  await page.getByRole("combobox", { name: "Type" }).click();
  await page.getByRole("option", { name: "All types" }).click();
  await inAddress("?team=ferrari");
  await page.getByRole("combobox", { name: "Team" }).click();
  await page.getByRole("option", { name: "All teams" }).click();
  await inAddress("");
  if ((await teams()).length < 10) throw new Error(`without a filter it shows ${await teams()}`);
  await page.goBack();
  await inAddress("?team=ferrari");
  await page.goBack();
  await inAddress("?team=ferrari&type=upgrade");
  if ((await teams()).join() !== "Ferrari") throw new Error(`Back shows ${await teams()}`);
});
await check("/news?team=brawn", async (page) => {
  await page.getByText("No news matches this filter").waitFor();
  await page.getByRole("link", { name: "Clear filter" }).click();
  await page.locator("section h2").first().waitFor();
});

await browser.close();
server.close();
const counts = new Map();
for (const r of routes) {
  const kind = r.split("/").length > 2 && r.split("/")[2] ? `/${r.split("/")[1]}/…` : r;
  counts.set(kind, (counts.get(kind) ?? 0) + 1);
}
const kinds = [...counts].map(([k, n]) => (n > 1 ? `${k} (${n})` : k));
console.log(
  `checked ${checked.length} page loads under ${BASE}: ${kinds.join(", ")}, ${extra.join(", ")}, lab simulation, race replay, qualifying comparison`,
);
for (const f of failures) console.log(`FAIL ${f.route}\n  ${f.problems.join("\n  ")}`);
if (failures.length) {
  console.log(`${failures.length} checks failed`);
  process.exit(1);
}
console.log("all pages rendered with no server calls and no requests outside the site");
