#!/usr/bin/env bash
# After the practice day: take over who drives in round N, then make its race_week odds again.
# Practice pace does not enter these odds: the model uses it only from qualifying on.
#   scripts/weekend/after-practice.sh --round N [--dry-run]
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

collect_race_before
step "collect round $ROUND after its practice day, for who drives"
collect --round "$ROUND" --after-practice --refresh

odds race_week
done_line "race_week odds for round $ROUND after its practice day"
