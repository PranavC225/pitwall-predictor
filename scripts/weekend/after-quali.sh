#!/usr/bin/env bash
# After qualifying, and once more before the race: collect round N's practice and qualifying, then make the post_quali odds.
#   scripts/weekend/after-quali.sh --round N [--dry-run]
# For the static site it exits 75, with the odds stored, when they were made without the official starting grid: run it
# again later.
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

collect_finished
step "collect round $ROUND before its race: practice, qualifying, the sprint if run, the starting grid"
collect --round "$ROUND" --before-race --refresh

odds post_quali
done_line "post_quali odds for round $ROUND"
if ! $LOVABLE && ! $DRY && [[ -e "$ROOT/actors/f1-model/out/requests/$SEASON-$ROUND-post_quali.provisional" ]]; then
  echo "The official starting grid of round $ROUND is not out yet: these odds have no grid penalties in them." >&2
  exit "$NOT_OUT_YET"
fi
