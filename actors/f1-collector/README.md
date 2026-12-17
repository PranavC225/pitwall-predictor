# Pitwall: F1 data collector

Collects Formula 1 race weekends for Pitwall's model: results and qualifying from [Jolpica](https://github.com/jolpica/jolpica-f1) for 2018 onward, and laps, stints, pit stops, weather, race control, session results and starting grids from [OpenF1](https://openf1.org) for 2023 onward. Neither needs a login.

Every API response is first frozen as a snapshot, and the Parquet tables are built from the snapshots only. A table can therefore be rebuilt, and a forecast re-run, after the sources change. This follows the spec's `input_snapshots` rule (`docs/SPEC.md`, Data contracts).

## Output

Everything goes under one output folder (`data/` by default, git-ignored):

| Path | What |
| --- | --- |
| `snapshots/{source}/{season}/{round}/{started_at}/{name}.json.gz` | Raw response bytes, gzipped, exactly as the API sent them |
| `snapshots/.../{started_at}/manifest.parquet` | One row per file: `race_id`, `stage`, `source`, `name`, `url`, `params`, `http_status`, `retrieved_at`, `storage_path`, `sha256`, `bytes` |
| `parquet/jolpica/{races,results,qualifying,sprint_results}/{season}-{round}.parquet` | Typed rows; `results` has grid, position, points, status, time and fastest lap |
| `parquet/openf1/{sessions,drivers,laps,stints,pit,weather,race_control,session_result,starting_grid}/{season}-{round}.parquet` | OpenF1 rows as served, plus `race_id`, `season`, `round` |
| `parquet/input_snapshots/{source}/{season}-{round}.parquet` | One row in the spec's shape: `race_id`, `stage`, `source`, `retrieved_at`, `storage_path`, plus `n_files` |

Notes:

- `race_id` is `{season}-{round:02d}-{jolpica circuitId}`, for example `2026-03-suzuka`. Join on `season` and `round`: the app database's circuit slugs differ (`albert-park` vs Jolpica's `albert_park`).
- `stage` is `history` for collected history. The prediction stages (`pre_season`, `race_week`, `post_quali`) belong to prediction runs.
- An OpenF1 weekend is found by matching its Grand Prix session to Jolpica's race date, within one day, since night races start on the next UTC day. Testing meetings have no Grand Prix session and never match.
- Each table folder is meant to be read as one dataset, so column types do not depend on the weekend. Jolpica tables, manifests and `input_snapshots` have fixed schemas, and an empty Jolpica table (`sprint_results` on a normal weekend) is written with its columns.
- OpenF1 numbers are `float64`, except for keys and counts (`openf1.INT_COLUMNS`). An empty OpenF1 table (2023 Bahrain has no `pit` rows) writes no file.
- An OpenF1 field that changes type between rows is stored as JSON text. For example, `session_result.duration` is a list in qualifying and a number in the race.
- Telemetry (`car_data`, `location`) is not collected.

A weekend that already has a finished snapshot is not fetched again unless `--refresh` is passed. A refresh adds a new snapshot and keeps the old one. A folder without `manifest.parquet` is an unfinished run and is ignored. Loading a snapshot checks every file against its sha256.

## Run locally (Docker)

```bash
cd actors/f1-collector
docker compose build dev
docker compose run --rm dev pytest                                    # 45 tests, no network
docker compose run --rm dev python -m pitwall_collect collect --season 2026 --round 3
docker compose run --rm dev python -m pitwall_collect collect --season 2018 --to-season 2026   # full history
docker compose run --rm dev python -m pitwall_collect rebuild --season 2026 --round 3          # tables from snapshots, no network
```

Requests are spaced to respect free-tier limits:

- 8 s between Jolpica calls, keeping under its documented 500 an hour.
- 0.5 s between OpenF1 calls. This is not checked against OpenF1's published limit, but no 429 came back in four real weekends.

HTTP 429 and server errors are retried up to 4 times, honouring `Retry-After`.

One weekend takes about 25 s: 3–4 Jolpica calls and 10 OpenF1 calls. A full 2018–2026 backfill should take about 1.5 hours; that estimate is not yet run. A failed backfill can be re-run, because finished weekends are skipped.

## Run on Apify

```bash
cd actors/f1-collector
apify push
```

Input: `{"season": 2026, "round": 3}`, or leave `round` out for every finished race of the season. The run writes one dataset item per weekend and source, with table row counts. It stores every output file in the run's key-value store, with `/` replaced by `__` in the key. Each run starts with empty storage, so it always fetches.

## Files

- `pitwall_collect/http.py`: paced GETs with retries; keeps the raw bytes
- `pitwall_collect/snapshots.py`: snapshot writer, manifest, loader with hash check
- `pitwall_collect/jolpica.py`, `openf1.py`: what to fetch per weekend, and pure parsers from snapshot to rows
- `pitwall_collect/tables.py`: rows to Parquet with stable column types
- `pitwall_collect/collect.py`: weekend and season collection, rebuild
- `pitwall_collect/main.py`: the Apify Actor; `__main__.py`: Actor with no arguments, command line with them
- `tests/`: tests against fake Jolpica and OpenF1 servers
