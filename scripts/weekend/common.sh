# Shared by the race-weekend scripts (docs/RUNBOOK.md). Sourced, not run.
# Stops at the first failing command; prints each step before it runs; never prints the .env.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SEASON=2027
ROUND=""
DRY_RUN=()
SIM_OUT=()  # a dry run writes the strategy lab's settings to actors/f1-model/out/sim/, not data/sim/

usage() {
  echo "usage: $(basename "$0") --round N [--dry-run]" >&2
  echo "  --dry-run: collect as usual, then write the requests to actors/f1-model/out/ and send nothing" >&2
  exit 2
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --round) ROUND="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=(--dry-run); SIM_OUT=(--out out/sim); shift ;;
    *) usage ;;
  esac
done
[[ "$ROUND" =~ ^[0-9]+$ ]] && (( ROUND >= 1 && ROUND <= 24 )) || usage

if [[ ${#DRY_RUN[@]} -eq 0 && ! -s "$ROOT/actors/f1-model/.env" ]]; then
  echo "actors/f1-model/.env is missing: copy .env.example and fill in INGEST_URL and INGEST_TOKEN" >&2
  exit 1
fi

step() { printf '\n== %s\n' "$*"; }

# The collector writes actors/f1-collector/data, which the model's container mounts read-only.
collect() { (cd "$ROOT/actors/f1-collector" && docker compose run --rm dev python -m pitwall_collect collect --season "$SEASON" "$@"); }
model() { (cd "$ROOT/actors/f1-model" && docker compose run --rm dev python -m pitwall_model "$@"); }

has_result() {  # has_result N: the collector holds round N's race result
  [[ -f "$ROOT/actors/f1-collector/data/parquet/jolpica/results/$SEASON-$(printf '%02d' "$1").parquet" ]]
}

done_line() {
  if [[ ${#DRY_RUN[@]} -gt 0 ]]; then
    printf '\ndone (dry run): %s. Nothing was sent; the requests are in actors/f1-model/out/.\n' "$*"
  else
    printf '\ndone: %s. Now do the live-site checks in docs/RUNBOOK.md.\n' "$*"
  fi
}
