#!/usr/bin/env bash
# Once round N's result is on the site: collect the race again, then make its file for /replay.
#   scripts/weekend/replay.sh --round N [--dry-run]
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"
no_lovable "the replay page's files"

if ! on_the_site "$ROUND"; then
  echo "the site has no result of round $ROUND yet: run after-race.sh --round $ROUND first" >&2
  exit "$NOT_OUT_YET"
fi

# The laps can come later than the result.
step "collect round $ROUND again"
collect --round "$ROUND" --refresh
# The strategy simulator on the page also uses the races before it.
ROUND=$((ROUND + 1)) collect_finished

FILE="data/replay/$SEASON-$(printf '%02d' "$ROUND").json"
dry_run_ends "$FILE"
step "$FILE"
model replay-export --season "$SEASON" --round "$ROUND" "${FINISHED[@]}"
done_line "the replay page has round $ROUND"
