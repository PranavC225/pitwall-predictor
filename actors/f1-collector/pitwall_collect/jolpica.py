"""Jolpica (Ergast-compatible) results, qualifying and sprints, one race weekend at a time."""

from __future__ import annotations

from datetime import date
from typing import Any

import pyarrow as pa
from httpx2 import AsyncClient

from .calendars import OurRace
from .http import Fetcher
from .snapshots import SnapshotWriter

BASE_URL = 'https://api.jolpi.ca/ergast/f1'
USER_AGENT = 'pitwall-f1-collector/0.1'
FIRST_SEASON = 2018
SPRINT_FROM = 2021
PAGE_LIMIT = 100  # Jolpica's maximum page size

# Snapshot file prefix -> (list key inside each race, output table)
RESULT_LISTS = {
    'results': ('Results', 'results'),
    'qualifying': ('QualifyingResults', 'qualifying'),
    'sprint': ('SprintResults', 'sprint_results'),
}


_KEYS = [('race_id', pa.string()), ('season', pa.int64()), ('round', pa.int64())]
_WHO = [('driver_id', pa.string()), ('driver_code', pa.string()), ('driver_number', pa.int64()),
        ('constructor_id', pa.string())]
_RESULT = pa.schema(_KEYS + _WHO + [
    ('grid', pa.int64()), ('position', pa.int64()), ('position_text', pa.string()), ('points', pa.float64()),
    ('laps', pa.int64()), ('status', pa.string()), ('time_millis', pa.int64()), ('time_text', pa.string()),
    ('fastest_lap_rank', pa.int64()), ('fastest_lap_lap', pa.int64()), ('fastest_lap_time', pa.string()),
])
SCHEMAS = {
    'races': pa.schema(_KEYS + [
        ('race_name', pa.string()), ('circuit_id', pa.string()), ('circuit_name', pa.string()),
        ('locality', pa.string()), ('country', pa.string()), ('lat', pa.float64()), ('lng', pa.float64()),
        ('date', pa.string()), ('time', pa.string()), ('is_sprint', pa.bool_()),
    ]),
    'results': _RESULT,
    'sprint_results': _RESULT,
    'qualifying': pa.schema(_KEYS + _WHO + [
        ('position', pa.int64()), ('q1', pa.string()), ('q2', pa.string()), ('q3', pa.string()),
    ]),
}


class JolpicaError(Exception):
    """A weekend Jolpica cannot give us."""


class NotOutYet(JolpicaError):
    """Jolpica answered, but the round or its session is not in it yet: worth asking again later."""


def make_client() -> AsyncClient:
    """Creates the HTTP client. Tests replace this to serve recorded responses."""
    return AsyncClient(base_url=BASE_URL, timeout=30.0, headers={'User-Agent': USER_AGENT})


def race_id(season: int, round: int, circuit_id: str) -> str:
    return f'{season}-{round:02d}-{circuit_id}'


def _races(payload: dict[str, Any]) -> list[dict[str, Any]]:
    return payload['MRData']['RaceTable']['Races']


async def _fetch_pages(fetcher: Fetcher, writer: SnapshotWriter, path: str, name: str) -> int:
    """Saves every page as {name}-p0, -p1, ... and returns how many rows Jolpica reports."""
    offset, page = 0, 0
    while True:
        fetched = await fetcher.get(path, {'limit': PAGE_LIMIT, 'offset': offset})
        if fetched.status != 200:
            raise JolpicaError(f'Jolpica answered HTTP {fetched.status} for {path}')
        writer.save(f'{name}-p{page}', fetched)
        total = int(fetched.json()['MRData']['total'])
        offset += PAGE_LIMIT
        page += 1
        if offset >= total:
            return total


async def fetch_weekend(fetcher: Fetcher, writer: SnapshotWriter, season: int, round: int,
                        before_race: bool = False, after_practice: bool = False,
                        ours: OurRace | None = None) -> dict[str, Any]:
    """Snapshots one weekend's race info and result lists; returns the race row. before_race: the race has
    not been run yet, so qualifying is required instead of results (for post-qualifying predictions).
    after_practice: neither is required. ours: `round` is our calendar's number for this race, and Jolpica is
    asked for it under its own; without it the two are the same."""
    theirs = round
    if ours is not None:
        listed = find_race(await season_races(fetcher, season), ours)
        if listed is None:
            raise NotOutYet(f'Jolpica has no {ours.circuit_id} race (our round {round}) in {season}.')
        theirs = int(listed['round'])
    fetched = await fetcher.get(f'/{season}/{theirs}.json', {})
    races = _races(fetched.json()) if fetched.status == 200 else []
    if not races:
        raise NotOutYet(f'Jolpica has no round {theirs} in {season}.')
    race = parse_race(races[0], round)
    if ours is not None and ours.circuit_id != race['circuit_id']:
        raise JolpicaError(f'Jolpica answered {race["circuit_id"]} for its {season} round {theirs}, '
                           f'which its schedule has at {ours.circuit_id}.')
    writer.save('race', fetched)

    results = await _fetch_pages(fetcher, writer, f'/{season}/{theirs}/results.json', 'results')
    if results == 0 and not before_race and not after_practice:
        raise NotOutYet(f'Jolpica has no results yet for {race["race_id"]}.')
    if await _fetch_pages(fetcher, writer, f'/{season}/{theirs}/qualifying.json', 'qualifying') == 0 and before_race:
        raise NotOutYet(f'Jolpica has no qualifying yet for {race["race_id"]}.')
    if race['is_sprint']:
        await _fetch_pages(fetcher, writer, f'/{season}/{theirs}/sprint.json', 'sprint')
    return race


