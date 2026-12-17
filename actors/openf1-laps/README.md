# Pitwall: OpenF1 lap times

An Apify Actor that fetches every lap of one Formula 1 session from [OpenF1](https://openf1.org) and returns one summary row per driver. It is Pitwall's first Python job, and its purpose is to prove that Python running on Apify can feed the Lovable app.

OpenF1's historical data (2023 onward) is free and needs no login. Live timing is paid and not used here.

## Input

| Field | Required | Default | Notes |
| --- | --- | --- | --- |
| `year` | no | 2026 | 2023 or later |
| `country_name` | yes | | As OpenF1 names it: `Japan`, `Italy`, `United States`… |
| `circuit_short_name` | no | | Only needed when a country hosts several races (`Miami`, `Austin`, `Las Vegas`). The run tells you which names to use. |
| `session_name` | no | `Race` | `Race`, `Sprint`, `Qualifying`, `Sprint Qualifying`, `Practice 1`–`3` |

Example: `{"year": 2025, "country_name": "Japan", "session_name": "Race"}`

## Output

One dataset item per driver, fastest best lap first:

| Field | Meaning |
| --- | --- |
| `driver_number`, `driver_code`, `driver_name`, `team_name` | Who |
| `laps_recorded` | Every lap row OpenF1 has for the driver |
| `timed_laps` | Laps with a valid lap time |
| `pit_out_laps` | Laps that started in the pit lane |
| `best_lap_s` | Fastest valid lap, in seconds |
| `median_lap_s` | Typical pace: median of valid laps, pit-out laps left out |
| `year`, `country_name`, `circuit_short_name`, `session_name`, `session_key`, `meeting_key`, `session_date_start` | Which session |

The run fails with a readable status message when the input is wrong, the session can't be found, several sessions match, or OpenF1 has no laps yet. Rate limits (HTTP 429) and server errors are retried up to 4 times.

## Deploy to Apify

You need a free Apify account and Node.js.

```bash
npm install -g apify-cli
apify login                  # paste your API token from Apify Console → Settings → API & Integrations
cd actors/openf1-laps
apify push                   # builds and uploads the Actor to your account
```

Then open the Actor in Apify Console, run it with the example input above, and check the dataset table.

## Develop locally

Python 3.11 or later.

```bash
cd actors/openf1-laps
pip install -r requirements-dev.txt
pytest                       # 17 tests, no network needed
apify run --input '{"year": 2025, "country_name": "Japan"}'
```

## Files

- `pitwall_laps/openf1.py`: OpenF1 client (session lookup, laps, drivers, retries)
- `pitwall_laps/summary.py`: pure lap maths, one row per driver
- `pitwall_laps/main.py`: the Actor: reads input, calls OpenF1, stores the rows
- `.actor/`: Apify config and the input, dataset and output schemas
- `tests/`: tests against a fake OpenF1 server
