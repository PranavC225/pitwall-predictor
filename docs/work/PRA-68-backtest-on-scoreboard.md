# PRA-68: Show the 2026 backtest on the scoreboard

Linear: PRA-68 | Branch: `feat/PRA-68-backtest-on-scoreboard` | Status: In review

## Intent

Until the first race of 2027 the scoreboard is empty, so a visitor cannot tell whether the odds are any good. The
model was scored on the 23 races of 2026, but the numbers are only in the README and `reports/backtest.md`. Pranav
asked for the backtest to be visible on the site.

## Spec

- [x] AC-1: The scoreboard has a section with the average Brier score per race on 2026 for the model, LightGBM, the
      baseline of the stage (championship order before qualifying, starting grid after it) and equal odds.
- [x] AC-2: The section follows the page's stage and outcome buttons.
- [x] AC-3: It says in words where the model did worse, and that LightGBM did better on 2026 and why it is not used.
- [x] AC-4: It is there before and after the first scored race of 2027, apart from the live scores.
- [x] AC-5: Every number is the stored one of the model that makes the live odds (round `r3` in
      `reports/rounds.json`). A test compares them.

Out of scope: scores per race of 2026 (not stored), any new scoring of 2026, and a change of model.

## Plan

1. Write failing tests in `src/test/backtest-2026.test.tsx`.
2. Put the numbers and the comparison in `src/lib/backtest-2026.ts`.
3. Write the section in `src/components/backtest-2026.tsx` and add it to `src/routes/scoreboard.tsx`.
4. Update `docs/SPEC.md` and the README.
