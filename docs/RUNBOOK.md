# Race-weekend runbook

The site is static: it shows the files in `public/data/`, and it is rebuilt by every push to `main`. A 2027 race weekend adds odds, results, news and weather to those files. One script does all of it:

```bash
scripts/weekend/auto.sh
```

It works out what is due from the calendar and the stored files, does that, runs the tests, commits the new files and pushes them to `main`. Run it by hand after each session, or let a timer run it (below). Every step can also be run on its own.

| When                                                               | What is due                            | Command for this step alone                                            |
| ------------------------------------------------------------------ | -------------------------------------- | ---------------------------------------------------------------------- |
| From 6 days before the race until qualifying, once a day           | `race_week` odds                       | `scripts/weekend/race-week.sh --round N`                               |
| From 6 days before the race until its start, twice a day           | Weather                                | `docker compose run --rm dev bun scripts/weekend/weather.ts --round N` |
| The same                                                           | News, if there is a key for it         | `docker compose run --rm dev bun scripts/weekend/news.ts --round N`    |
| From 2 hours after qualifying starts until the race, every 3 hours | `post_quali` odds                      | `scripts/weekend/after-quali.sh --round N`                             |
| From 3 hours after the race starts, then twice a day for 3 days    | Race and sprint result, and the scores | `scripts/weekend/after-race.sh --round N`                              |

Odds for a stage are not made once the race has started. Pre-season odds for all 24 rounds are already live (18 December 2026, `pitwall-model/r3@7d38484`).

Where the files go:

| File                           | What it holds                                                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------- |
| `data/weekends/2027-NN/`       | What each step stored for the round: `race_week`, `post_quali`, `results`, `news` and `weather`    |
| `data/sim/2027-N-<stage>.json` | The strategy lab's settings for that stage                                                         |
| `data/schedule/2027.json`      | When each round's sessions run; an estimate until Jolpica publishes the times                      |
| `public/data/*.json`           | The site's tables, made again from the files above and the backup in `data/app-export/2026-12-18/` |

The odds and results have the same form as the requests the Lovable app took (`docs/predictions-ingest.md`, `docs/results-ingest.md`), and are checked against the same rules.

## Before the season

1. **Images and packages.** Docker is running and the images are built: `docker compose build dev` in the repo root, in `actors/f1-collector` and in `actors/f1-model`. Build them again when a Dockerfile or a requirements file changes. The app's packages are installed with `docker compose run --rm dev bun install --frozen-lockfile` in the repo root.
2. **Collected history.** `actors/f1-collector/data` holds the 2018–2026 backfill. It is not in this repo. It is in the private repo PranavC225/pitwall-data, release `data-2026-12-17`, with restore steps in its notes.
3. **News key (optional).** Copy `.env.example` to `.env.local` and fill in the key. `.env.local` is ignored by git; `.env` is not, so the key must not go there. Without a key everything else works and no news is added. Try it with `news.ts --round 1 --dry-run`, which asks the model and stores nothing. The nine news feeds are listed in `src/lib/data/news-feeds.ts`; their terms of use have not been checked.
4. **Calendar and line-up.** Run this when Jolpica has the 2027 season. On 30 December 2026 it did not (exit code 75):

   ```bash
   docker compose run --rm dev bun scripts/weekend/check-season.ts
   ```

   It compares `actors/f1-model/calendar_2027.csv` and `lineup_2027.csv` with Jolpica and lists every difference. It also names each team that does not have two drivers in the line-up, and each driver Jolpica has in two teams: check by eye which team is the current one. A race's name may differ ("Sao Paulo" or "Brazilian Grand Prix"); that is only text. If nothing else differs, only the session times are left to make: run `schedule.ts` from the commands below, then the tests, commit and push, and run `git pull` in the timer's clone if it already exists.

   Correct anything else in two places: the CSV file, which the model reads, and `races.json` or `drivers.json` in `data/app-export/2026-12-18/`, from which the site's own tables are made.
   - **Races that change places:** change their `round` and dates, not the circuit. The weather and news of the backup then stay with their race.
   - **Another driver:** change the row of the driver he replaces (`driver_id`, code, name, number, and the team if it differs). In `drivers.json` keep the row's `id`, set `driver_skill`, `experience` and `wet_skill` to 0.5 and `last_season_position` to null, and remove the rows of `news_events.json` that have this `id` as `driver_id`: they are about the old driver.

   Then make everything that depends on them again, in this order. It needs the collected history (step 2) and `jq`:

   ```bash
   bash scripts/static/rebuild-preseason.sh
   # Only if it says "pre-season odds changed": the strategy lab's settings, too.
   (cd actors/f1-model && docker compose run --rm dev python -m pitwall_model sim-export --season 2027 --stage pre_season)
   docker compose run --rm dev bun scripts/static/export-data.ts \
     --backup data/app-export/2026-12-18 --requests data/model-requests/pre_season --stage pre_season
   docker compose run --rm dev bun scripts/weekend/schedule.ts
   docker compose run --rm dev bun run test
   ```

   Look at the changes with `git diff --stat`, commit them and `git push origin main`. If the timer's clone (below) already exists, run `git pull` in it: `auto.sh` fetches only when something is due, and what is due depends on the calendar.

   Do this before round 1. Changing the line-up later would make the stored files of earlier rounds invalid. It is not needed either: a driver who joins or changes team during the season is handled each weekend (see "Special cases").

