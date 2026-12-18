#!/bin/sh
# Builds the static GitHub Pages site into dist/client (docs/MIGRATION.md, step 3). Runs in the dev container:
#   docker compose run --rm dev sh scripts/static/build.sh
# STATIC_BASE: the path the site is served under (default /pitwall-predictor/, the repository's Pages path).
# STATIC_DATA_DIR: a folder of <table>.json files to ship when public/data/ does not exist yet.
set -eu

export VITE_DATA_SOURCE=static
export STATIC_BASE="${STATIC_BASE:-/pitwall-predictor/}"
OUT=dist/client

rm -rf dist
bunx vite build

# The SPA shell answers every path: index.html for the base path, 404.html for deep links such as /race/7,
# which GitHub Pages serves (with status 404) for any path without a file.
cp "$OUT/_shell.html" "$OUT/index.html"
cp "$OUT/_shell.html" "$OUT/404.html"
# Serve files and folders starting with an underscore as they are.
touch "$OUT/.nojekyll"

if [ ! -d "$OUT/data" ]; then
  if [ -n "${STATIC_DATA_DIR:-}" ]; then
    echo "warning: no public/data/; shipping $STATIC_DATA_DIR instead" >&2
    mkdir -p "$OUT/data"
    cp "$STATIC_DATA_DIR"/*.json "$OUT/data/"
  else
    echo "error: no public/data/ in the build; run the data export first (docs/MIGRATION.md, step 4)" >&2
    exit 1
  fi
fi
echo "static site in $OUT, base $STATIC_BASE"
