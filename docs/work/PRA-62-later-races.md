# PRA-62: New odds for every remaining race after each result, from the third race on

Linear: PRA-62 | Branch: feat/PRA-62-later-races | Status: In Progress

## Intent

A race result changes only the next race's odds today. Every later race keeps its season-start odds until its own race
week, however the season goes. After each result, from the season's third on, the race-weekend workflow should make new
odds for every remaining race, from the points, results and form so far.

## Spec

Words: the **outlook** odds of a race are those made after another race's result, before its own race week.

- [x] AC-1: Once three races of the season have a stored result, a job `outlook` is due. It makes odds for every later race that is not in
      its race week yet and has no `race_week` odds, in the GitHub workflow, with no computer of ours needed.
- [x] AC-2: The job is done once: it is not due again until a stored result is added or changed. A correction by the
      stewards makes it due again.
- [x] AC-3: A race with outlook odds still gets its own `race_week` odds in its race week, and they replace the outlook
      odds, also when the numbers are the same. Practice still waits for the real `race_week` odds.
- [x] AC-4: The outlook odds are shown as `race_week` stage odds, with "After round N" in place of "Race week" on the
      home, race and lab pages. The race page still says when the race week odds come.
- [x] AC-5: The driver and team pages show each race's latest odds, as the Season page does.
- [x] AC-6: The `pre_season` odds and their scores do not change.
- [x] AC-7: The outlook odds were measured on past races by a rule written down before the first score (below).

Out of scope: a new stage in the database, new model features, mid-season driver swaps before a race has an entry list
(later races use the season's line-up), odds changed by news or weather for later races.

Constraints: no database migration, no server call in the static build, no change to the ingest endpoint.

## Backtest (AC-7)

2023 to 2025, model `r3`, trained only on the races before. For every pair "after race K, for race T" the odds were made
from what was known after race K, and compared with race T's season-start odds. Intervals are 95%, by bootstrap over the
target races. The 2026 season was not used.

The rule, fixed first: use the feature set with the lower win Brier score two or more races ahead, and the `race_week`
features when they are within 1%. Publish at every distance, except one where win or podium odds are worse with the whole
interval above zero.

| Races ahead | Win Brier, change    | Podium Brier, change |
| ----------- | -------------------- | -------------------- |
| 1           | -16.5% [-24.3, -8.0] | -12.6% [-18.3, -6.7] |
| 2 or more   | -9.6% [-15.6, -3.0]  | -1.6% [-6.9, +4.0]   |
| 2 to 5      | -12.8% [-21.0, -3.7] | -6.7% [-12.3, -0.5]  |
| 6 to 10     | -9.7% [-18.2, -0.5]  | +2.4% [-4.2, +9.5]   |
| 11 or more  | -8.0% [-15.2, -0.7]  | +5.9% [-1.5, +13.8]  |

Minus is better. The `pre_season` features gave -9.7% on wins two or more ahead, within 1%, so the `race_week` features
are used. No distance fails, so all are published. The weak side: podium odds more than five races ahead are no better,
and may be a little worse. By season, wins two or more ahead: 2023 -37.3%, 2024 -9.5%, 2025 +3.5% [-7.7, +16.8].

Looked at after the rule was applied, so not part of it: the same comparison by how many races had been run, at all
distances together.

| Races already run | Win Brier, change | Podium Brier, change |
| ----------------- | ----------------- | -------------------- |
| 1                 | -1.5%             | +4.6%                |
| 2                 | -5.3%             | +9.0%                |
| 3                 | -13.3%            | -2.1%                |
| 4 to 6            | -12.7%            | -0.4%                |
| 7 or more         | -11.7%            | -4.3%                |

After one or two races the new odds gain little on wins and are worse on podiums than the season-start ones, although
they can move far: one bad race takes a favourite most of the way down at every later round. There are only three
seasons, so three first races, behind the first row.

Decision: the later races get new odds from the season's third result on. Until then they keep their season-start odds,
and the next race still gets its own race-week odds. This limit was chosen after seeing the table above, not by the rule
fixed first, so the table does not prove it. It counts races with a result, not round numbers: a cancelled race teaches
the model nothing.

## Plan

1. `data/weekends/<season>-<round>/outlook.json`, in the later race's folder:
   `{ results, request }`. `request` is an ordinary `race_week` request. `results` is a fingerprint of every
   result stored when it was made, so that `due` can tell whether it is up to date without comparing times.
2. `weekends.ts` checks the file. The export uses it as the race's `race_week` odds only while there is no
   `race_week.json`.
3. `due.ts`: `outlookRounds` lists the races to do, none before the third result of the season; the job `outlook` belongs to the latest round with a result.
4. `weekend-store.ts`: all races are stored in one call, with their simulator settings, and the tables are built once.
   The `outlook.json` files are written last, because they are what says a race is done: a run that broke off is due
   again. A race whose race week began (Monday 00:00 UTC) before its odds were made is left out. The settings stay as
   they are when only the time in them differs.
5. `scripts/weekend/after-result.sh`: collects the finished races, runs the model once for all rounds, stores them.
   `auto.sh` runs it. Only the latest round with a result makes odds for later races; for an earlier one it does nothing.
6. The app: one helper for the label, and the latest odds per race on the driver and team pages (both data sources).
7. `docs/SPEC.md`, `docs/RUNBOOK.md`, `docs/predictions-ingest.md`.

## Rehearsal

The whole job (`scripts/weekend/auto.sh`) ran on a copy of the repo with its own remote, made-up results and a set
clock, from round 1's race week to the evening after round 2.

| Step                  | Commit | What changed                                                                          |
| --------------------- | ------ | ------------------------------------------------------------------------------------- |
| Round 1's Sunday      | yes    | Outlook odds for rounds 2 to 24                                                       |
| Round 2's Monday      | yes    | Only round 2's `race_week` odds (44 rows), in place of its outlook odds               |
| Round 2's Sunday      | yes    | New outlook odds for rounds 3 to 24; rounds 1 and 2 and the scores already there kept |
| The same Sunday again | no     | Nothing                                                                               |

This was before the start moved to the third result: now these steps make no outlook odds until round 3's Sunday. What
the job does once it is due has not changed.

The 1056 `pre_season` rows stayed the same throughout. The pages were looked at in a browser after round 1.
