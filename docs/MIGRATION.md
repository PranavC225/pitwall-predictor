# Migration to GitHub Pages

The Lovable plan ends on 31 December 2026. Before then a static build of the app goes live on GitHub Pages, from the same codebase. The decision is in `docs/SPEC.md` (Hosting).

**Deadline:** everything merged and deployable by 28 December 2026, three days before the plan ends.

**Method:** one pull request per step, merged as soon as it passes, so Lovable's edits to the UI never conflict for long. Each step ends with a short report.

## Steps

| # | Step | What it delivers | Status |
| --- | --- | --- | --- |
| 1 | Backup | Every app table, read through the publishable key (REST, read-only), saved to `data/app-export/2026-12-18/<table>.json`. | Done 18 December 2026 |
| 2 | Data layer | Every data read in the app goes through `src/lib/queries.ts`, with two backends chosen at build time: `VITE_DATA_SOURCE=supabase` or `static`. Static reads JSON from `public/data/`. The Lovable build behaves exactly as today. Tests for both backends. | Done 18 December 2026 |
| 3 | Static build | In static mode the strategy lab runs `simulate-core` in the browser, admin controls are hidden and nothing calls a server. A static or SPA build of TanStack Start, or a plain Vite SPA build of the client if Start cannot do it. Deep links such as `/race/7` work on GitHub Pages. | Done 18 December 2026 |
| 4 | Data export | A script that writes `public/data/*.json` (calendar, drivers, teams, predictions with factors, news, results, scores) from the backup and from the model's publish output, so pre-season odds come from `pitwall-model/r3` without the app's database. | Done 18 December 2026 |
| 5 | Tracks | `data/tracks/<circuit>.json` for all 24 circuits of 2027, from bacinger/f1-circuits (MIT; its notice kept and credited in the app footer), with OpenF1 positions for any gap. A test that each outline is closed. | Done 18 December 2026 |
| 6 | GitHub Actions | (a) Build and deploy to GitHub Pages on every push to main. (b) A workflow run by hand that rebuilds the pre-season odds and commits `public/data/`. Only `GITHUB_TOKEN`, no other secrets. | Done 18 December 2026 (Pages to be switched on) |
| 7 | Going public | A scan of the full git history for secrets (findings reported, never values). The `data-2026-12-17` release tarball moved to a private place and deleted from this repo's releases, since raw OpenF1 and Jolpica responses should not be republished. A list of anything else a public repo would expose. Pranav changes the visibility himself. | Done 18 December 2026 (visibility: Pranav) |

## Backup (step 1)

`scripts/app-export.py` reads each table through the Supabase REST API with the publishable key from the root `.env`. It reads only: GET requests, paged 1,000 rows at a time, ordered by primary key, with an exact count to check that every row arrived. It writes one JSON array per table and a `manifest.json` with row counts and the time of the export.

The publishable key sees what the app's row-level security lets any visitor read. Every table has a read policy for `anon` with `USING (true)` (migrations 0000 and 0011), so the backup holds every row.

Run on 18 December 2026, to `data/app-export/2026-12-18/` (1.4 MB):

| Table | Rows | Note |
| --- | --- | --- |
| circuits | 24 | |
| drivers | 22 | |
| news_events | 47 | |
| odds | 0 | |
| prediction_factors | 2,640 | 24 races × 110 (base variant only) |
| predictions | 1,056 | 24 races × 22 drivers × 2 variants (base, news), pre_season |
| races | 24 | |
| results | 0 | No 2027 race run yet |
| scores | 0 | |
| sprint_results | 0 | |
| teams | 11 | |
| weather | 72 | |
| race_favourites (view) | 24 | |

## Data layer (step 2)

`src/lib/queries.ts` keeps its query keys and types; each query calls `backend` from `src/lib/data/`:

- `supabase.ts`: the queries the app ran before, moved unchanged. The default whenever `VITE_DATA_SOURCE` is unset or `supabase`, so the Lovable build is untouched.
- `static.ts`: reads `public/data/<table>.json` under the site's base path (`import.meta.env.BASE_URL`), once per table, and reproduces the Supabase queries' joins, filters and orders, including the `race_favourites` view. It never imports the Supabase client.
- Any other value of `VITE_DATA_SOURCE` stops the build with an error.

