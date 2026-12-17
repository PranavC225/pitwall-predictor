import shutil
from pathlib import Path

import numpy as np
import pandas as pd
import pyarrow.parquet as pq
import pytest

from pitwall_collect.tables import write_parquet
from pitwall_model import features
from pitwall_model.features import STAGES, race_features

from . import synthetic

ENTRY_COLUMNS = ['race_id', 'season', 'round', 'driver_id', 'driver_number', 'constructor_id']


@pytest.fixture(scope='module')
def out(tmp_path_factory) -> Path:
    return synthetic.write(tmp_path_factory.mktemp('collector'))


def race(out: Path, race_id: str) -> dict:
    races = features.list_races(out)
    return races[races.race_id == race_id].iloc[0].to_dict()


def features_of(out: Path, race_id: str, stage: str) -> pd.DataFrame:
    return race_features(out, race(out, race_id), stage).sort_values('driver_id').reset_index(drop=True)


PRACTICE_TABLES = {'openf1/sessions', 'openf1/laps', 'openf1/stints'}


def truncated_copy(src: Path, dst: Path, k: dict, keep_qualifying: bool) -> Path:
    """Deletes everything from round k onward except round k's calendar row and entry list and, if asked
    (post_quali), its qualifying, grid, practice- and qualifying-session rows: the inputs a prediction for round k
    may use."""
    shutil.copytree(src, dst)
    dates = {f'{s}-{r:02d}': d for s, r, _, d in synthetic.RACES}
    for path in (dst / 'parquet').glob('*/*/*.parquet'):
        table = f'{path.parent.parent.name}/{path.parent.name}'
        date = dates[path.stem]
        if table == 'jolpica/races' or date < k['date']:
            continue
        if date > k['date']:
            path.unlink()
        elif table == 'jolpica/results':
            keep = ENTRY_COLUMNS + (['grid'] if keep_qualifying else [])
            write_parquet(pq.read_table(path, columns=keep).to_pylist(), path, int_columns=synthetic.INTS)
        elif keep_qualifying and table in PRACTICE_TABLES:
            sessions = pq.read_table(path.parent.parent / 'sessions' / path.name).to_pylist()
            practice = {s['session_key'] for s in sessions
                        if s['session_name'].startswith('Practice') or s['session_name'] == 'Qualifying'}
            rows = [r for r in pq.read_table(path).to_pylist() if r['session_key'] in practice]
            write_parquet(rows, path, int_columns=synthetic.INTS)
        elif not (table == 'jolpica/qualifying' and keep_qualifying):
            path.unlink()
    return dst


@pytest.mark.parametrize('race_id', [synthetic.race_id(s, r, c) for s, r, c, _ in synthetic.RACES])
def test_deleting_round_k_onward_changes_no_feature_for_round_k(out, tmp_path, race_id):
    k = race(out, race_id)
    before = truncated_copy(out, tmp_path / 'before', k, keep_qualifying=False)
    with_quali = truncated_copy(out, tmp_path / 'quali', k, keep_qualifying=True)
    for stage in STAGES:
        cut = with_quali if stage == 'post_quali' else before
        pd.testing.assert_frame_equal(features_of(out, race_id, stage), features_of(cut, race_id, stage))


def test_batch_table_matches_a_read_cut_at_each_race(out, tmp_path):
    # feature_tables reads once and cuts per race; each row must equal the one built from truncated data.
    tables = features.feature_tables(out)
    for season, rnd, circuit, _ in synthetic.RACES:
        race_id = synthetic.race_id(season, rnd, circuit)
        k = race(out, race_id)
        cut = truncated_copy(out, tmp_path / race_id, k, keep_qualifying=True)
        for stage in STAGES:
            batch = tables[stage][tables[stage].race_id == race_id].sort_values('driver_id').reset_index(drop=True)
            pd.testing.assert_frame_equal(batch, features_of(cut, race_id, stage))


