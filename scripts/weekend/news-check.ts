// Asks the news model of .env.local about one made-up story and says whether news.ts could use the answer. Stores
// nothing. Exits 1 when it could not, 78 when there is no key:
//   docker compose run --rm dev bun scripts/weekend/news-check.ts
import { classifier, newsConfig } from "../../src/lib/data/weekend-news";
import { checkAsk } from "../../src/lib/data/weekend-news-check";
import { main, NOT_SET_UP } from "./run";

await main(async () => {
  const config = newsConfig(process.env);
  if ("problem" in config) {
    console.error(`no news: ${config.problem}`);
    process.exit(NOT_SET_UP);
  }
  console.log(`${config.model} works: ${await checkAsk(classifier(config))}`);
});
