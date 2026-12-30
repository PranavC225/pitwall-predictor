// Stores one race weekend's news for the static site: reads free F1 news feeds and has a language model label the
// stories about each team. Runs in the dev container:
//   docker compose run --rm dev bun scripts/weekend/news.ts --round N [--dry-run] [--now TIME]
// The model is any service that speaks the OpenAI chat API, set in .env.local (.env.example says how); bun reads that
// file by itself. Without it this stores nothing and exits 78. New stories are added to those the round has, and a
// story another round has stays there. A --dry-run asks the model too.
import { readFileSync } from "node:fs";
import { exportFiles } from "../../src/lib/data/export-files";
import { fetchStories, recentStories } from "../../src/lib/data/news-feeds";
import { parseSchedule, timesOf } from "../../src/lib/data/schedule";
import { classifier, collectNews, newsConfig } from "../../src/lib/data/weekend-news";
import { hasStarted, STORE_PATHS } from "../../src/lib/data/weekend-store";
import { readWeekendFolders, weekendDir, type NewsFile } from "../../src/lib/data/weekends";
import { main, NOT_SET_UP, readRun, SEASON, storeMade } from "./run";

const { refuse, ...run } = readRun("news.ts --round N [--dry-run] [--now TIME]");
if (run.files.length > 0) refuse(`${run.files.join(" ")}: takes no files`);

await main(async () => {
  const config = newsConfig(process.env);
  if ("missing" in config) {
    console.error(
      `no news: ${config.missing.join(", ")} not set; copy .env.example to .env.local and fill it in`,
    );
    process.exit(NOT_SET_UP);
  }
  const schedule = parseSchedule(JSON.parse(readFileSync(STORE_PATHS.schedule, "utf8")));
  const times = timesOf(schedule, SEASON, run.round);
  const dir = weekendDir(SEASON, run.round);
  const files = readWeekendFolders(STORE_PATHS.weekends).find((f) => f.dir === dir)?.files ?? {};
  // storeWeekend refuses it too, but only after all the questions.
  if (hasStarted(files, times, run.now))
    throw new Error(
      `round ${run.round} has started (${times.race}): its news can no longer change`,
    );

  // The site's tables as the stored files make them, this round's news and that of all others included.
  const { tables } = exportFiles(STORE_PATHS);
  const race = tables.races.find((r) => r.season === SEASON && r.round === run.round);
  const circuit = tables.circuits.find((c) => c.id === race?.circuit_id);
  if (!race || !circuit) throw new Error(`no race for ${SEASON} round ${run.round}`);

  const warn = (message: string) => console.error(`warning: ${message}`);
  const rows = await collectNews({
    race: { id: race.id, name: race.name, circuit: circuit.name, race_date: race.race_date },
    teams: tables.teams.map(({ id, name }) => ({
      id,
      name,
      drivers: tables.drivers.filter((d) => d.team_id === id && !d.is_reserve),
    })),
    stories: recentStories(await fetchStories(fetch, warn), run.now),
    stored: tables.news_events,
    now: run.now,
    ask: classifier(config),
    warn,
  });
  if (rows.length === 0) console.log("no new stories");
  for (const row of rows)
    console.log(
      `${tables.teams.find((t) => t.id === row.team_id)?.name}: ` +
        `${row.type}, ${row.size}, ${row.direction}: ${row.headline}`,
    );
  const before = (files["news"] as NewsFile | undefined)?.rows ?? [];
  storeMade(run, { news: { fetched_at: run.now.toISOString(), rows: [...before, ...rows] } });
});
