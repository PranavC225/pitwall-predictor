// Says what auto.sh has to do now: one "<job> <round>" per line, in the order to do it (src/lib/data/due.ts). Changes
// nothing. With --late it says which races start before long and have no post_quali odds, with --outlook which later
// races need new odds because of the latest result, with --awaited which races' missing result the next race's odds
// still wait for: one round number per line. With --next it prints when the next odds or result after a session are due
// (nothing if that is more than a day away), for the run that waits for it.
// Runs in the dev container:
//   docker compose run --rm dev bun scripts/weekend/due.ts [--late | --outlook | --awaited | --next] [--now TIME]
import { existsSync, readFileSync } from "node:fs";
import {
  awaitedResults,
  due,
  nextLook,
  outlookRounds,
  parseRuns,
  withoutOdds,
  type DueInput,
  type Job,
} from "../../src/lib/data/due";
import { parseSchedule } from "../../src/lib/data/schedule";
import { newsConfig } from "../../src/lib/data/weekend-news";
import { STORE_PATHS } from "../../src/lib/data/weekend-store";
import { madeFrom, readWeekendFolders, resultsMark, weekendDir } from "../../src/lib/data/weekends";
import { main, readDue, SEASON } from "./run";

/** auto.sh writes this one. */
const RUNS = ".weekend-runs.local";

/** The pages' files lie in folders of their own, each with an index of the rounds it shows and leaves out. */
const PAGE_INDEX: Partial<Record<Job, string>> = {
  quali_laps: "public/data/quali/index.json",
  replay: "data/replay/index.json",
};
type PageIndex = Record<"races" | "left_out", { season: number; round: number }[]>;

/** This season's rounds in a page's index. */
function listed(file: string): Set<number> {
  if (!existsSync(file)) return new Set();
  const { races, left_out }: PageIndex = JSON.parse(readFileSync(file, "utf8"));
  return new Set([...races, ...left_out].filter((r) => r.season === SEASON).map((r) => r.round));
}

const ROUNDS = { late: withoutOdds, outlook: outlookRounds, awaited: awaitedResults };

const { now, which } = readDue("due.ts [--late | --outlook | --awaited | --next] [--now TIME]");

await main(() => {
  const { rounds } = parseSchedule(JSON.parse(readFileSync(STORE_PATHS.schedule, "utf8")));
  const weekends = readWeekendFolders(STORE_PATHS.weekends);
  const mark = resultsMark(weekends);
  const folders = new Map(weekends.map(({ dir, files }) => [dir, files]));
  const pages = new Map(Object.entries(PAGE_INDEX).map(([job, file]) => [job, listed(file)]));
  const stored: DueInput["stored"] = (job, round) => {
    const page = pages.get(job);
    if (page) return page.has(round);
    const files = folders.get(weekendDir(SEASON, round)) ?? {};
    return job === "outlook" ? madeFrom(files[job]) === mark : job in files;
  };
  if (which && which !== "next") {
    for (const round of ROUNDS[which]({ rounds, stored, now })) console.log(round);
    return;
  }
  const lastRun = parseRuns(existsSync(RUNS) ? readFileSync(RUNS, "utf8") : "", now);
  if (which === "next") {
    const next = nextLook({ rounds, stored, lastRun, now });
    if (next) console.log(next.toISOString());
    return;
  }
  const jobs = due({ rounds, stored, lastRun, now });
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
