#!/usr/bin/env bash
# The steps of .github/workflows/race-weekend.yml, which runs auto.sh without a computer at home (docs/RUNBOOK.md).
#   scripts/weekend/ci.sh due      say whether anything is due; output due=true or due=false, and wake=<time>
#   scripts/weekend/ci.sh news     ask the news model one question, to see that the key and the model's name are right
#   scripts/weekend/ci.sh history  fetch the 2018-2026 data that the model needs from the private repository
#   scripts/weekend/ci.sh run      do what is due, push it, deploy the site; output keep_notes=true when all is pushed,
#                                  and then wake=<time> again
#   scripts/weekend/ci.sh deploy   start the Pages workflow; auto.sh does this after each push of "run"
#   scripts/weekend/ci.sh again    wait until $WAKE, then start the workflow again, with check=$CHECK
# wake is when the next odds or result after a session are due, or none. GitHub starts the hourly runs hours late: in a
# race weekend, each run is followed by one that waits for this time.
# Only for GitHub Actions: it writes over .env.local. Anywhere else, run auto.sh.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/../.."
AUTO=scripts/weekend/auto.sh
NOT_OUT_YET=75

# The release of the private repository pitwall-data that data/tracks and the frozen model were made with.
HISTORY=2026-12-17
HISTORY_SHA256=f00463c0d29c9d4c0a0881d0fd6ffd31a801004c38dd96bdcf667210ccab4b2f

# GitHub stops a job after six hours. What is due later than this is waited for by the next run.
LONGEST_WAIT=$((5 * 3600))

fail() { echo "::error::$*"; exit 1; }
output() { echo "$1" >>"$GITHUB_OUTPUT"; }

# GitHub answers with an error now and then: attempt TIMES SECONDS COMMAND...
attempt() {
  local times=$1 pause=$2 try
  shift 2
  for ((try = 1; try <= times; try++)); do
    if ((try > 1)); then sleep "${RETRY_AFTER:-$pause}"; fi
    if "$@"; then return 0; fi
  done
  return 1
}
three_times() { attempt 3 20 "$@"; }

# Without a time, the hourly runs go on all the same.
wake() {
  local next
  next="$(docker compose run --rm -T dev timeout -k 60 1h bun scripts/weekend/due.ts --next </dev/null)" || {
    echo "::warning::could not work out when to look again: the next hourly run does, when GitHub starts it"
    return 0
  }
  output "wake=${next:-none}"
}

no_news_key() { echo "::warning::NEWS_LLM_API_KEY is not set, so no news is fetched (docs/RUNBOOK.md)"; }

due() {
  if [[ -n "${NEWS_LLM_API_KEY:-}" ]]; then
    (umask 077 && printf '%s\n' "NEWS_LLM_BASE_URL=$NEWS_LLM_BASE_URL" "NEWS_LLM_MODEL=$NEWS_LLM_MODEL" \
      "NEWS_LLM_API_KEY=$NEWS_LLM_API_KEY" >.env.local)
  else
    no_news_key
  fi
  three_times docker compose run --rm -T dev timeout -k 60 1h bun install --frozen-lockfile </dev/null ||
    fail "could not install the packages"
  local list
  list="$(bash "$AUTO" --dry-run)" || fail "could not work out what is due"
  echo "$list"
  if [[ "$list" == "nothing is due" ]]; then output due=false; else output due=true; fi
  # From before the work: it holds when the files of this run are lost. Then what is due now is due again.
  wake
}

# After due, which writes the settings.
news() {
  if [[ -z "${NEWS_LLM_API_KEY:-}" ]]; then no_news_key; return 0; fi
  docker compose run --rm -T dev timeout -k 60 1h bun scripts/weekend/news-check.ts </dev/null ||
    fail "the news model did not answer as it should: look at NEWS_LLM_API_KEY and the model's name (docs/RUNBOOK.md)"
}

