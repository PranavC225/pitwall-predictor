// Says what auto.sh has to do now: one "<job> <round>" per line, in the order to do it (src/lib/data/due.ts). Changes
// nothing. Runs in the dev container:
//   docker compose run --rm dev bun scripts/weekend/due.ts [--now TIME]
import { existsSync, readFileSync } from "node:fs";
import { due, parseRuns } from "../../src/lib/data/due";
import { parseSchedule } from "../../src/lib/data/schedule";
import { newsConfig } from "../../src/lib/data/weekend-news";
import { STORE_PATHS } from "../../src/lib/data/weekend-store";
import { readWeekendFolders, weekendDir } from "../../src/lib/data/weekends";
import { main, readNow, SEASON } from "./run";

/** auto.sh writes this one. */
const RUNS = ".weekend-runs.local";

const now = readNow("due.ts [--now TIME]");

await main(() => {
  const { rounds } = parseSchedule(JSON.parse(readFileSync(STORE_PATHS.schedule, "utf8")));
  const folders = new Map(
    readWeekendFolders(STORE_PATHS.weekends).map(({ dir, files }) => [dir, files]),
  );
  const jobs = due({
    rounds,
    stored: (job, round) => job in (folders.get(weekendDir(SEASON, round)) ?? {}),
    lastRun: parseRuns(existsSync(RUNS) ? readFileSync(RUNS, "utf8") : "", now),
    now,
  });
  const news = newsConfig(process.env);
  const noNews = "problem" in news && jobs.some(({ job }) => job === "news");
  if (noNews)
    console.error(`no news: ${news.problem}; it belongs in .env.local, and .env.example says how`);
  for (const { round, race, source } of rounds)
    if (source !== "jolpica" && jobs.some((j) => j.round === round))
      console.error(`warning: round ${round}'s start, ${race}, is an estimate (${source})`);
  for (const { job, round } of jobs)
    if (!(noNews && job === "news")) console.log(`${job} ${round}`);
});
