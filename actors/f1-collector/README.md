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
| `parquet/coverage/{source}/{season}-{round}.parquet` | One row per table: `status` is `present`, `missing` (unknown, never zero) or `not_applicable`, plus `rows` |
| `parquet/openf1_telemetry/{car_data,location}/{season}-{round}.parquet` | Telemetry of each driver's fastest lap in Qualifying and Sprint Qualifying, plus `race_id`, `season`, `round`, `session_name`, `lap_number`, `lap_date_start`, `lap_duration` |

Notes:

- `race_id` is `{season}-{round:02d}-{jolpica circuitId}`, for example `2026-03-suzuka`. Rounds are numbered as in `../f1-model/calendar_{season}.csv` when that file exists, also when Jolpica numbers the season differently because a race was dropped; otherwise they are Jolpica's (always in the Apify Actor, whose image has no calendar files). Join on `season` and `round`: the app database's circuit slugs differ (`albert-park` vs Jolpica's `albert_park`).
- `stage` is `history` for collected history. The prediction stages (`pre_season`, `race_week`, `post_quali`) belong to prediction runs.
- An OpenF1 weekend is found by matching its Grand Prix session to Jolpica's race date, within one day, since night races start on the next UTC day. Testing meetings have no Grand Prix session and never match.
- Each table folder is meant to be read as one dataset, so column types do not depend on the weekend. Jolpica tables, manifests, `input_snapshots` and `coverage` have fixed schemas.
- OpenF1 numbers are `float64`, except for keys and counts (`openf1.INT_COLUMNS`). An empty table writes no file and is recorded in `coverage`. Usually it is `missing`, which means unknown: 2023 Bahrain has no `pit` rows, which is not the same as zero stops. Sprint results on a non-sprint weekend are `not_applicable`. The CLI prints a missing count as `?`.
- An OpenF1 field that changes type between rows is stored as JSON text. For example, `session_result.duration` is a list in qualifying and a number in the race.
- Telemetry (`car_data`: speed, throttle, brake, gear, DRS, rpm; `location`: x, y, z; both about 3.7 Hz) is collected only for each driver's fastest lap in Qualifying and Sprint Qualifying, by the `telemetry` command, from the weekend's collected laps. Brake is only 0 or 100. Samples are sometimes about 1.2 s apart where OpenF1 dropped one.
- Read a table folder with `history.read_folder(folder)`, not `pq.read_table(folder)`. A column that is empty for a whole weekend has no type in that file, for example 2023 pit `stop_duration`, and `read_folder` unifies the schemas across files.
- Key and count columns (`openf1.INT_COLUMNS`) are always whole numbers. A value that is not a whole number becomes null; one example is OpenF1's `position` `"RT"` in 2026 round 17. The raw value stays in the snapshot.
- `history.read_before(out, source, table, before)` is how features and the backtest read history. It returns only rows from races run before the date `before`, and `None` if the table was never collected.
- `circuits_map.csv` maps the app's circuit slugs to Jolpica `circuitId` and OpenF1 `circuit_short_name`. It was checked by hand against the 2018–2026 schedules, and Portimão and Istanbul have no OpenF1 name.

A weekend that already has a finished snapshot is not fetched again unless `--refresh` is passed. `--before-race` snapshots a weekend whose race has not been run yet (it needs qualifying instead of results, for post-qualifying predictions); such a snapshot never counts as finished, so the next plain collect fetches the weekend again. A refresh adds a new snapshot and keeps the old one. A folder without `manifest.parquet` is an unfinished run and is ignored. Loading a snapshot checks every file against its sha256.

## Run locally (Docker)

```bash
cd actors/f1-collector
docker compose build dev
docker compose run --rm dev pytest                                    # 70 tests, no network
docker compose run --rm dev python -m pitwall_collect collect --season 2026 --round 3
docker compose run --rm dev python -m pitwall_collect collect --season 2018 --to-season 2026   # full history
docker compose run --rm dev python -m pitwall_collect rebuild --season 2026 --round 3          # tables from snapshots, no network
docker compose run --rm dev python -m pitwall_collect collect --season 2027 --round 3 --before-race --refresh  # after qualifying, before the race
docker compose run --rm dev python -m pitwall_collect telemetry --season 2023 --to-season 2026 --dry-run   # count requests; send none
docker compose run --rm dev python -m pitwall_collect telemetry --season 2023 --to-season 2026             # collected weekends only
```

Requests are spaced to respect free-tier limits:

- 8 s between Jolpica calls, keeping under its documented 500 an hour.
- 2 s between OpenF1 calls, for its unofficial free limit of 30 a minute.

HTTP 429 and server errors are retried up to 4 times, honouring `Retry-After`.

`collect` exits with 75 when Jolpica does not have the round or its session yet; the same command works once the data is out. Any other failure exits with 1.

Telemetry makes one request per lap and endpoint (4,728 for 2023–2026), so it is spaced more widely: 2.5 s apart, 24 a minute. A 429 without `Retry-After` waits 65 s, a whole minute window, rather than 1, 2 and 4 s. A weekend takes 2–4 minutes and the full backfill about 3.3 hours. A weekend that fails part-way leaves no files and is fetched again on the next run; finished weekends are skipped.

One weekend takes about 45 s: 3–4 Jolpica calls and 10 OpenF1 calls. A full 2018–2026 backfill takes about 2 hours. A failed backfill can be re-run, because finished weekends are skipped.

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
- `pitwall_collect/telemetry.py`: fastest qualifying lap per driver, then its `car_data` and `location`
- `pitwall_collect/main.py`: the Apify Actor; `__main__.py`: Actor with no arguments, command line with them
- `tests/`: tests against fake Jolpica and OpenF1 servers
