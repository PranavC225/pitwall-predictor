#!/usr/bin/env bash
# Once round N's result is on the site: new odds for every later race whose race week has not begun. Before the season's
# third result it makes none (src/lib/data/due.ts).
#   scripts/weekend/after-result.sh --round N [--dry-run]
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if $LOVABLE; then
  echo "after-result.sh makes odds for the static site only" >&2
  exit 2
fi
if ! on_the_site "$ROUND"; then
  echo "the site has no result of round $ROUND yet: run after-race.sh --round $ROUND first" >&2
  exit "$NOT_OUT_YET"
fi
with_result=("$ROOT/data/weekends/$SEASON-"??/results.json)
latest="$(basename "$(dirname "${with_result[-1]}")")"
latest=$((10#${latest##*-}))
if (( latest > ROUND )); then
  echo "round $latest has a result too: its own run makes the odds for later races"
  exit 0
fi
# As for the next race's odds: every race up to and with round N.
ROUND=$((ROUND + 1)) collect_finished

step "which later races need new odds"
later="$(in_dev . bun scripts/weekend/due.ts --outlook "${NOW[@]}")"
if [[ -z "$later" ]]; then
  echo "no later race needs new odds"
  exit 0
fi
mapfile -t later <<<"$later"
rounds=()
for round in "${later[@]}"; do rounds+=(--round "$round"); done

step "new odds for round ${later[*]}"
model publish --season "$SEASON" --stage race_week "${rounds[@]}" "${SEND[@]}"
step "the strategy lab's simulator settings for them"
model sim-export --season "$SEASON" --stage race_week "${rounds[@]}" "${SIM_OUT[@]}"
step "store them for the static site"
in_dev . bun scripts/weekend/outlook.ts --round "$ROUND" "${STORE[@]}" "${later[@]}"
done_line "odds after round $ROUND for round ${later[*]}"
