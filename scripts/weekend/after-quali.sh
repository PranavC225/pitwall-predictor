#!/usr/bin/env bash
# After qualifying, and once more before the race: collect round N's practice and qualifying, then make the post_quali odds.
#   scripts/weekend/after-quali.sh --round N [--dry-run]
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

collect_finished
step "collect round $ROUND before its race: practice, qualifying, the sprint if run, the starting grid"
collect --round "$ROUND" --before-race --refresh

odds post_quali
done_line "post_quali odds for round $ROUND"