async def season_races(fetcher: Fetcher, season: int) -> list[dict[str, Any]]:
    """The season's schedule (not snapshotted: it only decides which weekends to collect)."""
    fetched = await fetcher.get(f'/{season}.json', {'limit': PAGE_LIMIT})
    return _races(fetched.json()) if fetched.status == 200 else []


def find_race(races: list[dict[str, Any]], ours: OurRace) -> dict[str, Any] | None:
    """Our race in a season's schedule. A circuit can have two races in one season (2020, 2021): ours is the one
    nearest to the calendar's date."""
    there = [r for r in races if r['Circuit']['circuitId'] == ours.circuit_id]
    return min(there, key=lambda r: abs(date.fromisoformat(r['date']) - ours.race_date), default=None)


def _int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _float(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def parse_race(race: dict[str, Any], round: int | None = None) -> dict[str, Any]:
    """The race row. round: our number for it, where it is not Jolpica's."""
    season, rnd = int(race['season']), int(race['round']) if round is None else round
    circuit = race['Circuit']
    location = circuit.get('Location', {})
    return {
        'race_id': race_id(season, rnd, circuit['circuitId']),
        'season': season,
        'round': rnd,
        'race_name': race.get('raceName'),
        'circuit_id': circuit['circuitId'],
        'circuit_name': circuit.get('circuitName'),
        'locality': location.get('locality'),
        'country': location.get('country'),
        'lat': _float(location.get('lat')),
        'lng': _float(location.get('long')),
        'date': race.get('date'),
        'time': race.get('time'),
        'is_sprint': season >= SPRINT_FROM and 'Sprint' in race,
    }


def _who(row: dict[str, Any]) -> dict[str, Any]:
    driver = row.get('Driver', {})
    return {
        'driver_id': driver.get('driverId'),
        'driver_code': driver.get('code'),
        'driver_number': _int(row.get('number')),
        'constructor_id': row.get('Constructor', {}).get('constructorId'),
    }


def _result_row(row: dict[str, Any]) -> dict[str, Any]:
    fastest = row.get('FastestLap', {})
    return {
        **_who(row),
        'grid': _int(row.get('grid')),
        'position': _int(row.get('position')),
        'position_text': row.get('positionText'),
        'points': _float(row.get('points')),
        'laps': _int(row.get('laps')),
        'status': row.get('status'),
        'time_millis': _int(row.get('Time', {}).get('millis')),
        'time_text': row.get('Time', {}).get('time'),
        'fastest_lap_rank': _int(fastest.get('rank')),
        'fastest_lap_lap': _int(fastest.get('lap')),
        'fastest_lap_time': fastest.get('Time', {}).get('time'),
    }


def _qualifying_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        **_who(row),
        'position': _int(row.get('position')),
        'q1': row.get('Q1'),
        'q2': row.get('Q2'),
        'q3': row.get('Q3'),
    }


def _pages(data: dict[str, Any], prefix: str) -> list[dict[str, Any]]:
    names = [n for n in data if n.startswith(f'{prefix}-p')]
    return [data[n] for n in sorted(names, key=lambda n: int(n.rsplit('-p', 1)[1]))]


def tables_from_snapshot(data: dict[str, Any], round: int | None = None) -> dict[str, list[dict[str, Any]]]:
    """Pure: snapshot contents -> table rows. A race split across pages is joined back in page order.
    round: the number every row gets; Jolpica's own without it."""
    race = parse_race(_races(data['race'])[0], round)
    keys = {k: race[k] for k in ('race_id', 'season', 'round')}
    tables: dict[str, list[dict[str, Any]]] = {'races': [race]}
    for prefix, (list_key, table) in RESULT_LISTS.items():
        parse = _qualifying_row if prefix == 'qualifying' else _result_row
        tables[table] = [
            {**keys, **parse(row)}
            for page in _pages(data, prefix)
            for page_race in _races(page)
            for row in page_race.get(list_key, [])
        ]
    return tables
