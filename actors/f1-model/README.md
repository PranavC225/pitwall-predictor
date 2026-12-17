# f1-model

Features and a walk-forward backtest for Pitwall, built from the data `actors/f1-collector` writes. It writes nothing to the app: its output is `reports/backtest.md` at the repo root and a local feature cache.

## What it does

- **Features** (`pitwall_model/features.py`): one row per driver per race, 2018 onward, for three stages.
  - `pre_season`: team pace (qualifying gap to pole, race-pace delta from OpenF1 race laps, pit-lane time; last 5 races in the same regulation era), reliability, driver skill (teammate head-to-heads, positions gained), experience (starts since 2018, starts at this track), track traits (pole-to-win rate, position changes, DNF rate, safety-car rate).
  - `race_week`: adds recent form (last-3 finishes, team-gap trend).
  - `post_quali`: adds this weekend's grid and gap to pole.
  - History is read only through `pitwall_collect.history.read_before` and `read_folder`, cut at each race's date. Missing data stays NaN.
- **Backtest** (`pitwall_model/backtest.py`): walk-forward over every race of 2026 and of 2025.
  - It trains on all earlier races, with era weights 1.0 / 0.3 / 0.1.
  - Competitors: an L2 logistic regression for win and for podium, normalised per race, and the grid-order baseline at `post_quali`. LightGBM runs only when the logistic regression beats the grid on 2026 `post_quali` Brier for both win and podium.
- **Report** (`pitwall_model/report.py`): per stage and season, it gives:
  - Brier (win, podium) and log-loss
  - how often the favourite won
  - race-by-race comparisons with a bootstrap interval
  - calibration tables and feature coverage

## Run

All commands run in Docker, from this folder. The `dev` service mounts `../f1-collector` read-only (its code and `data/`) and `../../reports`.

```bash
docker compose build dev
docker compose run --rm dev pytest                        # 26 tests on a synthetic collector output, no network
docker compose run --rm dev python -m pitwall_model --rebuild   # features (about 2.5 min), backtest, report
docker compose run --rm dev python -m pitwall_model       # reuses data/features
```

## Notes

- The leakage tests delete everything from race k onward and keep only k's calendar row and entry list (plus its qualifying and grid for `post_quali`). No feature of k may change. They also scramble k's results.
- The package imports `pitwall_collect` from `../f1-collector` through `PYTHONPATH`. An Apify build of this folder alone cannot see it. Deploying this Actor is not set up yet.