**The static file contract**, which step 4's export writes: one file per table, `public/data/<table>.json`, each a JSON array of that table's rows with the same columns as the database (`Tables<"…">` in `src/integrations/supabase/types.ts`). Timestamps stay as PostgREST returns them (ISO 8601 with an offset). The tables are `circuits`, `drivers`, `news_events`, `prediction_factors`, `predictions`, `races`, `results`, `scores`, `sprint_results`, `teams` and `weather` (`STATIC_TABLES`). The backup in `data/app-export/2026-12-18/` already has this shape. `public/data/quali/` is not part of this contract: it holds the qualifying comparison's session files, which both builds fetch and only `quali-export` in `actors/f1-model` writes.

**Checks for step 2:** `src/test/data-supabase.test.ts` pins every query the Supabase backend sends (table, select, filters, order, paging). `src/test/data-static.test.ts` runs the static backend on synthetic rows and on the backup, where its favourites equal the `race_favourites` view's. The dev server's SSR HTML for `/`, `/race`, `/race/1`, `/race/7`, `/race/24`, `/race/99`, `/scoreboard` and `/lab` was identical before and after the change, apart from render timestamps.

**Dev container:** `docker-compose.yml` with a `dev` service (Node 24 with Bun 1.3.13; `node_modules` in a named volume). First run `docker compose run --rm dev bun install --frozen-lockfile`, then `docker compose run --rm dev bun run test`, or `docker compose up dev` for Vite on port 8080.

## Static build (step 3)

TanStack Start's own SPA mode does it; no separate Vite app. With `VITE_DATA_SOURCE=static`, `vite.config.ts` turns on `spa` (a prerendered shell, `_shell.html`), turns off nitro (no server output) and sets Vite's `base` to `STATIC_BASE`. The router takes its base path from Vite's `base`. With the variable unset, the config is exactly the Lovable one.

- **Build:** `docker compose run --rm dev sh scripts/static/build.sh` writes the site to `dist/client/`, base `/pitwall-predictor/` unless `STATIC_BASE` says otherwise. `scripts/static/pages.ts` then writes a file for every page (`race/7.html` for `/race/7`; the list is in `src/lib/page-files.ts`): the shell with the page's own title and description and the picture for shared links, `public/og.png`, so that GitHub Pages answers 200 and a shared link has a preview (PRA-67). The shell is also copied to `404.html`, which GitHub Pages serves, with status 404, for any path without a file; the app then shows its own "not found", or the page if it knows it by another spelling (`/driver/ham`; only the exact address `/driver/HAM` answers 200). It adds `.nojekyll`. It stops if the build has no `data/` folder, which comes from `public/data/` (step 4).
- **Strategy lab:** both builds run the what-ifs in a Web Worker (`simulateInWorker`, `src/lib/use-simulate.ts`) on inputs built from the race page's data and the race's `data/sim/` settings file. The public endpoint's `simulateRace` builds the same inputs from the database, so at the same `n_sims` both give the same odds (`src/test/simulate-static.test.ts`).
- **Admin controls** (Admin dialog, Re-run model, Fetch news, Python check, result entry) are wrapped in `adminOnly()` (`src/lib/admin-only.ts`) and render nothing in the static build. In the server build a visitor sees no admin link: add `#admin` to the end of any page's address to enter the token. The header then shows "Admin on" until the tab is locked or closed.
- **No other hosts:** the static build serves IBM Plex Sans, JetBrains Mono and Saira Condensed from `public/fonts/` (SIL OFL 1.1, licences alongside; fetched once by `scripts/static/fetch-fonts.mjs`) instead of Google Fonts. The favicon and the error page's home link follow the base path (`src/lib/site.ts`).

