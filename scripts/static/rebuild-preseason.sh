#!/usr/bin/env bash
# The model's pre-season requests for 2027, rebuilt from the collector's data (docs/MIGRATION.md, step 6). Runs the
# model's publish as a dry run (it sends nothing) and replaces data/model-requests/pre_season/ only when the odds or
# factors changed: every run stamps a new generated_at, which alone is no reason to republish. Run from the repo
# root after the collector has its data; then run scripts/static/export-data.ts.
set -euo pipefail

export UID GID
GID="$(id -g)"
(cd actors/f1-model && docker compose run --rm dev \
  python -m pitwall_model publish --season 2027 --stage pre_season --dry-run)

new=actors/f1-model/out/requests
old=data/model-requests/pre_season
strip() { jq -S 'del(.generated_at)' "$1"; }

changed=no
names_new="$(cd "$new" && ls 2027-*-pre_season.json | sort)"
names_old="$(cd "$old" && ls ./*.json | sed 's|^\./||' | sort)"
[ "$names_new" = "$names_old" ] || changed=yes
for name in $names_new; do
  if [ ! -f "$old/$name" ] || ! cmp -s <(strip "$new/$name") <(strip "$old/$name"); then changed=yes; fi
done

if [ "$changed" = no ]; then
  echo "pre-season odds unchanged: data/model-requests/pre_season/ kept"
  exit 0
fi
rm -f "$old"/*.json
for name in $names_new; do cp "$new/$name" "$old/$name"; done
echo "pre-season odds changed: data/model-requests/pre_season/ replaced"
