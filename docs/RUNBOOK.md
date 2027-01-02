# Race-weekend runbook

The site is static: it shows the files in `public/data/`, and it is rebuilt by every push to `main`. A 2027 race weekend adds odds, results, news and weather to those files, and the race to the replay and qualifying pages. One script does all of it:

```bash
scripts/weekend/auto.sh
```

It works out what is due from the calendar and the stored files, does that, runs the tests, commits the new files and pushes them to `main`. GitHub Actions runs it for you ("Automatic runs on GitHub" below); no computer at home is needed. Every step can also be run by hand.

Odds follow events: a race's result, the practice day, qualifying, and a last look at the grid. Weather and news follow the clock: the news is collected every day for the next race, until the season's last one.

| When                                                                                                                      | What is due                                                   | Command for this step alone                                            |
| ------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Once, from 6 days before the race, when the previous race's result is stored or 72 hours have passed since its start      | `race_week` odds                                              | `scripts/weekend/race-week.sh --round N`                               |
| Once, 6 hours after the first practice starts                                                                             | `race_week` odds again, with the drivers who are really there | `scripts/weekend/after-practice.sh --round N`                          |
| 2 hours after qualifying starts, and again 3 hours before the race. Until the official starting grid is out, at every run | `post_quali` odds                                             | `scripts/weekend/after-quali.sh --round N`                             |
| Every 12 hours, from 6 days before the race until its start                                                               | Weather                                                       | `docker compose run --rm dev bun scripts/weekend/weather.ts --round N` |
| Once a day, from 6:00 in Stockholm on, for the next race only; in its race week every 12 hours until the start            | News, if there is a key for it                                | `docker compose run --rm dev bun scripts/weekend/news.ts --round N`    |
| Once, when a race's result is stored or changes, from the season's third result on                                        | New odds for every later race not yet in its race week        | `scripts/weekend/after-result.sh --round N`                            |
| From 3 hours after the race starts; when stored, again every 12 hours for 3 days                                          | Race and sprint result, and the scores                        | `scripts/weekend/after-race.sh --round N`                              |
| From 2 hours after qualifying starts until 84 hours after the race starts, until the round is on the page                 | The qualifying page's laps                                    | `scripts/weekend/quali-laps.sh --round N`                              |
| After every run of the results job, so about every 12 hours, until 84 hours after the race starts                         | The race on the replay page                                   | `scripts/weekend/replay.sh --round N`                                  |

The odds for later races are the model's `race_week` odds, made early. They start once three races of the season have a result: after one or two, such odds gained little on wins and were worse on podiums than the season-start ones (`docs/work/PRA-62-later-races.md`, "Backtest"). The site shows them with the label "After round N" until that race's own `race_week` odds replace them. They are due again when a stored result is added or changed, not otherwise. They use the season's line-up: a driver who changes teams or leaves shows in a race's odds only once that race has an entry list.

A step whose data is not published yet stays due, and the next run tries it again. Practice pace changes no odds before qualifying: the model has no such input for `race_week`, and uses the weekend's practice pace only in `post_quali`.

Odds for a stage are not made once the race has started. Pre-season odds for all 24 rounds are already live (18 December 2026, `pitwall-model/r3@7d38484`).

Where the files go:

