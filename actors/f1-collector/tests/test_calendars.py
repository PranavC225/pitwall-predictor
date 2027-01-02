"""Our round numbers against Jolpica's: a race that is dropped renumbers every later race there, never here."""

from collections import Counter
from datetime import date

import pytest

from pitwall_collect import calendars, collect
from pitwall_collect.jolpica import JolpicaError, NotOutYet
from pitwall_collect.snapshots import latest_snapshot, load_snapshot

from .fakes import RACE, SPRINT_RACE, FakeJolpica, FakeOpenF1, install
from .test_collect import rows

CALENDAR = '''season,round,race_date,circuit_id
2027,1,2027-03-14,bahrain
2027,2,2027-03-21,jeddah
2027,3,2027-04-04,albert_park
2027,4,2027-04-11,suzuka
'''


def race(rnd: int, circuit: str, day: str, **fields) -> dict:
    return {**RACE, 'season': '2027', 'round': str(rnd), 'date': day,
            'Circuit': {**RACE['Circuit'], 'circuitId': circuit}, **fields}


# Bahrain and Jeddah are gone, so Jolpica calls our round 3 round 1, as it did with the 2026 season.
AUSTRALIA = race(1, 'albert_park', '2027-04-04', Sprint=SPRINT_RACE['Sprint'])


@pytest.fixture
def servers(monkeypatch, tmp_path):
    folder = tmp_path / 'calendars'
    folder.mkdir()
    (folder / 'calendar_2027.csv').write_text(CALENDAR, encoding='utf-8')
    monkeypatch.setattr(calendars, 'CALENDARS', folder)
    monkeypatch.setattr(collect, 'JOLPICA_INTERVAL', 0.0)
    monkeypatch.setattr(collect, 'OPENF1_INTERVAL', 0.0)
    jolpica_server = FakeJolpica(race=AUSTRALIA)
    openf1_server = FakeOpenF1([{'session_key': 11250, 'meeting_key': 1281, 'session_name': 'Race',
                                 'session_type': 'Race', 'date_start': '2027-04-04T04:00:00+00:00', 'year': 2027,
                                 'is_cancelled': False}])
    install(monkeypatch, jolpica_server, openf1_server)
    return jolpica_server, openf1_server


def test_the_2027_calendar_is_where_the_collector_looks():
    calendar = calendars.load_calendar(2027)
    assert calendar is not None, 'mount ../f1-model at /f1-model'
    assert calendar[1] == ('bahrain', date(2027, 3, 14))
    assert calendar[3].circuit_id == 'albert_park'
    assert sorted(calendar) == list(range(1, len(calendar) + 1))
    assert len({r.circuit_id for r in calendar.values()}) == len(calendar)  # a round is found by its circuit
    assert calendars.load_calendar(2026) is None


async def test_a_renumbered_race_is_stored_under_our_round(tmp_path, servers):
    report = await collect.collect_weekend(tmp_path, 2027, 3)
    assert (report.race_id, report.round) == ('2027-03-albert_park', 3)

    parquet = tmp_path / 'parquet'
    for table in ('jolpica/races', 'jolpica/results', 'jolpica/qualifying', 'jolpica/sprint_results', 'openf1/laps',
                  'coverage/jolpica', 'coverage/openf1'):
        stored = rows(parquet / table / '2027-03.parquet')
        assert {(r['race_id'], r['season'], r['round']) for r in stored} == {('2027-03-albert_park', 2027, 3)}, table
    assert not list(parquet.rglob('2027-01.parquet'))

    raw = load_snapshot(latest_snapshot(tmp_path, 'jolpica', 2027, 3))  # Jolpica's own answer, unchanged
    assert raw['race']['MRData']['RaceTable']['Races'][0]['round'] == '1'


async def test_rebuild_keeps_our_round(tmp_path, servers):
    await collect.collect_weekend(tmp_path, 2027, 3)
    assert collect.rebuild_weekend(tmp_path, 2027, 3).race_id == '2027-03-albert_park'
    assert {r['round'] for r in rows(tmp_path / 'parquet/jolpica/results/2027-03.parquet')} == {3}


async def test_a_dropped_race_never_brings_another_race(tmp_path, servers):
    jolpica_server, openf1_server = servers
    with pytest.raises(NotOutYet, match=r'^Jolpica has no bahrain race \(our round 1\) in 2027'):
        await collect.collect_weekend(tmp_path, 2027, 1)
    assert jolpica_server.calls == Counter({'/2027.json': 1})
    assert not openf1_server.calls
    assert not (tmp_path / 'parquet').exists()


async def test_a_round_our_calendar_does_not_have_is_an_error(tmp_path, servers):
    with pytest.raises(JolpicaError, match='2027 calendar has no round 5') as error:
        await collect.collect_weekend(tmp_path, 2027, 5)
    assert not isinstance(error.value, NotOutYet)
    assert not servers[0].calls


async def test_an_answer_for_another_circuit_is_refused(tmp_path, servers):
    # The schedule and the round's own page can come from different caches.
    jolpica_server, _ = servers
    jolpica_server.schedule = [AUSTRALIA]
    jolpica_server.race = race(1, 'bahrain', '2027-03-14')
    with pytest.raises(JolpicaError, match='bahrain.*albert_park'):
        await collect.collect_weekend(tmp_path, 2027, 3)
    assert latest_snapshot(tmp_path, 'jolpica', 2027, 3) is None


async def test_a_snapshot_of_another_circuit_is_not_reused(tmp_path, servers):
    await collect.collect_weekend(tmp_path, 2027, 3)
    swapped = CALENDAR.replace('04,albert_park', '04,suzuka').replace('11,suzuka', '11,albert_park')
    (calendars.CALENDARS / 'calendar_2027.csv').write_text(swapped, encoding='utf-8')
    with pytest.raises(JolpicaError, match='albert_park.*suzuka'):
        collect.rebuild_weekend(tmp_path, 2027, 3)
    with pytest.raises(NotOutYet, match='no suzuka race'):
        await collect.collect_weekend(tmp_path, 2027, 3)


async def test_finished_rounds_are_ours(servers, capsys):
    servers[0].schedule = [AUSTRALIA, race(2, 'suzuka', '2027-04-11'), race(3, 'sepang', '2027-04-18')]
    assert await collect.finished_rounds(2027, today=date(2027, 4, 5)) == [3]
    assert await collect.finished_rounds(2027, today=date(2027, 4, 30)) == [3, 4]
    assert 'sepang' in capsys.readouterr().err  # a replacement race is named, never stored under a guessed round


@pytest.mark.parametrize('extra', ['2027-03-28', '2027-10-10'])
async def test_a_second_race_at_a_circuit_is_not_taken_for_ours(tmp_path, servers, extra):
    # As in 2020 and 2021, when Austria, Silverstone and Bahrain had two races each.
    second = race(0, 'albert_park', extra)
    listed = sorted([AUSTRALIA, second], key=lambda r: r['date'])
    servers[0].schedule = [{**r, 'round': str(i)} for i, r in enumerate(listed, 1)]
    servers[0].race = next(r for r in servers[0].schedule if r['date'] == AUSTRALIA['date'])
    await collect.collect_weekend(tmp_path, 2027, 3)
    assert servers[0].calls[f'/2027/{servers[0].race["round"]}.json'] == 1
    assert await collect.finished_rounds(2027, today=date(2027, 4, 1)) == []
    assert await collect.finished_rounds(2027, today=date(2027, 4, 5)) == [3]
