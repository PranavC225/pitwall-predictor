// Stores one race weekend's new files for the static site: checks them, then writes data/weekends/<season>-<round>/,
// data/sim/ and the tables in public/data/ that change (src/lib/data/weekend-store.ts). The race-weekend scripts run
// it; by hand, in the dev container:
//   docker compose run --rm dev bun scripts/weekend/store.ts --round N [--dry-run] [--now TIME] <name>=<file>...
// where a name is race_week, post_quali, results, news, weather, or sim (the simulator settings of the odds given).
import { WEEKEND_FILES, type WeekendFile } from "../../src/lib/data/weekends";
import { main, readRun, storeFiles } from "./run";

const { refuse, ...run } = readRun(
  "store.ts --round N [--dry-run] [--now TIME] <name>=<file>... " +
    `with a name of ${[...WEEKEND_FILES, "sim"].join(", ")}`,
);
if (run.files.length === 0) refuse("no files");

const files: Partial<Record<WeekendFile, string>> = {};
let sim: string | undefined;
for (const p of run.files) {
  const [name = "", file] = p.split("=", 2);
  if (!file) refuse(`${p}: not <name>=<file>`);
  else if (name === "sim") sim = file;
  else if ((WEEKEND_FILES as readonly string[]).includes(name)) files[name as WeekendFile] = file;
  else refuse(`${name}: not a file of a race weekend`);
}
await main(() => storeFiles(run, files, sim));