history() {
  [[ -n "${PITWALL_DATA_TOKEN:-}" ]] || fail "PITWALL_DATA_TOKEN is not set (docs/RUNBOOK.md)"
  local file="f1-data-$HISTORY.tar.gz" dir
  dir="$(mktemp -d)"
  GH_TOKEN="$PITWALL_DATA_TOKEN" three_times gh release download "data-$HISTORY" \
    --repo "$GITHUB_REPOSITORY_OWNER/pitwall-data" --pattern "$file" --clobber --output "$dir/$file" ||
    fail "could not fetch $file: PITWALL_DATA_TOKEN may have expired (docs/RUNBOOK.md)"
  sha256sum --check --quiet <<<"$HISTORY_SHA256  $dir/$file" || fail "$file is not the file that this script knows"
  tar -xzf "$dir/$file" -C actors/f1-collector
  rm -r "$dir"
  echo "The data of 2018-2026 is in actors/f1-collector/data."
}

# A push made with GITHUB_TOKEN starts no workflow. "run" looks in $DEPLOYED for the last commit that went on the site.
deploy() {
  local pushed
  pushed="$(git rev-parse origin/main)"
  three_times gh workflow run pages.yml --ref main || return 1
  if [[ -n "${DEPLOYED:-}" ]]; then echo "$pushed" >"$DEPLOYED"; fi
}

run() {
  export GIT_AUTHOR_NAME="github-actions[bot]" GIT_COMMITTER_NAME="github-actions[bot]"
  export GIT_AUTHOR_EMAIL="41898282+github-actions[bot]@users.noreply.github.com"
  export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
  local before now code=0 failed=false
  DEPLOYED="$(mktemp)"
  export DEPLOYED AFTER_PUSH="bash scripts/weekend/ci.sh deploy"
  before="$(git rev-parse origin/main)"
  bash "$AUTO" || code=$?
  case "$code" in
    0) ;;
    "$NOT_OUT_YET") echo "::notice::a session's data is not published yet; the next run tries again" ;;
    *) failed=true ;;
  esac

  # Whatever failed above, what is pushed goes on the site.
  git fetch -q origin main || true
  now="$(git rev-parse origin/main)"
  if [[ "$now" != "$before" && "$now" != "$(<"$DEPLOYED")" ]]; then
    deploy || {
      echo "::error::the new files are pushed, but the Pages workflow could not be started: start it by hand"
      failed=true
    }
  fi
  # Notes of files that were lost with this runner would say that their jobs are done.
  if [[ -z "$(git status --porcelain)" && "$(git rev-parse HEAD)" == "$(git rev-parse origin/main)" ]]; then
    output keep_notes=true
    wake
  fi
  if $failed; then exit 1; fi
}

again() {
  local wake seconds
  # An empty time would be midnight.
  [[ -n "$WAKE" ]] && wake="$(date -d "$WAKE" +%s)" || fail "'$WAKE' is not a time to wait for"
  seconds=$((wake - $(date +%s)))
  if ((seconds < 0)); then seconds=0; fi
  if ((seconds > LONGEST_WAIT)); then seconds=$LONGEST_WAIT; fi
  echo "The next look is at $(date -u -d "@$wake" "+%F %H:%M UTC"). Waiting for $((seconds / 60)) minutes."
  sleep "$seconds"
  # For 18 minutes, as no other run waits. With the longest wait that is less than the job may take.
  attempt 10 120 gh workflow run race-weekend.yml --ref "$GITHUB_REF_NAME" -f check="$CHECK" ||
    fail "could not start the next run: what is due waits for the next one on the schedule"
}

if [[ "${GITHUB_ACTIONS:-}" != true ]]; then
  echo "this is for GitHub Actions; here, run $AUTO" >&2
  exit 2
fi
# docker-compose.yml runs the containers as this user, so that they can write here.
export UID GID
GID="$(id -g)"

case "${1:-}" in
  due | news | history | run | deploy | again) "$1" ;;
  *) echo "usage: $0 due | news | history | run | deploy | again" >&2; exit 2 ;;
esac
