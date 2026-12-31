#!/usr/bin/env bash
# After the race (Sunday evening or Monday): collect round N's result, then publish it (and the sprint's).
#   scripts/weekend/after-race.sh --round N [--dry-run]
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

step "collect round $ROUND's result"
collect --round "$ROUND" --refresh

step "round $ROUND's results"
model publish-results --season "$SEASON" --round "$ROUND" "${SEND[@]}"
store "results=actors/f1-model/out/results/$SEASON-$ROUND.json"
done_line "results for round $ROUND"
