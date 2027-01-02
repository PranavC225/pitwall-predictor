// Writes public/data/<table>.json for the static site (docs/MIGRATION.md, step 4): the app's tables from a backup,
// with the predictions replaced by the model's publish output and the news odds and scores the app derives from
// them, and the circuits' outlines drawn from data/tracks/ (step 5). The race weekends' files in data/weekends/
// (odds of the later stages, results, news, weather) are always added. Runs in the dev container:
//   docker compose run --rm dev bun scripts/static/export-data.ts \
//     --backup data/app-export/2026-12-18 --requests data/model-requests/pre_season --stage pre_season
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { EXPORT_PATHS, exportFiles } from "../../src/lib/data/export-files";

const { values: args } = parseArgs({
  options: {
    backup: { type: "string" },
    requests: { type: "string" },
    stage: { type: "string" },
    weekends: { type: "string" },
    tracks: { type: "string", default: EXPORT_PATHS.tracks },
    out: { type: "string", default: EXPORT_PATHS.out },
  },
});
if (!args.backup || !args.requests || !args.stage) {
  console.error(
    "usage: export-data.ts --backup <dir> --requests <dir> --stage <stage> " +
      "[--weekends data/weekends] [--out public/data]",
  );
  process.exit(2);
}

// No data/weekends/ is a season not started yet; a folder named on the command line must be there.
if (args.weekends && !existsSync(args.weekends)) {
  console.error(`no weekends folder ${args.weekends}`);
  process.exit(2);
}
const { files, tables, requests, weekends, skipped } = exportFiles({
  backup: args.backup,
  requests: args.requests,
  stage: args.stage,
  weekends: args.weekends ?? EXPORT_PATHS.weekends,
  tracks: args.tracks,
  calendar: EXPORT_PATHS.calendar,
  climate: EXPORT_PATHS.climate,
});
for (const s of skipped) console.log(`skip ${s}`);
mkdirSync(args.out, { recursive: true });
for (const [name, text] of files) writeFileSync(path.join(args.out, name), text);
const count = (v: string) => tables.predictions.filter((p) => p.variant === v).length;
console.log(
  `${requests.length} requests (${requests[0]?.model_version}) and ${weekends.length} race weekends -> ` +
    `${args.out}: ` +
    `${count("base")} base and ${count("news")} news predictions, ` +
    `${tables.prediction_factors.length} factors, ${tables.scores.length} scores`,
);
