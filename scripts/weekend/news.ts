// Stores one race weekend's news for the static site: reads free F1 news feeds and has a language model label the
// stories about each team. Runs in the dev container:
//   docker compose run --rm dev bun scripts/weekend/news.ts --round N [--dry-run] [--now TIME]
// The model is any service that speaks the OpenAI chat API, set in .env.local (.env.example says how); bun reads that
// file by itself. Without it this stores nothing and exits 78. New stories are added to those the round has, and a
// story another round has stays there. A --dry-run asks the model too.
import { exportFiles } from "../../src/lib/data/export-files";
import { fetchStories, recentStories } from "../../src/lib/data/news-feeds";
import { classifier, collectNews, fieldInOrder, newsConfig } from "../../src/lib/data/weekend-news";
import { STORE_PATHS } from "../../src/lib/data/weekend-store";
import { readWeekendFolders, type NewsFile } from "../../src/lib/data/weekends";
import { skipExistingNews } from "../../src/lib/news-core";
import type { NewsHelp } from "../../src/lib/news-gains";
import { main, NOT_SET_UP, readRun, SEASON, storedFiles, storeMade, timesBeforeRace } from "./run";

const { refuse, ...run } = readRun("news.ts --round N [--dry-run] [--now TIME]");
if (run.files.length > 0) refuse(`${run.files.join(" ")}: takes no files`);

await main(async () => {
  const config = newsConfig(process.env);
  if ("problem" in config) {
    console.error(
      `no news: ${config.problem}; it belongs in .env.local, and .env.example says how`,
    );
    process.exit(NOT_SET_UP);
  }
  const { qualifying } = timesBeforeRace(run, "news");

  // The site's tables as the stored files make them, this round's news and that of all others included.
  const { tables } = exportFiles(STORE_PATHS);
  const race = tables.races.find((r) => r.season === SEASON && r.round === run.round);
  const circuit = tables.circuits.find((c) => c.id === race?.circuit_id);
  if (!race || !circuit) throw new Error(`no race for ${SEASON} round ${run.round}`);

  const warn = (message: string) => console.error(`warning: ${message}`);
  const leftOut = readWeekendFolders(STORE_PATHS.weekends).flatMap(
    ({ files }) => (files["news"] as NewsFile | undefined)?.left_out ?? [],
  );
  const { rows, left_out } = await collectNews({
    race: {
      id: race.id,
      name: race.name,
      circuit: circuit.name,
      race_date: race.race_date,
      qualifying,
    },
    teams: tables.teams.map(({ id, name }) => ({
      id,
      name,
      drivers: tables.drivers.filter((d) => d.team_id === id && !d.is_reserve),
    })),
    stories: recentStories(await fetchStories(fetch, warn), run.now),
    stored: [...tables.news_events, ...leftOut],
    now: run.now,
    ask: classifier(config),
    warn,
    field: fieldInOrder(tables, race.id),
  });
  if (rows.length === 0) console.log("no new stories");
  const gainer = (g: NewsHelp) =>
    g.driver_id
      ? tables.drivers.find((d) => d.id === g.driver_id)?.code
      : tables.teams.find((t) => t.id === g.team_id)?.name;
  for (const row of rows)
    console.log(
      `${tables.teams.find((t) => t.id === row.team_id)?.name}: ` +
        `${row.type}, ${row.size}, ${row.direction}: ${row.headline}` +
        (row.helps ? ` (helps ${row.helps.map(gainer).join(", ")})` : ""),
    );
  // Read only now: another run may have stored some while the model was answering.
  const before = storedFiles(run.round)["news"] as NewsFile | undefined;
  const add = <T extends { team_id: string; source_url: string }>(old: T[] = [], made: T[]) => [
    ...old,
    ...skipExistingNews(made, old).fresh,
  ];
  storeMade(run, {
    news: {
      fetched_at: run.now.toISOString(),
      left_out: add(before?.left_out, left_out),
      rows: add(before?.rows, rows),
    },
  });
});
