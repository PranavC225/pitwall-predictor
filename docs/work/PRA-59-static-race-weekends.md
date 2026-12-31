# PRA-59: Race weekends on the static site

Linear: PRA-59 | Branch: feat/PRA-59-race-weekend-static | Status: In Progress

## Intent

The live site is static and shows the pre-season export only. The race-weekend scripts still send to the Lovable app, whose hosting stops on 13 January 2027. This work makes a 2027 weekend possible without Lovable: odds, results, scores, reserves, news and weather reach `public/data/` from files in this repo, and one script can do that after every session and push the result.

The live site changes only when Pranav merges the branch and pushes.

## Spec

Export

- [x] AC-1: The export is a full rebuild from the backup, the pre-season requests and one folder per round, `data/weekends/<season>-<NN>/` (`race_week.json`, `post_quali.json`, `results.json`, `news.json`, `weather.json`, each optional). It never reads its own earlier output. The same inputs give the same files.
- [x] AC-2: With no weekend folder the output is byte for byte what `public/data/` holds today, and the command in `preseason.yml` works unchanged.
- [x] AC-3: A round's requests and results pass the same checks as the app's endpoints (`validateIngest`, `validateResults`). A bad file stops the export and names the file. Nothing is written.
- [x] AC-4: Results score the model, the news variant and the baseline (championship order before qualifying, the grid after it) for every stage that has model odds. A corrected result of round N also re-scores the later rounds that have a result.
- [x] AC-5: Reserve drivers in a request or a result are added as the database does it (`store_reserves`).
- [x] AC-6: The model version may differ between stages and rounds, not within the pre-season set.

Weekend scripts

- [x] AC-7: `race-week.sh`, `after-quali.sh` and `after-race.sh` write to `data/weekends/`, `data/sim/` and `public/data/` by default and need no `.env`. `--lovable` keeps the old behaviour. `--dry-run` changes no tracked file.
- [x] AC-8: A run that gives the same odds or results changes no file.
- [x] AC-9: Once a race has started, its odds, news and weather are frozen. Only its results may change.

Weather and news

- [x] AC-10: A command stores the forecast of a race's three days from Open-Meteo, without a key. Outside the forecast's reach, or with a value missing, it stores nothing and the page keeps its placeholder.
- [x] AC-11: A command reads free F1 news feeds, classifies the stories through an OpenAI-compatible endpoint set in `.env.local` (`.env` is in git), and stores them. A story whose URL is not in the feeds is dropped. Without a key it says so and stores nothing; odds and results still go out.

After every session

- [x] AC-12: `scripts/weekend/auto.sh` works out from the calendar and the stored files what is due now, does it, and pushes only the named paths. Nothing due, or no change: no commit. Data not out yet has its own exit code.
- [x] AC-13: Before it pushes it needs the `main` branch, a clean tree, an up-to-date `main` and passing tests. `--no-push` does the jobs and runs the tests, but leaves the files uncommitted.

Before round 1

- [x] AC-14: A command compares `calendar_2027.csv` and `lineup_2027.csv` with Jolpica and lists every difference. It says so when Jolpica has no 2027 data yet.
- [x] AC-15: A rehearsal of a whole weekend (race week, qualifying, results with a reserve and a sprint, export, static build, browser check) passes in a scratch copy. No rehearsal output is committed.
- [x] AC-16 (added after the first rehearsal stopped on it): A line-up driver who drives for another team that weekend is sent and stored with the team he drove for. His season line-up entry does not change. Team names the sender cannot match to one line-up team stop it.

Without a computer at home (added on 30 December 2026, after Pranav asked for it)

- [x] AC-17: Predictions follow events, not the clock. `race_week` is due when the previous result is in, and once more after the practice day. `post_quali` is due after qualifying and once more 3 hours before the race. Data that is not out yet keeps a job due. So do odds made without the official starting grid. Weather and news stay at every 12 hours. A job that started before an event does not count as done for that event.
- [x] AC-18: After the practice day only who drives can change in the `race_week` odds. Practice pace does not enter them: the frozen model has no such input before qualifying.
- [x] AC-19: On a computer without any 2027 data every script that makes odds first collects every finished 2027 race. The odds equal those made with the full data. `after-race.sh` reads only its own round, so it collects only that one.
- [x] AC-20: `.github/workflows/race-weekend.yml` looks every hour whether something is due. Only then does it fetch the private history, run `auto.sh` and start the site's deployment. Its logic is in a script with tests. Run notes are kept only when everything is pushed. A manual run can check the setup without changing anything. No secret reaches a pull request or a cache.

