#!/usr/bin/env bash
# After any session, by hand or from a timer: does what the race weekend needs now (due.ts works that out from the
# calendar and the stored files), then tests, commits and pushes the files it made. docs/RUNBOOK.md has the rest.
#   scripts/weekend/auto.sh [--dry-run | --no-push] [--now TIME]
# Exits 0 when all is done or nothing is due, 75 when a session's data is not all published yet, 1 when something failed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
NOT_OUT_YET=75

# All that the jobs change in the repository, and so all that is ever committed.
FILES=(data/weekends data/schedule data/sim data/replay public/data)
OTHER_FILES=(. "${FILES[@]/#/:(exclude)}")

# The jobs for the replay and qualifying pages. They collect for minutes, so they come last and may take only so long.
PAGE_JOBS='^(quali_laps|replay) '
PAGE_LIMIT=30m

# Notes of this script, which git ignores:
LOCK=.weekend-lock.local
RUNS=.weekend-runs.local              # one "<start time> <job> <round>" per job done; due.ts reads it
UNFINISHED=.weekend-unfinished.local  # there while files made here may not be committed; the jobs that made them
MADE=.weekend-made.local              # those files as the jobs left them, "<hash> <file>" each
UNPUSHED=.weekend-unpushed.local      # there while a commit made here may not be pushed
REBASING=.weekend-rebase.local        # the commit that a rebase of this script started from

# A line in every commit made here. Only those commits are pushed.
MADE_BY="Made-by: scripts/weekend/auto.sh"

usage() {
  cat >&2 <<END
usage: $(basename "$0") [--dry-run | --no-push] [--now TIME]
  Does what is due now for the static site, then tests, commits and pushes data/weekends/, data/schedule/, data/sim/,
  data/replay/ and public/data/. Needs a clean main branch.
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

whats_due() { in_app bun scripts/weekend/due.ts "$@" "${NOW[@]}"; }

run_job() {  # run_job JOB ROUND
  local options=(--round "$2" "${NOW[@]}")
  case "$1" in
    race_week) bash scripts/weekend/race-week.sh "${options[@]}" ;;
    practice) bash scripts/weekend/after-practice.sh "${options[@]}" ;;
    post_quali) bash scripts/weekend/after-quali.sh "${options[@]}" ;;
    results) bash scripts/weekend/after-race.sh "${options[@]}" ;;
    outlook) bash scripts/weekend/after-result.sh "${options[@]}" ;;
    quali_laps) timeout -k 60 "$PAGE_LIMIT" bash scripts/weekend/quali-laps.sh "${options[@]}" ;;
    replay) timeout -k 60 "$PAGE_LIMIT" bash scripts/weekend/replay.sh "${options[@]}" ;;
    weather | news) in_app bun "scripts/weekend/$1.ts" "${options[@]}" ;;
    *) complain "unknown job: $1"; return 1 ;;
  esac
}

page_folder() {  # page_folder JOB: the folder of the page that the job makes files for, or nothing
  case "$1" in
    quali_laps) echo public/data/quali ;;
    replay) echo data/replay ;;
  esac
}

put_back() {  # put_back FOLDER: as it was committed
  if [[ -n "$(git ls-files -- "$1")" ]]; then git restore -q -- "$1" || return 1; fi
  git clean -fdq -- "$1"
}

