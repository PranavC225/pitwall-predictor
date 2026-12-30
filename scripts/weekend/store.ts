// Stores one race weekend's new files for the static site: checks them, then writes data/weekends/<season>-<round>/,
// data/sim/ and the tables in public/data/ that change (src/lib/data/weekend-store.ts). The race-weekend scripts run
// it; by hand, in the dev container:
//   docker compose run --rm dev bun scripts/weekend/store.ts --round N [--dry-run] [--now TIME] <name>=<file>...
// where a name is race_week, post_quali, results, news, weather, or sim (the simulator settings of the odds given).
import { parseArgs } from "node:util";
import { STORE_PATHS, storeWeekend } from "../../src/lib/data/weekend-store";
import { WEEKEND_FILES, type WeekendFile } from "../../src/lib/data/weekends";

const usage = (why: string): never => {
  console.error(
    `${why}\nusage: store.ts --round N [--dry-run] [--now TIME] <name>=<file>... ` +
      `with a name of ${[...WEEKEND_FILES, "sim"].join(", ")}`,
  );
  process.exit(2);
};

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    round: { type: "string" },
    now: { type: "string" },
    "dry-run": { type: "boolean", default: false },
  },
});
const round = Number(args.round);
if (!Number.isInteger(round) || round < 1) usage("--round needs a round number");
const now = args.now ? new Date(args.now) : new Date();
if (Number.isNaN(now.getTime())) usage(`--now ${args.now} is not a time`);
if (positionals.length === 0) usage("no files");

const files: Partial<Record<WeekendFile, string>> = {};
let sim: string | undefined;
for (const p of positionals) {
  const [name = "", file] = p.split("=", 2);
  if (!file) usage(`${p}: not <name>=<file>`);
  else if (name === "sim") sim = file;
  else if ((WEEKEND_FILES as readonly string[]).includes(name)) files[name as WeekendFile] = file;
  else usage(`${name}: not a file of a race weekend`);
}

const dryRun = args["dry-run"];
try {
  const { changed } = storeWeekend({
    season: 2027,
    round,
    files,
    ...(sim ? { sim } : {}),
    now,
    dryRun,
    paths: STORE_PATHS,
  });
  if (changed.length === 0) console.log("no change");
  for (const file of changed) console.log(`${dryRun ? "would write" : "wrote"} ${file}`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