Out of scope: pushing or merging this branch, `replay-export` and `quali-export` after each round, a newer backup of the Lovable app, live timing during sessions.

## Plan

Each step: failing test first, then code, then the checks. After steps 1, 2, 3 and 4 the `reviewer` agent reads the change and its findings are handled before the next step.

- [x] 1. Export: weekend folders, results, scores, reserves, news and weather input in `src/lib/data/export.ts` and `scripts/static/export-data.ts` (AC-1 to AC-6).
- [x] 2. Weekend scripts: static target, no-change rule, freeze (AC-7 to AC-9).
- [x] 3. Weather and news commands (AC-10, AC-11).
- [x] 4. After-session script: what is due, checks, commit, push, tested against a local bare repo (AC-12, AC-13).
- [x] 5. Calendar and line-up check (AC-14).
- [x] 6. Rehearsal in a scratch copy (AC-15).
- [x] 7. Docs: `RUNBOOK.md`, `MIGRATION.md`, `SPEC.md`, READMEs. Final review.
- [x] 8. Events in `due.ts`; run notes hold the start time (AC-17).
- [x] 9. Collector: a weekend after practice, before qualifying (AC-18). The scripts that make odds collect the finished races first (AC-19).
- [x] 10. Workflow and its script (AC-20). Proof on a fresh clone with only the restored history. RUNBOOK. Review.

## Notes

- Backup: a fresh export of the Lovable app on 30 December 2026 equals `data/app-export/2026-12-18/` except for the ids of 528 derived news rows, so that backup stands.
- On 30 December 2026 Jolpica returned no 2027 schedule and no 2027 drivers.
- Rehearsal on 30 December 2026, on the code of `239b96b`: `auto.sh` ran five times in a scratch copy with a local bare repository as `origin`, at set times from the Monday before round 1 to the Wednesday before round 2. OpenF1, Jolpica, Open-Meteo, the news feeds and the classifier were stand-ins with made-up 2027 data. Round 1 had a sprint and two drivers from outside the line-up. Every run ended with exit code 0, left a clean tree and pushed one commit. The browser check on the result passed: 88 page loads, no server calls. The same scripts have not yet run on real 2027 data after a session.
- Fresh computer, 30 December 2026: eight events over rounds 1 and 2 (`race_week`, practice, after qualifying, after the race) ran twice. The four of round 2 ran on the code of `2de4e1a`, the four of round 1 on an earlier commit of this branch. One copy held all collected data. The other was a new clone with only the restored history, started through `ci.sh` as the workflow does. All eight ended with exit code 0 in both copies. The stored files were equal in every commit except for time stamps. A run on the fresh clone of round 2 took between 112 and 328 seconds.
- That proof found four faults, all fixed: one failed `bun install` stopped a run (now tried three times; why it failed is not known), a slow OpenF1 ended with exit code 1 instead of 75, and `--now` did not reach the collector, so a fresh clone did not collect round 1 before round 2. The fourth was that odds made with a finished race missing said nothing; they are now refused with exit code 75.
- The first comparison of round 2 also differed because the copy with all data had missed its Friday run in the rehearsal. The final comparison had no missed run.
- Limits of that proof: the data was made up, the clock was set with `--now`, and it ran before `ff0f0bb` (the hourly retry while the official grid is missing), which only the tests cover. A run with `--now` writes no run notes, so keeping them is covered only by the tests. The workflow itself has not run on GitHub: a schedule starts only when the file is on `main`.
- Review: a first review of `fefaab8..ddd7af4` approved it with four optional findings, handled in `2de4e1a`. A second review asked for one change, the hourly retry while the official grid is missing, made in `ff0f0bb`.
