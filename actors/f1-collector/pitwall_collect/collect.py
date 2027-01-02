"""Collects race weekends: snapshot the APIs once, then build Parquet tables from the snapshots only.

Output under `out`:
    snapshots/...                                         see snapshots.py
    parquet/{jolpica|openf1}/{table}/{season}-{round:02d}.parquet
    parquet/input_snapshots/{source}/{season}-{round:02d}.parquet   one row: the snapshot the tables came from
    parquet/coverage/{source}/{season}-{round:02d}.parquet          one row per table: present, missing or not_applicable
"""

from __future__ import annotations

import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any

import pyarrow as pa

from . import jolpica, openf1
from .calendars import OurRace, load_calendar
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

# Jolpica allows about 500 requests an hour without a key; OpenF1's unofficial free limit is 30 a minute.
JOLPICA_INTERVAL = 8.0
OPENF1_INTERVAL = 2.0

# One row per weekend, source and table. status: present | missing (unknown, not zero) | not_applicable.
COVERAGE_SCHEMA = pa.schema([
    ('race_id', pa.string()), ('season', pa.int64()), ('round', pa.int64()), ('source', pa.string()),
    ('table', pa.string()), ('status', pa.string()), ('rows', pa.int64()),
])


@dataclass
class SourceReport:
    snapshot: str  # storage_path of the snapshot the tables were built from
    fetched: bool  # False when an earlier snapshot was reused
    tables: dict[str, int | None]  # rows per table; None when the source had nothing (unknown)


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


def _our_race(season: int, round: int) -> OurRace | None:
    """The calendar's race for our round; None in a season without a calendar, whose rounds are Jolpica's."""
    calendar = load_calendar(season)
    if calendar is None:
        return None
    if round not in calendar:
        raise jolpica.JolpicaError(f'The {season} calendar has no round {round}.')
    return calendar[round]


def _write(out: Path, source: str, race: dict[str, Any], tables: dict[str, list[dict[str, Any]]],
           folder: Path) -> dict[str, int | None]:
    """Writes each non-empty table and the weekend's coverage rows; returns rows per table, None if missing.

    An empty table writes no file and is recorded as missing (unknown: never read it as zero rows),
    except sprint results on a weekend without a sprint, which are a real zero.
    """
    part = f'{race["season"]}-{race["round"]:02d}.parquet'
    counts: dict[str, int | None] = {}
    coverage = []
    for name, rows in tables.items():
        path = out / 'parquet' / source / name / part
        if rows:
            schema = jolpica.SCHEMAS.get(name) if source == 'jolpica' else None
            counts[name] = write_parquet(rows, path, schema=schema, int_columns=openf1.INT_COLUMNS)
            status = 'present'
        else:
            path.unlink(missing_ok=True)
            no_sprint = source == 'jolpica' and name == 'sprint_results' and not race['is_sprint']
            counts[name] = 0 if no_sprint else None
            status = 'not_applicable' if no_sprint else 'missing'
        coverage.append({'race_id': race['race_id'], 'season': race['season'], 'round': race['round'],
                         'source': source, 'table': name, 'status': status, 'rows': counts[name]})
    write_parquet(coverage, out / 'parquet' / 'coverage' / source / part, schema=COVERAGE_SCHEMA)
    write_parquet(
        [snapshot_row(out, folder)], out / 'parquet' / 'input_snapshots' / source / part, schema=SNAPSHOT_ROW_SCHEMA
    )
    return counts


def _build(out: Path, season: int, round: int, folders: dict[str, Path], fetched: set[str]) -> WeekendReport:
    jolpica_tables = jolpica.tables_from_snapshot(load_snapshot(folders['jolpica']), round)
    race = jolpica_tables['races'][0]
    ours = _our_race(season, round)
    if ours is not None and ours.circuit_id != race['circuit_id']:
        raise jolpica.JolpicaError(f'The snapshot {folders["jolpica"].relative_to(out)} is of {race["circuit_id"]}, '
                                   f'but {season} round {round} is at {ours.circuit_id}.')
    report = WeekendReport(race['race_id'], season, round)
    report.sources['jolpica'] = SourceReport(
        folders['jolpica'].relative_to(out).as_posix(),
        'jolpica' in fetched,
        _write(out, 'jolpica', race, jolpica_tables, folders['jolpica']),
    )
    if 'openf1' in folders:
        tables = openf1.tables_from_snapshot(load_snapshot(folders['openf1']), race)
        report.sources['openf1'] = SourceReport(
            folders['openf1'].relative_to(out).as_posix(),
            'openf1' in fetched,
            _write(out, 'openf1', race, tables, folders['openf1']),
        )
    return report


