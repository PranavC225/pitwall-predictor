# Race-weekend runbook

A 2027 race weekend takes three commands, run from the repo root. Each collects data, builds the requests, checks every one locally against its contract, sends them, and prints what the app stored. Each stops at the first error and sends nothing after it.

| When | Command | Sends |
| --- | --- | --- |
| Race week (Monday) | `scripts/weekend/race-week.sh --round N` | `race_week` odds for round N |
| After qualifying (Saturday evening) | `scripts/weekend/after-quali.sh --round N` | `post_quali` odds for round N |
| After the race (Sunday evening or Monday) | `scripts/weekend/after-race.sh --round N` | Round N's race result, and its sprint result on a sprint weekend |

Pre-season odds for all 24 rounds are already live (18 December 2026, `pitwall-model/r3@7d38484`). The contracts are `docs/predictions-ingest.md` and `docs/results-ingest.md`.

Add `--dry-run` to any script to rehearse it. It still collects, then writes the requests to `actors/f1-model/out/` (`requests/` for odds, `results/` for results) and sends nothing. Open the file and check it before running without `--dry-run`.

## Before the season

- `actors/f1-model/.env` holds `INGEST_URL` (the published app plus `/api/admin/predictions`) and `INGEST_TOKEN`. The results endpoint is derived from it (`/api/admin/results`); set `INGEST_RESULTS_URL` only if it lives elsewhere. Never print or paste the `.env`.
- Docker is running, and both images are built: `docker compose build dev` in `actors/f1-collector` and in `actors/f1-model`.
- The raw snapshots of the 2018–2026 backfill (`actors/f1-collector/data`) live in the private repo PranavC225/pitwall-data, release `data-2026-12-17` (restore steps in its notes); they are not in this repo.
- **Jolpica has the 2027 schedule.** On 18 December 2026 it does not (`Jolpica has no round 1 in 2027.`), so the Saturday and Sunday steps cannot run yet; the race-week step for round 1 needs no 2027 data and works. Check before the first race weekend: `curl -s https://api.jolpi.ca/ergast/f1/2027.json | head -c 300`. Its round numbers and circuits must match `actors/f1-model/calendar_2027.csv`; the scripts refuse a round whose circuit differs.
- The results endpoint exists in the app (`docs/results-ingest.md`). Opening an endpoint in a browser tells you nothing: a GET to any path, real or not, gets the app's own 404 page. Instead, POST an empty body without a token; this sends nothing real and prints only the status:

  ```sh
  base=$(grep -m1 '^INGEST_URL=' actors/f1-model/.env | cut -d= -f2- | sed 's#/api/.*##')
  curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' \
    -H 'User-Agent: pitwall-model-publisher/1.0 (+https://github.com/PranavC225/pitwall-predictor)' \
    --data '{}' "$base/api/admin/results"
  ```

  `401` means the endpoint is live (checked 18 December 2026). `404` means the app with it is not published yet. The same check works for `/api/admin/predictions`.

## Monday: race week

```bash
scripts/weekend/race-week.sh --round N
```

1. Collects every finished 2027 race not collected yet, then collects round N−1 again (`--refresh`), so any change the stewards made after Sunday is in. Round 1 skips this.
2. Stops if round N−1 has no result in the collector data.
3. Sends `race_week` odds for round N. When the collector has a result the feature cache lacks, the model first rebuilds its training features (about 3 minutes; it prints `rebuilding`).
4. Writes the strategy lab's settings for the stage, `data/sim/2027-N-race_week.json` (`sim-export`). The lab reads them from the repo, not the database: commit the file and push to `main`, and both sites pick it up on their next build. Until then the lab shows that the race simulator has no settings for this stage.

It prints one line for the race (top 3 win odds, win and podium sums) and then `round N: stored 22 predictions, 110 factors`.

**Check on the live site:**

- `/race/N`: the race-week stage shows the model's odds, with the model version `pitwall-model/r3@7d38484`. Win odds add to 100%. The top 3 match the printed line. Each driver shows reasons.
- `/lab?round=N`, once the settings file is deployed: the race-week stage opens with Run enabled, and a run at the starting controls leaves every driver's odds unchanged.
- `/`: the favourite for round N matches the printed top 1.
- If round N−1 was re-collected and its result changed after Sunday (a penalty), run `after-race.sh --round N−1` again: it replaces the stored result.

## Saturday: after qualifying

```bash
scripts/weekend/after-quali.sh --round N
```

Run it once qualifying is over and Jolpica shows it (usually within an hour or two). On a sprint weekend, this is after Saturday's Grand Prix qualifying; the sprint is already run and is collected too.

1. Collects round N before its race (`--before-race`): practice, qualifying, the sprint if run, and OpenF1's starting grid. It stops if Jolpica has no qualifying for round N yet.
2. Sends `post_quali` odds for round N. It prints where the grid came from:
   - `grid from the OpenF1 starting grid`: the published grid with penalties. This matched the race grid exactly for 96.8% of 2025–26 drivers.
   - `grid from Jolpica's qualifying order (…)`: OpenF1 had no starting grid yet, so grid penalties are not applied (73.1% exact). If penalties are known, wait for OpenF1 and run the script again; sending again replaces the odds.