# Does every job of one kind in $LIST once, then those that became due on the way: a result makes the next race's odds
# due. $LIST is then what is due after the last of them.
do_jobs() {  # do_jobs page|other
  local line job round code started before folder todo tried=("") kind=(-E)
  if [[ "$1" == other ]]; then kind=(-vE); fi
  while true; do
    mapfile -t todo < <(grep "${kind[@]}" "$PAGE_JOBS" <<<"$LIST" | grep -vxF -f <(printf '%s\n' "${tried[@]}"))
    (( ${#todo[@]} )) || return 0
    for line in "${todo[@]}"; do
      read -r job round <<<"$line"
      tried+=("$line")
      step "$job for round $round"
      code=0
      # The start, not the end: a session that ends while the job runs is not in what the job made.
      started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
      before="$(made_files)"
      folder="$(page_folder "$job")"
      # What somebody else changed there is not put back.
      if [[ -n "$folder" && -n "$(changed "$folder")" ]]; then folder=""; fi
      run_job "$job" "$round" || code=$?
      # A race's file without its line in the page's index fails the tests.
      if [[ "$code" != 0 && -n "$folder" ]]; then put_back "$folder" || FAILED=true; fi
      # Before anything else: files that a run left without this note are not published.
      if $PUSH; then made_files >"$MADE"; fi
      case "$code" in
        0)
          DONE=true
          (( ${#NOW[@]} )) || echo "$started $line" >>"$RUNS"
          if $PUSH; then echo "$line" >>"$UNFINISHED"; fi
          ;;
        "$NOT_OUT_YET")
          complain "$job for round $round: the data is not all out yet"
          WAITING=true
          # Odds made without the official grid are published too. Without a note in RUNS, the job stays due.
          if [[ "$(made_files)" != "$before" ]]; then
            DONE=true
            if $PUSH; then echo "$line" >>"$UNFINISHED"; fi
          fi
          ;;
        *) complain "$job for round $round failed (exit $code)"; FAILED=true ;;
      esac
    done
    LIST="$(whats_due)" || { complain "could not work out what is due"; FAILED=true; return 0; }
  done
}

changed() { git status --porcelain --untracked-files=all -- "$@"; }

# "<hash> <file>" of every changed race-weekend file. Sorted: git lists them in another order once they are staged.
made_files() {
  local entry file hash
  git status --porcelain -z --untracked-files=all --no-renames -- "${FILES[@]}" |
    while IFS= read -r -d '' entry; do
      file="${entry:3}" hash=deleted
      if [[ -e "$file" ]]; then hash="$(git hash-object -- "$file")" || return 1; fi
      echo "$hash $file"
    done | LC_ALL=C sort
}

# The changed race-weekend files are what the jobs left, and not what a rehearsal or a person made of them.
only_made_files() {
  local files
  files="$(made_files)" || return 1
  if [[ ! -e "$MADE" || "$files" != "$(<"$MADE")" ]]; then
    complain "these race-weekend files were not made by this script, or were changed since;" \
      "commit and push them or put them away first:"
    complain "$(changed "${FILES[@]}")"
    return 1
  fi
}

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

only_our_commits() {  # only_our_commits COMMIT: all that would be pushed with it has the line above and no other files
  local range="origin/main..$1" theirs amended merged
  theirs="$(git log --no-merges --invert-grep -F --grep="$MADE_BY" --format='%h %s' "$range")" || return 1
  amended="$(git log --no-merges -F --grep="$MADE_BY" --format='%h %s' "$range" -- "${OTHER_FILES[@]}")" || return 1
  # The rebase drops a merge. That is right for one that git pull made, and loses what a person changed in it.
  merged="$(git log --merges --remerge-diff --format= --name-only "$range")" || return 1
  if [[ -n "$theirs$amended$merged" ]]; then
    complain "main has commits that are not pushed and that this script did not make, or that hold other changes too;" \
      "push them or move them to a branch first:"
    printf '%s\n' "$theirs" "$amended" "$merged" | sed '/^$/d' >&2
    return 1
  fi
}

# Puts what is not pushed yet on top of the newest main, and installs the packages that one needs.
sync() {
  if ! timeout --foreground 120 git fetch -q origin main; then
    complain "could not reach the remote repository"
    return 1
  fi
  only_our_commits HEAD || return 1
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
  git add -A -- "${there[@]}" && git commit -q -m "$(subject)" -m "$MADE_BY" && rm -f "$UNFINISHED" "$MADE"
}

publish() {
  local tested
  step "publish"
  main_is_free || return 1
  only_made_files || return 1
  if [[ -n "$(changed "${FILES[@]}")" ]]; then commit_files || return 1; fi
  if [[ "$(git rev-list --count origin/main..HEAD)" != 0 ]]; then
    sync || return 1
    # Pushed by its name: a commit that somebody makes here during the tests stays here.
    tested="$(git rev-parse HEAD)" || return 1
    only_our_commits "$tested" || return 1
    if ! in_app bun run test; then
      complain "the tests fail with the new files, so they are not pushed; the next run tries again"
      return 1
    fi
    if ! timeout --foreground 120 git push -q origin "$tested:refs/heads/main"; then
      complain "the push failed; the next run tries again"
      return 1
    fi
    echo "pushed; the site follows when the pages workflow is done"
    # Now, and not at the end: the files of the replay and qualifying pages can take an hour more.
    if [[ -n "${AFTER_PUSH:-}" ]]; then bash -c "$AFTER_PUSH" || complain "this failed: $AFTER_PUSH"; fi
  else
    echo "no file changed"
  fi
  rm -f "$UNFINISHED" "$MADE" "$UNPUSHED"
}

# Their commit would keep the next odds back. Only when nothing else goes with it: otherwise all stays as it is.
drop_page_files() {  # drop_page_files LINES: how many lines RUNS had before these jobs
  if [[ -n "$(changed "${FILES[@]}")" ]]; then return 1; fi
  main_is_free && only_our_commits HEAD && git reset -q --keep origin/main || return 1
  sed -i "$(($1 + 1)),\$d" "$RUNS"
  rm -f "$UNPUSHED"
  complain "so the files of the replay and qualifying pages are dropped; a later run makes them again"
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
  LIST="$(whats_due)" || { complain "could not work out what is due"; exit 1; }
  if $DRY || [[ -z "$LIST" && ! ( $PUSH == true && ( -e "$UNFINISHED" || -e "$UNPUSHED" ) ) ]]; then
    echo "${LIST:-nothing is due}"
    exit 0
  fi

  if $PUSH; then main_is_free || exit 1; fi
  local left noted
  left="$(changed "${FILES[@]}")"
  # The notes speak for the files of that one run only.
  if [[ -z "$left" ]]; then rm -f "$UNFINISHED" "$MADE"; fi
  if $PUSH; then
    if [[ -z "$left" ]]; then sync || exit 1; else only_made_files || exit 1; fi
    touch "$UNFINISHED" "$MADE"
  elif [[ -e "$UNFINISHED" ]]; then
    complain "an earlier run made these files and did not commit them; run this without --no-push first:"
    complain "$left"
    exit 1
  fi

  do_jobs other
  # The replay and qualifying pages can wait, the odds cannot: whatever these jobs do, the rest is pushed by then.
  if $PUSH; then
    if ! publish; then
      FAILED=true
    elif grep -qE "$PAGE_JOBS" <<<"$LIST"; then
      touch "$UNFINISHED" "$MADE" "$RUNS"
      noted="$(wc -l <"$RUNS")"
      do_jobs page
      publish || { FAILED=true; drop_page_files "$noted" || true; }
    fi
  else
    do_jobs page
    if $DONE; then
      step "the tests"
      in_app bun run test || { complain "the tests fail with the new files"; FAILED=true; }
      echo "The files are not committed: look at them with git diff."
    fi
  fi

  # Waiting for data is no failure, so nobody is told about it. Close to a race somebody has to know.
  if $WAITING; then
    local late round
    late="$(whats_due --late)" || { complain "could not work out which odds are missing"; FAILED=true; }
    for round in $late; do
      complain "round $round starts soon and has no post_quali odds"
      FAILED=true
    done
  fi

  if $FAILED; then exit 1; fi
  if $WAITING; then exit "$NOT_OUT_YET"; fi
  exit 0
}

main "$@"
