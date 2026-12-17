"""Pitwall: fetch one F1 session's laps from OpenF1 and store a per-driver summary.

Each dataset item is one driver. Pitwall's Lovable app runs this Actor and reads the items back,
which proves that Python running on Apify can feed the app.
"""

from __future__ import annotations

from typing import Any

from apify import Actor, Event

from . import openf1
from .summary import summarize_laps

SESSION_NAMES = {
    'Race',
    'Sprint',
    'Qualifying',
    'Sprint Qualifying',
    'Practice 1',
    'Practice 2',
    'Practice 3',
}
FIRST_YEAR = 2023  # OpenF1's free historical data starts here.


def read_input(raw: dict[str, Any] | None) -> dict[str, Any]:
    """Checks the input and fills defaults. Raises ValueError with a readable message."""
    raw = raw or {}
    year = raw.get('year', 2026)
    if isinstance(year, bool) or not isinstance(year, int) or year < FIRST_YEAR:
        raise ValueError(f'"year" must be a whole number from {FIRST_YEAR} onward.')
    country = raw.get('country_name')
    if not isinstance(country, str) or not country.strip():
        raise ValueError('"country_name" is required, for example "Japan".')
    session_name = raw.get('session_name', 'Race')
    if session_name not in SESSION_NAMES:
        raise ValueError(f'"session_name" must be one of: {", ".join(sorted(SESSION_NAMES))}.')
    circuit = raw.get('circuit_short_name')
    if circuit is not None and (not isinstance(circuit, str) or not circuit.strip()):
        circuit = None
    return {
        'year': year,
        'country_name': country.strip(),
        'session_name': session_name,
        'circuit_short_name': circuit.strip() if circuit else None,
    }


async def _on_aborting(_event_data: Any) -> None:
    # Nothing to save: the run either pushes its results at the end or not at all.
    await Actor.exit()


async def main() -> None:
    async with Actor:
        Actor.on(Event.ABORTING, _on_aborting)
        try:
            params = read_input(await Actor.get_input())
        except ValueError as error:
            await Actor.fail(status_message=str(error))
            return

        try:
            async with openf1.make_client() as client:
                session = await openf1.find_session(client, **params)
                session_key = int(session['session_key'])
                Actor.log.info(
                    f'Found {params["session_name"]} at {session.get("circuit_short_name")} '
                    f'({params["year"]}), session_key {session_key}'
                )
                laps = await openf1.fetch_laps(client, session_key)
                drivers = await openf1.fetch_drivers(client, session_key)
        except openf1.OpenF1Error as error:
            await Actor.fail(status_message=str(error))
            return

        if not laps:
            await Actor.fail(status_message=f'OpenF1 has no laps yet for session {session_key}.')
            return

        session_fields = {
            'year': params['year'],
            'country_name': session.get('country_name'),
            'circuit_short_name': session.get('circuit_short_name'),
            'session_name': session.get('session_name'),
            'session_key': session_key,
            'meeting_key': session.get('meeting_key'),
            'session_date_start': session.get('date_start'),
        }
        rows = [{**session_fields, **row} for row in summarize_laps(laps, drivers)]
        await Actor.push_data(rows)

        total = sum(r['laps_recorded'] for r in rows)
        message = f'{total} laps from {len(rows)} drivers, session {session_key}'
        Actor.log.info(message)
        await Actor.set_status_message(message)
