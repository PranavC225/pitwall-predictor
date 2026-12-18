# Migration to GitHub Pages

The Lovable plan ends on 31 December 2026. Before then a static build of the app goes live on GitHub Pages, from the same codebase. The decision is in `docs/SPEC.md` (Hosting).

**Deadline:** everything merged and deployable by 28 December 2026, three days before the plan ends.

**Method:** one pull request per step, merged as soon as it passes, so Lovable's edits to the UI never conflict for long. Each step ends with a short report.

## Steps

| # | Step | What it delivers | Status |
| --- | --- | --- | --- |
| 1 | Backup | Every app table, read through the publishable key (REST, read-only), saved to `data/app-export/2026-12-18/<table>.json`. | Done 18 December 2026 |
| 2 | Data layer | Every data read in the app goes through `src/lib/queries.ts`, with two backends chosen at build time: `VITE_DATA_SOURCE=supabase` or `static`. Static reads JSON from `public/data/`. The Lovable build behaves exactly as today. Tests for both backends. | Done 18 December 2026 |
| 3 | Static build | In static mode the strategy lab runs `simulate-core` in the browser, admin controls are hidden and nothing calls a server. A static or SPA build of TanStack Start, or a plain Vite SPA build of the client if Start cannot do it. Deep links such as `/race/7` work on GitHub Pages. | To do |
| 4 | Data export | A script that writes `public/data/*.json` (calendar, drivers, teams, predictions with factors, news, results, scores) from the backup and from the model's publish output, so pre-season odds come from `pitwall-model/r3` without the app's database. | To do |
| 5 | Tracks | `data/tracks/<circuit>.json` for all 24 circuits of 2027, from bacinger/f1-circuits (MIT; its notice kept and credited in the app footer), with OpenF1 positions for any gap. A test that each outline is closed. | To do |
| 6 | GitHub Actions | (a) Build and deploy to GitHub Pages on every push to main. (b) A workflow run by hand that rebuilds the pre-season odds and commits `public/data/`. Only `GITHUB_TOKEN`, no other secrets. | To do |
| 7 | Going public | A scan of the full git history for secrets (findings reported, never values). The `data-2026-12-17` release tarball moved to a private place and deleted from this repo's releases, since raw OpenF1 and Jolpica responses should not be republished. A list of anything else a public repo would expose. Pranav changes the visibility himself. | To do |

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

**The static file contract**, which step 4's export writes: one file per table, `public/data/<table>.json`, each a JSON array of that table's rows with the same columns as the database (`Tables<"…">` in `src/integrations/supabase/types.ts`). Timestamps stay as PostgREST returns them (ISO 8601 with an offset). The tables are `circuits`, `drivers`, `news_events`, `prediction_factors`, `predictions`, `races`, `results`, `scores`, `sprint_results`, `teams` and `weather` (`STATIC_TABLES`). The backup in `data/app-export/2026-12-18/` already has this shape.

**Checks for step 2:** `src/test/data-supabase.test.ts` pins every query the Supabase backend sends (table, select, filters, order, paging). `src/test/data-static.test.ts` runs the static backend on synthetic rows and on the backup, where its favourites equal the `race_favourites` view's. The dev server's SSR HTML for `/`, `/race`, `/race/1`, `/race/7`, `/race/24`, `/race/99`, `/scoreboard` and `/lab` was identical before and after the change, apart from render timestamps.

**Dev container:** `docker-compose.yml` with a `dev` service (Node 24 with Bun 1.3.13; `node_modules` in a named volume). First run `docker compose run --rm dev bun install --frozen-lockfile`, then `docker compose run --rm dev bun run test`, or `docker compose up dev` for Vite on port 8080.

## Open points

- **The weekend senders.** `publish` and `publish-results` post to the app's ingest endpoints, which stop with the plan. After the switch they need a static target: write into `public/data/` and commit, as the manual workflow of step 6 does for pre-season odds. To be settled before the first 2027 race week.
- **News and weather** come from server calls (Perplexity, Google Maps) that stop with the plan. The static site shows the last export.