| File                                 | What it holds                                                                                                                                                                                                  |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `data/weekends/2027-NN/`             | What each step stored for the round: `outlook` (the odds made after an earlier race's result), `race_week`, `post_quali`, `results`, `news` and `weather`                                                      |
| `data/sim/2027-N-<stage>.json`       | The strategy lab's settings for that stage                                                                                                                                                                     |
| `data/schedule/2027.json`            | When each round's sessions run; an estimate until Jolpica publishes the times                                                                                                                                  |
| `data/climate/2027.json`             | The usual weather of each race, shown until there is a forecast. No step writes it: after a change of the calendar or of the sessions' times, run `docker compose run --rm dev bun scripts/weekend/climate.ts` |
| `data/replay/`, `public/data/quali/` | One file per race for the replay page and one per session for the qualifying page, each with an `index.json`. They are made from OpenF1's data and are under its licence, CC BY-NC-SA 4.0                      |
| `public/data/*.json`                 | The site's tables, made again from the files above and the backup in `data/app-export/2026-12-18/`                                                                                                             |

The odds and results have the same form as the requests the Lovable app took (`docs/predictions-ingest.md`, `docs/results-ingest.md`), and are checked against the same rules.

## Before the season

1. **Images and packages.** Docker is running and the images are built: `docker compose build dev` in the repo root, in `actors/f1-collector` and in `actors/f1-model`. Build them again when a Dockerfile or a requirements file changes. The app's packages are installed with `docker compose run --rm dev bun install --frozen-lockfile` in the repo root.
2. **Collected history.** `actors/f1-collector/data` holds the 2018–2026 backfill. It is not in this repo. It is in the private repo PranavC225/pitwall-data, release `data-2026-12-17`, with restore steps in its notes.
3. **News key (optional).** GitHub Actions takes it from a secret (below). To fetch news on your own computer, copy `.env.example` to `.env.local` and fill in the key there. `.env.local` is ignored by git; `.env` is not, so the key must not go there. Without a key everything else works and no news is added. Try it with `news.ts --round 1 --dry-run`, which asks the model and stores nothing. The nine news feeds are listed in `src/lib/data/news-feeds.ts`; their terms of use have not been checked.
4. **Calendar and line-up.** Run this when Jolpica has the 2027 season. On 30 December 2026 it did not (exit code 75):

   ```bash
   docker compose run --rm dev bun scripts/weekend/check-season.ts
   ```

   It compares `actors/f1-model/calendar_2027.csv` and `lineup_2027.csv` with Jolpica and lists every difference. It also names each team that does not have two drivers in the line-up, and each driver Jolpica has in two teams: check by eye which team is the current one. A race's name may differ ("Sao Paulo" or "Brazilian Grand Prix"); that is only text. If nothing else differs, only the session times are left to make: run `schedule.ts` from the commands below, then `climate.ts` (the usual weather at the new times) and `bun scripts/static/export-data.ts` in the same way, then the tests, commit and push, and run `git pull` in the timer's clone if you use one.

   Correct anything else in two places: the CSV file, which the model reads, and `races.json` or `drivers.json` in `data/app-export/2026-12-18/`, from which the site's own tables are made.

   - **Races that change places:** change their `round` and dates, not the circuit. The news of the backup then stays with its race. The usual weather was worked out for the old dates: run `schedule.ts`, `climate.ts` and the export again.
   - **Another driver:** change the row of the driver he replaces (`driver_id`, code, name, number, and the team if it differs). In `drivers.json` keep the row's `id`, set `driver_skill`, `experience` and `wet_skill` to 0.5 and `last_season_position` to null, and remove the rows of `news_events.json` that have this `id` as `driver_id`: they are about the old driver.
   - **Collected news:** it is stored every day from January on, so correct `data/weekends/2027-*/news.json` too. Run `git pull` first. When races change places, move the file to the folder of its race's new round. For another driver, or a driver who changes team, remove the `rows` with this `id` as `driver_id`, and the entries with it under `helps` in other rows (the whole `helps` when nothing is left in it). The export refuses news of another race and drivers on the wrong team, but it cannot see that a row is about the driver who was replaced.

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

   The `laps` column of the calendar is calculated from the 290 km rule (docs/SPEC.md, "Race distance"). When the official lap counts are out, compare them. If one differs, change it in the CSV file. `src/test/race-distance.test.ts` calculates every count from the rule, so give that circuit an exception there, as Monaco has; the tests that name a count for Bahrain or Las Vegas need the new number too. Then rebuild the race page's data and the simulator's settings:

   ```bash
   docker compose run --rm dev bun scripts/static/export-data.ts \
     --backup data/app-export/2026-12-18 --requests data/model-requests/pre_season --stage pre_season
   (cd actors/f1-model && docker compose run --rm dev python -m pitwall_model sim-export --season 2027 --stage pre_season)
   docker compose run --rm dev bun run test
   ```

   Look at the changes with `git diff --stat`, commit them and `git push origin main`. If you use a timer on a computer (below), run `git pull` in its clone: `auto.sh` fetches only when something is due, and what is due depends on the calendar.

   Do this before round 1. Changing the line-up later would make the stored files of earlier rounds invalid. It is not needed either: a driver who joins or changes team during the season is handled each weekend (see "Special cases").

5. **A rehearsal.** `scripts/weekend/race-week.sh --round 1 --dry-run` collects, makes the odds and checks them, and stores nothing.
6. **GitHub Actions.** Set up its two secrets as soon as the calendar is in, and try it (next section): the news is collected every day, also long before round 1. In the two weeks before round 1, try it once more and look whether GitHub has switched the workflow off.

## Automatic runs on GitHub

`.github/workflows/race-weekend.yml` looks every hour, at 23 minutes past, whether anything is due. Mostly nothing is, and the run ends after a minute or two. When something is, it fetches the private 2018–2026 data, collects the 2027 races already driven and runs `auto.sh`. `auto.sh` pushes the odds, results, weather and news to `main` first, and the `pages` workflow starts at once. Only then does it make the files of the replay and qualifying pages, push again and start `pages` again. A failure there holds nothing else up: files that cannot be pushed are dropped, and a later run makes them again. A schedule works only for a workflow file on `main`.

GitHub starts these hourly runs late, often only every five to eight hours. For news and weather that does not matter. For a race weekend it does: the last look at the grid is due three hours before the race. So from a day before a session's data is due until the result is stored, every run that is not only a check ends with a second job, `wait`. It waits for the time at which the data is due and then starts the workflow again. When the data is not published yet, or the run fails, the next one comes half an hour later. A newer waiting job replaces the one before, so the runs do not pile up, and none waits for more than five hours: then the next run goes on waiting. Twelve hours after the race starts this ends, also when the race was cancelled.

**Two secrets.** Add them in this repo under Settings, Secrets and variables, Actions, New repository secret. Never put them in a file or a chat.

| Name                 | What it is                                                                                            | Without it                       |
| -------------------- | ----------------------------------------------------------------------------------------------------- | -------------------------------- |
| `PITWALL_DATA_TOKEN` | A GitHub token that can only read the private repo `pitwall-data`                                     | Nothing is made: the run fails   |
| `NEWS_LLM_API_KEY`   | The key of the language model that reads the news; by default a Groq key (console.groq.com, API Keys) | No news; everything else is made |

To make the token: GitHub, your profile picture, Settings, Developer settings, Personal access tokens, Fine-grained tokens, Generate new token.

- Resource owner: your own account.
- Expiration: a date after the last race of the season. The default is 30 days, which is too short.
- Repository access: Only select repositories, and there only `pitwall-data`.
- Permissions: Repository permissions, Contents, **Read-only**. Nothing else ("Metadata: Read-only" is added by itself).

The workflow pushes to this repo with the token GitHub gives each run, so your token needs no write access.

**Try it.** Actions, Race weekend, Run workflow, and leave the box "Only check the setup" ticked. It says what is due, fetches the private data and asks the news model about one made-up story, and changes nothing. If it is green and has no warning about the news key, both secrets work. To do what is due at once instead of at the next full run, take the tick out.

To see outside a race weekend that a run can wait and start the next one, leave the box ticked and enter a number of minutes, 300 at most, in the field below it. After that time a second check starts by itself, and no third one.

**Another news model.** Set the repository variables `NEWS_LLM_BASE_URL` and `NEWS_LLM_MODEL` (the tab next to the secrets), and put that provider's key in `NEWS_LLM_API_KEY`. The provider must take OpenAI-style chat requests with a JSON schema.

What to know:

- **GitHub switches the schedule off after 60 days without activity in the repo.** The daily news normally prevents that, as a day with a new story about a team or driver is a commit, also when the model keeps none of them: the file lists the stories left out too. (Only a story with an unusable answer is not stored; it is asked about again.) It can still happen when there is no key for the news, or between the season's last race and the next calendar. Switch it on again under Actions, Race weekend, Enable workflow, or with `gh workflow enable race-weekend.yml`.
- **A scheduled run can start hours late**, so the daily news comes some time after 6:00, not at 6:00. Only odds and results after a session come on time, because a run waits for them. At least one scheduled run must start in the day before each session's data is due, to begin the wait. A run that is missed is made up for by the next one, but odds, weather and news are made only before the race starts.
- **In a race weekend one run is always in progress**, also for hours, and others end as "cancelled". Both are right: the one waits, and the others were replaced by it.
- **A failed run** is reported to the person who last changed the schedule in the workflow file, by email if GitHub's notification settings allow it. In a race weekend the email comes only when the waiting is over, and for a run that another run started there may be none, so look at Actions then. The next run tries again. Data that is not published yet is no failure: the run is green, with a note.
- **An expired token stops everything**, also weather and news. The run says `PITWALL_DATA_TOKEN may have expired`. Make a new one and replace the secret.
- **Every run starts on an empty computer.** What a failed run did not push is gone, and the next run makes it again. Nothing has to be cleaned up.
- **The times of the last runs** are kept in the Actions cache. If GitHub drops them, everything that has a clock or an event is made once more, which does no harm.
- **To stop it:** Actions, Race weekend, Disable workflow, or `gh workflow disable race-weekend.yml`. Cancel the run in progress too; otherwise it ends as failed, as it cannot start the next one.

## A timer on a computer instead

Only if GitHub Actions cannot be used. Use one of the two, not both: disable the workflow first. `auto.sh` needs a clean `main` branch, so give the timer its own clone. Then it is never in the way of other work:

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

- **It runs only while the computer and WSL are on.** The next run makes up for missed ones, but odds, weather and news are made only before the race starts. Without a run in race week, that round has no `race_week` odds or weather, and no news from that week; without one between qualifying and the race, it has no `post_quali` odds. Results are always made up for. The files of the replay and qualifying pages are made by themselves until 84 hours after the race starts; later, run their two scripts by hand.
- **Only one run at a time.** A second one says `another run is going` and stops.
- **Exit codes:** 0 when all is done or nothing is due, 75 when a session's data is not all published yet, 1 when something failed. After 75 or 1 the next run tries again.
- **It commits only** `data/weekends/`, `data/schedule/`, `data/sim/`, `data/replay/` and `public/data/`, and only files its own jobs made. It rebases on `origin/main` first and pushes only after the tests pass.
- **It pushes only its own commits.** They have the line `Made-by: scripts/weekend/auto.sh`. If `main` holds any other commit that is not pushed, it stops and lists it. A commit of its own that you amend keeps the line, so it is pushed with your change if that touches only race-weekend files.
- **It keeps notes** in `.weekend-*.local` files in the clone's root, which git ignores.

`auto.sh --dry-run` only says what is due. `auto.sh --no-push` does the work and the tests but leaves the files uncommitted, on any branch. Look at them with `git diff`, then commit and push them by hand.

## One step by hand

Run the command from the first table in the root of a clone on `main`, then look, commit and push. Your clone needs the collected history ("Before the season", step 2). If you use a timer on a computer, take another clone than the timer's: a run that starts there in between can mix its files with yours. The automatic runs push too, so pull first:

```bash
git pull --rebase
scripts/weekend/after-quali.sh --round N
git status --short && git diff --stat
docker compose run --rm dev bun run test
git add data/weekends data/schedule data/sim data/replay public/data
git commit -m "chore(data): round N post_quali"
git push origin main
```

Every command stops at its first error and stores nothing after it. Each can be run again: the same odds or results change no file, and new ones replace the old. Add `--dry-run` to rehearse it; the model's files are then only in `actors/f1-model/out/` (`requests/`, `results/` and `sim/`).

**`race-week.sh`** collects every finished 2027 race not collected yet and collects round N−1 again, so any change the stewards made after Sunday is in. It then makes the odds and the strategy lab's settings. When the collector has a result the model's features lack, the model first rebuilds them (about 3 minutes; it prints `rebuilding`). When round N−1's result changed after Sunday, run `after-race.sh --round N−1` again: it replaces the stored result and scores that race again. `auto.sh` does this by itself for 3 days after the race.

**`after-practice.sh`** makes the `race_week` odds again with the drivers OpenF1 names for the practice day. A reserve or a swap announced on Thursday or Friday is in them. It is only for the time between practice and qualifying.

**`after-quali.sh`** needs Jolpica to show qualifying, usually within an hour or two. On a sprint weekend it is for the Grand Prix qualifying; the sprint has been run by then and is collected too. It prints where the grid came from:

- `grid from the OpenF1 starting grid`: the published grid with penalties. It matched the race grid exactly for 96.8% of 2025–26 drivers.
- `grid from Jolpica's qualifying order (…)`: OpenF1 had no starting grid yet, so grid penalties are not applied (73.1% exact). The odds are stored, and for the static site the script exits 75 to say that they should be made again. With `--lovable` it does not: look for this line yourself and run the script again. `auto.sh` publishes them and tries again at every run until the race starts; the same odds again make no commit. By hand, run it again later, before the race.

**`after-race.sh`** needs Jolpica to have the result, usually a few hours after the flag. It prints the winner, the classified count and the points total of the race, and of the sprint if there was one.

**`after-result.sh`** needs round N's result on the site: run `after-race.sh` first. If a later round has a result too, it does nothing: that round's own run makes the odds. If fewer than three races of the season have a result, it makes none. Otherwise it makes odds and the strategy lab's settings for every later race whose race week has not begun, in one run of the model, and stores the odds as `outlook.json` in each race's folder. An `outlook.json` stays there after the race's `race_week` odds arrive; the site then ignores it.

**`quali-laps.sh`** collects qualifying and the telemetry of each driver's fastest lap (two to four minutes, because OpenF1 allows few requests), and makes the session's file. It does not wait for the race. Only the Grand Prix qualifying is on the page, not sprint qualifying.

**`replay.sh`** needs round N's result on the site: run `after-race.sh` first. It collects the race again and makes its file. The start line, the direction and the lap come from the weekend's qualifying file, or else from another year's replay of the circuit.

Both change only round N's file and its line in the index. OpenF1 can be late or incomplete, so until two days after the race's date they write nothing when something is missing, and exit 75. From then on they make the file with what there is, or list the round as left out, with the reason. A qualifying session listed as left out is not tried again by itself, and a race only until 84 hours after its start: run the script by hand if OpenF1 completes the data later. If the collector itself finds nothing to collect until the 84 hours are over, the round is not listed at all. To look at a race that is already on the page again, run the script for it. Every run makes the file from the data there is at that moment, also when OpenF1 then has less than before. Only when nothing can be made from it does the file there is stay.

## Checks on the live site

The site follows a push once the `pages` workflow is done. If its tests or its browser check fail, the old site stays, and later race-weekend runs do not start it again until they have new files: start it by hand (Actions, `pages`, Run workflow).

After a race's result, from the third on, the later races on `/` say "After round N", and so do their race pages and the lab. The driver and team pages show each race's latest odds.

After `race_week` or `post_quali` odds:

- `/race/N` offers the new stage, with the model version `pitwall-model/r3@7d38484`. Win odds add to 100%, and the top 3 match the printed line. Each driver shows reasons. After qualifying, the pole sitter's include the grid factors (`front_row`, `pole_x_track_pole_win`).
- `/lab?round=N` opens that stage with Run enabled. A run at the starting controls leaves every driver's odds unchanged.
- `/` shows the printed favourite for round N.
- `/news` lists the week's stories. Staff changes and rumours are under "Staff and rumours" and never change the odds. The language model decides what is a rumour, so open a source or two.

After the results:

- `/scoreboard` scores round N for every stage that has odds, with and without news.
- `/replay` opens with the new race, and its last lap shows the finishing order: compare the winner with the line `after-race.sh` printed. The simulated race can be switched on.
- `/qualifying` opens with the new session, from Saturday evening on.

## If a step fails

`auto.sh`, and so the log of the GitHub run or of the timer, shows both kinds of message. After any failure, read the lines above the message first.

**Messages of the GitHub workflow:**

| What it prints                                                             | What to do                                                                                                                   |
| -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `PITWALL_DATA_TOKEN is not set`, `… PITWALL_DATA_TOKEN may have expired`   | Make a new token and store it as the secret ("Automatic runs on GitHub").                                                    |
| `… is not the file that this script knows`                                 | The archive in `pitwall-data` was changed. Put the old one back, or change its name and checksum in `scripts/weekend/ci.sh`. |
| `the news model did not answer as it should: …`                            | The line above it says why: a wrong key, a wrong model name, or an answer the site cannot use. Try again, or another model.  |
| `could not install the packages`                                           | Three tries failed, so the package registry is probably down. The next run tries again.                                      |
| `the new files are pushed, but the Pages workflow could not be started: …` | Actions, `pages`, Run workflow.                                                                                              |
| The files are pushed, and the site does not show them                      | The `pages` run failed or was cancelled. Read its log, then Actions, `pages`, Run workflow.                                  |
| A message of `auto.sh` or of a step                                        | The tables below. Files that were not pushed are gone with the run, so skip what they say about cleaning up a clone.         |

**Messages of `auto.sh`:**

| What it prints                                                                                                                                        | What to do                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `nothing is due`, `another run is going`, `no file changed`                                                                                           | Nothing.                                                                                                                                                                                                                                                                 |
| `… the data is not all out yet`                                                                                                                       | Nothing. The next run tries again.                                                                                                                                                                                                                                       |
| `round N starts soon and has no post_quali odds`                                                                                                      | The race starts within 3 hours and the qualifying data is still not there, so the run fails to let you know. The step's own message is above it. The runs before the start try again; `after-quali.sh --round N` does it by hand.                                        |
| `… failed (exit 1)`                                                                                                                                   | The step's own message is above it; see the next table. Other steps still run, and what they made is pushed.                                                                                                                                                             |
| `news for round N failed (exit 1)`                                                                                                                    | The feeds or the language model did not answer. A failed step is tried again at every run, which can use up a free key's daily limit. If that goes on, delete the secret `NEWS_LLM_API_KEY`, or take the key out of the timer's `.env.local`.                            |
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

| What it prints                                                                                                                                                         | What it means                                                                                                                              | What to do                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Jolpica has no <circuit> race (our round N) in 2027.`                                                                                                                 | Jolpica has no 2027 schedule yet, or the race is not in it (exit code 75).                                                                 | Before the season: wait until it does, then run `check-season.ts`. During the season the race was probably cancelled: see "Special cases".                                                                                                                                                                                                                            |
| `Jolpica has no round N in 2027.`                                                                                                                                      | N is Jolpica's own number. Its schedule has the race, but the race's own page is not there yet.                                            | Nothing: the job stays due and the next run asks again.                                                                                                                                                                                                                                                                                                               |
| `Jolpica answered <circuit> for its 2027 round N, which its schedule has at <circuit>.`                                                                                | Jolpica is renumbering the season, and its schedule and the race's page do not agree yet.                                                  | Run it again after some hours.                                                                                                                                                                                                                                                                                                                                        |
| `warning: the 2027 calendar has no race at <circuit> (<date>): not collected`                                                                                          | Jolpica has a race that the site does not: one was added or moved to another circuit.                                                      | Nothing breaks. The race gets no odds and is not scored; see "A race at a new circuit" in "Special cases".                                                                                                                                                                                                                                                            |
| `Jolpica has no qualifying yet for …`, `no qualifying for … in the collector data yet`, `Jolpica has no results yet for …`                                             | Run too early (exit code 75).                                                                                                              | Wait and run it again.                                                                                                                                                                                                                                                                                                                                                |
| `round N−1 has no result in the collector data yet`                                                                                                                    | The odds wait for the previous race's result, up to 72 hours after its start (exit code 75).                                               | Run `after-race.sh --round N−1`, then this again.                                                                                                                                                                                                                                                                                                                     |
| `warning: round N−1 has no result, and is not waited for any longer`                                                                                                   | 72 hours have passed, or the race was moved to after this one. The odds were made without it.                                              | Nothing if it was cancelled or moved. Otherwise run `after-race.sh --round N−1` once the result is out, then `race-week.sh --round N` again.                                                                                                                                                                                                                          |
| `nothing is made without round K: the site has its result, and the collector data does not`                                                                            | The collector could not get an earlier race. Odds without it would be wrong, and so would the replay page's simulated race (exit code 75). | Wait and run it again. If it stays, collect it: `python -m pitwall_collect collect --season 2027 --round K --refresh` in `actors/f1-collector`.                                                                                                                                                                                                                       |
| `the collector's 2027 round N is …, the calendar says …`                                                                                                               | `calendar_2027.csv` was changed after the collector stored the round.                                                                      | Collect it again: `python -m pitwall_collect collect --season 2027 --round N --refresh` in `actors/f1-collector`.                                                                                                                                                                                                                                                     |
| `… has started (…): its … can no longer change`                                                                                                                        | Only results can be stored once a race has started.                                                                                        | Nothing.                                                                                                                                                                                                                                                                                                                                                              |
| `round N's start, …, is an estimate`                                                                                                                                   | Jolpica has not published the time.                                                                                                        | Check it. The odds can change up to that time, and the timer changes them by itself. If the race starts earlier, disable the workflow (or take the timer's line out of `crontab -e`) before the real start and enable it again after the race. A correction in `data/schedule/` does not last: the next `race-week.sh` or `after-quali.sh` writes the estimate again. |
| `warning: OpenF1 has no entry list for … yet; using the season line-up`                                                                                                | `race-week.sh` ran before OpenF1 named the weekend's drivers.                                                                              | Not an error. If a reserve is announced, run it again once OpenF1 has Practice 2.                                                                                                                                                                                                                                                                                     |
| `OpenF1 has no Qualifying entry list for … yet`, `reserve …: OpenF1 has no entry list naming him`                                                                      | OpenF1 is later than Jolpica.                                                                                                              | Wait and run it again.                                                                                                                                                                                                                                                                                                                                                |
| `reserve … is on the season line-up`                                                                                                                                   | His `driver_id` in `lineup_2027.csv` differs from Jolpica's, so he looks like a reserve.                                                   | Before round 1, correct the line-up ("Before the season", step 4). Later, ask for a code change: the stored rounds hold the old id.                                                                                                                                                                                                                                   |
| `OpenF1's team … is not a line-up team, and its drivers … do not tell which one it is`                                                                                 | A team has a new name, and none or both of its season drivers are in it.                                                                   | Add the name to the team matching in `actors/f1-model/pitwall_model/entries.py`, with a test.                                                                                                                                                                                                                                                                         |
| `… drove for … in the race and … in the sprint`                                                                                                                        | A driver changed team between the two.                                                                                                     | The contract has one team per driver, so the result cannot be stored. See "Special cases".                                                                                                                                                                                                                                                                            |
| `fails local validation` with `rule 7: … points`                                                                                                                       | The points fit neither the full table nor an official reduced scale.                                                                       | See "Special cases".                                                                                                                                                                                                                                                                                                                                                  |
| `unknown Jolpica positionText`                                                                                                                                         | Jolpica used a code not seen in 2018–2026.                                                                                                 | Add it to `status_for` in `actors/f1-model/pitwall_model/results.py`, with a test.                                                                                                                                                                                                                                                                                    |
| `… no timed lap yet for …; nothing was written`, `… not in the collector data yet; nothing was written`, `… not all of its data is there yet (…); nothing was written` | OpenF1 does not have all of the session yet (exit code 75).                                                                                | Nothing. The next run tries again, until the file is made or 84 hours after the race starts.                                                                                                                                                                                                                                                                          |
| `… left out (…)`                                                                                                                                                       | Two days after the race its data still cannot be shown. The reason is in the brackets.                                                     | Nothing: the page names the race as left out. If OpenF1 completes the data later, run `replay.sh` or `quali-laps.sh` for the round.                                                                                                                                                                                                                                   |
| `… cannot be made from this data (…); the file there is stays`                                                                                                         | The script was run again and the data has got worse.                                                                                       | Nothing.                                                                                                                                                                                                                                                                                                                                                              |
| `the site has no result of round N yet: run after-race.sh --round N first`                                                                                             | `replay.sh` was run too early (exit code 75).                                                                                              | Run `after-race.sh --round N`, then this again.                                                                                                                                                                                                                                                                                                                       |
| `no news: …`                                                                                                                                                           | There is no news key (exit code 78), or a setting is incomplete.                                                                           | Set the secret, or fill in `.env.local`, or leave it: `auto.sh` skips news without a key.                                                                                                                                                                                                                                                                             |
| A Docker error                                                                                                                                                         | Docker is not running, or an image is missing.                                                                                             | Start Docker; build the image again ("Before the season", step 1).                                                                                                                                                                                                                                                                                                    |

## Special cases

**A reserve, or a driver in another team's car.** Nothing to do. The weekend's drivers come from OpenF1, and a reserve is added to the site by himself. A season driver who drives for another team is sent with that team, and his odds use it. The site still lists him, and that team's news, under his season team.

**A line-up change during the season.** The same. Do not edit `lineup_2027.csv` after round 1: it has to match the site's own driver table, and the stored files of earlier rounds are checked against that table.

**A cancelled race.** Nothing to do. The next race's `race_week` odds wait for a result up to 72 hours after the start the schedule has, then `auto.sh` makes them without it, with a warning. The result of the cancelled race stays due: every run looks for it again, says that it is not out yet, and does the rest. The site keeps the race in its calendar, without a result. Around its old date the cancelled race is still on the schedule here, so it gets `race_week` odds, and runs in the last three hours before its old start fail with `round N starts soon and has no post_quali odds`. That is expected and ends at the old start.

Jolpica gives the later races new round numbers when it drops one (in 2026 it did: Miami became its round 4). The site, the stored files and the collector's tables keep the numbers of `calendar_2027.csv`: the collector looks a race up by its circuit. Only its saved raw answers have Jolpica's own number in them.

**A race at a new circuit**, added during the season or in place of a cancelled one. The site has no such race: it gets no odds and its result is not collected. Adding it needs a code change, because the circuit's data, the calendar and the site's own tables all have to know it. The same holds for a second race at a circuit of the calendar: our round stays the race nearest to the calendar's date.

**Reduced points** (a race stopped early). Nothing to do: the three official reduced scales are accepted when every driver's points fit the same one. Other points are refused, for example in a race that gives none because fewer than two laps were run, or in a sprint stopped before half its distance; the effect is the one described below for a driver in two teams.

**A driver in two teams on one weekend** (one in the sprint, another in the race). The contract has one team per driver, so the result cannot be stored and the race is not scored. `auto.sh` reports the failure at every run for the rest of the season. The next race's `race_week` odds come 72 hours after the start instead of at once. They do use the result: the collector has it.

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
