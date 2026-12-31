// Stores new odds for later races, made after round N's result: checks them, then writes each race's
// data/weekends/<season>-<round>/outlook.json, its settings in data/sim/ and the tables in public/data/ that change
// (src/lib/data/weekend-store.ts). It takes the files the model wrote. after-result.sh runs it; by hand, in the dev
// container:
//   docker compose run --rm dev bun scripts/weekend/outlook.ts --round N [--dry-run] [--now TIME] <later round>...
import { STORE_PATHS, storeOutlooks } from "../../src/lib/data/weekend-store";
import { latestResult, main, readRun, sayChanged, SEASON, storedFiles, storeTime } from "./run";

const OUT = "actors/f1-model/out";

const { refuse, ...run } = readRun(
  "outlook.ts --round N [--dry-run] [--now TIME] <later round>...",
);
const rounds = run.files.map(Number);
if (rounds.length === 0 || !rounds.every((r) => Number.isInteger(r) && r > run.round))
  refuse(`needs the rounds after ${run.round} to store odds for`);

await main(() => {
  if (!("results" in storedFiles(run.round)))
    throw new Error(`round ${run.round} has no result on the site`);
  if (latestResult() > run.round)
    throw new Error(`round ${latestResult()} has a result too: these odds are for after that one`);
  const { changed, tooLate } = storeOutlooks({
    season: SEASON,
    outlooks: rounds.map((round) => ({
      round,
      request: `${OUT}/requests/${SEASON}-${round}-race_week.json`,
      sim: `${OUT}/sim/${SEASON}-${round}-race_week.json`,
    })),
    now: storeTime(run),
    dryRun: run.dryRun,
    paths: STORE_PATHS,
  });
  for (const round of tooLate)
    console.log(`left out round ${round}: its race week has begun, and brings its own odds`);
  sayChanged(run, changed);
});
