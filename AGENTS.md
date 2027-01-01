<!-- LOVABLE:BEGIN -->
> [!IMPORTANT]
> This project is connected to [Lovable](https://lovable.dev). Avoid rewriting
> published git history — force pushing, or rebasing/amending/squashing commits
> that are already pushed — as it rewrites history on Lovable's side and the
> user will likely lose their project history.
>
> Commits you push to the connected branch sync back to Lovable and show up in
> the editor, so keep the branch in a working state.

## What Lovable manages

Rules outside this block are the project's own. Change the pieces below in
Lovable, not by hand. With the [Lovable MCP](https://mcp.lovable.dev)
connected, `send_message` asks Lovable to do it; otherwise ask the user to
use the editor.

- **Database.** Do not add or edit `supabase/migrations/` or `drizzle/`.
  Ask Lovable to change the schema.
- **Generated files.** Do not edit a file whose header says it is automatically
  generated.
- **AI gateway.** Keep model calls on Lovable's gateway, and keep
  `LOVABLE_API_KEY` out of browser code.
- **Connectors.** Lovable provides native connectors. `list_connectors` shows
  which are enabled; `get_connector_setup_url` only returns the dashboard link. When a
  connector is enabled, calls go through the connector gateway and need
  `LOVABLE_API_KEY`. When Lovable does not provide one, users can bring their
  own key and store it in Secrets.
- **Secrets.** Lovable manages them. Do not put secret values in the repo.
<!-- LOVABLE:END -->

## Pitwall 2027 rules

- The product spec is `docs/SPEC.md`: scope, prediction stages, data sources, model design, data contracts and the build plan with its current status. Read it before planning new work, and update it when a decision changes. Why: it is the single record of what Pitwall is meant to be.
- Server logic lives in `src/lib/*.functions.ts` (`predict`, `simulate`), not Supabase Edge Functions. Why: this stack does not deploy new edge functions.
- All prediction maths is pure code in `src/lib/model.ts`; the mock simulator is `src/lib/simulate-core.ts`. Why: both are unit-tested in `src/test/model.test.ts` and reused by server code.
- `simulate` keeps the contract `{race_id, stage, strategies, rain_prob, sc_prob, n_sims}` -> `[{driver_id, p_win, p_podium}]`, also served at `POST /api/public/simulate`. Why: a real simulator will replace the mock behind the same shape.
- Tables are public-read; only server code with the admin client writes. Why: the app has no sign-in.
- Every data read in routes and components goes through a query in `src/lib/queries.ts`, which calls the backend in `src/lib/data/` chosen at build time by `VITE_DATA_SOURCE` (`supabase`, the default, or `static`, which reads `public/data/<table>.json`). A new read adds a method to both backends (`src/lib/data/supabase.ts` and `static.ts`) with tests in `src/test/data-*.test.ts`; never call `supabase.from` in a route or component. Why: the app also ships as a static GitHub Pages build without a database (`docs/SPEC.md`, Hosting).
- The static build has no server. A component that calls a server function is an admin control: export it through `adminOnly()` (`src/lib/admin-only.ts`), or give it a browser path as `useSimulate()` does. Links to files in `public/` use `BASE` from `src/lib/site.ts`, never a bare `/`. A new route with a new `$param` needs a value source in `scripts/static/check/check.mjs`. Run `sh scripts/static/check.sh` after changing routes. Why: GitHub Pages serves the site under `/pitwall-predictor/`, and the check fails on any server call (`docs/MIGRATION.md`, step 3).
- Neutral greys everywhere; the only saturated colours are team colours read from `teams.color` via inline styles. Numbers use the `num` utility (monospace, tabular). Why: the pit-wall look the owner asked for.
- Rows flagged `is_sample` (results, odds, news, weather) are made-up placeholders and must be labelled as such in the UI.
- Scoring lives in `scoreRace` (`src/lib/model.ts`): `scores` has one row per (race_id, stage, source); `model` and `news` are scored at every stage, `grid` and `bookmaker` only under `post_quali`, `championship` (`championshipOrder`) under `pre_season` and `race_week`. Results and odds are real only (the database refuses `is_sample`); a result is written by admin-guarded server code only. Why: those baselines only exist after qualifying, and the scoreboard scores real results.
- News maths lives in `src/lib/model.ts` (`newsAdjustment`, `sumNewsAdjustments`, `NEWS_CAP`) and is shared by `runPredict` and the race page; the sign comes only from `news_events.direction` (defaults by type are set by a database trigger); `impact` is retired. `src/lib/news-stories.ts` picks the items that count for a race at a stage: sample rows and staff stories (type `staff`, static site only) never count, and several reports of one story count once (same team, type, direction and factor, and enough telling words in common; the report on the whole team, then the surest one, counts). `runPredict` and the static export take them from `newsForRace`, the race page from `newsStoriesForRace`. Why: one place decides which news counts and how much it may move a rating.
- Server functions that write (`predict`, any future `fetchNews`) call `checkAdminRequest()` from `src/lib/admin.server.ts` first and stop unless it returns "ok"; the token travels in the `x-admin-token` header, never in `data`, and is compared with the `ADMIN_TOKEN` secret. `simulate` and `POST /api/public/simulate` stay public and read-only. Why: the app has no sign-in, so the token is the only write guard.
- `fetchNews` (`src/lib/news.functions.ts` -> `news.server.ts`): Perplexity search runs through the connector gateway `POST /search` only (the managed connection allows nothing else), Lovable AI only labels the results, and `src/lib/news-core.ts` builds the rows: the AI returns enum labels, code maps them to numbers, and a row is kept only if its URL came from the search. Why: no AI-chosen numbers or invented sources reach the model.
- Python jobs live in `actors/<name>/` as Apify Actors, each with its own README, `requirements.txt` and pytest tests (`actors/openf1-laps` fetches one session's laps from OpenF1; `actors/f1-collector` collects race weekends into Parquet; `actors/f1-model` builds features from them and runs the walk-forward backtest into `reports/backtest.md`). They are deployed with `apify push`, not built by Lovable, and the app reaches them only through the Apify connector. Why: Lovable's server code is TypeScript, and the ML work runs in Python.
- Race weekends of the static site run through `scripts/weekend/` (`docs/RUNBOOK.md`): each step stores its files in `data/weekends/<season>-<round>/`, and `public/data/` is rebuilt from the backup, the pre-season requests and those files; never edit `public/data/*.json` by hand. Rules live in `src/lib/data/` with tests; the scripts only read, call and write. Why: a full rebuild gives the same files every time, and `scripts/` is linted but not type-checked.


- `runLapCheck` checks the admin header before one synchronous Apify gateway call; its private Actor is fixed server-side, results are returned without database writes, and neither server nor UI retries runs. Why: private Python jobs must stay admin-only and avoid duplicate billable runs.

- The Python model sends odds to `POST /api/admin/predictions` (`src/routes/api/admin/predictions.ts` -> `src/lib/ingest.server.ts`), guarded by the `INGEST_TOKEN` bearer secret, never `ADMIN_TOKEN`. The contract is `docs/predictions-ingest.md`; `src/lib/ingest-core.ts` validates against the schema file itself plus the coded rules and returns every failure; storing goes through the `ingest_predictions` database function so a race and stage is replaced in one transaction. Why: the contract and the app must not drift, and a failed request must store nothing.
- `runPredict` never deletes or rewrites base predictions whose `model_version` starts with `pitwall-model/` (`isModelVersion`). For those stages it only derives the news variant with `applyNewsLogOdds` in `src/lib/model.ts`. A race with any model odds gets no heuristic rows; the heuristic only fills other races, for the lab mock, and is never scored. Race, Season and scoreboard pages show only `isModelVersion` odds (`stageArrival` otherwise). Why: the real model owns the 2027 odds.
- `runPredict` only loads and saves: the pure `planRace` (`src/lib/predict-core.ts`) decides a race's rows, saved by one `replace_race_predictions` database call. Why: a failed run must leave a race as it was.
- Factor chips read `prediction_factors.field_mean`; labels come from `factorLabel` in `src/lib/format.ts`. Why: only each driver's top factors are stored, so averages cannot be recomputed.
