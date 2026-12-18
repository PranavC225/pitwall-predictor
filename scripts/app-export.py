"""Back up the app's tables through the Supabase REST API, read-only, with the publishable key (docs/MIGRATION.md,
step 1). Writes data/app-export/<date>/<table>.json and manifest.json. Never prints the key.

    python scripts/app-export.py [--date 2026-12-18]
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.request
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TABLES = ['circuits', 'drivers', 'news_events', 'odds', 'prediction_factors', 'predictions', 'races', 'results',
          'scores', 'sprint_results', 'teams', 'weather']
VIEWS = ['race_favourites']  # derived from the tables; kept so the export shows what the app displayed
PAGE = 1000
USER_AGENT = 'pitwall-app-export/1.0 (+https://github.com/PranavC225/pitwall-predictor)'


def env(path: Path) -> dict[str, str]:
    values = {}
    for line in path.read_text().splitlines():
        if '=' in line and not line.lstrip().startswith('#'):
            key, value = line.split('=', 1)
            values[key.strip()] = value.strip().strip('"').strip("'")
    return values


def get(url: str, key: str) -> tuple[list[dict], str | None]:
    request = urllib.request.Request(url, headers={'apikey': key, 'Accept': 'application/json',
                                                   'Prefer': 'count=exact', 'User-Agent': USER_AGENT})
    with urllib.request.urlopen(request, timeout=60) as response:
        return json.load(response), response.headers.get('Content-Range')


def total(content_range: str | None) -> int:
    if not content_range or '/' not in content_range or content_range.endswith('/*'):
        raise RuntimeError(f'no exact count in Content-Range {content_range!r}')
    return int(content_range.rsplit('/', 1)[1])


def fetch(base: str, key: str, name: str, ordered: bool) -> tuple[list[dict], int]:
    rows: list[dict] = []
    while True:
        order = '&order=id.asc' if ordered else ''
        page, content_range = get(f'{base}/rest/v1/{name}?select=*{order}&limit={PAGE}&offset={len(rows)}', key)
        count = total(content_range)
        rows += page
        if len(page) < PAGE or len(rows) >= count:
            break
        if not ordered:
            raise RuntimeError(f'{name}: more than {PAGE} rows without an order to page by')
    if len(rows) != count:
        raise RuntimeError(f'{name}: got {len(rows)} rows, the API counts {count}')
    return rows, count


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--date', default=datetime.now(UTC).date().isoformat())
    args = parser.parse_args(argv)
    config = env(ROOT / '.env')
    base, key = config['VITE_SUPABASE_URL'].rstrip('/'), config['VITE_SUPABASE_PUBLISHABLE_KEY']
    out = ROOT / 'data' / 'app-export' / args.date
    out.mkdir(parents=True, exist_ok=True)
    manifest = {'exported_at': datetime.now(UTC).replace(microsecond=0).isoformat().replace('+00:00', 'Z'),
                'source': 'Supabase REST API, publishable key (rows visible to any visitor)', 'rows': {}}
    for name in TABLES + VIEWS:
        rows, count = fetch(base, key, name, ordered=name in TABLES)
        (out / f'{name}.json').write_text(json.dumps(rows, indent=1, ensure_ascii=False) + '\n')
        manifest['rows'][name] = count
        print(f'{name}: {count} rows')
    (out / 'manifest.json').write_text(json.dumps(manifest, indent=1) + '\n')
    print(f'wrote {out.relative_to(ROOT)}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
