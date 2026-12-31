"""publish for race_week and post_quali: a race collected after qualifying but not run yet, its grid, and a
feature cache older than the collector's results."""

import shutil
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from pitwall_model import features, publish

from . import synthetic

PRE_RACE = '2026-03-beta'  # the last synthetic race, treated as collected on Saturday: no result yet
LINEUP = pd.DataFrame({'driver_id': ['d1', 'd2', 'd3', 'd4'], 'driver_code': ['DAA', 'DBB', 'DCC', 'DDD'],
                       'driver_number': [1, 2, 3, 4], 'constructor_id': ['red', 'red', 'blue', 'green']})


@pytest.fixture(scope='module')
def pre_race(tmp_path_factory) -> Path:
    out = synthetic.write(tmp_path_factory.mktemp('collector'))
    (out / 'parquet' / 'jolpica' / 'results' / '2026-03.parquet').unlink()
    return out


def race(out: Path) -> dict:
    row = features.list_races(out).set_index('race_id').loc[PRE_RACE]
    return {'race_id': PRE_RACE, 'season': int(row['season']), 'round': int(row['round']), 'date': row['date'],
            'circuit_id': row['circuit_id']}


def test_feature_tables_skip_a_race_collected_before_it_was_run(pre_race):
    tables = features.feature_tables(pre_race)
    assert PRE_RACE not in set(tables['post_quali']['race_id'])
    assert '2026-02-alpha' in set(tables['post_quali']['race_id'])


@pytest.mark.parametrize('stage', ['race_week', 'post_quali'])
def test_a_race_not_run_yet_is_predicted(pre_race, stage, capsys):
    tables, labels = features.feature_tables(pre_race), features.labels(pre_race)
    history = features.History(pre_race, '9999-12-31')
    drivers = publish.predict_race(pre_race, tables, labels, history, race(pre_race), LINEUP, stage)
    assert sorted(d['driver_code'] for d in drivers) == ['DAA', 'DBB', 'DCC', 'DDD']
    assert sum(d['p_win'] for d in drivers) == pytest.approx(1.0)
    assert sum(d['p_podium'] for d in drivers) == pytest.approx(3.0)
    if stage == 'post_quali':
        assert "grid from Jolpica's qualifying order" in capsys.readouterr().out


def with_starting_grid(pre_race: Path, out: Path) -> Path:
    """A copy of the collector data in which OpenF1 has the starting grid too."""
    shutil.copytree(pre_race, out)
    sessions = pd.read_parquet(out / 'parquet' / 'openf1' / 'sessions' / '2026-03.parquet')
    key = int(sessions.loc[sessions['session_name'] == 'Qualifying', 'session_key'].iloc[0])
    for table, rows in {
        'starting_grid': [{'race_id': PRE_RACE, 'session_key': key, 'driver_number': n, 'position': p}
                          for n, p in [(1, 4), (2, 3), (3, 2), (4, 1)]],
        'drivers': [{'race_id': PRE_RACE, 'session_key': key, 'driver_number': n, 'name_acronym': c}
                    for n, c in [(1, 'DAA'), (2, 'DBB'), (3, 'DCC'), (4, 'DDD')]],
    }.items():
        folder = out / 'parquet' / 'openf1' / table
        folder.mkdir(parents=True, exist_ok=True)
        pd.DataFrame(rows).to_parquet(folder / '2026-03.parquet', index=False)
    return out


def test_the_grid_comes_from_the_openf1_starting_grid_when_there_is_one(pre_race, tmp_path):
    out = with_starting_grid(pre_race, tmp_path / 'collector')
    grid, source = publish.live_grid(out, PRE_RACE, LINEUP)
    assert source == 'the OpenF1 starting grid'
    assert dict(zip(grid['driver_id'], grid['grid'], strict=True)) == {'d1': 4, 'd2': 3, 'd3': 2, 'd4': 1}


def test_a_file_beside_the_request_says_that_the_grid_is_not_the_official_one(pre_race, tmp_path, monkeypatch):
    # Four drivers are no valid request, and the synthetic qualifying has no OpenF1 entry list.
    monkeypatch.setattr(publish, 'validate', lambda *_: [])
    monkeypatch.setattr(publish.entries, 'entry_list', lambda *_: (LINEUP, [], None))
    calendar = pd.DataFrame({'season': [2026], 'round': [3], 'name': ['Beta GP'], 'app_slug': ['beta'],
                             'start_date': ['2026-03-27'], 'race_date': [str(race(pre_race)['date'])[:10]],
                             'is_sprint': [False], 'circuit_id': [race(pre_race)['circuit_id']]})
    requests = tmp_path / 'requests'

    def write(out: Path, stage: str) -> list[str]:
        assert publish.run(out, calendar, LINEUP.assign(team=LINEUP['constructor_id']), {}, stage, None, 'v',
                           dry_run=True, out_dir=requests) == 0
        return sorted(path.name for path in requests.glob(f'*{stage}*'))

    assert write(pre_race, 'race_week') == ['2026-3-race_week.json']
    assert write(pre_race, 'post_quali') == ['2026-3-post_quali.json', '2026-3-post_quali.provisional']
    official = with_starting_grid(pre_race, tmp_path / 'collector')
    assert write(official, 'post_quali') == ['2026-3-post_quali.json']


def test_post_quali_without_qualifying_stops(pre_race, tmp_path):
    out = tmp_path / 'collector'
    shutil.copytree(pre_race, out)
    (out / 'parquet' / 'jolpica' / 'qualifying' / '2026-03.parquet').unlink()
    with pytest.raises(publish.NotOutYet, match='no qualifying for 2026-03-beta'):
        publish.live_grid(out, PRE_RACE, LINEUP)


def test_a_feature_cache_older_than_the_results_is_rebuilt(tmp_path, capsys):
    out = synthetic.write(tmp_path / 'collector')
    cache = tmp_path / 'features'
    tables = features.feature_tables(out)
    cache.mkdir()
    for stage, table in tables.items():  # a cache built before 2026-03-beta's result came in
        table[table['race_id'] != '2026-03-beta'].to_parquet(cache / f'{stage}.parquet', index=False)
    fresh = publish.fresh_tables(out, cache, features.labels(out))
    assert '2026-03-beta' in set(fresh['race_week']['race_id'])
    assert 'rebuilding' in capsys.readouterr().out
    again = publish.fresh_tables(out, cache, features.labels(out))
    assert len(again['race_week']) == len(fresh['race_week'])
    assert np.array_equal(again['race_week']['race_id'], fresh['race_week']['race_id'])
    assert 'rebuilding' not in capsys.readouterr().out
