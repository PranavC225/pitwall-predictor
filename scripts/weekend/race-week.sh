#!/usr/bin/env bash
# Race week, once the previous race has a result: collect up to that race, then make round N's race_week odds.
#   scripts/weekend/race-week.sh --round N [--dry-run]
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

collect_race_before
odds race_week
done_line "race_week odds for round $ROUND"
