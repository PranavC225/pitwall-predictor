# PRA-60: News: work out who gains when a rival is in trouble

Linear: PRA-60 | Branch: feat/PRA-60-news-who-gains | Status: In Progress

## Intent

A news story moves the odds of the driver or team it is about. When that driver is in trouble, somebody else gains: a
Ferrari penalty helps the cars that race the Ferraris for the same places. Today the rivals only gain the little that
is left when all win chances are made to add up to one again, which gives everybody the same share whether they race
the Ferraris or not. The news step should also say who gains, and the odds and the pages should show it.

## Spec

- [x] AC-1: For a story that is bad news, the static site's language model also names up to three drivers or teams who
      gain, each with a size (small, medium, large). To do so it is told every team, its drivers and their current
      order.
- [x] AC-2: Code decides what is kept of that list: only for bad news, only drivers and teams that exist, never the
      driver or team in trouble, nobody twice, at most three, never larger than the story itself. A list that cannot be
      used is left out; the story stays. A rival with good news of its own from the same article is left
      off too.
- [x] AC-3: The list is stored on the story it belongs to. It never makes a news row of its own, so a rival's own
      stories are still asked about and a story told by several outlets still counts once.
- [x] AC-4: In the "With news" odds each driver or team who gains gets half the effect their size would have as a story
      of their own. The existing limits stay: ±0.10 per factor and driver, and win chances add up to one.
- [x] AC-5: After qualifying, a story of type `penalty` no longer moves the odds, for the driver or for the rivals,
      because the official grid brings the penalty in. It stays on the pages, and the race page marks it as not counted.
      Until the official grid is out the odds have no grid penalties in them, and `auto.sh` keeps making them again.
- [x] AC-6: The race page and the news page show who gains, and the race page how much.
- [x] AC-7: The Lovable build's news job asks the same question as before and stores the same columns.
- [x] AC-8: `news-check.ts` asks the language model about one made-up story and says whether the answer was usable.
      The workflow's setup check runs it, so a wrong key or model name shows on the day it is entered.

Out of scope: the Lovable app's own news job (its table has no column for this), fitting the share on past races, news
in the Python model.

Constraints: files stored before this change stay valid. The share of one half is assumed, not fitted. No server call
in the static build.

## Plan

1. Rules and the share: `src/lib/model.ts`, `src/lib/news-gains.ts`.
2. The question: `src/lib/news-prompt.ts`, `src/lib/data/weekend-news.ts`, `scripts/weekend/news.ts`.
3. The odds: `newsForRace` in `src/lib/news-stories.ts`, which every reader of the odds goes through.
4. The stored file: `src/lib/data/weekends.ts`, and the table types in `static.ts` and `queries.ts`.
5. The pages: `src/routes/race.$round.tsx`, `src/components/race-news.tsx`, `src/routes/news.tsx`.
6. The check: `scripts/weekend/news-check.ts`, `scripts/weekend/ci.sh`, `.github/workflows/race-weekend.yml`.
7. `docs/SPEC.md` and `docs/RUNBOOK.md`.

Risks: the model may name rivals badly; the code can only check that they exist and limit the effect. Several outlets
may name different rivals; the report that counts for the story decides.

## Notes

- Checks on 30 December 2026: 954 app tests, 290 model tests and 80 collector tests pass. The browser check loaded 86 pages without a request outside the site.
- The classifier has never run with a real key. Stand-in answers prove what the code does with a list of rivals, not that a model names the right ones. The first real answers need a look by hand.
- `public/data/news_events.json` holds no penalty story and no `helps` list today, so no current odds changed.
- The size of the effect (`NEWS_GAIN_SHARE`, half of the news effect on the team in trouble) is a cautious choice, not a measured value. Past races have no stored news to measure it on.
- Review: one change asked for. Penalty stories were left out after qualifying even when the odds had no official grid yet. The odds are now made again every hour until that grid is out (`ff0f0bb` on PRA-59), and the race page says when a penalty counts. Of the optional findings, one led to the rule that one article never helps a rival twice.
- Second review: approved. Fixed from its optional findings: three corrections in the docs and one script comment (`eb0feaa`). Accepted as they are: when the official grid is still missing in the last three hours, GitHub shows a notice but no failure; "never twice" compares only stories of the same run; a driver's own good news also removes that driver's team-wide gain, so the teammate loses a share; two bad stories in one article can each help the same rival. The cap of 0.10 per driver limits all of these.
- Replay with made-up data on a new clone: with no official grid the odds came out after qualifying without grid penalties; with the grid they were made again, and penalty stories no longer counted while gains from other stories did.
- That replay showed a fault that was already on `main`: news found after qualifying was stored for race week and changed race-week odds that were already published and are scored. It is now stored for the after-qualifying stage (`79d4996`). The Lovable app still stores all its news for race week.
- Review of that fix: approved, with two tests added. One limit stays: the stage is only as right as the stored qualifying time. The times in `data/schedule/2027.json` are estimates until Jolpica publishes them, so check them in race week.