5. **A rehearsal.** `scripts/weekend/race-week.sh --round 1 --dry-run` collects, makes the odds and checks them, and stores nothing.

## The timer

`auto.sh` needs a clean `main` branch, so give the timer its own clone. Then it is never in the way of other work:

```bash
git clone https://github.com/PranavC225/pitwall-predictor ~/pitwall-weekends
cp -r actors/f1-collector/data ~/pitwall-weekends/actors/f1-collector/
cp -r actors/f1-model/data ~/pitwall-weekends/actors/f1-model/
cp .env.local ~/pitwall-weekends/        # only if there is a news key
cd ~/pitwall-weekends
docker compose run --rm dev bun install --frozen-lockfile
scripts/weekend/auto.sh --dry-run        # says what is due
env -i HOME="$HOME" PATH=/usr/bin:/bin GIT_TERMINAL_PROMPT=0 git push --dry-run origin main
```

The last line checks that git can push without asking for a password, as it must from a timer. It pushes nothing and should print `Everything up-to-date`.

Then add this line with `crontab -e`:

```text
*/30 * * * * $HOME/pitwall-weekends/scripts/weekend/auto.sh >> $HOME/pitwall-weekends/weekend.log 2>&1
```

- **It runs only while the computer and WSL are on.** The next run makes up for missed ones, but odds, weather and news are made only before the race starts. Without a run in race week, that round has no `race_week` odds, weather or news; without one between qualifying and the race, it has no `post_quali` odds. Results are always made up for.
- **Only one run at a time.** A second one says `another run is going` and stops.
- **Exit codes:** 0 when all is done or nothing is due, 75 when a session's data is not published yet, 1 when something failed. After 75 or 1 the next run tries again.
- **It commits only** `data/weekends/`, `data/schedule/`, `data/sim/` and `public/data/`, and only files its own jobs made. It rebases on `origin/main` first and pushes only after the tests pass.
- **It pushes only its own commits.** They have the line `Made-by: scripts/weekend/auto.sh`. If `main` holds any other commit that is not pushed, it stops and lists it. A commit of its own that you amend keeps the line, so it is pushed with your change if that touches only race-weekend files.
- **It keeps notes** in `.weekend-*.local` files in the clone's root, which git ignores.
- **GitHub Actions instead of a computer at home** has not been built or tried. It would need the collected history (92 MB, in the private release), the news key as a secret and a commit step like the one in `.github/workflows/preseason.yml`.

`auto.sh --dry-run` only says what is due. `auto.sh --no-push` does the work and the tests but leaves the files uncommitted, on any branch. Look at them with `git diff`, then commit and push them by hand.

## One step by hand

Run the command from the first table in the root of a clone on `main`, then look, commit and push. Use another clone than the timer's: a run that starts there in between can mix its files with yours. The timer pushes too, so pull first:

```bash
git pull --rebase
scripts/weekend/after-quali.sh --round N
git status --short && git diff --stat
docker compose run --rm dev bun run test
git add data/weekends data/schedule data/sim public/data
git commit -m "chore(data): round N post_quali"
git push origin main
```

Every command stops at its first error and stores nothing after it. Each can be run again: the same odds or results change no file, and new ones replace the old. Add `--dry-run` to rehearse it; the model's files are then only in `actors/f1-model/out/` (`requests/`, `results/` and `sim/`).

