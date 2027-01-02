"""Fake Jolpica and OpenF1 servers for tests, built on httpx2's MockTransport.

Payload shapes follow real responses (Jolpica 2026 round 3, OpenF1 meeting 1281), trimmed to a few rows.
"""

from __future__ import annotations

from collections import Counter
from collections.abc import Callable
from typing import Any

from httpx2 import AsyncClient, MockTransport, Request, Response

from pitwall_collect import jolpica, openf1

Handler = Callable[[Request], Response]

RACE = {
    'season': '2026',
    'round': '3',
    'url': 'https://en.wikipedia.org/wiki/2026_Japanese_Grand_Prix',
    'raceName': 'Japanese Grand Prix',
    'Circuit': {
        'circuitId': 'suzuka',
        'circuitName': 'Suzuka Circuit',
        'Location': {'lat': '34.8431', 'long': '136.541', 'locality': 'Suzuka', 'country': 'Japan'},
    },
    'date': '2026-03-29',
    'time': '05:00:00Z',
}
SPRINT_RACE = {**RACE, 'Sprint': {'date': '2026-03-28', 'time': '02:00:00Z'}}


def _driver(driver_id: str, code: str, number: str) -> dict[str, Any]:
    return {'driverId': driver_id, 'permanentNumber': number, 'code': code, 'givenName': 'A', 'familyName': 'B'}


def _constructor(constructor_id: str) -> dict[str, Any]:
    return {'constructorId': constructor_id, 'name': constructor_id.title(), 'nationality': 'X'}


RESULTS = [
    {
        'number': '12', 'position': '1', 'positionText': '1', 'points': '25',
        'Driver': _driver('antonelli', 'ANT', '12'), 'Constructor': _constructor('mercedes'),
        'grid': '1', 'laps': '53', 'status': 'Finished',
        'Time': {'millis': '5283403', 'time': '1:28:03.403'},
        'FastestLap': {'rank': '1', 'lap': '49', 'Time': {'time': '1:32.432'}},
    },
    {
        'number': '81', 'position': '2', 'positionText': '2', 'points': '18',
        'Driver': _driver('piastri', 'PIA', '81'), 'Constructor': _constructor('mclaren'),
        'grid': '3', 'laps': '53', 'status': 'Finished',
        'Time': {'millis': '5287000', 'time': '+3.597'},
    },
    {
        'number': '23', 'position': '3', 'positionText': 'R', 'points': '0',
        'Driver': _driver('albon', 'ALB', '23'), 'Constructor': _constructor('williams'),
        'grid': '12', 'laps': '20', 'status': 'Retired',
    },
]
QUALIFYING = [
    {'number': '12', 'position': '1', 'Driver': _driver('antonelli', 'ANT', '12'),
     'Constructor': _constructor('mercedes'), 'Q1': '1:29.1', 'Q2': '1:28.9', 'Q3': '1:28.5'},
    {'number': '23', 'position': '2', 'Driver': _driver('albon', 'ALB', '23'),
     'Constructor': _constructor('williams'), 'Q1': '1:30.0'},
]

RACE_SESSIONS_2026 = [
    {'session_key': 11240, 'meeting_key': 1280, 'session_name': 'Race', 'session_type': 'Race',
     'date_start': '2026-03-15T07:00:00+00:00', 'year': 2026, 'is_cancelled': False},
    {'session_key': 11250, 'meeting_key': 1281, 'session_name': 'Race', 'session_type': 'Race',
     'date_start': '2026-03-29T05:00:00+00:00', 'year': 2026, 'is_cancelled': False},
]
WEEKEND = {
    'sessions': [
        {'session_key': 11246, 'meeting_key': 1281, 'session_name': 'Qualifying', 'session_type': 'Qualifying',
         'date_start': '2026-03-28T06:00:00+00:00', 'circuit_short_name': 'Suzuka'},
        {'session_key': 11250, 'meeting_key': 1281, 'session_name': 'Race', 'session_type': 'Race',
         'date_start': '2026-03-29T05:00:00+00:00', 'circuit_short_name': 'Suzuka'},
    ],
    'drivers': [{'driver_number': 12, 'session_key': 11250, 'meeting_key': 1281, 'name_acronym': 'ANT'}],
    'laps': [
        {'driver_number': 12, 'session_key': 11250, 'meeting_key': 1281, 'lap_number': 1,
         'lap_duration': None, 'segments_sector_1': [2048, None, 2049]},
        {'driver_number': 12, 'session_key': 11250, 'meeting_key': 1281, 'lap_number': 2,
         'lap_duration': 93, 'segments_sector_1': [2049, 2049, 2051]},
        {'driver_number': 12, 'session_key': 11250, 'meeting_key': 1281, 'lap_number': 3,
         'lap_duration': 92.432, 'segments_sector_1': None},
    ],
    'stints': [{'driver_number': 12, 'session_key': 11250, 'meeting_key': 1281, 'stint_number': 1,
                'compound': 'MEDIUM', 'lap_start': 1, 'lap_end': 25, 'tyre_age_at_start': 0}],
    'pit': [{'driver_number': 12, 'session_key': 11250, 'meeting_key': 1281, 'lap_number': 25,
             'lane_duration': 22.1, 'stop_duration': 2.4, 'date': '2026-03-29T05:40:00+00:00'}],
    'weather': [{'session_key': 11250, 'meeting_key': 1281, 'air_temperature': 18.2, 'rainfall': 0,
                 'date': '2026-03-29T05:00:00+00:00'}],
    'race_control': [{'session_key': 11250, 'meeting_key': 1281, 'category': 'Flag', 'flag': 'GREEN',
                      'message': 'GREEN LIGHT - PIT EXIT OPEN', 'lap_number': None}],
    # Qualifying rows carry one value per part (a list); race rows carry one number or a text gap.
    'session_result': [
        {'driver_number': 12, 'session_key': 11246, 'meeting_key': 1281, 'position': 1,
         'duration': [89.1, 88.9, 88.5], 'gap_to_leader': [0, 0, 0]},
        {'driver_number': 12, 'session_key': 11250, 'meeting_key': 1281, 'position': 1,
         'duration': 5283.403, 'gap_to_leader': 0},
        {'driver_number': 23, 'session_key': 11250, 'meeting_key': 1281, 'position': 3,
         'duration': None, 'gap_to_leader': '+1 LAP'},
    ],
    'starting_grid': [{'driver_number': 12, 'session_key': 11250, 'meeting_key': 1281, 'position': 1,
                       'lap_duration': 88.5}],
}