def test_scrambled_results_of_round_k_change_no_feature(out, tmp_path):
    copy = tmp_path / 'scrambled'
    shutil.copytree(out, copy)
    path = copy / 'parquet' / 'jolpica' / 'results' / '2026-02.parquet'
    rows = pq.read_table(path).to_pylist()
    for row in rows:
        row.update(position=5 - row['position'], position_text='R', status='Retired', points=0.0, laps=1)
    write_parquet(rows, path, int_columns=synthetic.INTS)
    for stage in STAGES:
        pd.testing.assert_frame_equal(features_of(out, '2026-02-alpha', stage), features_of(copy, '2026-02-alpha', stage))


def test_missing_data_is_nan_never_zero(out, tmp_path):
    first = features_of(out, '2022-01-alpha', 'post_quali')
    for column in ('team_quali_gap_pct', 'team_race_pace_delta_pct', 'team_pit_lane_s', 'track_sc_rate',
                   'track_pole_win_rate', 'driver_h2h_quali', 'driver_last3_finish'):
        assert first[column].isna().all(), column
    # 2022 has no OpenF1 data, so the first OpenF1 race has no race pace history yet.
    assert features_of(out, '2025-01-alpha', 'pre_season')['team_race_pace_delta_pct'].isna().all()
    # A new regulation era starts in 2026: no team pace from earlier eras.
    assert features_of(out, '2026-01-beta', 'pre_season')['team_quali_gap_pct'].isna().all()

    copy = tmp_path / 'no-pit'
    shutil.copytree(out, copy)
    for part in ('2025-01', '2025-02'):
        (copy / 'parquet' / 'openf1' / 'pit' / f'{part}.parquet').unlink()
    assert features_of(copy, '2025-03-alpha', 'pre_season')['team_pit_lane_s'].isna().all()


def test_pit_and_safety_car_features_use_race_sessions_only(out):
    pit = features_of(out, '2025-03-alpha', 'pre_season').set_index('driver_id')['team_pit_lane_s']
    assert pit['d1'] == pytest.approx(22.0) and pit['d3'] == pytest.approx(22.5)
    # Past OpenF1 races at alpha (2025 rounds 1 and 3) had no race safety car; practice ones don't count.
    assert (features_of(out, '2026-02-alpha', 'pre_season')['track_sc_rate'] == 0.0).all()
    assert (features_of(out, '2026-03-beta', 'pre_season')['track_sc_rate'] == 1.0).all()


def test_post_quali_adds_grid_and_gap_with_pit_lane_start_at_the_back(out):
    post = features_of(out, '2025-03-alpha', 'post_quali').set_index('driver_id')
    assert post.loc['d2', 'grid'] == 4  # grid 0 in Jolpica: pit-lane start
    assert post['quali_gap_pct'].min() == 0.0
    assert (post['quali_gap_pct'] >= 0).all()


def test_stage_feature_sets_nest():
    pre, week, post = (set(features.FEATURES[s]) for s in STAGES)
    assert pre < week
    # The championship features are a pre-qualifying signal; after qualifying the grid takes their place.
    assert week - set(features.CHAMP) < post
    assert 'driver_last3_finish' in week - pre
    assert {'grid', 'quali_gap_pct'} <= post - week


def test_experience_counts_earlier_starts_since_2018(out):
    exp = features_of(out, '2026-02-alpha', 'pre_season').set_index('driver_id')
    # Earlier races at alpha: 2022 round 1, 2025 rounds 1 and 3; five earlier races in all.
    assert exp.loc['d1', 'driver_starts_here_since_2018'] == 3
    assert exp.loc['d1', 'driver_has_raced_here'] == 1
    assert exp.loc['d1', 'driver_log_starts_since_2018'] == pytest.approx(np.log1p(5))


def test_app_circuit_slugs_map_to_jolpica():
    assert features.jolpica_circuit('cota') == 'americas'
    assert features.jolpica_circuit('portimao') == 'portimao'