**`race-week.sh`** collects every finished 2027 race not collected yet and collects round N−1 again, so any change the stewards made after Sunday is in. It then makes the odds and the strategy lab's settings. When the collector has a result the model's features lack, the model first rebuilds them (about 3 minutes; it prints `rebuilding`). When round N−1's result changed after Sunday, run `after-race.sh --round N−1` again: it replaces the stored result and scores that race again. `auto.sh` does this by itself for 3 days after the race.

**`after-quali.sh`** needs Jolpica to show qualifying, usually within an hour or two. On a sprint weekend it is for the Grand Prix qualifying; the sprint has been run by then and is collected too. It prints where the grid came from:

- `grid from the OpenF1 starting grid`: the published grid with penalties. It matched the race grid exactly for 96.8% of 2025–26 drivers.
- `grid from Jolpica's qualifying order (…)`: OpenF1 had no starting grid yet, so grid penalties are not applied (73.1% exact). Run it again later, before the race. `auto.sh` does so every 3 hours.

**`after-race.sh`** needs Jolpica to have the result, usually a few hours after the flag. It prints the winner, the classified count and the points total of the race, and of the sprint if there was one.

## Checks on the live site

The site follows a push once the `pages` workflow is done. If its tests or its browser check fail, the old site stays.

After `race_week` or `post_quali` odds:

- `/race/N` offers the new stage, with the model version `pitwall-model/r3@7d38484`. Win odds add to 100%, and the top 3 match the printed line. Each driver shows reasons. After qualifying, the pole sitter's include the grid factors (`front_row`, `pole_x_track_pole_win`).
- `/lab?round=N` opens that stage with Run enabled. A run at the starting controls leaves every driver's odds unchanged.
- `/` shows the printed favourite for round N.

After the results:

- `/scoreboard` scores round N for every stage that has odds, with and without news.
- No page shows the finishing order. Check the winner in the line the command printed.

## If a step fails

`auto.sh` and the timer's log show both kinds of message. After any failure, read the lines above the message first.

**Messages of `auto.sh`:**

| What it prints                                                                                                                                        | What to do                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `nothing is due`, `another run is going`, `no file changed`                                                                                           | Nothing.                                                                                                                                                                                                                                                                 |
| `… the data is not out yet`                                                                                                                           | Nothing. The next run tries again.                                                                                                                                                                                                                                       |
| `… failed (exit 1)`                                                                                                                                   | The step's own message is above it; see the next table. Other steps still run, and what they made is pushed.                                                                                                                                                             |
| `news for round N failed (exit 1)`                                                                                                                    | The feeds or the language model did not answer. A failed step is tried again at every run, which can use up a free key's daily limit. If that goes on, take the key out of `.env.local`.                                                                                 |
| `could not work out what is due`                                                                                                                      | Usually Docker is not running.                                                                                                                                                                                                                                           |
| `could not reach the remote repository`, `the push failed`                                                                                            | Check the network and the login (`gh auth status`). The files are committed locally, and the next run pushes them.                                                                                                                                                       |
| `the tests fail with the new files, so they are not pushed`                                                                                           | Run `docker compose run --rm dev bun run test` and read the failure. The commit stays on the local `main` until the tests pass or it is thrown away (below).                                                                                                             |
| `this needs the main branch checked out`, `there are other changes here`, `main has commits that are not pushed and that this script did not make, …` | Somebody worked in this clone. Push that work or put it on a branch, or use a clone of its own for the timer.                                                                                                                                                            |
| `these race-weekend files were not made by this script, or were changed since; …`                                                                     | A step was run by hand, `--no-push` was used, or a run was killed in the middle of a step. Commit and push the files if they are good. If not, or if unsure, put them away with `git stash -u`. They are made again as described below for a commit that is thrown away. |
| `an earlier run made these files and did not commit them; …`                                                                                          | Run `auto.sh` without `--no-push`. It commits them, or says why it cannot (the row above).                                                                                                                                                                               |
| `a rebase is in progress here`                                                                                                                        | Finish it, or `git rebase --abort`. A rebase that `auto.sh` itself left half done is undone by its next run.                                                                                                                                                             |
| `main and the commits made here change the same lines`                                                                                                | Both this clone and somebody else changed the race-weekend files. Throw this clone's commits away (below), so that the files are made again.                                                                                                                             |

