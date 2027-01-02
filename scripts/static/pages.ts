// Writes a file for every page of the static site from the built shell, called by build.sh:
//   STATIC_BASE=/pitwall-predictor/ bun scripts/static/pages.ts dist/client
// SITE_ORIGIN: where the site is served (default GitHub Pages); link previews need the picture's full address.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pageFiles, pageHtml, PICTURE } from "@/lib/page-files";

const out = process.argv[2];
if (!out) throw new Error("usage: bun scripts/static/pages.ts <build folder>");
const origin = process.env.SITE_ORIGIN ?? "https://pranavc225.github.io";
const base = process.env.STATIC_BASE ?? "/";

const table = async (name: string) =>
  JSON.parse(await readFile(path.join(out, "data", `${name}.json`), "utf8"));
const shell = await readFile(path.join(out, "_shell.html"), "utf8");
const files = pageFiles({
  races: await table("races"),
  drivers: await table("drivers"),
  teams: await table("teams"),
});
for (const { file, meta } of files) {
  const target = path.join(out, file);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, pageHtml(shell, meta, `${origin}${base}${PICTURE.file}`));
}
console.log(`${files.length} page files`);
