"""End to end against the fake servers: snapshots, Parquet tables, skip, refresh and rebuild."""

import shutil
from datetime import date
from pathlib import Path

import pyarrow.parquet as pq
import pytest

from pitwall_collect import collect

from .fakes import QUALIFYING, RACE, WEEKEND, FakeJolpica, FakeOpenF1, install


@pytest.fixture
def servers(monkeypatch):
    jolpica_server, openf1_server = FakeJolpica(), FakeOpenF1()
    install(monkeypatch, jolpica_server, openf1_server)
    monkeypatch.setattr(collect, 'JOLPICA_INTERVAL', 0.0)
    monkeypatch.setattr(collect, 'OPENF1_INTERVAL', 0.0)
    return jolpica_server, openf1_server


def rows(path: Path) -> list[dict]:
    return pq.read_table(path).to_pylist()


async def test_weekend_writes_tables_and_snapshot_rows(tmp_path, servers):
    report = await collect.collect_weekend(tmp_path, 2026, 3)
    assert report.race_id == '2026-03-suzuka'
    assert report.sources['jolpica'].tables == {'races': 1, 'results': 3, 'qualifying': 2, 'sprint_results': 0}
    assert report.sources['openf1'].tables['laps'] == 3
    assert all(s.fetched for s in report.sources.values())

    parquet = tmp_path / 'parquet'
    assert len(rows(parquet / 'jolpica' / 'results' / '2026-03.parquet')) == 3
    laps = rows(parquet / 'openf1' / 'laps' / '2026-03.parquet')
    assert [lap['race_id'] for lap in laps] == ['2026-03-suzuka'] * 3

    for source in ('jolpica', 'openf1'):
        [snapshot] = rows(parquet / 'input_snapshots' / source / '2026-03.parquet')
        assert snapshot['race_id'] == '2026-03-suzuka'
        assert snapshot['source'] == source
        assert snapshot['stage'] == 'history'
        assert (tmp_path / snapshot['storage_path'] / 'manifest.parquet').is_file()


async def test_missing_tables_are_unknown_never_zero(tmp_path, servers, monkeypatch):
    # OpenF1 answers 404 for a table it has nothing for, as for 2023 Bahrain's pit stops.
    monkeypatch.delitem(WEEKEND, 'pit')
    report = await collect.collect_weekend(tmp_path, 2026, 3)
    parquet = tmp_path / 'parquet'

    assert report.sources['openf1'].tables['pit'] is None  # unknown, not 0 stops
    assert report.sources['jolpica'].tables['sprint_results'] == 0  # no sprint this weekend: a real zero
    assert not (parquet / 'openf1' / 'pit' / '2026-03.parquet').exists()
    assert not (parquet / 'jolpica' / 'sprint_results' / '2026-03.parquet').exists()

    coverage = {(r['source'], r['table']): r for r in rows(parquet / 'coverage' / 'openf1' / '2026-03.parquet')}
    assert coverage[('openf1', 'pit')]['status'] == 'missing'
    assert coverage[('openf1', 'pit')]['rows'] is None
    assert coverage[('openf1', 'laps')] == {
        'race_id': '2026-03-suzuka', 'season': 2026, 'round': 3, 'source': 'openf1', 'table': 'laps',
        'status': 'present', 'rows': 3,
    }
    [sprint] = [r for r in rows(parquet / 'coverage' / 'jolpica' / '2026-03.parquet') if r['table'] == 'sprint_results']
    assert (sprint['status'], sprint['rows']) == ('not_applicable', 0)


async def test_tables_read_back_as_one_dataset_per_folder(tmp_path, servers):
    await collect.collect_weekend(tmp_path, 2026, 3)
    laps = pq.read_table(tmp_path / 'parquet' / 'openf1' / 'laps')
    assert str(laps.schema.field('lap_duration').type) == 'double'
    assert str(laps.schema.field('lap_number').type) == 'int64'


async def test_openf1_requests_are_two_seconds_apart(monkeypatch):
    install(monkeypatch, FakeJolpica(), FakeOpenF1())
    async with collect.open_fetchers() as fetchers:
        assert fetchers.openf1.min_interval == 2.0  # unofficial free-tier limit: 30 a minute