To throw away what `auto.sh` committed but did not push, first look at it with `git log origin/main..main`. Then, in the timer's clone:

```bash
git reset --hard origin/main
rm -f .weekend-unfinished.local .weekend-unpushed.local .weekend-made.local .weekend-rebase.local
```

The next run makes race-week odds and results again at once, and the rest when it is due again (the first table). To have everything made at once, delete `.weekend-runs.local` too. Odds that were not pushed before the race started cannot be made again.

**Messages of the steps:**

| What it prints                                                                                                             | What it means                                                                            | What to do                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Jolpica has no round N in 2027.`                                                                                          | Jolpica has no 2027 schedule, or no round N.                                             | Wait until it does, then run `check-season.ts`.                                                                                                                                                                                                                                                                                         |
| `Jolpica has no qualifying yet for …`, `no qualifying for … in the collector data yet`, `Jolpica has no results yet for …` | Run too early (exit code 75).                                                            | Wait and run it again.                                                                                                                                                                                                                                                                                                                  |
| `round N−1 has no result in the collector data yet`                                                                        | The odds need the previous race's result (exit code 75).                                 | Run `after-race.sh --round N−1`, then this again. If that race was cancelled, see "Special cases".                                                                                                                                                                                                                                      |
| `the collector's 2027 round N is …, the calendar says …`                                                                   | Jolpica's round N is at another circuit.                                                 | Stop. A race was moved or cancelled; see "Special cases".                                                                                                                                                                                                                                                                               |
| `… has started (…): its … can no longer change`                                                                            | Only results can be stored once a race has started.                                      | Nothing.                                                                                                                                                                                                                                                                                                                                |
| `round N's start, …, is an estimate`                                                                                       | Jolpica has not published the time.                                                      | Check it. The odds can change up to that time, and the timer changes them by itself. If the race starts earlier, take the timer's line out of `crontab -e` before the real start and put it back after the race. A correction in `data/schedule/` does not last: the next `race-week.sh` or `after-quali.sh` writes the estimate again. |
| `warning: OpenF1 has no entry list for … yet; using the season line-up`                                                    | `race-week.sh` ran before OpenF1 named the weekend's drivers.                            | Not an error. If a reserve is announced, run it again once OpenF1 has Practice 2.                                                                                                                                                                                                                                                       |
| `OpenF1 has no Qualifying entry list for … yet`, `reserve …: OpenF1 has no entry list naming him`                          | OpenF1 is later than Jolpica.                                                            | Wait and run it again.                                                                                                                                                                                                                                                                                                                  |
| `reserve … is on the season line-up`                                                                                       | His `driver_id` in `lineup_2027.csv` differs from Jolpica's, so he looks like a reserve. | Before round 1, correct the line-up ("Before the season", step 4). Later, ask for a code change: the stored rounds hold the old id.                                                                                                                                                                                                     |
| `OpenF1's team … is not a line-up team, and its drivers … do not tell which one it is`                                     | A team has a new name, and none or both of its season drivers are in it.                 | Add the name to the team matching in `actors/f1-model/pitwall_model/entries.py`, with a test.                                                                                                                                                                                                                                           |
| `… drove for … in the race and … in the sprint`                                                                            | A driver changed team between the two.                                                   | The contract has one team per driver, so the result cannot be stored. Treat it as a race with reduced points ("Special cases").                                                                                                                                                                                                         |
| `fails local validation` with `rule 7: … points`                                                                           | The points differ from the table: a race with reduced points.                            | See "Special cases".                                                                                                                                                                                                                                                                                                                    |
| `unknown Jolpica positionText`                                                                                             | Jolpica used a code not seen in 2018–2026.                                               | Add it to `status_for` in `actors/f1-model/pitwall_model/results.py`, with a test.                                                                                                                                                                                                                                                      |
| `no news: …`                                                                                                               | There is no news key (exit code 78), or a setting is incomplete.                         | Fill in `.env.local`, or leave it: `auto.sh` skips news without a key.                                                                                                                                                                                                                                                                  |
| A Docker error                                                                                                             | Docker is not running, or an image is missing.                                           | Start Docker; build the image again ("Before the season", step 1).                                                                                                                                                                                                                                                                      |

## Special cases

