"""OpenF1 (2023 onward, no login): every lap, stint, pit stop, weather and race-control row of one weekend."""

from __future__ import annotations

from datetime import date
from typing import Any

from httpx2 import AsyncClient

from .http import Fetcher
from .snapshots import SnapshotWriter

BASE_URL = 'https://api.openf1.org/v1'
USER_AGENT = 'pitwall-f1-collector/0.1'
FIRST_SEASON = 2023

# Each is fetched once per weekend with meeting_key. car_data and location (telemetry) are too big for that;
# telemetry.py fetches them for each driver's fastest qualifying lap only.
ENDPOINTS = (
    'sessions',
    'drivers',
    'laps',
    'stints',
    'pit',
    'weather',
    'race_control',
    'session_result',
    'starting_grid',
)


# Whole-number columns (keys, numbers, counts). Every other numeric field is stored as float64, so a weekend
# whose values happen to be whole does not change the column's type.
INT_COLUMNS = frozenset({
    'season', 'round', 'year', 'meeting_key', 'session_key', 'circuit_key', 'country_key', 'driver_number',
    'lap_number', 'stint_number', 'lap_start', 'lap_end', 'tyre_age_at_start', 'position', 'number_of_laps',
    'sector', 'qualifying_phase',
})

# Whose drivers are the ones who race. Teams run reserve drivers in Practice 1.
RACE_DRIVER_SESSIONS = ('Practice 2', 'Practice 3', 'Sprint Qualifying', 'Sprint', 'Qualifying', 'Race')


class OpenF1Error(Exception):
    """A weekend OpenF1 cannot give us."""


def make_client() -> AsyncClient:
    """Creates the HTTP client. Tests replace this to serve recorded responses."""
    return AsyncClient(base_url=BASE_URL, timeout=60.0, headers={'User-Agent': USER_AGENT})


def find_meeting(race_sessions: list[dict[str, Any]], race_date: str) -> int:
    """The meeting whose Grand Prix starts within a day of Jolpica's race date (UTC dates differ for night races).

    Only 'Race' sessions are passed in, so pre-season testing meetings never match.
    """
    target = date.fromisoformat(race_date)
    matches = sorted(
        (abs((date.fromisoformat(s['date_start'][:10]) - target).days), int(s['meeting_key']))
        for s in race_sessions
        if not s.get('is_cancelled') and s.get('date_start') and s.get('meeting_key') is not None
    )
    matches = [m for m in matches if m[0] <= 1]
    if not matches:
        raise OpenF1Error(f'OpenF1 has no Grand Prix within a day of {race_date}.')
    return matches[0][1]


async def fetch_weekend(fetcher: Fetcher, writer: SnapshotWriter, season: int, race_date: str) -> int:
    """Snapshots the season's race list and every endpoint for the matching meeting; returns its meeting_key."""
    fetched = await fetcher.get('/sessions', {'year': season, 'session_name': 'Race'})
    writer.save('race_sessions', fetched)
    race_sessions = fetched.json() if fetched.status == 200 else []
    meeting_key = find_meeting(race_sessions, race_date)
    for endpoint in ENDPOINTS:
        writer.save(endpoint, await fetcher.get(f'/{endpoint}', {'meeting_key': meeting_key}))
    return meeting_key


def tables_from_snapshot(data: dict[str, Any], race: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    """Pure: one table per endpoint, raw OpenF1 fields plus Pitwall's race keys. 404 answers become empty tables."""
    keys = {k: race[k] for k in ('race_id', 'season', 'round')}
    tables: dict[str, list[dict[str, Any]]] = {}
    for endpoint in ENDPOINTS:
        payload = data.get(endpoint)
        rows = payload if isinstance(payload, list) else []
        tables[endpoint] = [{**keys, **row} for row in rows if isinstance(row, dict)]
    return tables


def has_race_drivers(tables: dict[str, list[dict[str, Any]]]) -> bool:
    """Whether a session that shows who races is in the tables, with its drivers."""
    sessions = {s.get('session_key') for s in tables['sessions'] if s.get('session_name') in RACE_DRIVER_SESSIONS}
    return any(d.get('session_key') in sessions for d in tables['drivers'])
