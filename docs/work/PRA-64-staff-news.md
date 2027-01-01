# PRA-64: Show staff changes and rumours in their own news section

Linear: PRA-64 | Branch: feat/PRA-64-staff-news | Status: In Review

## Intent

The news step leaves out staff news on purpose, because a new team boss does not change the car for the next race. So
the site said nothing when Ferrari's team boss left in December 2026, and says nothing about the reports that
Christian Horner may replace him. The News page should show such stories in a section of their own, marked as
confirmed, reported or rumour, and they should not move the odds.

## Spec

- [x] AC-1: The static site's news step also asks for staff news for each team: team bosses, engineers and executives who
      join, leave, change job or are linked with the team, and talk about a driver's contract or team for a later season.
      Checked with made-up answers only (see Notes).
- [x] AC-2: Such a story is stored with the type `staff` and direction `none`, whatever direction the language model
      gives it. It names no rivals who gain.
- [x] AC-3: A staff story never moves the odds and is not listed on the race page, at any stage.
- [x] AC-4: The News page has two sections, "Team news" and "Staff and rumours". The choice is kept in the address. Staff
      stories are in the second section only, and the counts and filters of each section cover that section only.
- [x] AC-5: Each staff story shows whether it is confirmed, reported or a rumour, its team, source and time. The section
      says that these stories do not change the odds.
- [x] AC-6: Several reports of one story are shown as one, with the other reports folded under it. Reports that are not
      equally sure are never folded together, so a rumour cannot hide under a confirmed story. Neither are a claim and its
      denial, nor a report on a driver and one on somebody who works with that driver.
- [x] AC-8: Staff news never costs the race its car or driver news: when the language model returns both for one article,
      the car or driver news is the one that is stored.
- [x] AC-7: The Lovable build's news job asks the same question as before and never stores a staff story, because its
      database does not know the type.

Out of scope: staff news in the Lovable app's own news job (needs a change to its database), staff news in the Python
model, adding the December stories by hand.

Constraints: files stored before this change stay valid. No server call in the static build.

## Does a change of team boss affect the race?

Checked on the collected history since 2018. For each race, a team's best qualifying lap is taken as a gap to pole in
percent, minus the same gap of the middle team. The table compares the median of the races before the change with the
median of the races after it, in the same season. A positive number means slower.

| Change                               | 3 races | 6 races                     |
| ------------------------------------ | ------- | --------------------------- |
| Alpine, August 2023                  | +0.72   | -0.30                       |
| Alpine, August 2024                  | -2.09   | -0.06                       |
| Alpine, May 2025                     | +0.05   | -0.13                       |
| Red Bull, July 2025                  | +0.39   | +0.14                       |
| Racing Bulls, July 2025              | -0.25   | -0.10                       |
| Audi, March 2026                     | +0.03   | +0.02 (only 2 races before) |
| Cadillac, August 2026                | +0.97   | +0.56                       |
| Typical size of the move             | 0.39    | 0.13                        |
| Same measure, teams without a change | 0.27    | 0.22                        |

The average move is close to zero (-0.03 and +0.02). Some teams got faster, some slower. The typical move is larger than
that of teams that kept their boss over three races, and smaller over six, so the table shows no clear effect.

This is weak evidence: seven changes, and upgrades, weather and tracks move the same numbers. It also says nothing about
slower effects, such as next year's car. Aston Martin's change in 2026 is left out because the sources give no date. The
numbers come from a one-time calculation, and no script is kept to repeat it.

Decision: staff stories are shown and not counted. There is no consistent direction to give them, and an effect on the
development of the car would show up in the results, which the model already reads.

## Plan

1. The type: `STAFF_NEWS` and `STORED_NEWS_TYPES` in `src/lib/model.ts`, next to the unchanged `NEWS_TYPES`.
2. The rows: `buildNewsRows` in `src/lib/news-core.ts` takes staff stories only when asked to.
3. The question: the static site's version in `src/lib/news-prompt.ts`, used by `src/lib/data/weekend-news.ts`.
4. The stored file: `src/lib/data/weekends.ts`.
5. The odds and the race page: `newsStoriesForRace` in `src/lib/news-stories.ts`, which both go through.
6. The page: `src/lib/news-filter.ts`, `src/routes/news.tsx`, `src/components/staff-news.tsx`.
7. `docs/SPEC.md`, `docs/RUNBOOK.md`, `AGENTS.md`.

Risks: the language model decides what is staff news and how sure it is. The code can only check that the label is one
of the allowed ones and that the address came from the news feeds.

## Notes

- Staff reports are joined by their headlines only, and a report must match every report already in the story. With the
  rule for car news, 37 different Ferrari reports ended up in one story, because their summaries name the same people.
- Two reports of one story stay apart when one gives only a surname. That shows a story twice, which is better than
  hiding one. The question asks the language model for full names to make this rare.
- Two stories about one driver, for example the contract and a job outside racing, are still shown as one when their
  headlines share little more than the driver's name.
- A denial is recognised by words such as "not", "denies" and "rules out". One in other words can still be folded under
  the claim.
- Staff news comes with the news step, so it is as new as that step's last run. Until PRA-65 is merged, the step runs in
  race weeks only; with it, once a day.
- Not tested: the language model's real answers to the new question, because its key exists only as a GitHub secret. The
  grouping was tried on 60 real headlines from the feeds of 1 January 2027, with made-up labels.
- The feeds reach back about a week, so the section is empty until the first news run after the merge, and the stories
  of mid-December 2026 will not be in it.