def test_one_row_per_driver_per_race(out):
    table = features.feature_table(out, 'race_week')
    assert len(table) == 4 * len(synthetic.RACES)
    assert not table.duplicated(['race_id', 'driver_id']).any()


def test_scrambled_non_practice_laps_of_round_k_change_no_feature(out, tmp_path):
    copy = tmp_path / 'laps'
    shutil.copytree(out, copy)
    race_key = {s['session_key'] for s in pq.read_table(copy / 'parquet/openf1/sessions/2026-02.parquet').to_pylist()
                if s['session_name'] == 'Race'}
    for table in ('laps', 'stints'):
        path = copy / 'parquet' / 'openf1' / table / '2026-02.parquet'
        rows = pq.read_table(path).to_pylist()
        for row in rows:
            if row['session_key'] in race_key:
                if table == 'laps':
                    row['lap_duration'] = 200.0 - row['lap_duration']
                else:
                    row['lap_end'] = 2
        write_parquet(rows, path, int_columns=synthetic.INTS)
    for stage in STAGES:
        pd.testing.assert_frame_equal(features_of(out, '2026-02-alpha', stage), features_of(copy, '2026-02-alpha', stage))


def test_practice_long_run_pace_is_a_team_delta_from_this_weekend(out):
    post = features_of(out, '2025-03-alpha', 'post_quali').set_index('driver_id')
    delta = post['team_fp_longrun_delta_pct']
    assert delta['d1'] == delta['d2'] == 0.0
    assert delta['d3'] == pytest.approx(0.6 / 91.5 * 100, abs=0.15)
    # Practice data is a post_quali input only.
    assert 'team_fp_longrun_delta_pct' not in features_of(out, '2025-03-alpha', 'race_week')
    # No OpenF1 data before 2023: unknown.
    assert features_of(out, '2022-01-alpha', 'post_quali')['team_fp_longrun_delta_pct'].isna().all()


def test_round_1_track_team_and_reliability_features(out):
    first = features_of(out, '2025-01-alpha', 'post_quali')  # only 2022 alpha before: one race at the circuit
    assert first['track_grid_finish_corr'].between(-1, 1).all()
    assert features_of(out, '2025-02-beta', 'post_quali')['track_grid_finish_corr'].isna().all()  # new circuit
    later = features_of(out, '2025-03-alpha', 'post_quali')
    assert np.allclose(later['grid_x_overtake'], np.log(later['grid']) * later['track_grid_finish_corr'])
    assert features_of(out, '2025-02-beta', 'post_quali')['grid_x_overtake'].isna().all()
    # Race pace minus qualifying pace needs earlier OpenF1 races in the era.
    assert features_of(out, '2025-01-alpha', 'pre_season')['team_race_minus_quali_pct'].isna().all()
    assert features_of(out, '2025-03-alpha', 'pre_season')['team_race_minus_quali_pct'].notna().all()
    # Current-season reliability: unknown at a season's first race.
    assert features_of(out, '2026-01-beta', 'pre_season')['team_dnf_rate_season'].isna().all()
    assert features_of(out, '2025-03-alpha', 'pre_season')['team_dnf_rate_season'].between(0, 1).all()


def test_round_features_extend_the_previous_round():
    for stage in STAGES:
        assert set(features.ROUNDS['r0'][stage]) < set(features.ROUNDS['r1'][stage])
        assert set(features.ROUNDS['r1'][stage]) <= set(features.ROUNDS['r2'][stage])
        assert set(features.ROUNDS['r2'][stage]) | set(features.SEASON_START) == set(features.ROUNDS['r3'][stage])
    assert set(features.CHAMP) <= set(features.ROUNDS['r2']['pre_season'])
    assert features.FEATURES == features.ROUNDS[features.CURRENT_ROUND]


