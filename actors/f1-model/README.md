# f1-model

Features and a walk-forward backtest for Pitwall, built from the data `actors/f1-collector` writes. It writes nothing to the app: its output is `reports/backtest.md` at the repo root and a local feature cache.

## What it does

- **Features** (`pitwall_model/features.py`): one row per driver per race, 2018 onward, for three stages.
  - `pre_season`: team pace (qualifying gap to pole, race-pace delta from OpenF1 race laps, pit-lane time; last 5 races in the same regulation era), reliability, driver skill (teammate head-to-heads, positions gained), experience (starts since 2018, starts at this track), track traits (pole-to-win rate, position changes, DNF rate, safety-car rate).
  - `race_week`: adds recent form (last-3 finishes, team-gap trend).
  - `post_quali`: adds this weekend's grid and gap to pole.
  - History is read only through `pitwall_collect.history.read_before` and `read_folder`, cut at each race's date. Missing data stays NaN.
- **Backtest** (`pitwall_model/backtest.py`): walk-forward over every race of the development set (2023–2025). 2026 is the held-out test season, scored once per feature round.
  - It trains on all earlier races, with era weights 1.0 / 0.3 / 0.1.
  - Competitors: the L2 logistic regression for win and for podium (the default model), LightGBM as a comparison, uniform 1/N odds, and a baseline: the grid at `post_quali`, the championship order before the race at `pre_season` and `race_week`. Odds are normalised per race.
  - Feature rounds are named lists in `features.ROUNDS` (`r0`, `r1`, …); the report compares the current round with the previous one on the dev set.
- **Report** (`pitwall_model/report.py`): per stage and season, it gives:
  - Brier (win, podium) and log-loss
  - how often the favourite won
  - race-by-race comparisons with a bootstrap interval
  - calibration tables and feature coverage

## Run

All commands run in Docker, from this folder. The `dev` service mounts `../f1-collector` read-only (its code and `data/`), `../../reports`, and `../../docs` read-only (the ingest schema).

```bash
docker compose build dev
docker compose run --rm dev pytest                        # 338 tests (synthetic collector output, a fake ingest endpoint, real-data checks), 13 of them strict xfails
docker compose run --rm dev python -m pitwall_model --rebuild   # features (about 3 min), dev backtest, report
docker compose run --rm dev python -m pitwall_model       # reuses data/features
docker compose run --rm dev python -m pitwall_model circuits  # circuit models experiment on dev only (about 7 min); writes reports/circuit-models.md
docker compose run --rm dev python -m pitwall_model telemetry  # qualifying-lap telemetry: data/features/telemetry_*.parquet and reports/telemetry.md
docker compose run --rm dev python -m pitwall_model race-pace  # race pace, tyre wear and fuel per race: data/features/race_pace_*.parquet and reports/race-pace.md
docker compose run --rm dev python -m pitwall_model pace-fit   # does car fit predict the gap (run telemetry first): reports/pace-fit.md
docker compose run --rm dev python -m pitwall_model replay-export  # past races for the app's race replay (about 1.5 min): data/replay/ at the repo root
docker compose run --rm dev python -m pitwall_model quali-export   # qualifying laps for the app's comparison (reads the collected telemetry): public/data/quali/ at the repo root
# Both take --season 2027 --round N for one race: only its file and its line in index.json change (exit 75: data not all out yet).
docker compose run --rm dev python -m pitwall_model tune  # choose the current round's settings on dev only; writes reports/tuning_<round>.json
docker compose run --rm dev python -m pitwall_model dryrun  # 2027 opener sanity check: top 5 with a placeholder line-up; writes nothing
docker compose run --rm dev python -m pitwall_model dryrun --lineup lineup_2027.csv  # the same with the 2027 line-up
# Send the frozen model's odds to the app (docs/predictions-ingest.md), one request per race on calendar_2027.csv.
# Every request is validated locally (schema + the 8 rules) first; nothing that fails is written or sent.
docker compose run --rm dev python -m pitwall_model publish --season 2027 --stage pre_season --dry-run  # writes out/requests/, sends nothing
docker compose run --rm dev python -m pitwall_model publish --season 2027 --stage pre_season [--round N]  # needs .env (see .env.example)
# --stage race_week and post_quali work the same way for a coming race; post_quali needs the weekend collected with
# --before-race. Race weekends run through scripts/weekend/ (docs/RUNBOOK.md), which use --dry-run
# and store the files for the static site. pre_season sends lineup_2027.csv;
# the later stages and publish-results send the weekend's OpenF1 entry list, naming any reserve and any driver in another team's car (pitwall_model/entries.py).
# Send a weekend's results (docs/results-ingest.md), validated locally first; --dry-run writes out/results/.
docker compose run --rm dev python -m pitwall_model publish-results --season 2027 --round N [--dry-run]
# Once per feature round, after its features are committed: score 2026 and log it in reports/rounds.json.
# It refuses a round that is already logged.
docker compose run --rm dev python -m pitwall_model test --round r1 --commit "$(git rev-parse --short HEAD)"
```

## Notes

- The leakage tests delete everything from race k onward and keep only k's calendar row and entry list (plus its qualifying and grid for `post_quali`). No feature of k may change. They also scramble k's results.
- The package imports `pitwall_collect` from `../f1-collector` through `PYTHONPATH`. An Apify build of this folder alone cannot see it. Deploying this Actor is not set up yet.
