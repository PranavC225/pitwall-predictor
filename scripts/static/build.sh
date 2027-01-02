#!/bin/sh
# Builds the static GitHub Pages site into dist/client (docs/MIGRATION.md, step 3). Runs in the dev container:
#   docker compose run --rm dev sh scripts/static/build.sh
# STATIC_BASE: the path the site is served under (default /pitwall-predictor/, the repository's Pages path).
# SITE_ORIGIN: the host it is served from, for the picture in link previews (default https://pranavc225.github.io).
set -eu

export VITE_DATA_SOURCE=static
export STATIC_BASE="${STATIC_BASE:-/pitwall-predictor/}"
OUT=dist/client

rm -rf dist
bun run build

# The SPA shell answers every address without a file, with status 404: GitHub Pages serves 404.html for those.
cp "$OUT/_shell.html" "$OUT/404.html"
# Serve files and folders starting with an underscore as they are.
touch "$OUT/.nojekyll"

if [ ! -d "$OUT/data" ]; then
  echo "error: no public/data/ in the build; run scripts/static/export-data.ts (docs/MIGRATION.md, step 4)" >&2
  exit 1
fi
# Every page gets the shell as a file of its own (/race/7 is race/7.html), with its own title, description and picture
# in the head: status 200 and a preview for shared links.
bun scripts/static/pages.ts "$OUT"
echo "static site in $OUT, base $STATIC_BASE"