async def test_second_run_reuses_snapshots_without_fetching(tmp_path, servers):
    jolpica_server, openf1_server = servers
    await collect.collect_weekend(tmp_path, 2026, 3)
    before = (sum(jolpica_server.calls.values()), sum(openf1_server.calls.values()))

    report = await collect.collect_weekend(tmp_path, 2026, 3)
    assert (sum(jolpica_server.calls.values()), sum(openf1_server.calls.values())) == before
    assert not any(s.fetched for s in report.sources.values())
    assert report.sources['openf1'].tables['laps'] == 3


async def test_refresh_takes_a_new_snapshot_and_keeps_the_old(tmp_path, servers):
    first = await collect.collect_weekend(tmp_path, 2026, 3)
    second = await collect.collect_weekend(tmp_path, 2026, 3, refresh=True)
    assert second.sources['openf1'].fetched
    assert second.sources['openf1'].snapshot != first.sources['openf1'].snapshot
    assert (tmp_path / first.sources['openf1'].snapshot / 'manifest.parquet').is_file()


async def test_rebuild_reproduces_tables_from_snapshots_alone(tmp_path, servers):
    await collect.collect_weekend(tmp_path, 2026, 3)
    parquet = tmp_path / 'parquet'
    before = {p.relative_to(parquet): rows(p) for p in sorted(parquet.rglob('*.parquet'))}
    shutil.rmtree(parquet)

    collect.rebuild_weekend(tmp_path, 2026, 3)
    after = {p.relative_to(parquet): rows(p) for p in sorted(parquet.rglob('*.parquet'))}
    assert after == before


async def test_seasons_before_openf1_use_jolpica_only(tmp_path, monkeypatch):
    jolpica_server, openf1_server = FakeJolpica(race={**RACE, 'season': '2019'}), FakeOpenF1()
    install(monkeypatch, jolpica_server, openf1_server)
    monkeypatch.setattr(collect, 'JOLPICA_INTERVAL', 0.0)
    report = await collect.collect_weekend(tmp_path, 2019, 3)
    assert report.race_id == '2019-03-suzuka'
    assert set(report.sources) == {'jolpica'}
    assert sum(openf1_server.calls.values()) == 0


async def test_rejects_seasons_before_2018(tmp_path, servers):
    with pytest.raises(ValueError, match='2018'):
        await collect.collect_weekend(tmp_path, 2017, 1)


async def test_season_collects_only_races_already_run(tmp_path, servers):
    assert await collect.finished_rounds(2026, today=date(2026, 3, 29)) == []
    assert await collect.finished_rounds(2026, today=date(2026, 3, 30)) == [3]
    reports = await collect.collect_season(tmp_path, 2026, today=date(2026, 12, 17))
    assert [r.race_id for r in reports] == ['2026-03-suzuka']


async def test_before_race_snapshot_needs_qualifying_not_results(tmp_path, servers):
    jolpica_server, _ = servers
    jolpica_server.results = []
    report = await collect.collect_weekend(tmp_path, 2026, 3, before_race=True)
    assert report.sources['jolpica'].tables['results'] is None  # unknown yet, never zero
    assert report.sources['jolpica'].tables['qualifying'] == 2
    assert report.sources['openf1'].fetched


async def test_before_race_without_qualifying_is_refused(tmp_path, servers):
    jolpica_server, _ = servers
    jolpica_server.results, jolpica_server.qualifying = [], []
    with pytest.raises(collect.jolpica.JolpicaError, match='no qualifying'):
        await collect.collect_weekend(tmp_path, 2026, 3, before_race=True)


async def test_a_pre_race_snapshot_is_fetched_again_once_the_race_is_run(tmp_path, servers):
    jolpica_server, _ = servers
    results = jolpica_server.results
    jolpica_server.results = []
    await collect.collect_weekend(tmp_path, 2026, 3, before_race=True)
    jolpica_server.results = results
    report = await collect.collect_weekend(tmp_path, 2026, 3)  # no --refresh needed
    assert report.sources['jolpica'].fetched and report.sources['openf1'].fetched
    assert report.sources['jolpica'].tables['results'] == 3
    again = await collect.collect_weekend(tmp_path, 2026, 3)
    assert not again.sources['jolpica'].fetched  # a finished snapshot is reused as before