**A reserve, or a driver in another team's car.** Nothing to do. The weekend's drivers come from OpenF1, and a reserve is added to the site by himself. A season driver who drives for another team is sent with that team, and his odds use it. The site still lists him, and that team's news, under his season team.

**A line-up change during the season.** The same. Do not edit `lineup_2027.csv` after round 1: it has to match the site's own driver table, and the stored files of earlier rounds are checked against that table.

**A cancelled race.** `auto.sh` keeps waiting for its result, so it never makes the next race's `race_week` odds. Make those by hand, with M as the next round. Do it in the timer's clone, because its collected data is up to date. First take the timer's line out with `crontab -e`. The first command below waits for a run that is still going. Put the line back after the push.

```bash
flock .weekend-lock.local true
git pull --rebase
(cd actors/f1-collector && docker compose run --rm dev python -m pitwall_collect collect --season 2027)
cd actors/f1-model
docker compose run --rm dev python -m pitwall_model publish --season 2027 --stage race_week --round M --dry-run
docker compose run --rm dev python -m pitwall_model sim-export --season 2027 --stage race_week --round M --out out/sim
cd ../..
docker compose run --rm dev bun scripts/weekend/store.ts --round M \
  race_week=actors/f1-model/out/requests/2027-M-race_week.json sim=actors/f1-model/out/sim/2027-M-race_week.json
```

Then commit and push as in "One step by hand". The other steps of round M are not affected. If Jolpica gives the later races new round numbers, the collector refuses them, because their circuits no longer match `calendar_2027.csv`. That needs a code change: the stored files and the site's calendar use the old numbers.

**Reduced points** (a race stopped early, as in Belgium in 2021). The contract has no reduced-points scale (decided 18 December 2026), so the result cannot be stored and the race is not scored. `auto.sh` reports the failure at every run for the rest of the season. It also makes no `race_week` odds for the next race; run `race-week.sh --round N+1` by hand.

**A driver in two teams on one weekend** (one in the sprint, another in the race). The contract has one team per driver, so the result is refused, with the same effect as reduced points.

**A team with a new name in OpenF1.** The scripts recognise it by the line-up drivers entered under that name. When those drivers do not tell which team it is, the odds step stops with an error that names the team, and the code has to be changed. One case gives no error: two teams that are renamed at the same time and also swap all their drivers would be taken for each other.

**Odds pushed late.** `auto.sh` makes odds only before the race starts. When the push fails and succeeds only after the start, they go public late. `generated_at` in the round's file and the commit's time still show when they were made.

**The pre-season workflow** (`preseason.yml`). Do not run it once the season has begun: it would replace the pre-season odds of races already run. It does not make the strategy lab's settings in `data/sim/` either: when it has changed the odds, run the `sim-export` command from "Before the season", step 4, and commit the result.

## The Lovable app

Until its hosting stops, the old app can still be sent to: add `--lovable` to `race-week.sh`, `after-quali.sh` or `after-race.sh`. It then stores nothing for the static site except the lab's settings in `data/sim/`. `auto.sh` never sends to the app.

It needs `actors/f1-model/.env` with `INGEST_URL` (the published app plus `/api/admin/predictions`) and `INGEST_TOKEN`. The results endpoint is derived from it; set `INGEST_RESULTS_URL` only if it lives elsewhere. Never print or paste the `.env`. To see whether an endpoint is live, POST an empty body without a token; `401` means yes, `404` no:

```sh
base=$(grep -m1 '^INGEST_URL=' actors/f1-model/.env | cut -d= -f2- | sed 's#/api/.*##')
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' \
  -H 'User-Agent: pitwall-model-publisher/1.0 (+https://github.com/PranavC225/pitwall-predictor)' \
  --data '{}' "$base/api/admin/results"
```

| What it prints                                         | What to do                                                                                                                      |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `the app answered 401`                                 | Check `INGEST_TOKEN` in `.env` against the app's secret.                                                                        |
| `the app answered 422` and its errors                  | The app's `drivers` or `races` differ from `lineup_2027.csv` or `calendar_2027.csv`. Correct the data, then run the step again. |
| `the app answered 5xx` after 3 retries, or `no answer` | The app or its database is down. Wait and run the step again.                                                                   |
| `the app answered 403` with `error code: 1010`         | Cloudflare blocked the request. Do not work around it.                                                                          |
