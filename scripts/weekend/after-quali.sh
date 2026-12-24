#!/usr/bin/env bash
# After qualifying (Saturday): collect round N's practice and qualifying, then send post_quali odds.
#   scripts/weekend/after-quali.sh --round N [--dry-run]
source "$(dirname "${BASH_SOURCE[0]}")/common.sh"

step "collect round $ROUND before its race: practice, qualifying, the sprint if run, the starting grid"
collect --round "$ROUND" --before-race --refresh

step "send post_quali odds for round $ROUND"
model publish --season "$SEASON" --stage post_quali --round "$ROUND" "${DRY_RUN[@]}"
step "write the strategy lab's post_quali simulator settings for round $ROUND (commit data/sim/ to deploy them)"
model sim-export --season "$SEASON" --stage post_quali --round "$ROUND" "${SIM_OUT[@]}"
done_line "post_quali odds for round $ROUND"