def test_championship_order_counts_sprints_and_breaks_ties():
    results = pd.DataFrame({
        'season': [2025] * 6 + [2024] * 3,
        'driver_id': ['a', 'b', 'c', 'a', 'b', 'c', 'c', 'b', 'a'],
        'position': [1.0, 2.0, 3.0, 3.0, 1.0, 2.0, 1.0, 2.0, 3.0],
        'points': [25.0, 18.0, 15.0, 15.0, 25.0, 18.0, 25.0, 18.0, 15.0],
    })
    sprints = pd.DataFrame({'season': [2025], 'driver_id': ['c'], 'points': [8.0]})
    # 2025: a 40, b 43, c 41 (33 + 8 sprint); a rookie with nothing goes to the back.
    order = features.championship_order(results, sprints, 2025, ['a', 'b', 'c', 'rookie'])
    assert order == {'b': 1, 'c': 2, 'a': 3, 'rookie': 4}
    # Equal points: more wins first.
    tied = pd.DataFrame({'season': [2025] * 4, 'driver_id': ['a', 'b', 'a', 'b'],
                         'position': [1.0, 2.0, 3.0, 2.0], 'points': [25.0, 18.0, 15.0, 22.0]})
    assert features.championship_order(tied, sprints.iloc[0:0], 2025, ['b', 'a']) == {'a': 1, 'b': 2}
    # No race yet this season: last season's order.
    assert features.championship_order(results[results.season == 2024], sprints.iloc[0:0], 2025,
                                       ['a', 'b', 'c']) == {'c': 1, 'b': 2, 'a': 3}


def test_championship_position_is_in_every_stage_table(out):
    for stage in STAGES:
        table = features_of(out, '2025-03-alpha', stage)
        assert sorted(table['champ_position']) == [1, 2, 3, 4]


def test_points_share_is_this_seasons_share_and_last_seasons_before_round_1(out):
    mid = features_of(out, '2025-03-alpha', 'pre_season').set_index('driver_id')
    assert mid['champ_points_share'].sum() == pytest.approx(1.0)
    assert (mid['champ_points_share'] >= 0).all()
    order = mid.sort_values('champ_position').index
    assert list(mid.loc[order, 'champ_points_share']) == sorted(mid['champ_points_share'], reverse=True)
    opener = features_of(out, '2026-01-beta', 'pre_season').set_index('driver_id')
    assert opener['champ_points_share'].sum() == pytest.approx(1.0)  # last season's shares
    assert features_of(out, '2022-01-alpha', 'pre_season')['champ_points_share'].isna().all()  # no history


def test_no_column_appears_twice(out):
    for stage in STAGES:
        table = features_of(out, '2025-03-alpha', stage)
        assert not table.columns.duplicated().any()


def test_season_start_and_rookie_flags(out):
    opener = features_of(out, '2025-01-alpha', 'pre_season')
    assert (opener['is_season_start'] == 1).all() and (opener['is_rookie'] == 0).all()
    assert (features_of(out, '2025-02-beta', 'pre_season')['is_season_start'] == 0).all()
    first = features_of(out, '2022-01-alpha', 'pre_season')
    assert (first['is_rookie'] == 1).all()  # no start anywhere in the data before this race


def test_last_seasons_dnf_rate_stands_in_at_a_season_opener(out):
    opener = features_of(out, '2026-01-beta', 'pre_season')
    assert opener['team_dnf_rate_season'].isna().all()
    known = opener.set_index('constructor_id')['team_dnf_rate_last_season']
    assert known.drop('green').between(0, 1).all()
    assert np.isnan(known['green'])  # a team new this season has no last season
    later = features_of(out, '2026-02-alpha', 'pre_season')
    assert later['team_dnf_rate_season'].notna().all()


def test_blank_jolpica_qualifying_times_fall_back_to_openf1_qualifying_laps(out):
    table = features_of(out, '2026-03-beta', 'post_quali').sort_values('grid')
    assert table['quali_gap_pct'].notna().all()
    assert table['quali_gap_pct'].iloc[0] == pytest.approx(0.0)
    assert table['quali_gap_pct'].is_monotonic_increasing  # synthetic grid is the qualifying order
