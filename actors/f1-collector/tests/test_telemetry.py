from pathlib import Path

import pyarrow.parquet as pq
import pytest
from httpx2 import Request, Response

from pitwall_collect import openf1, telemetry
from pitwall_collect.http import Fetcher, FetchError
from pitwall_collect.tables import write_parquet

from .fakes import client_factory

KEYS = {'race_id': '2023-01-bahrain', 'season': 2023, 'round': 1}
SESSIONS = [
    {**KEYS, 'session_key': 12, 'session_name': 'Race', 'date_start': '2023-03-05T15:00:00+00:00'},
    {**KEYS, 'session_key': 11, 'session_name': 'Sprint Qualifying', 'date_start': '2023-03-04T11:00:00+00:00'},
    {**KEYS, 'session_key': 10, 'session_name': 'Qualifying', 'date_start': '2023-03-04T15:00:00+00:00'},
]


def lap(session_key: int, driver: int, number: int, duration: float | None, *, out_lap: bool = False) -> dict:
    return {**KEYS, 'session_key': session_key, 'driver_number': driver, 'lap_number': number,
            'date_start': f'2023-03-04T15:{10 + number:02d}:28.207000+00:00', 'lap_duration': duration,
            'is_pit_out_lap': out_lap}


LAPS = [
    lap(10, 1, 2, 85.0, out_lap=True),  # an out-lap is never the fastest lap
    lap(10, 1, 3, 90.5),
    lap(10, 1, 5, 89.9),
    lap(10, 1, 6, None),
    lap(10, 44, 4, 90.1),
    lap(11, 1, 2, 91.0),
    lap(12, 1, 30, 80.0),  # race laps are not qualifying laps
]


def test_fastest_timed_lap_per_driver_in_each_qualifying_session():
    laps = telemetry.fastest_laps(SESSIONS, LAPS)
    assert [(lp.session_name, lp.driver_number, lp.lap_number) for lp in laps] == [
        ('Sprint Qualifying', 1, 2), ('Qualifying', 1, 5), ('Qualifying', 44, 4)]


def test_a_lap_asks_for_its_own_window_with_a_margin():
    one = telemetry.Lap(10, 'Qualifying', 1, 5, '2023-03-04T15:12:28.207000+00:00', 90.0)
    assert one.params() == {'session_key': 10, 'driver_number': 1, 'date>': '2023-03-04T15:12:26.207000+00:00',
                            'date<': '2023-03-04T15:14:00.207000+00:00'}


def test_requests_are_spaced_under_the_per_minute_limit():
    fetcher = telemetry.make_fetcher(None)  # type: ignore[arg-type]
    assert 60 / fetcher.min_interval <= 25  # OpenF1's free tier allows 30 a minute
    assert fetcher.rate_limited_wait is not None and fetcher.rate_limited_wait > 60


class Server:
    def __init__(self, fail: bool = False) -> None:
        self.requests: list[Request] = []
        self.fail = fail

    def __call__(self, request: Request) -> Response:
        self.requests.append(request)
        if self.fail:
            return Response(500)
        driver = int(request.url.params['driver_number'])
        session = int(request.url.params['session_key'])
        if request.url.path.endswith('car_data'):
            rows = [{'session_key': session, 'driver_number': driver, 'date': f'2023-03-04T15:12:2{i}+00:00',
                     'speed': 280 + i, 'throttle': 100, 'brake': 0, 'n_gear': 8, 'drs': 12, 'rpm': 11000}
                    for i in range(3)]
        else:
            rows = [{'session_key': session, 'driver_number': driver, 'date': f'2023-03-04T15:12:2{i}+00:00',
                     'x': i, 'y': -i, 'z': 1} for i in range(2)]
        return Response(200, json=rows)


@pytest.fixture
def data(tmp_path: Path) -> Path:
    write_parquet(SESSIONS, tmp_path / 'parquet' / 'openf1' / 'sessions' / '2023-01.parquet')
    write_parquet(LAPS, tmp_path / 'parquet' / 'openf1' / 'laps' / '2023-01.parquet')
    write_parquet(SESSIONS[:1], tmp_path / 'parquet' / 'openf1' / 'sessions' / '2023-02.parquet')  # no laps
    return tmp_path


def serve(monkeypatch, server: Server) -> list[float]:
    sleeps: list[float] = []

    async def sleep(seconds: float) -> None:
        sleeps.append(seconds)

    monkeypatch.setattr(openf1, 'make_client', client_factory(server, openf1.BASE_URL))
    monkeypatch.setattr(telemetry, 'make_fetcher', lambda client: Fetcher(
        client, min_interval=telemetry.INTERVAL, sleep=sleep, rate_limited_wait=telemetry.RATE_LIMITED_WAIT))
    return sleeps


async def test_collects_tagged_tables_then_skips_the_weekend(data, monkeypatch):
    server = Server()
    serve(monkeypatch, server)
    reports = await telemetry.collect_telemetry(data, range(2023, 2024))
    assert [(r.race_id, r.state, r.requests) for r in reports] == [('2023-01-bahrain', 'fetched', 6),
                                                                  ('2023-01-bahrain', 'no_laps', 0)]
    assert 'date%3E=2023-03-04T15%3A' in str(server.requests[0].url)
    car = pq.read_table(data / 'parquet' / 'openf1_telemetry' / 'car_data' / '2023-01.parquet').to_pylist()
    assert len(car) == 9
    first = car[0]
    assert (first['race_id'], first['session_name'], first['lap_number'], first['lap_duration']) == (
        '2023-01-bahrain', 'Sprint Qualifying', 2, 91.0)
    location = pq.read_table(data / 'parquet' / 'openf1_telemetry' / 'location' / '2023-01.parquet')
    assert location.num_rows == 6
    assert (data / 'parquet' / 'input_snapshots' / telemetry.SOURCE / '2023-01.parquet').is_file()

    again = await telemetry.collect_telemetry(data, range(2023, 2024))
    assert again[0].state == 'reused' and len(server.requests) == 6


async def test_dry_run_counts_requests_and_sends_none(data, monkeypatch):
    server = Server()
    serve(monkeypatch, server)
    reports = await telemetry.collect_telemetry(data, range(2023, 2024), round=1, dry_run=True)
    assert [(r.state, r.laps, r.requests) for r in reports] == [('planned', 3, 6)]
    assert server.requests == []


async def test_a_failed_weekend_leaves_nothing_and_is_fetched_next_time(data, monkeypatch):
    serve(monkeypatch, Server(fail=True))
    with pytest.raises(FetchError):
        await telemetry.collect_telemetry(data, range(2023, 2024))
    assert not (data / 'parquet' / 'openf1_telemetry').exists()
    assert not any((data / 'snapshots' / telemetry.SOURCE).rglob('*.json.gz'))
    serve(monkeypatch, Server())
    reports = await telemetry.collect_telemetry(data, range(2023, 2024), round=1)
    assert reports[0].state == 'fetched'
