// Writes public/data/<table>.json for the static site (docs/MIGRATION.md, step 4): the app's tables from a backup,
// with the predictions replaced by the model's publish output and the news odds and scores the app derives from
// them, and the circuits' outlines drawn from data/tracks/ (step 5). The race weekends' files in data/weekends/
// (odds of the later stages, results, news, weather) are always added. Runs in the dev container:
//   docker compose run --rm dev bun scripts/static/export-data.ts \
//     --backup data/app-export/2026-12-18 --requests data/model-requests/pre_season --stage pre_season
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  applyModelRequests,
  withTracks,
  type ExportTables,
  type ModelRequest,
} from "../../src/lib/data/export";
import { STATIC_TABLES } from "../../src/lib/data/static";
import { readWeekends } from "../../src/lib/data/weekends";
import type { Track } from "../../src/lib/tracks";

const { values: args } = parseArgs({
  options: {
    backup: { type: "string" },
    requests: { type: "string" },
    stage: { type: "string" },
    weekends: { type: "string" },
    tracks: { type: "string", default: "data/tracks" },
    out: { type: "string", default: "public/data" },
  },
});
if (!args.backup || !args.requests || !args.stage) {
  console.error(
    "usage: export-data.ts --backup <dir> --requests <dir> --stage <stage> " +
      "[--weekends data/weekends] [--out public/data]",
  );
  process.exit(2);
}

const read = (dir: string, name: string) => JSON.parse(readFileSync(path.join(dir, name), "utf8"));
const backup = Object.fromEntries(
  STATIC_TABLES.map((t) => [t, read(args.backup as string, `${t}.json`)]),
) as ExportTables;
const odds = read(args.backup, "odds.json");

const requests: ModelRequest[] = [];
for (const name of readdirSync(args.requests)
  .filter((n) => n.endsWith(".json"))
  .sort()) {
  const req = read(args.requests, name) as ModelRequest;
  if (req.stage !== args.stage) {
    console.log(`skip ${name}: stage ${req.stage}`);
    continue;
  }
  requests.push(req);
}

// No data/weekends/ is a season not started yet; a folder named on the command line must be there.
if (args.weekends && !existsSync(args.weekends)) {
  console.error(`no weekends folder ${args.weekends}`);
  process.exit(2);
}
const weekends = readWeekends(args.weekends ?? "data/weekends", backup);
const tables = applyModelRequests(backup, odds, requests, weekends);
const tracks = new Map<string, Track>(
  tables.circuits.map((c) => [c.slug, read(args.tracks as string, `${c.slug}.json`) as Track]),
);
tables.circuits = withTracks(tables.circuits, tracks);
mkdirSync(args.out, { recursive: true });
for (const t of STATIC_TABLES)
  writeFileSync(path.join(args.out, `${t}.json`), JSON.stringify(tables[t]) + "\n");
const count = (v: string) => tables.predictions.filter((p) => p.variant === v).length;
console.log(
  `${requests.length} requests (${requests[0]?.model_version}) and ${weekends.length} race weekends -> ` +
    `${args.out}: ` +
    `${count("base")} base and ${count("news")} news predictions, ` +
    `${tables.prediction_factors.length} factors, ${tables.scores.length} scores`,
);
