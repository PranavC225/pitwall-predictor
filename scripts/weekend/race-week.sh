#!/usr/bin/env bash
# Race week (Monday): collect up to the previous race, then make the race_week odds for round N.
#   scripts/weekend/race-week.sh --round N [--dry-run]
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

if (( ROUND > 1 )); then
  PREVIOUS=$((ROUND - 1))
  step "collect every finished $SEASON race not collected yet"
  collect
  step "collect round $PREVIOUS again, for any change the stewards made after Sunday"
  collect --round "$PREVIOUS" --refresh
  if ! has_result "$PREVIOUS"; then
    echo "round $PREVIOUS has no result in the collector data yet: run after-race.sh --round $PREVIOUS first" >&2
    exit "$NOT_OUT_YET"
  fi
else
  step "round 1: no $SEASON race to collect before it"
fi

odds race_week
done_line "race_week odds for round $ROUND"
