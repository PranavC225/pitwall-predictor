# Shared by the race-weekend scripts (docs/RUNBOOK.md). Sourced, not run.
# Stops at the first failing command; prints each step before it runs; never prints the .env.
# Exits 75 when the data a step needs is not published yet: try again later.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SEASON=2027
NOT_OUT_YET=75
ROUND=""
DRY=false
LOVABLE=false
NOW=()
STORE=()
FINISHED=()

usage() {
  cat >&2 <<END
usage: $(basename "$0") --round N [--dry-run] [--now TIME] [--lovable]
  Writes the static site's files (data/weekends/, data/schedule/, data/sim/, data/replay/, public/data/). Commit and
  push them to publish.
  --dry-run  collect as usual, then only say which files would change
  --now      act as if it were TIME, such as 2027-03-13T18:00:00Z, for a rehearsal; not in the past
  --lovable  send to the Lovable app instead (needs actors/f1-model/.env)
END
  exit 2
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --round) ROUND="${2:-}"; shift; shift || usage ;;
    --now) [[ -n "${2:-}" ]] || usage; NOW=(--now "$2"); STORE+=(--now "$2"); FINISHED=(--today "${2:0:10}"); shift 2 ;;
    --dry-run) DRY=true; STORE+=(--dry-run); shift ;;
    --lovable) LOVABLE=true; shift ;;
    *) usage ;;
  esac
done
[[ "$ROUND" =~ ^[1-9][0-9]?$ ]] && (( ROUND <= 24 )) || usage

# Only a real run for the app sends the requests; otherwise the model writes them to actors/f1-model/out/.
SEND=(--dry-run)
SIM_OUT=(--out out/sim)
if $LOVABLE && ! $DRY; then
  SEND=()
  SIM_OUT=()
  if [[ ! -s "$ROOT/actors/f1-model/.env" ]]; then
    echo "actors/f1-model/.env is missing: copy .env.example and fill in INGEST_URL and INGEST_TOKEN" >&2
    exit 1
  fi
fi

step() { printf '\n== %s\n' "$*"; }

# -T: no terminal, so that a timer can run these too. A command that hangs ends after an hour.
in_dev() { (cd "$ROOT/$1" && shift && docker compose run --rm -T dev timeout -k 60 1h "$@" </dev/null); }
# The collector writes actors/f1-collector/data, which the model's container mounts read-only.
collect() { in_dev actors/f1-collector python -m pitwall_collect collect --season "$SEASON" "$@"; }
model() { in_dev actors/f1-model python -m pitwall_model "$@"; }

no_lovable() {  # no_lovable WHAT: stops a script whose files only the static site has
  if $LOVABLE; then
    echo "$(basename "$0") makes $* for the static site only" >&2
    exit 2
  fi
}

# store name=file...: checks the round's new files and writes what changed for the static site.
store() {
  $LOVABLE && return
  step "store round $ROUND for the static site"
  in_dev . bun scripts/weekend/store.ts --round "$ROUND" "${STORE[@]}" "$@"
}

# A race's start decides until when its odds may change, so take the published time as soon as there is one.
refresh_times() {
  if $LOVABLE || $DRY; then return; fi
  step "session times"
  in_dev . bun scripts/weekend/schedule.ts ||
    echo "warning: the session times could not be refreshed; going on with those in data/schedule/" >&2
}

# odds STAGE: makes the round's odds and the strategy lab's settings for them.
odds() {
  local file="$SEASON-$ROUND-$1.json"
  refresh_times
  step "$1 odds for round $ROUND"
  model publish --season "$SEASON" --stage "$1" --round "$ROUND" "${SEND[@]}"
  step "the strategy lab's $1 simulator settings for round $ROUND"
  model sim-export --season "$SEASON" --stage "$1" --round "$ROUND" "${SIM_OUT[@]}"
  store "$1=actors/f1-model/out/requests/$file" "sim=actors/f1-model/out/sim/$file"
}

has_result() {  # has_result N: the collector holds round N's race result
  [[ -f "$ROOT/actors/f1-collector/data/parquet/jolpica/results/$SEASON-$(printf '%02d' "$1").parquet" ]]
}

on_the_site() {  # on_the_site N: round N's race result is stored
  [[ -f "$ROOT/data/weekends/$SEASON-$(printf '%02d' "$1")/results.json" ]]
}

# For the scripts that make one file of a page: what a dry run says in its place.
dry_run_ends() {  # dry_run_ends FILE
  if $DRY; then
    printf '\ndone: collected. Without --dry-run this makes %s and its line in index.json there.\n' "$1"
    exit 0
  fi
}

# The odds of round N need every race before it, also on a computer that has none of this season's data.
collect_finished() {
  if (( ROUND == 1 )); then
    step "round 1: no $SEASON race to collect before it"
    return
  fi
  step "collect every finished $SEASON race not collected yet"
  local code=0
  collect "${FINISHED[@]}" || code=$?
  if (( code == NOT_OUT_YET )); then
    echo "warning: a finished race has no data yet (see above); going on without it" >&2
  elif (( code != 0 )); then
    exit "$code"
  fi
  # A race without a result on the site may be cancelled. One with a result there belongs in the odds.
  local round missing=()
  for (( round = 1; round < ROUND; round++ )); do
    if on_the_site "$round" && ! has_result "$round"; then missing+=("$round"); fi
  done
  if (( ${#missing[@]} )); then
    echo "nothing is made without round ${missing[*]}: the site has its result, and the collector data does not" >&2
    exit "$NOT_OUT_YET"
  fi
}

# The race_week odds wait for the race before: its result, up to 72 hours after its start, and any change
# the stewards made to it later.
collect_race_before() {
  collect_finished
  (( ROUND > 1 )) || return 0
  local previous=$((ROUND - 1)) code=0 awaited
  step "collect round $previous again, for any change the stewards made after Sunday"
  collect --round "$previous" --refresh || code=$?
  (( code == 0 || code == NOT_OUT_YET )) || exit "$code"
  if has_result "$previous"; then return; fi
  # A cancelled race never gets a result: src/lib/data/due.ts says how long to wait for one.
  awaited="$(in_dev . bun scripts/weekend/due.ts --awaited "${NOW[@]}")"
  if grep -qx "$previous" <<<"$awaited"; then
    echo "round $previous has no result in the collector data yet: run after-race.sh --round $previous first" >&2
    exit "$NOT_OUT_YET"
  fi
  echo "warning: round $previous has no result, and is not waited for any longer: these odds do without it" >&2
}

done_line() {
  local next="Look at the changes with git diff, then commit and push them (docs/RUNBOOK.md)."
  if $DRY; then
    next="Nothing was sent or stored; the model's files are in actors/f1-model/out/."
  elif $LOVABLE; then
    next="Now do the live-site checks in docs/RUNBOOK.md, and commit data/sim/ if it changed."
  fi
  printf '\ndone: %s. %s\n' "$*" "$next"
}
