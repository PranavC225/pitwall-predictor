#!/usr/bin/env bash
# After any session, by hand or from a timer: does what the race weekend needs now (due.ts works that out from the
# calendar and the stored files), then tests, commits and pushes the files it made. docs/RUNBOOK.md has the rest.
#   scripts/weekend/auto.sh [--dry-run | --no-push] [--now TIME]
# Exits 0 when all is done or nothing is due, 75 when a session's data is not published yet, 1 when something failed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NOT_OUT_YET=75

# All that the jobs change in the repository, and so all that is ever committed.
FILES=(data/weekends data/schedule data/sim public/data)
OTHER_FILES=(. "${FILES[@]/#/:(exclude)}")

# Notes of this script, which git ignores:
LOCK=.weekend-lock.local
RUNS=.weekend-runs.local              # one "<time> <job> <round>" per job done; due.ts reads it
UNFINISHED=.weekend-unfinished.local  # there while files made here may not be committed; the jobs that made them
UNPUSHED=.weekend-unpushed.local      # there while a commit made here may not be pushed
REBASING=.weekend-rebase.local        # the commit that a rebase of this script started from

usage() {
  cat >&2 <<END
usage: $(basename "$0") [--dry-run | --no-push] [--now TIME]
  Does what is due now for the static site, then tests, commits and pushes data/weekends/, data/schedule/, data/sim/
  and public/data/. Needs a clean main branch.
  --dry-run  only say what is due
  --no-push  do it and run the tests, but leave the files uncommitted; works on any branch
  --now      act as if it were TIME, such as 2027-03-13T18:00:00Z; only with one of the two above
END
  exit 2
}

step() { printf '\n== %s\n' "$*"; }
complain() { printf '%s\n' "$*" >&2; }

# -T: no terminal, so that a timer can run it too. A command that hangs ends after an hour.
in_app() { docker compose run --rm -T dev timeout -k 60 1h "$@" </dev/null; }

whats_due() { in_app bun scripts/weekend/due.ts "${NOW[@]}"; }

run_job() {  # run_job JOB ROUND
  local options=(--round "$2" "${NOW[@]}")
  case "$1" in
    race_week) bash scripts/weekend/race-week.sh "${options[@]}" ;;
    post_quali) bash scripts/weekend/after-quali.sh "${options[@]}" ;;
    results) bash scripts/weekend/after-race.sh "${options[@]}" ;;
    weather | news) in_app bun "scripts/weekend/$1.ts" "${options[@]}" ;;
    *) complain "unknown job: $1"; return 1 ;;
  esac
}

