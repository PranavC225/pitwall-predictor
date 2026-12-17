import numpy as np
import pandas as pd
import pytest

from pitwall_model import backtest, features

from . import synthetic


def test_era_weights_follow_the_spec():
    assert [backtest.era_weight(s) for s in (2026, 2025, 2022, 2021, 2018)] == [1.0, 0.3, 0.3, 0.1, 0.1]


def test_win_odds_sum_to_one():
    p = backtest.normalise_win(np.array([0.2, 0.2, 0.1]))
    assert p.sum() == pytest.approx(1.0) and p[0] == pytest.approx(0.4)


def test_podium_odds_sum_to_three_capped_at_one():
    p = backtest.normalise_podium(np.array([0.9, 0.9, 0.9, 0.2, 0.1]))
    assert p.sum() == pytest.approx(3.0)
    assert (p <= 1.0).all() and (p >= 0).all()
    assert p[3] > p[4]


def test_scores_match_the_app_definitions():
    # src/lib/model.ts: brier = mean squared error; logLoss = mean binary log-loss, clamped to [1e-6, 1 - 1e-6].
    assert backtest.brier(np.array([0.5, 0.5]), np.array([1, 0])) == pytest.approx(0.25)
    assert backtest.log_loss(np.array([0.0]), np.array([1])) == pytest.approx(-np.log(1e-6))


def test_grid_baseline_prefers_the_front_and_handles_unseen_slots():
    train = pd.DataFrame({'grid': [1, 1, 2, 2, 3, 3], 'win': [1, 1, 0, 0, 0, 0], 'podium': [1, 1, 1, 1, 1, 0]})
    model = backtest.GridBaseline().fit(train)
    p_win, p_podium = model.predict(np.array([1, 2, 3, 25]))
    assert p_win.sum() == pytest.approx(1.0) and p_podium.sum() == pytest.approx(3.0)
    assert p_win[0] > p_win[1] and p_win[3] > 0


def test_favourite_rate_and_calibration():
    preds = pd.DataFrame({'race_id': ['a', 'a', 'b', 'b'], 'p': [0.7, 0.3, 0.4, 0.6], 'y': [1, 0, 1, 0]})
    assert backtest.favourite_rate(preds, 'p', 'y') == 0.5
    table = backtest.calibration(preds['p'].to_numpy(), preds['y'].to_numpy())
    assert table['n'].sum() == 4
    assert set(table.columns) == {'bin', 'n', 'mean_predicted', 'observed'}


@pytest.fixture(scope='module')
def tables(tmp_path_factory):
    out = synthetic.write(tmp_path_factory.mktemp('collector'))
    return {stage: features.feature_table(out, stage) for stage in features.STAGES}, features.labels(out)


def test_walk_forward_trains_only_on_earlier_races(tables):
    by_stage, labels = tables
    predictions = backtest.walk_forward(by_stage['post_quali'], labels, 'post_quali', seasons=[2026])
    assert set(predictions.race_id) == {'2026-01-beta', '2026-02-alpha', '2026-03-beta'}
    assert (predictions.train_max_date < predictions.date).all()
    for _, race in predictions.groupby('race_id'):
        assert race['p_win_model'].sum() == pytest.approx(1.0)
        assert race['p_podium_model'].sum() == pytest.approx(3.0)
        assert race['p_win_grid'].sum() == pytest.approx(1.0)


def test_tied_favourites_count_as_an_even_pick():
    preds = pd.DataFrame({'race_id': ['a'] * 4, 'p': [0.25] * 4, 'y': [0, 0, 1, 0]})
    assert backtest.favourite_rate(preds, 'p', 'y') == 0.25


def test_walk_forward_scores_extra_predictors(tables):
    by_stage, labels = tables
    predictions = backtest.walk_forward(by_stage['post_quali'], labels, 'post_quali', seasons=[2026],
                                        predictors={'model': (backtest.logistic, features.FEATURES['post_quali']),
                                                    'lightgbm': (backtest.lightgbm, features.FEATURES['post_quali'])})
    assert {'model', 'lightgbm', 'grid', 'uniform'} <= set(backtest.competitors(predictions))
    for _, race in predictions.groupby('race_id'):
        assert race['p_win_lightgbm'].sum() == pytest.approx(1.0)
        assert race['p_podium_lightgbm'].sum() == pytest.approx(3.0)


def test_pre_quali_stages_have_no_grid_baseline(tables):
    by_stage, labels = tables
    predictions = backtest.walk_forward(by_stage['race_week'], labels, 'race_week', seasons=[2026])
    assert 'p_win_grid' not in predictions


def test_expected_calibration_error_weights_bins_by_size():
    p = np.array([0.1, 0.1, 0.9, 0.9])
    y = np.array([0, 0, 1, 1])
    assert backtest.ece(p, y) == pytest.approx(0.1)


def test_slot_baseline_works_on_any_order_column():
    train = pd.DataFrame({'champ_position': [1, 1, 2, 2], 'win': [1, 0, 0, 0], 'podium': [1, 1, 1, 0]})
    p_win, _ = backtest.SlotBaseline('champ_position').fit(train).predict(np.array([1.0, 2.0, np.nan]))
    assert p_win.sum() == pytest.approx(1.0) and p_win[0] > p_win[1]


def test_pre_quali_stages_use_the_championship_baseline(tables):
    by_stage, labels = tables
    predictions = backtest.walk_forward(by_stage['race_week'], labels, 'race_week', seasons=[2026])
    assert 'p_win_champ' in predictions and 'p_win_grid' not in predictions


def test_a_round_is_scored_on_the_test_season_only_once(tmp_path):
    log = tmp_path / 'rounds.json'
    backtest.append_round(log, {'round': 'r1', 'test': {}})
    with pytest.raises(ValueError, match='already scored'):
        backtest.append_round(log, {'round': 'r1', 'test': {}})
    assert [r['round'] for r in backtest.read_rounds(log)] == ['r1']
