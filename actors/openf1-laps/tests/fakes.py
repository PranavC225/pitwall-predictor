"""A fake OpenF1 server for tests, built on httpx2's MockTransport."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from httpx2 import AsyncClient, MockTransport, Request, Response

from pitwall_laps.openf1 import BASE_URL

SESSION = {
    'session_key': 9999,
    'meeting_key': 1300,
    'session_name': 'Race',
    'country_name': 'Japan',
    'circuit_short_name': 'Suzuka',
    'date_start': '2026-04-05T05:00:00+00:00',
    'year': 2026,
    'is_cancelled': False,
}
DRIVERS = [
    {'driver_number': 1, 'name_acronym': 'AAA', 'full_name': 'Driver Alpha', 'team_name': 'Team One'},
    {'driver_number': 2, 'name_acronym': 'BBB', 'full_name': 'Driver Bravo', 'team_name': 'Team Two'},
]
LAPS = [
    {'driver_number': 1, 'lap_number': 1, 'lap_duration': None, 'is_pit_out_lap': False},
    {'driver_number': 1, 'lap_number': 2, 'lap_duration': 92.5, 'is_pit_out_lap': False},
    {'driver_number': 1, 'lap_number': 3, 'lap_duration': 91.0, 'is_pit_out_lap': False},
    {'driver_number': 1, 'lap_number': 4, 'lap_duration': 112.0, 'is_pit_out_lap': True},
    {'driver_number': 2, 'lap_number': 1, 'lap_duration': None, 'is_pit_out_lap': False},
    {'driver_number': 2, 'lap_number': 2, 'lap_duration': 93.0, 'is_pit_out_lap': False},
]

Handler = Callable[[Request], Response]


def default_handler(sessions: list[dict[str, Any]] | None = None) -> Handler:
    found = [SESSION] if sessions is None else sessions

    def handle(request: Request) -> Response:
        path = request.url.path.removeprefix('/v1')
        if path == '/sessions':
            return Response(200, json=found) if found else Response(404, json={'detail': 'No results found.'})
        if path == '/laps':
            return Response(200, json=LAPS)
        if path == '/drivers':
            return Response(200, json=DRIVERS)
        return Response(404, json={'detail': 'Not found'})

    return handle


def client_factory(handler: Handler) -> Callable[[], AsyncClient]:
    return lambda: AsyncClient(base_url=BASE_URL, transport=MockTransport(handler))
