# Pitwall 2027

Pitwall gives win and podium odds for every driver at each of the 24 Grands Prix of the 2027 Formula 1 season. Each race has odds at three stages: pre-season, race week and after qualifying. From the season's third result on, each result also gives all later races new odds. Each driver's odds come with the factors behind them. A strategy lab reruns a race with other tyre strategies, rain and safety-car chances. A scoreboard shows how the model's odds compare with simple baselines once races are run.

Live site: https://pranavc225.github.io/pitwall-predictor/

## Architecture

- **Static site on GitHub Pages.** The React app (TanStack Start, built in SPA mode) reads JSON files from `public/data/` and runs the strategy lab's race simulations in a Web Worker in the browser. It makes no server calls. `.github/workflows/pages.yml` runs the tests, builds the site, checks every route in headless Chromium and deploys it on every push to `main`.
- **Collector and model on GitHub Actions.** `actors/f1-collector` (Python) downloads race data from OpenF1 and Jolpica for 2018–2026. `actors/f1-model` (Python, logistic regression) trains on it and writes one request per race. `.github/workflows/preseason.yml`, run by hand, does both. It then turns the requests into `public/data/`, using the same rules as the app's database functions. It commits the result only if the odds changed.
- **Race weekends by script.** `scripts/weekend/auto.sh` works out from the calendar what is due: race-week odds, odds after qualifying, weather, news, results, or, from the season's third result on, new odds for all later races. Between race weekends it collects the news once a day. It makes the files, runs the tests, commits and pushes, which deploys the site. `.github/workflows/race-weekend.yml` runs it on GitHub every hour, and it does nothing when nothing is due. GitHub starts those runs hours late, so in a race weekend a run waits for the next session's data and then starts another one. You can also run it by hand (`docs/RUNBOOK.md`).
- **Lovable site as fallback.** The same codebase also builds the original Lovable app, backed by Supabase (`VITE_DATA_SOURCE=supabase`, the default). The static build sets `VITE_DATA_SOURCE=static`. One data layer (`src/lib/data/`) serves both, so the pages are the same code.

`docs/SPEC.md` has the product spec, and `docs/MIGRATION.md` the move to the static site.

## Backtest results

From `reports/backtest.md`. The model is an L2 logistic regression. It was developed walk-forward on 2023–2025 (70 races, each predicted by a model trained only on earlier races). It was then scored once on the 2026 season (23 races), which was held out during development. The numbers below are mean Brier scores per race on 2026; lower is better.

| Stage | Baseline | Win: model / baseline | Podium: model / baseline |
| --- | --- | --- | --- |
| Pre-season | Championship order | 0.0371 / 0.0364 | 0.0825 / 0.0876 |
| Race week | Championship order | 0.0369 / 0.0364 | 0.0823 / 0.0876 |
| After qualifying | Starting grid | 0.0252 / 0.0256 | 0.0684 / 0.0681 |

Uniform odds (1/N win, 3/N podium) score 0.0434 and 0.1178.

- **Before qualifying, the model beats the championship order on podium odds.** It is slightly worse on win odds: its win Brier is 0.0371 against 0.0364 pre-season. Win log-loss is about even, at 0.1245 against 0.1253.
- **After qualifying, it ties the grid.** It is a little better on win odds and a little worse on podium odds. Once the grid is known, the model adds almost nothing to it.
- **LightGBM, run as a comparison with the same features, scored better on 2026 at every stage.** For example, its pre-season podium Brier is 0.0793. The logistic regression scored better on the development seasons (2023–2025), so it stays the default. Both had been scored on 2026 once before that comparison was made.

The scoreboard page shows these numbers under "Tested on the 2026 season", apart from the live 2027 scores.

The report also covers the protocol, calibration, season openers, feature coverage, the feature rounds tried and the leakage checks.

## Running it

Everything runs in Docker; nothing is installed on the host.

```sh
# The app
docker compose run --rm dev bun install --frozen-lockfile
docker compose run --rm dev bun run test       # unit tests
docker compose up dev                          # Lovable/Supabase mode on http://localhost:8080 (needs .env)
sh scripts/static/check.sh                     # static build into dist/client/, then the route check in headless Chromium

# Data collector and model (each in its own folder)
cd actors/f1-collector
docker compose run --rm dev python -m pitwall_collect collect --season 2018 --to-season 2026   # about 2 hours
cd ../f1-model
docker compose run --rm dev python -m pitwall_model --rebuild   # features, development backtest, report
docker compose run --rm dev python -m pitwall_model publish --season 2027 --stage pre_season --dry-run   # writes out/requests/, sends nothing
cd ../..

# Turn the model's requests into the static site's data
docker compose run --rm dev bun scripts/static/export-data.ts \
  --backup data/app-export/2026-12-18 --requests data/model-requests/pre_season --stage pre_season

# What is due this race weekend; without --dry-run it does it, commits and pushes
bash scripts/weekend/auto.sh --dry-run
```

The two actors' READMEs list their other commands.

## Data and credits

- [OpenF1](https://openf1.org): laps, tyres, pit stops, race control messages, qualifying telemetry and session weather from 2023. The race replay files in `data/replay/` and the qualifying laps in `public/data/quali/` are derived from it and are under its licence, [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/) (non-commercial, share alike).
- [Jolpica F1 API](https://github.com/jolpica/jolpica-f1) (the Ergast successor): schedules, results, qualifying and standings.
- [Open-Meteo](https://open-meteo.com/) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/); the free API is for non-commercial use): the forecast of each race weekend and, until there is one, the usual weather of the last ten years.
- The F1 news feeds listed in `src/lib/data/news-feeds.ts`: headlines, short summaries and links to the stories.
- [bacinger/f1-circuits](https://github.com/bacinger/f1-circuits) (MIT): circuit outlines. The licence is in `data/tracks/LICENSE-f1-circuits.md`.
- [f1db](https://github.com/f1db/f1db) ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)): the number of corners at each circuit. This project placed the corner numbers in `data/corners.json` itself; they are not official.
- Fonts are self-hosted under the SIL Open Font License (`public/fonts/`).

This project is not affiliated with Formula 1 or the FIA. Raw API responses are not republished here; the repository holds only derived features, odds, the app's own data and the processed race and qualifying files named above.

## How it was built

- **Lovable built the UI and the app's backend:** screens, components and styles, plus the Supabase tables, ingest endpoints and database functions.
- **Claude Code built the Python and the migration:**
  - the collector and model, with their tests and the backtest;
  - the static site's data layer, export, track outlines, route check and workflows.
- **The two sides met at written contracts.** Claude Code wrote `docs/predictions-ingest.md` and `docs/results-ingest.md`, each with its JSON schema, before Lovable built the endpoints against them. The model validates every request against the contract before sending, and the app's database functions enforce it. The static export applies the same rules, and a test checks that `public/data/` is the export of the model's tracked requests.

## Licence

MIT, see `LICENSE`. The files in `data/replay/` and `public/data/quali/` are not covered by it: they are under CC BY-NC-SA 4.0 (see Data and credits).