# Does every job in the list once, then those that became due on the way: a result makes the next race's odds due.
do_jobs() {  # do_jobs LIST
  local list="$1" line job round code todo tried=("")
  while true; do
    mapfile -t todo < <(grep -vxF -f <(printf '%s\n' "${tried[@]}") <<<"$list")
    (( ${#todo[@]} )) || return 0
    for line in "${todo[@]}"; do
      read -r job round <<<"$line"
      tried+=("$line")
      step "$job for round $round"
      code=0
      run_job "$job" "$round" || code=$?
      case "$code" in
        0)
          DONE=true
          (( ${#NOW[@]} )) || echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $line" >>"$RUNS"
          if $PUSH; then echo "$line" >>"$UNFINISHED"; fi
          ;;
        "$NOT_OUT_YET") complain "$job for round $round: the data is not out yet"; WAITING=true ;;
        *) complain "$job for round $round failed (exit $code)"; FAILED=true ;;
      esac
    done
    list="$(whats_due)" || { complain "could not work out what is due"; FAILED=true; return 0; }
  done
}

changed() { git status --porcelain --untracked-files=all -- "$@"; }

rebase_in_progress() {  # prints its folder
  local name dir
  for name in rebase-merge rebase-apply; do
    dir="$(git rev-parse --git-path "$name")" || return 1
    if [[ -d "$dir" ]]; then echo "$dir"; return 0; fi
  done
  return 1
}

# Undoes a rebase of this script that was stopped halfway. One that somebody else started is left alone.
undo_stopped_rebase() {
  local dir
  [[ -e "$REBASING" ]] || return 0
  if dir="$(rebase_in_progress)" && cmp -s "$dir/orig-head" "$REBASING"; then git rebase --abort || return 1; fi
  rm -f "$REBASING"
}

# The jobs may only run, and their files only be committed, on main and with nothing else in progress.
main_is_free() {
  local branch others
  if rebase_in_progress >/dev/null; then
    complain "a rebase is in progress here; finish it, or undo it with: git rebase --abort"
    return 1
  fi
  branch="$(git symbolic-ref --short -q HEAD)" || branch="no branch"
  if [[ "$branch" != main ]]; then
    complain "this needs the main branch checked out, not $branch"
    return 1
  fi
  others="$(changed "${OTHER_FILES[@]}")" || return 1
  if [[ -n "$others" ]]; then
    complain "there are other changes here; commit them or put them away first:"
    complain "$others"
    return 1
  fi
}

only_our_files() {  # only_our_files COMMIT: what would be pushed with it has no other files
  local others
  others="$(git log -m --format= --name-only "origin/main..$1" -- "${OTHER_FILES[@]}")" || return 1
  if [[ -n "$others" ]]; then
    complain "main has commits with other files that are not pushed; push them or move them to a branch first:"
    complain "$others"
    return 1
  fi
}

# Puts what is not pushed yet on top of the newest main, and installs the packages that one needs.
sync() {
  if ! timeout --foreground 120 git fetch -q origin main; then
    complain "could not reach the remote repository"
    return 1
  fi
  only_our_files HEAD || return 1
  git rev-parse HEAD >"$REBASING" || return 1
  if ! git rebase -q origin/main; then
    undo_stopped_rebase || true
    complain "main and the commits made here change the same lines; docs/RUNBOOK.md says what to do"
    return 1
  fi
  rm -f "$REBASING"
  in_app bun install --frozen-lockfile
}

subject() {  # chore(data): round 1 results; round 2 race_week, weather
  awk '
    { if (!($2 in jobs)) order[++n] = $2; jobs[$2] = jobs[$2] (jobs[$2] ? ", " : "") $1 }
    END {
      printf "chore(data): %s", n ? "" : "race weekend files"
      for (i = 1; i <= n; i++) printf "%sround %s %s", (i > 1 ? "; " : ""), order[i], jobs[order[i]]
    }' "$UNFINISHED"
}

commit_files() {
  local file there=()
  for file in "${FILES[@]}"; do
    if [[ -e "$file" ]]; then there+=("$file"); fi
  done
  touch "$UNPUSHED"
  # Everything staged: main_is_free has seen that there is nothing else.
  git add -A -- "${there[@]}" && git commit -q -m "$(subject)" && rm -f "$UNFINISHED"
}

publish() {
  local tested
  step "publish"
  main_is_free || return 1
  if [[ -n "$(changed "${FILES[@]}")" ]]; then commit_files || return 1; fi
  if [[ "$(git rev-list --count origin/main..HEAD)" != 0 ]]; then
    sync || return 1
    # Pushed by its name: a commit that somebody makes here during the tests stays here.
    tested="$(git rev-parse HEAD)" || return 1
    only_our_files "$tested" || return 1
    if ! in_app bun run test; then
      complain "the tests fail with the new files, so they are not pushed; the next run tries again"
      return 1
    fi
    if ! timeout --foreground 120 git push -q origin "$tested:refs/heads/main"; then
      complain "the push failed; the next run tries again"
      return 1
    fi
    echo "pushed; the site follows when the pages workflow is done"
  else
    echo "no file changed"
  fi
  rm -f "$UNFINISHED" "$UNPUSHED"
}

# A function, so that bash has read all of this file before the sync can change it.
main() {
  PUSH=true DRY=false DONE=false WAITING=false FAILED=false NOW=()
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --dry-run) DRY=true; shift ;;
      --no-push) PUSH=false; shift ;;
      --now) [[ -n "${2:-}" ]] || usage; NOW=(--now "$2"); shift 2 ;;
      *) usage ;;
    esac
  done
  # Files made for another time are a rehearsal, not something to publish.
  if (( ${#NOW[@]} )) && $PUSH && ! $DRY; then usage; fi
  cd "$ROOT"

  if ! $DRY; then
    exec 9>>"$LOCK"
    flock -n 9 || { echo "another run is going"; exit 0; }
    if $PUSH; then undo_stopped_rebase || exit 1; fi
  fi
  local list
  list="$(whats_due)" || { complain "could not work out what is due"; exit 1; }
  if $DRY || [[ -z "$list" && ! ( $PUSH == true && ( -e "$UNFINISHED" || -e "$UNPUSHED" ) ) ]]; then
    echo "${list:-nothing is due}"
    exit 0
  fi

  if $PUSH; then main_is_free || exit 1; fi
  local left
  left="$(changed "${FILES[@]}")"
  # The note speaks for the files of that one run only, not for what a rehearsal or a person makes later.
  if [[ -z "$left" ]]; then rm -f "$UNFINISHED"; fi
  if $PUSH; then
    if [[ -z "$left" ]]; then
      sync || exit 1
    elif [[ ! -e "$UNFINISHED" ]]; then
      complain "these race-weekend files were not made by this script; commit them or put them away first:"
      complain "$left"
      exit 1
    fi
    touch "$UNFINISHED"
  elif [[ -e "$UNFINISHED" ]]; then
    complain "a run was stopped before it could commit these files; run this without --no-push first:"
    complain "$left"
    exit 1
  fi

  do_jobs "$list"
  if $PUSH; then
    publish || FAILED=true
  elif $DONE; then
    step "the tests"
    in_app bun run test || { complain "the tests fail with the new files"; FAILED=true; }
    echo "The files are not committed: look at them with git diff."
  fi

  if $FAILED; then exit 1; fi
  if $WAITING; then exit "$NOT_OUT_YET"; fi
  exit 0
}

main "$@"
