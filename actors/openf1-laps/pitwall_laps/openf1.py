"""Small async client for the OpenF1 API (historical data from 2023 onward, no login needed)."""

from __future__ import annotations

import asyncio
from typing import Any

from httpx2 import AsyncClient, HTTPError

BASE_URL = 'https://api.openf1.org/v1'
USER_AGENT = 'pitwall-openf1-laps/0.1'

# Status codes worth retrying: rate limiting and temporary server trouble.
RETRY_STATUSES = {429, 500, 502, 503, 504}
MAX_ATTEMPTS = 4


class OpenF1Error(Exception):
    """A problem the caller should see as a clear failure message."""


def make_client() -> AsyncClient:
    """Creates the HTTP client. Tests replace this to serve recorded responses."""
    return AsyncClient(base_url=BASE_URL, timeout=30.0, headers={'User-Agent': USER_AGENT})


def _retry_delay(attempt: int, retry_after: str | None) -> float:
    if retry_after:
        try:
            return min(float(retry_after), 30.0)
        except ValueError:
            pass
    return float(2 ** (attempt - 1))  # 1, 2, 4 seconds


async def get_json(client: AsyncClient, path: str, params: dict[str, Any]) -> list[dict[str, Any]]:
    """GETs an OpenF1 endpoint and returns its list of records, retrying rate limits and server errors."""
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            response = await client.get(path, params=params)
        except HTTPError as error:
            if attempt == MAX_ATTEMPTS:
                raise OpenF1Error(f'OpenF1 could not be reached ({path}): {error}') from error
            await asyncio.sleep(_retry_delay(attempt, None))
            continue
        if response.status_code in RETRY_STATUSES and attempt < MAX_ATTEMPTS:
            await asyncio.sleep(_retry_delay(attempt, response.headers.get('Retry-After')))
            continue
        if response.status_code == 404:
            # OpenF1 answers 404 when a filter matches nothing.
            return []
        if response.status_code != 200:
            raise OpenF1Error(f'OpenF1 returned HTTP {response.status_code} for {path}')
        data = response.json()
        if isinstance(data, dict) and 'detail' in data:
            # Some "nothing found" answers come back as {"detail": "..."}.
            return []
        if not isinstance(data, list):
            raise OpenF1Error(f'OpenF1 returned an unexpected answer for {path}')
        return [row for row in data if isinstance(row, dict)]
    raise OpenF1Error(f'OpenF1 kept failing for {path}')  # pragma: no cover


async def find_session(
    client: AsyncClient,
    *,
    year: int,
    country_name: str,
    session_name: str,
    circuit_short_name: str | None = None,
) -> dict[str, Any]:
    """Finds exactly one session, or explains why it can't."""
    params: dict[str, Any] = {'year': year, 'country_name': country_name, 'session_name': session_name}
    if circuit_short_name:
        params['circuit_short_name'] = circuit_short_name
    sessions = [s for s in await get_json(client, '/sessions', params) if not s.get('is_cancelled')]
    where = f'{session_name} in {country_name} {year}'
    if circuit_short_name:
        where += f' at {circuit_short_name}'
    if not sessions:
        raise OpenF1Error(f'No {where} found on OpenF1. Check the spelling, or that the session has happened.')
    if len(sessions) > 1:
        circuits = sorted({str(s.get('circuit_short_name')) for s in sessions})
        raise OpenF1Error(
            f'{len(sessions)} sessions match {where}. Set circuit_short_name to one of: {", ".join(circuits)}.'
        )
    return sessions[0]


async def fetch_laps(client: AsyncClient, session_key: int) -> list[dict[str, Any]]:
    return await get_json(client, '/laps', {'session_key': session_key})


async def fetch_drivers(client: AsyncClient, session_key: int) -> list[dict[str, Any]]:
    return await get_json(client, '/drivers', {'session_key': session_key})
