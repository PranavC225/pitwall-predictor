#!/usr/bin/env bash
# After qualifying: collect round N's qualifying and each driver's fastest lap, then make its file for /qualifying.
#   scripts/weekend/quali-laps.sh --round N [--dry-run]
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
no_lovable "the qualifying page's files"

# Everything is fetched again each time: what was there before may have been a part of the session.
step "collect round $ROUND's qualifying"
if has_result "$ROUND" || on_the_site "$ROUND"; then
  collect --round "$ROUND" --refresh
else
  collect --round "$ROUND" --before-race --refresh
fi
step "the fastest laps of round $ROUND's qualifying (about two minutes)"
in_dev actors/f1-collector python -m pitwall_collect telemetry --season "$SEASON" --round "$ROUND" --refresh

FILE="public/data/quali/$SEASON-$(printf '%02d' "$ROUND").json"
dry_run_ends "$FILE"
step "$FILE"
model quali-export --season "$SEASON" --round "$ROUND" "${FINISHED[@]}"
done_line "the qualifying page has round $ROUND"