**Check:** `sh scripts/static/check.sh` (from the repo root, on the host) builds the static site in the `dev` container, then in the `e2e` container (the Playwright image, headless Chromium) serves it the way GitHub Pages does and loads every page route in `src/routeTree.gen.ts` as a fresh deep link: `$round` takes every 2027 round, `$code` every driver code and `$slug` every team's `teamSlug`; a new parameter without a source fails the check. Each page must have a file that answers 200 and has its own title, description and picture before any script runs, and keep them once the app runs; an unknown address must answer 404. It also runs a simulation in the lab. It fails on any request to another host, any `/_serverFn/` or `/api/` call, any request outside the base path, any fetch or XHR outside `data/`, any failed asset or data file, any page or console error, and any page showing "Page not found", "Could not load" or the error page. On 18 December 2026, after merging Lovable's `/news`, `/driver/<code>` and `/team/<slug>` pages: 63 page loads, all passing. With the lab forced onto the server function, it fails on the `/_serverFn/` call. Since a server call behind a click never shows up in a page load, it first checks the source: a file in `src/` (outside tests and `/api/` routes) that calls `useServerFn` must export through `adminOnly()`, or be `use-simulate.ts`.

The Lovable build's SSR HTML for `/`, `/race`, `/race/1`, `/race/7`, `/race/24`, `/race/99`, `/scoreboard`, `/lab`, `/news`, `/driver/VER`, `/driver/ham`, `/team/mclaren` and `/team/red-bull-racing` is identical to main's, apart from render timestamps and dev-only source attributes.

## Data export (step 4)

`public/data/<table>.json` (the file contract of step 2) is written by `scripts/static/export-data.ts` from two inputs:

- **The backup** (`data/app-export/2026-12-18/`) gives every table the model does not write: circuits, drivers, teams, races, news events, weather, results, sprint results and odds.
- **The model's publish output:** the ingest requests that `pitwall_model publish --dry-run` writes to `actors/f1-model/out/requests/`. That folder is git-ignored, so the pre-season ones are kept in `data/model-requests/pre_season/` (24 files, `pitwall-model/r3@7d38484`). They hold the model's odds and factors only, no raw OpenF1 or Jolpica responses.

For each request the export does what the app did with it, without the database. `ingest_predictions`: drop that race's rows for the stage, store the base odds and factors. Then `runPredict` and `replace_race_predictions` for the race, by calling the same `planRace` (`src/lib/predict-core.ts`): the news odds, placeholder odds for stages the model does not own, and scores. It stops on an unknown round or driver code, two requests for one race and stage, mixed model versions, or reserves (which would add drivers). Ids are hashed from each row's key and timestamps come from the requests, so the same inputs give the same files and a commit of `public/data/` changes only when the odds do. Before all this the export leaves the backup's made-up rows out (PRA-69): every race gets its usual weather from `data/climate/2027.json` until a forecast is stored, and the sample news is gone.

```sh
# 1. In actors/f1-model: the model's pre-season requests, sent nowhere.
docker compose run --rm dev python -m pitwall_model publish --season 2027 --stage pre_season --dry-run
cp out/requests/2027-*-pre_season.json ../../data/model-requests/pre_season/
# 2. In the repo root: the static data, then the site and its check.
docker compose run --rm dev bun scripts/static/export-data.ts \
  --backup data/app-export/2026-12-18 --requests data/model-requests/pre_season --stage pre_season
sh scripts/static/check.sh
```

**Checks for step 4** (`src/test/static-export.test.ts`):

- **Parity with runPredict.** The backup's own base odds, sent back as requests, gave back the backup's 528 news rows within 1e-12, with no factors on news rows and no scores (no results yet). Since 24 December 2026 (PRA-54) made-up sample news no longer counts. The only pre-season news in the backup is two samples, so the pre-season news rows now equal the base rows, and the test checks that.
- **The tracked requests reproduce the backup.** They gave the backup's 1056 predictions within 1e-12 (the 528 base rows still do), and the exported factors match it exactly. Only `generated_at` differs: the files come from two dry runs of the same model, at 00:15 and 10:55 UTC, while the sends were at 09:31 and 09:43. The site shows the dry runs' times.
- **Same output every run.** Two runs give identical files.
- **Bad requests are refused** (the cases above).
- **The site works on the export.** `sh scripts/static/check.sh` passes all 63 page loads on the exported `public/data/` (1.2 MB). The Lovable build ships the same files under `/data/`; they are the rows its database already serves to anyone.

## Tracks (step 5)

