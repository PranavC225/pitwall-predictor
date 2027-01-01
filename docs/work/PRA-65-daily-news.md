# PRA-65: Collect the news every day from 6 a.m.

Linear: PRA-65 | Branch: `feat/PRA-65-daily-news` | Status: Done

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
- Any change to the rules for what counts for the odds. More stories now reach them (see Notes).

Constraints: no change to the workflow file, the stored file format or the scripts.

## Plan

1. Write failing tests for the rule in `src/test/due.test.ts`.
2. Change the rule in `src/lib/data/due.ts`.
3. Update the runbook, the spec and the README.

Files touched: `src/lib/data/due.ts`, `src/components/race-news.tsx`, `src/routes/race.$round.tsx`, `src/test/due.test.ts`, `src/test/race-news.test.tsx`, `src/test/race-page-stages.test.tsx`, `docs/RUNBOOK.md`, `docs/SPEC.md`, `README.md`

## Notes

- 1 January 2027: four expectations in `due.test.ts` changed on purpose. Before race week and from a race's start on, the daily news is now due where nothing was. The test that nothing is due after a result now has a news run that day. The test for the warning without a key uses a time at which no news is due.
- 1 January 2027: "once a day" counts a news run of any round. Otherwise the evening of a race would ask at once for the next race's news, with the stories of that morning.
- 1 January 2027: news found before qualifying is stored for race week, so it never moves the pre-season odds. It does move the "With news" odds of race week: those of round 1 then include the stories since January, and a story does not count less as it gets older. Each story counts once, and all stories together move a factor by at most 0.1. Between two races, the daily news also moves the "With news" odds made for the next race after the last result. The odds without news stay the same.
- A collection with a new story about a team or driver is a commit, and the site is rebuilt, also when the model keeps none of them: the file lists the stories left out too. Only a story with an unusable answer is not stored; it is asked about again. A collection without new stories is not stored, so "News last fetched" on the race page is the time of the last change, not of the last look.
- Before race week a race's page shows the pre-season odds, and the daily news does not count there. The page then says how many stories are stored and that they count from a later stage on. Without that line it showed a fresh fetch time above "No news items apply at this stage."
- Merge PRA-64 (staff news) first. A story the model leaves out is stored as left out and never asked about again, so daily runs without the staff question would lose the staff stories of those days for good.
- Before this change no news was stored before race week. A correction of the calendar or the line-up must now also correct the stored news, or the export refuses it (`docs/RUNBOOK.md`, "Before the season").
- A step that fails has no run written down, so it is tried again at every run. For news this can use up a free key's daily limit (`docs/RUNBOOK.md`).
- The feature needed no change to a workflow: the hourly run asks `due.ts` what to do. The comments in `race-weekend.yml` and `pages.yml` were updated after the merge, at Pranav's request.
