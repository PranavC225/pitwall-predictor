"""The Apify Actor: collect one weekend or a whole season, store every file in the run's key-value store."""

from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Any

from apify import Actor

from . import collect, jolpica
from .http import FetchError
from .jolpica import JolpicaError
from .openf1 import OpenF1Error


def read_input(raw: dict[str, Any] | None) -> dict[str, Any]:
    """Checks the input and fills defaults. Raises ValueError with a readable message."""
    raw = raw or {}
    season = raw.get('season')
    if isinstance(season, bool) or not isinstance(season, int) or season < jolpica.FIRST_SEASON:
        raise ValueError(f'"season" is required: a year from {jolpica.FIRST_SEASON} onward.')
    rnd = raw.get('round')
    if rnd is not None and (isinstance(rnd, bool) or not isinstance(rnd, int) or rnd < 1):
        raise ValueError('"round" must be a whole number from 1, or left out for the whole season.')
    return {'season': season, 'round': rnd, 'refresh': bool(raw.get('refresh', False))}


def store_key(relative: Path) -> str:
    """Key-value store keys cannot contain '/', so folders are joined with '__'."""
    return '__'.join(relative.parts)


async def main() -> None:
    async with Actor:
        try:
            params = read_input(await Actor.get_input())
        except ValueError as error:
            await Actor.fail(status_message=str(error))
            return

        out = Path(tempfile.mkdtemp(prefix='pitwall-'))
        try:
            if params['round'] is None:
                reports = await collect.collect_season(out, params['season'], refresh=params['refresh'])
            else:
                reports = [
                    await collect.collect_weekend(out, params['season'], params['round'], refresh=params['refresh'])
                ]
        except (FetchError, JolpicaError, OpenF1Error) as error:
            await Actor.fail(status_message=str(error))
            return

        for path in sorted(p for p in out.rglob('*') if p.is_file()):
            await Actor.set_value(
                store_key(path.relative_to(out)), path.read_bytes(), content_type='application/octet-stream'
            )

        items = [
            {'race_id': r.race_id, 'season': r.season, 'round': r.round, 'source': source,
             'snapshot': s.snapshot, 'fetched': s.fetched, 'tables': s.tables}
            for r in reports
            for source, s in r.sources.items()
        ]
        await Actor.push_data(items)
        message = f'{len(reports)} weekend(s) collected, {len(items)} source snapshot(s) stored'
        Actor.log.info(message)
        await Actor.set_status_message(message)
