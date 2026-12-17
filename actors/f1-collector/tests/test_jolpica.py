import pytest

from pitwall_collect import jolpica
from pitwall_collect.http import Fetcher
from pitwall_collect.snapshots import SnapshotWriter, load_snapshot

from .fakes import SPRINT_RACE, FakeJolpica, client_factory


async def snapshot(tmp_path, server: FakeJolpica, season=2026, rnd=3):
    async with client_factory(server, jolpica.BASE_URL)() as client:
        with SnapshotWriter(tmp_path, source='jolpica', season=season, round=rnd) as writer:
            race = await jolpica.fetch_weekend(Fetcher(client), writer, season, rnd)
            writer.finish(race['race_id'])
    return load_snapshot(writer.dir)


async def test_page_split_race_is_merged(tmp_path, monkeypatch):
    monkeypatch.setattr(jolpica, 'PAGE_LIMIT', 2)  # three results over two pages
    server = FakeJolpica()
    data = await snapshot(tmp_path, server)
    assert {'race', 'results-p0', 'results-p1', 'qualifying-p0'} <= set(data)
    assert server.calls['/2026/3/results.json'] == 2

    tables = jolpica.tables_from_snapshot(data)
    assert [r['driver_id'] for r in tables['results']] == ['antonelli', 'piastri', 'albon']


async def test_sprint_only_fetched_on_sprint_weekends(tmp_path):
    plain = FakeJolpica()
    data = await snapshot(tmp_path / 'a', plain)
    assert plain.calls['/2026/3/sprint.json'] == 0
    assert jolpica.tables_from_snapshot(data)['sprint_results'] == []

    sprint = FakeJolpica(race=SPRINT_RACE)
    data = await snapshot(tmp_path / 'b', sprint)
    tables = jolpica.tables_from_snapshot(data)
    assert [r['driver_id'] for r in tables['sprint_results']] == ['antonelli', 'piastri']
    assert tables['races'][0]['is_sprint'] is True


async def test_rows_are_typed_and_keyed(tmp_path):
    tables = jolpica.tables_from_snapshot(await snapshot(tmp_path, FakeJolpica()))
    race = tables['races'][0]
    assert race == {
        'race_id': '2026-03-suzuka', 'season': 2026, 'round': 3, 'race_name': 'Japanese Grand Prix',
        'circuit_id': 'suzuka', 'circuit_name': 'Suzuka Circuit', 'locality': 'Suzuka', 'country': 'Japan',
        'lat': 34.8431, 'lng': 136.541, 'date': '2026-03-29', 'time': '05:00:00Z', 'is_sprint': False,
    }
    first, _, retired = tables['results']
    assert first['race_id'] == '2026-03-suzuka'
    assert (first['grid'], first['position'], first['points'], first['laps']) == (1, 1, 25.0, 53)
    assert (first['driver_code'], first['constructor_id'], first['time_millis']) == ('ANT', 'mercedes', 5283403)
    assert (first['fastest_lap_rank'], first['fastest_lap_time']) == (1, '1:32.432')
    assert (retired['position_text'], retired['status'], retired['time_millis']) == ('R', 'Retired', None)

    quali = tables['qualifying']
    assert (quali[0]['q3'], quali[1]['q2'], quali[1]['q3']) == ('1:28.5', None, None)


async def test_unfinished_race_is_refused(tmp_path):
    with pytest.raises(jolpica.JolpicaError, match='no results'):
        await snapshot(tmp_path, FakeJolpica(results=[]))


def test_race_id():
    assert jolpica.race_id(2023, 7, 'monaco') == '2023-07-monaco'