def _outdated(folder: Path, ours: OurRace | None, before_race: bool, after_practice: bool) -> bool:
    """Never reused: a snapshot taken before the session that is asked for now, or of another circuit."""
    tables = jolpica.tables_from_snapshot(load_snapshot(folder))
    if ours is not None and ours.circuit_id != tables['races'][0]['circuit_id']:
        return True
    if after_practice:
        return False
    return not tables['qualifying' if before_race else 'results']


async def _collect(out: Path, season: int, round: int, refresh: bool, fetchers: Fetchers,
                   before_race: bool = False, after_practice: bool = False) -> WeekendReport:
    _check_season(season)
    ours = _our_race(season, round)
    folders: dict[str, Path] = {}
    fetched: set[str] = set()

    found = None if refresh else latest_snapshot(out, 'jolpica', season, round)
    if found is not None and _outdated(found, ours, before_race, after_practice):
        found, refresh = None, True  # the OpenF1 snapshot belongs to it
    if found is None:
        with SnapshotWriter(out, source='jolpica', season=season, round=round) as writer:
            race = await jolpica.fetch_weekend(fetchers.jolpica, writer, season, round, before_race=before_race,
                                               after_practice=after_practice, ours=ours)
            writer.finish(race['race_id'])
        found = writer.dir
        fetched.add('jolpica')
    folders['jolpica'] = found
    race = jolpica.tables_from_snapshot(load_snapshot(found), round)['races'][0]

    if season >= openf1.FIRST_SEASON:
        found = None if refresh else latest_snapshot(out, 'openf1', season, round)
        if found is None:
            with SnapshotWriter(out, source='openf1', season=season, round=round) as writer:
                try:
                    await openf1.fetch_weekend(fetchers.openf1, writer, season, race['date'])
                except openf1.OpenF1Error as error:
                    if after_practice:
                        raise jolpica.NotOutYet(str(error)) from error
                    raise
                writer.finish(race['race_id'])
            found = writer.dir
            fetched.add('openf1')
        folders['openf1'] = found
        if after_practice and not openf1.has_race_drivers(openf1.tables_from_snapshot(load_snapshot(found), race)):
            raise jolpica.NotOutYet(f'OpenF1 has no drivers yet for a session after Practice 1 of {race["race_id"]}.')

    return _build(out, season, round, folders, fetched)


async def collect_weekend(out: Path, season: int, round: int, *, refresh: bool = False,
                          before_race: bool = False, after_practice: bool = False) -> WeekendReport:
    """Snapshots one weekend (unless a finished snapshot exists and refresh is False) and writes its tables.
    before_race: snapshot a weekend whose race has not been run yet; needs its qualifying.
    after_practice: before qualifying too; needs OpenF1's drivers of a session after Practice 1."""
    _check_season(season)
    async with open_fetchers() as fetchers:
        return await _collect(out, season, round, refresh, fetchers, before_race=before_race,
                              after_practice=after_practice)


async def finished_rounds(season: int, *, today: date | None = None, fetcher: Fetcher | None = None) -> list[int]:
    """Rounds whose race day is before today, so their results exist."""
    today = today or date.today()
    if fetcher is None:
        async with jolpica.make_client() as client:
            races = await jolpica.season_races(Fetcher(client), season)
    else:
        races = await jolpica.season_races(fetcher, season)

    def raced(race: dict[str, Any] | None) -> bool:
        return race is not None and date.fromisoformat(race['date']) < today

    calendar = load_calendar(season)
    if calendar is None:
        return [int(r['round']) for r in races if raced(r)]
    circuits = {ours.circuit_id for ours in calendar.values()}
    for race in races:
        if race['Circuit']['circuitId'] not in circuits:
            print(f'warning: the {season} calendar has no race at {race["Circuit"]["circuitId"]} '
                  f'({race["date"]}): not collected', file=sys.stderr)
    return [rnd for rnd, ours in sorted(calendar.items()) if raced(jolpica.find_race(races, ours))]


async def collect_season(
    out: Path, season: int, *, refresh: bool = False, today: date | None = None
) -> list[WeekendReport]:
    """Every finished weekend of a season. Safe to re-run after a failure: finished weekends are skipped.
    A race without results (late, or cancelled) does not hold up the others: NotOutYet comes at the end."""
    _check_season(season)
    async with open_fetchers() as fetchers:
        rounds = await finished_rounds(season, today=today, fetcher=fetchers.jolpica)
        reports: list[WeekendReport] = []
        missing: list[str] = []
        for rnd in rounds:
            try:
                reports.append(await _collect(out, season, rnd, refresh, fetchers))
            except jolpica.NotOutYet as error:
                missing.append(str(error))
    if missing:
        raise jolpica.NotOutYet(' '.join(missing))
    return reports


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
