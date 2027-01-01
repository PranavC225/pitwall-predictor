# PRA-65: Collect the news every day from 6 a.m.

Linear: PRA-65 | Branch: `feat/PRA-65-daily-news` | Status: In Review

## Intent

The news job ran only in race week, so the site showed nothing newer than 15 December 2026 and would have stayed that way until March. Pranav wants the news up to date every day, collected around 6 a.m. (request of 1 January 2027). Staff news and rumours (PRA-64) need this most, because much of it comes between races.

## Spec

- [x] AC-1: Before race week, the news of the next race is due once a day, from 6:00 in Stockholm on, in winter and in summer time.
- [x] AC-2: After a run since 6:00 that day it is not due again until the next morning. A late start or a missed hour is made up for the same day.
- [x] AC-3: Only the next race gets it. From a race's start on, that is the race after it, but not on the same day if the news ran that morning.
- [x] AC-4: In race week the news stays due every 12 hours, as before.
- [x] AC-5: After the season's last race no news is due.
- [x] AC-6: Without a key for the news, the daily job does nothing and says so, as in race week.

Out of scope:

- An exact 6:00. GitHub starts the hourly workflow hours late; only a timer outside GitHub could fix that.
- Any change to what counts for the odds.

Constraints: no change to the workflow file, the stored file format or the scripts.

## Plan

1. Write failing tests for the rule in `src/test/due.test.ts`.
2. Change the rule in `src/lib/data/due.ts`.
3. Update the runbook, the spec and the README.

Files touched: `src/lib/data/due.ts`, `src/test/due.test.ts`, `docs/RUNBOOK.md`, `docs/SPEC.md`, `README.md`

## Notes

- 1 January 2027: four expectations in `due.test.ts` changed on purpose. Before race week and from a race's start on, the daily news is now due where nothing was. The test that nothing is due after a result now has a news run that day. The test for the warning without a key uses a time at which no news is due.
- 1 January 2027: "once a day" counts a news run of any round. Otherwise the evening of a race would ask at once for the next race's news, with the stories of that morning.
- 1 January 2027: news found before qualifying is stored for race week, so it never moves the pre-season odds. Two months of it cannot pile up on the first race: each story counts once, and each factor is limited to 0.1.
- Every collection is a commit, also without new stories, because the file holds the time of the last look. So the site is rebuilt at least once a day.
- A step that fails has no run written down, so it is tried again at every run. For news this can use up a free key's daily limit (`docs/RUNBOOK.md`).
- The comment at the top of `.github/workflows/race-weekend.yml` still says that news is collected when it is 12 hours old. Pranav edits that file himself.