PRACTICE_DAY = {
    'sessions': [
        {'session_key': 11246, 'session_type': 'Practice', 'session_name': 'Practice 1', 'meeting_key': 1281},
        {'session_key': 11247, 'session_type': 'Practice', 'session_name': 'Practice 2', 'meeting_key': 1281},
    ],
    'drivers': [
        {'driver_number': 12, 'session_key': 11247, 'meeting_key': 1281, 'name_acronym': 'ANT'},
    ],
}


@pytest.fixture
def after_practice(servers, monkeypatch):
    servers[0].results, servers[0].qualifying = [], []
    for endpoint, answer in PRACTICE_DAY.items():
        monkeypatch.setitem(WEEKEND, endpoint, answer)
    return servers


async def test_after_practice_needs_neither_qualifying_nor_results(tmp_path, after_practice):
    report = await collect.collect_weekend(tmp_path, 2026, 3, after_practice=True)
    assert report.sources['jolpica'].tables['results'] is None
    assert report.sources['jolpica'].tables['qualifying'] is None  # unknown yet, never zero
    assert report.sources['openf1'].tables['drivers'] == 1


@pytest.mark.parametrize('session', ['Practice 1', 'Day 1'])
async def test_after_practice_waits_for_a_session_with_the_race_drivers(tmp_path, after_practice, monkeypatch, session):
    # Teams run reserve drivers in Practice 1, so it does not say who races.
    monkeypatch.setitem(WEEKEND, 'sessions', [{**PRACTICE_DAY['sessions'][1], 'session_name': session}])
    with pytest.raises(collect.jolpica.NotOutYet, match='OpenF1 has no drivers yet'):
        await collect.collect_weekend(tmp_path, 2026, 3, after_practice=True)
    assert not (tmp_path / 'parquet' / 'openf1').exists()


async def test_after_practice_waits_for_a_weekend_openf1_does_not_know(tmp_path, servers, monkeypatch):
    def unknown(race_sessions, race_date):
        raise collect.openf1.OpenF1Error(f'OpenF1 has no Grand Prix within a day of {race_date}.')

    monkeypatch.setattr(collect.openf1, 'find_meeting', unknown)
    with pytest.raises(collect.jolpica.NotOutYet, match='no Grand Prix'):
        await collect.collect_weekend(tmp_path, 2026, 3, after_practice=True)
    with pytest.raises(collect.openf1.OpenF1Error):  # by the race it is a real error
        await collect.collect_weekend(tmp_path, 2026, 3)


async def test_a_practice_snapshot_is_fetched_again_for_qualifying_and_the_race(tmp_path, after_practice):
    jolpica_server, _ = after_practice
    await collect.collect_weekend(tmp_path, 2026, 3, after_practice=True)
    with pytest.raises(collect.jolpica.NotOutYet, match='no qualifying'):
        await collect.collect_weekend(tmp_path, 2026, 3, before_race=True)
    jolpica_server.qualifying = QUALIFYING
    report = await collect.collect_weekend(tmp_path, 2026, 3, before_race=True)  # no --refresh needed
    assert report.sources['jolpica'].fetched and report.sources['openf1'].fetched
    with pytest.raises(collect.jolpica.NotOutYet, match='no results'):
        await collect.collect_weekend(tmp_path, 2026, 3)


async def test_a_season_goes_on_past_a_race_without_results(tmp_path, servers, monkeypatch):
    # A cancelled race stays on the schedule and never gets results.
    asked = []

    async def finished(season, *, today=None, fetcher=None):
        return [2, 3]

    async def weekend(out, season, round, refresh, fetchers, **options):
        asked.append(round)
        if round == 2:
            raise collect.jolpica.NotOutYet('Jolpica has no results yet for round 2.')
        return collect.WeekendReport('2026-03-suzuka', season, round)

    monkeypatch.setattr(collect, 'finished_rounds', finished)
    monkeypatch.setattr(collect, '_collect', weekend)
    with pytest.raises(collect.jolpica.NotOutYet, match='round 2'):
        await collect.collect_season(tmp_path, 2026)
    assert asked == [2, 3]
