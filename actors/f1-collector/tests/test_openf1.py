import pytest

from pitwall_collect import openf1
from pitwall_collect.http import Fetcher
from pitwall_collect.snapshots import SnapshotWriter, load_snapshot

from .fakes import RACE_SESSIONS_2026, FakeOpenF1, client_factory

RACE_ROW = {'race_id': '2026-03-suzuka', 'season': 2026, 'round': 3, 'date': '2026-03-29'}


def test_find_meeting_by_race_date():
    assert openf1.find_meeting(RACE_SESSIONS_2026, '2026-03-29') == 1281


def test_find_meeting_allows_one_day_either_side():
    # Night races: the UTC start can fall on the day after the date Jolpica lists.
    sessions = [{**RACE_SESSIONS_2026[1], 'date_start': '2026-03-30T04:00:00+00:00'}]
    assert openf1.find_meeting(sessions, '2026-03-29') == 1281


def test_find_meeting_skips_cancelled_and_reports_missing():
    sessions = [{**RACE_SESSIONS_2026[1], 'is_cancelled': True}]
    with pytest.raises(openf1.OpenF1Error, match='2026-03-29'):
        openf1.find_meeting(sessions, '2026-03-29')


async def snapshot(tmp_path, server: FakeOpenF1):
    async with client_factory(server, openf1.BASE_URL)() as client:
        with SnapshotWriter(tmp_path, source='openf1', season=2026, round=3) as writer:
            meeting_key = await openf1.fetch_weekend(Fetcher(client), writer, 2026, '2026-03-29')
            writer.finish('2026-03-suzuka')
    return meeting_key, load_snapshot(writer.dir)


async def test_fetches_every_endpoint_once_by_meeting(tmp_path):
    server = FakeOpenF1()
    meeting_key, data = await snapshot(tmp_path, server)
    assert meeting_key == 1281
    assert set(data) == {'race_sessions', *openf1.ENDPOINTS}
    assert all(server.calls[e] == 1 for e in openf1.ENDPOINTS if e != 'sessions')
    assert server.calls['sessions'] == 2  # the season's races, then this weekend's sessions


async def test_tables_carry_race_keys_and_raw_fields(tmp_path):
    _, data = await snapshot(tmp_path, FakeOpenF1())
    tables = openf1.tables_from_snapshot(data, RACE_ROW)
    assert set(tables) == set(openf1.ENDPOINTS)
    assert len(tables['laps']) == 3
    lap = tables['laps'][1]
    assert (lap['race_id'], lap['season'], lap['round'], lap['lap_number']) == ('2026-03-suzuka', 2026, 3, 2)
    assert len(tables['session_result']) == 3


def test_tables_treat_not_found_as_empty():
    data = {'race_sessions': RACE_SESSIONS_2026, **{e: None for e in openf1.ENDPOINTS}}
    assert all(rows == [] for rows in openf1.tables_from_snapshot(data, RACE_ROW).values())
