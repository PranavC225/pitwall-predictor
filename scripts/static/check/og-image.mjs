// Draws the picture of shared links, public/og.png: the name and a circuit outline, and no odds, which would go stale.
// Run in the e2e container after a change of the design, and commit the result:
//   docker compose run --rm e2e node scripts/static/check/og-image.mjs
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const WIDTH = 1200;
const HEIGHT = 630;
const CIRCUIT = "Suzuka Circuit";

const circuits = JSON.parse(await readFile("public/data/circuits.json", "utf8"));
const points = circuits
  .find((c) => c.name === CIRCUIT)
  .outline_points.split(" ")
  .map((p) => p.split(",").map(Number));
const [xs, ys] = [0, 1].map((i) => points.map((p) => p[i]));
const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
const line = (from, to) =>
  points
    .slice(from, to)
    .map((p) => p.join(","))
    .join(" ");

const html = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="fonts/fonts.css"><style>
  * { margin: 0; box-sizing: border-box }
  body { width: ${WIDTH}px; height: ${HEIGHT}px; padding: 72px; background: oklch(0.155 0.006 255); color: oklch(0.93 0.004 255);
    display: grid; grid-template-columns: 560px 1fr; gap: 48px; align-items: center; font-family: "IBM Plex Sans" }
  .logo { width: 84px; display: block; margin-bottom: 36px }
  h1 { font: 700 112px/0.95 "Saira Condensed"; text-transform: uppercase; letter-spacing: 0.01em }
  h1 span { color: #ff8000 }
  h2 { font: 600 46px/1.1 "Saira Condensed"; margin-top: 24px }
  p { font-size: 27px; line-height: 1.4; color: oklch(0.72 0.012 255); margin-top: 18px }
  .track { width: 100%; height: 440px; overflow: visible; fill: none; stroke-linejoin: round; stroke-linecap: round }
</style>
<div>
  <img class="logo" src="favicon.svg">
  <h1>Pitwall <span>2027</span></h1>
  <h2>F1 race predictions</h2>
  <p>Win and podium odds for every race, a strategy lab and race replays</p>
</div>
<svg class="track" viewBox="${box[0]} ${box[1]} ${box[2] - box[0]} ${box[3] - box[1]}">
  <polygon points="${line(0)}" stroke="oklch(0.93 0.004 255)" stroke-width="2.4"/>
  <polyline points="${line(0, Math.round(points.length * 0.22))}" stroke="#ff8000" stroke-width="2.4"/>
</svg>`;

// The page is opened as a file in public/, so its fonts and logo load.
const file = path.resolve("public/og-image.tmp.html");
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: WIDTH, height: HEIGHT } });
await page.route(`file://${file}`, (route) =>
  route.fulfill({ contentType: "text/html", body: html }),
);
await page.goto(`file://${file}`, { waitUntil: "load" });
await page.evaluate(() => document.fonts.ready);
await writeFile("public/og.png", await page.screenshot());
await browser.close();