`data/tracks/<slug>.json` holds each 2027 circuit's outline. Every one comes from [bacinger/f1-circuits](https://github.com/bacinger/f1-circuits) (MIT) at commit `fda4a2f` (`data/tracks/sources.json` maps each slug to its bacinger id). All 24 circuits are there, Madring (`es-2026`) included, so no OpenF1 positions were needed. `data/tracks/past/` holds Barcelona, Imola, Zandvoort and Sepang, which are not on the 2027 calendar, for the race replay and the qualifying comparison only.

- **Format:** points in metres east and north of the circuit's centre (an equirectangular projection of the GeoJSON), closed (the last point repeats the first), plus `length_m` and the source.
- **Rebuild:** `docker compose run --rm dev bun scripts/tracks/build-tracks.ts`.
- **Licence:** the MIT notice is kept in `data/tracks/LICENSE-f1-circuits.md`, and the site ships a copy as `licenses/f1-circuits.txt`. The footer of both builds credits the source and links to the notice (`src/components/site-footer.tsx`).
- **Corner numbers:** `data/corners.json`, outside this folder because every file in it is read as an outline. They belong to the outlines as built: after a rebuild that changes an outline, `src/test/corners.test.ts` fails, and the corners must be placed again (`docs/work/PRA-52-corner-numbers.md`).
- **In the site:** the data export now also draws each circuit's `outline_points` from its track (scaled into a 100-unit box, north up), replacing the hand-drawn sketches in `public/data/circuits.json`. The app's database keeps the sketches, but the Lovable build does not read them: it bundles `data/tracks/*.json` (`src/lib/data/tracks.ts`), and the Supabase backend draws each circuit's outline from its track. A circuit without a track file fails the read. A test in `src/test/data-supabase.test.ts` checks that both backends return the same 24 outlines.

**Checks** (`src/test/tracks.test.ts`):

- one outline per 2027 circuit, from the pinned commit;
- each outline is closed, has at least 50 points and no segment over 1 km (the longest, 860 m, is the Las Vegas Strip, so a bridged hole would show);
- each outline is within 2% of the circuit's official length (all are within 0.6%);
- the notice is kept in both places;
- `public/data/circuits.json` is what the export draws from the tracks.

## GitHub Actions (step 6)

Both workflows use only `GITHUB_TOKEN`, and every action is pinned to a commit.