class FakeJolpica:
    """Serves one race weekend. Pages result lists by the limit and offset the client sends.
    Set `schedule` for a season list with other races than that one."""

    def __init__(
        self, race: dict[str, Any] | None = None, status: int = 200, results: list[dict[str, Any]] | None = None,
        qualifying: list[dict[str, Any]] | None = None,
    ) -> None:
        self.race = race or RACE
        self.schedule: list[dict[str, Any]] | None = None
        self.status = status
        self.results = RESULTS if results is None else results
        self.qualifying = QUALIFYING if qualifying is None else qualifying
        self.calls: Counter[str] = Counter()

    def _page(self, request: Request, key: str, rows: list[dict[str, Any]]) -> Response:
        limit = int(request.url.params.get('limit', '30'))
        offset = int(request.url.params.get('offset', '0'))
        chunk = rows[offset:offset + limit]
        race = {k: v for k, v in self.race.items() if k != 'Sprint'}
        races = [{**race, key: chunk}] if chunk else []
        body = {'MRData': {'limit': str(limit), 'offset': str(offset), 'total': str(len(rows)),
                           'RaceTable': {'season': self.race['season'], 'Races': races}}}
        return Response(200, json=body)

    def __call__(self, request: Request) -> Response:
        path = request.url.path.removeprefix('/ergast/f1')
        self.calls[path] += 1
        if self.status != 200:
            return Response(self.status, json={'detail': 'trouble'})
        season, rnd = self.race['season'], self.race['round']
        if path == f'/{season}/{rnd}.json':
            body = {'MRData': {'limit': '30', 'offset': '0', 'total': '1',
                               'RaceTable': {'season': season, 'Races': [self.race]}}}
            return Response(200, json=body)
        if path == f'/{season}/{rnd}/results.json':
            return self._page(request, 'Results', self.results)
        if path == f'/{season}/{rnd}/qualifying.json':
            return self._page(request, 'QualifyingResults', self.qualifying)
        if path == f'/{season}/{rnd}/sprint.json':
            return self._page(request, 'SprintResults', RESULTS[:2])
        if path == f'/{season}.json':
            body = {'MRData': {'limit': '100', 'offset': '0', 'total': '1',
                               'RaceTable': {'season': season, 'Races': self.schedule or [self.race]}}}
            return Response(200, json=body)
        return Response(404, json={'detail': 'Not found'})


class FakeOpenF1:
    def __init__(self, race_sessions: list[dict[str, Any]] | None = None) -> None:
        self.race_sessions = RACE_SESSIONS_2026 if race_sessions is None else race_sessions
        self.calls: Counter[str] = Counter()

    def __call__(self, request: Request) -> Response:
        path = request.url.path.removeprefix('/v1').strip('/')
        self.calls[path] += 1
        params = request.url.params
        if path == 'sessions' and params.get('session_name') == 'Race':
            return Response(200, json=self.race_sessions)
        if params.get('meeting_key') == '1281' and path in WEEKEND:
            return Response(200, json=WEEKEND[path])
        return Response(404, json={'detail': 'No results found.'})


def client_factory(handler: Handler, base_url: str) -> Callable[[], AsyncClient]:
    return lambda: AsyncClient(base_url=base_url, transport=MockTransport(handler))


def install(monkeypatch: Any, jolpica_server: FakeJolpica, openf1_server: FakeOpenF1) -> None:
    monkeypatch.setattr(jolpica, 'make_client', client_factory(jolpica_server, jolpica.BASE_URL))
    monkeypatch.setattr(openf1, 'make_client', client_factory(openf1_server, openf1.BASE_URL))
