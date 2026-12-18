#!/bin/sh
# Builds the static site and loads every route in headless Chromium, failing on any server call or request outside
# the site's own files (docs/MIGRATION.md, step 3). Run from the repository root, on the host:
#   sh scripts/static/check.sh
set -eu

docker compose run --rm -e STATIC_DATA_DIR="${STATIC_DATA_DIR:-}" dev sh scripts/static/build.sh
docker compose run --rm e2e sh -c '
  set -e
  cd scripts/static/check
  if [ -f bun.lock ]; then bun install --frozen-lockfile; else bun install; fi
  cd /app
  node scripts/static/check/check.mjs dist/client'
