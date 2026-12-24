#!/usr/bin/env bash
# Race week (Monday): collect up to the previous race, then send race_week odds for round N.
#   scripts/weekend/race-week.sh --round N [--dry-run]
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if (( ROUND > 1 )); then
  PREVIOUS=$((ROUND - 1))
  step "collect every finished $SEASON race not collected yet"
  collect
  step "collect round $PREVIOUS again, for any change the stewards made after Sunday"
  collect --round "$PREVIOUS" --refresh
  if ! has_result "$PREVIOUS"; then
    echo "round $PREVIOUS has no result in the collector data: run after-race.sh --round $PREVIOUS first" >&2
    exit 1
  fi
else
  step "round 1: no $SEASON race to collect before it"
fi

step "send race_week odds for round $ROUND"
model publish --season "$SEASON" --stage race_week --round "$ROUND" "${DRY_RUN[@]}"
step "write the strategy lab's race_week simulator settings for round $ROUND (commit data/sim/ to deploy them)"
model sim-export --season "$SEASON" --stage race_week --round "$ROUND" "${SIM_OUT[@]}"
done_line "race_week odds for round $ROUND"