3. Writes the strategy lab's settings, `data/sim/2027-N-post_quali.json`, with the same grid. Commit it and push to `main`, as on Monday.

**Check on the live site:**

- `/race/N`: the post-qualifying stage shows the model's odds and version. The pole sitter's reasons include the grid factors (`front_row`, `pole_x_track_pole_win`). Win odds add to 100%.
- The change since race week looks plausible: big movers should match the qualifying result.

## Sunday or Monday: after the race

```bash
scripts/weekend/after-race.sh --round N
```

Run it once Jolpica has the result (usually a few hours after the flag; the next morning is safe).

1. Collects round N's result (`--refresh`, so Saturday's pre-race collection is replaced).
2. Sends the race result and, on a sprint weekend, the sprint result. It prints the winner, the classified count and the points total per session, then `round N: stored 22 race results, 22 sprint results` (0 sprint results on a normal weekend).

**Check on the live site:**

- `/race/N`: the result is shown, and the winner and podium match the official result.
- `/scoreboard`: round N is scored for every stage the model sent (pre-season, race week, post-qualifying), for base and news odds.
- Driver and team pages show round N in their form.

## If a step fails

The script stops at the first error, and nothing after it is sent. A request that fails local validation is never sent. Every step can be run again: collecting again adds a new snapshot, and sending again replaces what the app stored for that race and stage.

| What it prints | What it means | What to do |
| --- | --- | --- |
| `Jolpica has no round N in 2027.` | Jolpica has no 2027 schedule, or no round N. | Wait until Jolpica publishes it; check its round numbers against `calendar_2027.csv`. |
| `Jolpica has no qualifying yet for …` | Saturday step run too early. | Wait and run it again. |
| `Jolpica has no results yet for …` | Sunday step run too early. | Wait and run it again, or run it on Monday. |
| `round N−1 has no result in the collector data` | Monday step before the previous Sunday step. | Run `after-race.sh --round N−1`, then this again. |
| `no qualifying for … in the collector data yet` | The post-qualifying odds have no qualifying to read. | Run `after-quali.sh` again once Jolpica has qualifying. |
| `the collector's 2027 round N is …, the calendar says …` | Jolpica's round N is a different circuit from the app's. | Stop. The calendars disagree (a cancelled or moved race); fix `calendar_2027.csv` and the app's `races` together before sending anything. |
| `reserve … OpenF1 has no entry list naming him` | A driver off the season line-up started, but OpenF1 has not published the weekend's drivers yet. | Nothing was sent. Wait for OpenF1, then run the step again. Reserves need no manual step: the sender names them in `reserves` and the app stores them (`docs/results-ingest.md`). |
| `warning: OpenF1 has no entry list for … yet; using the season line-up` | `race-week.sh` ran before OpenF1 published the weekend's drivers. | Not an error; the odds were sent for the season line-up. If a reserve is announced, run `race-week.sh` again once OpenF1 has Practice 2 or later. `after-quali.sh` always uses the qualifying entry list. |
| `OpenF1 has no Qualifying entry list for … yet` | `after-quali.sh` ran before OpenF1 published the qualifying drivers. | Nothing was sent. Wait for OpenF1, then run the step again. |
| `reserve … is on the season line-up` | A line-up driver's `driver_id` in `lineup_2027.csv` differs from Jolpica's (a rookie's id, for example), so his result looks like a reserve's. | Nothing was sent. Correct `driver_id` in `lineup_2027.csv` to Jolpica's, then run the step again. |
| `fails local validation` with `rule 7: … points` | Points differ from the table: a race with reduced points (stopped early, as in 2021 Belgium). | Stop and fix by hand: nothing was sent, and nothing is to be sent for this race. Enter its result in the app by hand. The contract has no reduced-points scale (decided 18 December 2026). |
| `unknown Jolpica positionText` | Jolpica used a code not seen in 2018–2026. | Nothing was sent. Add it to `status_for` in `actors/f1-model/pitwall_model/results.py`, with a test. |
| `the app answered 401` | The app refused the token. | Check `INGEST_TOKEN` in `.env` against the app's secret, then run the step again. |
| `the app answered 422` and its errors | The app's checks disagree with the local ones. | Read the errors; usually the app's `drivers` or `races` differ from `lineup_2027.csv` or `calendar_2027.csv`. Fix the data, then run the step again. |
| `the app answered 5xx` after 3 retries, or `no answer` | The app or its database is down. | Wait and run the step again. |
| `the app answered 403` with `error code: 1010` | Cloudflare blocked the request. | Do not work around it. Report it: the fallback is the pull design (the job stores requests in Apify; the app imports them). |
| A Docker error | Docker is not running, or an image is missing. | Start Docker; `docker compose build dev` in the actor folder. |

After any failure, read the step's printed lines before running it again, and run with `--dry-run` first if anything was changed by hand.
