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


def truncated_copy(src: Path, dst: Path, k: dict, keep_qualifying: bool) -> Path:
    """Deletes everything from round k onward except round k's calendar row, entry list and, if asked, its
    qualifying and grid: the inputs a prediction for round k may use."""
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
    assert pre < week < post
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
