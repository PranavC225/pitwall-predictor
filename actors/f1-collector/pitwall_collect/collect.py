"""Collects race weekends: snapshot the APIs once, then build Parquet tables from the snapshots only.

Output under `out`:
    snapshots/...                                         see snapshots.py
    parquet/{jolpica|openf1}/{table}/{season}-{round:02d}.parquet
    parquet/input_snapshots/{source}/{season}-{round:02d}.parquet   one row: the snapshot the tables came from
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any

from . import jolpica, openf1
from .http import Fetcher
from .snapshots import (
    SNAPSHOT_ROW_SCHEMA,
    SnapshotError,
    SnapshotWriter,
    latest_snapshot,
    load_snapshot,
    snapshot_row,
)
from .tables import write_parquet

# Jolpica allows about 500 requests an hour without a key; OpenF1's free tier allows a few a second.
JOLPICA_INTERVAL = 8.0
OPENF1_INTERVAL = 0.5


@dataclass
class SourceReport:
    snapshot: str  # storage_path of the snapshot the tables were built from
    fetched: bool  # False when an earlier snapshot was reused
    tables: dict[str, int]  # rows per table


@dataclass
class WeekendReport:
    race_id: str
    season: int
    round: int
    sources: dict[str, SourceReport] = field(default_factory=dict)


@dataclass
class Fetchers:
    jolpica: Fetcher
    openf1: Fetcher


@asynccontextmanager
async def open_fetchers() -> AsyncIterator[Fetchers]:
    async with jolpica.make_client() as jolpica_client, openf1.make_client() as openf1_client:
        yield Fetchers(
            Fetcher(jolpica_client, min_interval=JOLPICA_INTERVAL),
            Fetcher(openf1_client, min_interval=OPENF1_INTERVAL),
        )


def _check_season(season: int) -> None:
    if season < jolpica.FIRST_SEASON:
        raise ValueError(f'Seasons from {jolpica.FIRST_SEASON} onward only (Jolpica history used by Pitwall).')


def _write(out: Path, source: str, season: int, round: int, tables: dict[str, list[dict[str, Any]]],
           folder: Path) -> dict[str, int]:
    part = f'{season}-{round:02d}.parquet'
    counts = {
        name: write_parquet(
            rows,
            out / 'parquet' / source / name / part,
            schema=jolpica.SCHEMAS.get(name) if source == 'jolpica' else None,
            int_columns=openf1.INT_COLUMNS,
        )
        for name, rows in tables.items()
    }
    write_parquet(
        [snapshot_row(out, folder)], out / 'parquet' / 'input_snapshots' / source / part, schema=SNAPSHOT_ROW_SCHEMA
    )
    return counts


def _build(out: Path, season: int, round: int, folders: dict[str, Path], fetched: set[str]) -> WeekendReport:
    jolpica_tables = jolpica.tables_from_snapshot(load_snapshot(folders['jolpica']))
    race = jolpica_tables['races'][0]
    report = WeekendReport(race['race_id'], season, round)
    report.sources['jolpica'] = SourceReport(
        folders['jolpica'].relative_to(out).as_posix(),
        'jolpica' in fetched,
        _write(out, 'jolpica', season, round, jolpica_tables, folders['jolpica']),
    )
    if 'openf1' in folders:
        tables = openf1.tables_from_snapshot(load_snapshot(folders['openf1']), race)
        report.sources['openf1'] = SourceReport(
            folders['openf1'].relative_to(out).as_posix(),
            'openf1' in fetched,
            _write(out, 'openf1', season, round, tables, folders['openf1']),
        )
    return report


async def _collect(out: Path, season: int, round: int, refresh: bool, fetchers: Fetchers) -> WeekendReport:
    _check_season(season)
    folders: dict[str, Path] = {}
    fetched: set[str] = set()

    found = None if refresh else latest_snapshot(out, 'jolpica', season, round)
    if found is None:
        with SnapshotWriter(out, source='jolpica', season=season, round=round) as writer:
            race = await jolpica.fetch_weekend(fetchers.jolpica, writer, season, round)
            writer.finish(race['race_id'])
        found = writer.dir
        fetched.add('jolpica')
    folders['jolpica'] = found
    race = jolpica.tables_from_snapshot(load_snapshot(found))['races'][0]

    if season >= openf1.FIRST_SEASON:
        found = None if refresh else latest_snapshot(out, 'openf1', season, round)
        if found is None:
            with SnapshotWriter(out, source='openf1', season=season, round=round) as writer:
                await openf1.fetch_weekend(fetchers.openf1, writer, season, race['date'])
                writer.finish(race['race_id'])
            found = writer.dir
            fetched.add('openf1')
        folders['openf1'] = found

    return _build(out, season, round, folders, fetched)


async def collect_weekend(out: Path, season: int, round: int, *, refresh: bool = False) -> WeekendReport:
    """Snapshots one weekend (unless a snapshot exists and refresh is False) and writes its tables."""
    _check_season(season)
    async with open_fetchers() as fetchers:
        return await _collect(out, season, round, refresh, fetchers)


async def finished_rounds(season: int, *, today: date | None = None, fetcher: Fetcher | None = None) -> list[int]:
    """Rounds whose race day is before today, so their results exist."""
    today = today or date.today()
    if fetcher is None:
        async with jolpica.make_client() as client:
            races = await jolpica.season_races(Fetcher(client), season)
    else:
        races = await jolpica.season_races(fetcher, season)
    return [int(r['round']) for r in races if date.fromisoformat(r['date']) < today]


async def collect_season(
    out: Path, season: int, *, refresh: bool = False, today: date | None = None
) -> list[WeekendReport]:
    """Every finished weekend of a season. Safe to re-run after a failure: finished weekends are skipped."""
    _check_season(season)
    async with open_fetchers() as fetchers:
        rounds = await finished_rounds(season, today=today, fetcher=fetchers.jolpica)
        return [await _collect(out, season, rnd, refresh, fetchers) for rnd in rounds]


def rebuild_weekend(out: Path, season: int, round: int) -> WeekendReport:
    """Rewrites a weekend's tables from its latest snapshots, with no network."""
    folders: dict[str, Path] = {}
    for source in ('jolpica', 'openf1'):
        found = latest_snapshot(out, source, season, round)
        if found is not None:
            folders[source] = found
    if 'jolpica' not in folders:
        raise SnapshotError(f'No Jolpica snapshot for {season} round {round} under {out}.')
    return _build(out, season, round, folders, set())