- **`.github/workflows/pages.yml`: deploy on every push to main**, or by hand. Steps:
  1. In the Playwright image (the `e2e` service's), install with `bun install --frozen-lockfile` and run the tests.
  2. Build the static site (`scripts/static/build.sh`) and run the route check of step 3.
  3. Deploy `dist/client/` with `actions/deploy-pages`. Nothing deploys if a test or the check fails.
- **`.github/workflows/preseason.yml`: rebuild the pre-season odds, run by hand.** Steps:
  1. Collect 2018–2026 from OpenF1 and Jolpica with the collector (public APIs, about 2 hours; nothing is reused from the release tarball).
  2. `scripts/static/rebuild-preseason.sh` runs the model's `publish --stage pre_season --dry-run`, which sends nothing. It replaces `data/model-requests/pre_season/` only if the odds or factors changed; a new `generated_at` alone is no change.
  3. Run the export of step 4, then the tests.
  4. If anything changed, commit the requests and `public/data/` to main as `github-actions[bot]`.
  5. Start `pages.yml`, because a push made with `GITHUB_TOKEN` starts no workflow.

**One-time settings (Pranav):** Settings > Pages > Build and deployment > Source: **GitHub Actions**. Pages on a private repository needs a paid plan, so this follows the visibility change of step 7. Until then the `deploy` job of `pages.yml` fails, while its `build` job still runs the tests and the check on every push. The site will be at `https://pranavc225.github.io/pitwall-predictor/`.

**Checks:** actionlint passes on both workflows. The build job, run from a clean `git archive` of the branch as root in the same Playwright image (Node 26), installs, passes the tests and the route check, and produces `index.html`, `404.html` and `.nojekyll`. `rebuild-preseason.sh` was run locally both ways:
- **Unchanged:** the model's fresh dry run equals the tracked requests apart from `generated_at`, so nothing is replaced.
- **Changed:** with one tracked odd altered, all 24 files are replaced.

The workflows themselves first run on GitHub after the merge.

The export's news odds can differ from Node's in the last bit, since Bun and Node round `Math.exp` differently. The test that `public/data/` is the export of the tracked requests allows 1e-12.

## Going public (step 7)

Checked on 18 December 2026, at main `03852fc`. Visibility is unchanged; Pranav changes it.

**Secrets in the history.** gitleaks scanned all 92 commits on every ref, merges included. It found 2 matches, both in the tracked root `.env` from the first Lovable commit (`bac5208`): `SUPABASE_PUBLISHABLE_KEY` and `VITE_SUPABASE_PUBLISHABLE_KEY`. That is the publishable key, which is public by design (see below). A second pass over every added line in the history looked for Supabase secret keys, JWTs, `service_role` values, `INGEST_TOKEN` and `ADMIN_TOKEN` values, GitHub, Apify, Perplexity, Google, OpenAI and Anthropic keys, bearer tokens and private keys. It found none. `.env` files other than the root one were never committed. The 19 pull request titles and bodies hold no tokens, app hosts or email addresses, and there are no issues.

**Release tarball.** The `data-2026-12-17` tarball (24.7 MB, sha256 `f00463c0…`) is now in the private repository PranavC225/pitwall-data, release `data-2026-12-17`, with the original notes and restore steps. Before anything was deleted here, the copy was downloaded again and its sha256 compared. A second copy is kept locally, outside any repository. The release was then deleted from this repository; the tag `data-2026-12-17` stays (it points at `bbeb07e`, a commit with no data). `docs/RUNBOOK.md` says where the snapshots are.

**What a public repository would also expose:**

1. **Commit author email.** 46 commits carry Pranav's personal Gmail address as the author email; the others use GitHub noreply addresses or bot addresses. Only a history rewrite removes it. For new commits, set `git config user.email` to the GitHub noreply address.
2. **Two commits authored as "Claude"** (`91a48be`, `cc2fb15`, 17 December 2026). They stay as they are.
3. **The Supabase project behind the Lovable app.** The tracked root `.env` holds its project id, URL and publishable key, and the static build bundles them too, although the static site never calls Supabase (the route check allows no other host). The live Lovable app already serves the same values to every visitor. Anyone with them can read what the app shows: `anon` and `authenticated` have `SELECT` only. Every write function (`ingest_predictions`, `ingest_results`, `replace_race_predictions`, `store_reserves`) is revoked from them and granted to `service_role` only. `ADMIN_TOKEN` and `INGEST_TOKEN` exist only in server and actor environments.
4. **Data.** `data/app-export/2026-12-18/` and `public/data/` hold the app's tables: reference data, odds, factors, results, scores and the `race_favourites` view, with no user accounts or personal data. `news_events` has 40 real items: headlines, summaries of about 200 characters, and source names and links from third-party sites. The Pages site publishes these anyway. The backup's weather rows are samples; `public/data/` has none of them since 2 January 2027 (PRA-69), only the usual weather from Open-Meteo's archive and the forecasts.
5. **No licence.** Without a `LICENSE` file the code is visible but not reusable. The bundled third-party licences (fonts under OFL, circuit outlines under MIT) are kept.
6. **`.lovable/`.** Lovable's project file (schema, template, revision) and `north-star.md` (the product notes).

The workflows are safe for a public repository. Neither runs on `pull_request`, so pull requests from forks start nothing. `preseason.yml`, the only one that can write, starts only by hand, which needs write access. Both use only `GITHUB_TOKEN`.

## Open points

Both points below were settled in PRA-59 (`docs/work/PRA-59-static-race-weekends.md`); `docs/RUNBOOK.md` describes the use.

- **The weekend senders.** `publish` and `publish-results` post to the app's ingest endpoints, which stop with the plan. The scripts in `scripts/weekend/` run them with `--dry-run`, store what they would send in `data/weekends/` and rebuild `public/data/` from there. `scripts/weekend/auto.sh` works out which step is due, and commits and pushes the files when the tests pass.
- **News and weather** came from server calls (Perplexity, Google Maps) that stop with the plan. The static site takes the forecast from Open-Meteo and the news from public F1 news feeds, labelled by an LLM. The news needs an API key in `.env.local` (`.env.example`); without it the site shows no new stories, and everything else works.
