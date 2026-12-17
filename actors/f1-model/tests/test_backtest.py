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
                                        predictors={'model': backtest.Spec(backtest.logistic, features.FEATURES['post_quali']),
                                                    'lightgbm': backtest.Spec(backtest.lightgbm, features.FEATURES['post_quali'])})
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


def _plackett_luce_top3(p, lam):
    """Brute force: first place drawn by p, second and third by p**lam among the drivers left."""
    import itertools
    s = np.asarray(p) ** lam
    out = np.zeros(len(p))
    for i, j, k in itertools.permutations(range(len(p)), 3):
        prob = p[i] * s[j] / (s.sum() - s[i]) * s[k] / (s.sum() - s[i] - s[j])
        out[[i, j, k]] += prob
    return out


@pytest.mark.parametrize('lam', [1.0, 0.8])
def test_harville_matches_plackett_luce_enumeration(lam):
    p = np.array([0.4, 0.25, 0.15, 0.1, 0.06, 0.04])
    assert np.allclose(backtest.harville(p, lam), _plackett_luce_top3(p, lam))


def test_harville_edge_cases():
    uniform = backtest.harville(np.full(20, 0.05))
    assert np.allclose(uniform, 3 / 20)
    near_certain = backtest.harville(np.array([1.0 - 1e-12] + [1e-12 / 19] * 19))
    assert near_certain.sum() == pytest.approx(3.0)
    assert ((near_certain > 0) & (near_certain < 1)).all()
    assert np.allclose(backtest.harville(np.array([0.5, 0.3, 0.2])), 1.0)  # three drivers: all on the podium
    p = np.array([0.5, 0.3, 0.1, 0.06, 0.04])
    assert (backtest.harville(p) >= p).all()


def test_temperature_keeps_order_and_sum():
    p = np.array([0.6, 0.3, 0.1])
    assert np.allclose(backtest.temperature(p, 1.0), p)
    sharp = backtest.temperature(p, 2.0)
    assert sharp.sum() == pytest.approx(1.0) and sharp[0] > p[0]


def test_fit_temperature_softens_overconfident_odds():
    rng = np.random.default_rng(0)
    races = []
    for r in range(60):
        truth = rng.dirichlet(np.ones(10))
        winner = rng.choice(10, p=truth)
        races.append(pd.DataFrame({'race_id': r, 'p': backtest.temperature(truth, 3.0), 'win': np.eye(10)[winner]}))
    assert backtest.fit_temperature(pd.concat(races), 'p') < 1.0


def test_season_weights_favour_the_current_season_more_as_it_goes_on():
    def train(k):
        races = [(2024, f'2024-{i:02d}') for i in range(1, 4)] + [(2025, f'2025-{i:02d}') for i in range(1, k + 1)]
        return pd.DataFrame([{'season': s, 'race_id': r} for s, r in races for _ in range(2)])

    assert np.allclose(backtest.season_weights(train(3), 2025, None), 1.0)
    assert np.allclose(backtest.season_weights(train(0), 2025, 0.9), 1.0)  # first race: era weights only
    previous = []
    for k in (1, 2, 5):
        rows = train(k)
        w = backtest.season_weights(rows, 2025, 0.9)
        assert np.allclose(w[rows['season'] == 2025], 1.0)
        previous.append(w[rows['season'] == 2024][0])
    assert previous == pytest.approx([0.9, 0.81, 0.9 ** 5])


def test_season_weights_count_only_races_in_the_training_rows(tables):
    by_stage, labels = tables
    seen = []

    def spy(train, test, columns, target, weights):
        if target == 'win':
            seen.append((test['race_id'].iloc[0], weights.min()))
        return backtest.logistic(train, test, columns, target, weights)

    spec = backtest.Spec(spy, features.FEATURES['pre_season'], backtest.Settings(podium='logit', season_decay=0.5))
    backtest.walk_forward(by_stage['pre_season'], labels, 'pre_season', [2026], {'model': spec})
    era = backtest.era_weight(2025, 2026)
    assert [w / era for _, w in seen] == pytest.approx([1.0, 0.5, 0.25])


def test_prequential_calibration_uses_only_earlier_races(tables):
    by_stage, labels = tables
    predictions = backtest.walk_forward(by_stage['post_quali'], labels, 'post_quali', seasons=[2025, 2026])
    calibrated, factors = backtest.calibrate_prequential(predictions, 'model', backtest.Settings(podium='harville'), min_races=2)
    first = predictions['race_id'].isin(sorted(set(predictions['race_id']), key=lambda r: r)[:2])
    assert np.allclose(calibrated.loc[first, 'p_win_model'], predictions.loc[first, 'p_win_model'])
    # Flipping the last race's result must not move any earlier race's calibrated odds.
    last = predictions['date'] == predictions['date'].max()
    flipped = predictions.copy()
    flipped.loc[last, 'win'] = 1 - flipped.loc[last, 'win']
    again, _ = backtest.calibrate_prequential(flipped, 'model', backtest.Settings(podium='harville'), min_races=2)
    assert np.allclose(again.loc[~last, 'p_win_model'], calibrated.loc[~last, 'p_win_model'])


def test_every_podium_probability_is_inside_0_1_and_each_race_sums_to_3(tables):
    by_stage, labels = tables
    for stage in features.STAGES:
        settings = backtest.SETTINGS[features.CURRENT_ROUND]
        predictions = backtest.walk_forward(
            by_stage[stage], labels, stage, seasons=[2025, 2026],
            predictors={'model': backtest.Spec(backtest.logistic, features.FEATURES[stage], settings),
                        'lightgbm': backtest.Spec(backtest.lightgbm, features.FEATURES[stage], settings)})
        for competitor in backtest.competitors(predictions):
            p = predictions[f'p_podium_{competitor}']
            assert ((p > 0) & (p < 1)).all(), (stage, competitor)
            assert predictions.groupby('race_id')[f'p_podium_{competitor}'].sum().to_numpy() == pytest.approx(3.0)


def test_test_command_logs_settings_and_the_report_renders_with_calibration(tmp_path, monkeypatch):
    from dataclasses import replace

    from pitwall_model import __main__ as cli
    from pitwall_model import report

    out = synthetic.write(tmp_path / 'collector')
    by_stage = {stage: features.feature_table(out, stage) for stage in features.STAGES}
    labels = features.labels(out)
    calibrated = replace(backtest.SETTINGS[features.CURRENT_ROUND], podium='logit', calibrate=True)
    monkeypatch.setitem(backtest.SETTINGS, features.CURRENT_ROUND, calibrated)
    monkeypatch.setattr(backtest, 'CALIBRATION_MIN_RACES', 1)
    dev = cli.run(by_stage, labels, [2025], features.CURRENT_ROUND, previous=True)
    test = cli.run(by_stage, labels, [2026], features.CURRENT_ROUND, previous=False, dev=dev)
    entry = report.round_entry(features.CURRENT_ROUND, '2026-12-17', 'abc1234', 'note', dev, test)
    assert entry['settings']['calibrate'] is True
    assert all(isinstance(a, float) for a in entry['test_temperature'].values())
    for stage in features.STAGES:
        sums = test[stage].groupby('race_id')['p_podium_model'].sum()
        assert sums.to_numpy() == pytest.approx(3.0)
    text = report.render(by_stage, dev, [entry], out)
    assert '## Podium odds' in text and 'calibration: on' in text


def test_logit_shift_sums_to_3_keeps_order_and_the_win_floor():
    raw = np.array([0.999, 0.95, 0.6, 0.3, 0.05, 0.001, 1e-7, 0.0])
    p_win = np.array([0.5, 0.3, 0.1, 0.05, 0.03, 0.01, 0.005, 0.005])
    p = backtest.logit_shift(raw, p_win)
    assert p.sum() == pytest.approx(3.0)
    assert ((p > 0) & (p < 1)).all()
    assert (p >= p_win - 1e-12).all()
    assert (np.diff(p) <= 1e-12).all()  # the raw order survives
    assert np.allclose(backtest.logit_shift(np.full(3, 0.2), np.full(3, 1 / 3)), 1.0 - 1e-12)



def test_season_start_preparation_fills_rookies_and_openers_only_when_asked():
    frame = pd.DataFrame({
        'is_rookie': [1, 0], 'is_season_start': [1, 1],
        'driver_h2h_quali': [np.nan, np.nan], 'driver_h2h_race': [np.nan, 0.7],
        'driver_positions_gained': [np.nan, 1.0], 'driver_last3_finish': [np.nan, 4.0],
        'champ_points_share': [np.nan, 0.2],
        'team_dnf_rate_season': [np.nan, np.nan], 'team_dnf_rate_last_season': [0.1, 0.2]})
    assert backtest.prepare(frame, backtest.Settings()).equals(frame)
    ready = backtest.prepare(frame, backtest.Settings(season_start=True))
    rookie, veteran = ready.iloc[0], ready.iloc[1]
    for column, value in features.ROOKIE_DEFAULTS.items():
        assert rookie[column] == value
    assert np.isnan(veteran['driver_h2h_quali'])  # not a rookie: left to the imputer
    assert veteran['driver_h2h_race'] == 0.7
    assert list(ready['team_dnf_rate_season']) == [0.1, 0.2]
    assert frame['driver_h2h_quali'].isna().all()  # the input is not changed


def test_coverage_guard_drops_features_known_in_too_few_training_races():
    train = pd.DataFrame({'race_id': ['a', 'a', 'b', 'c'], 'x': [1.0, 2.0, np.nan, 3.0], 'y': [np.nan, np.nan, np.nan, 5.0]})
    assert backtest.known_columns(train, ['x', 'y'], None) == ['x', 'y']
    assert backtest.known_columns(train, ['x', 'y'], 2) == ['x']


def test_imputation_and_scaling_are_fitted_on_training_rows_only():
    rng = np.random.default_rng(0)
    train = pd.DataFrame({'x': rng.normal(size=200), 'z': rng.normal(size=200)})
    train.loc[::7, 'x'] = np.nan
    train['win'] = (rng.uniform(size=200) < 0.2).astype(int)
    test = pd.DataFrame({'x': [0.3, np.nan], 'z': [0.1, 0.2]})
    weights = np.ones(200)
    base = backtest.logistic(train, test, ['x', 'z'], 'win', weights)
    extreme = test.copy()
    extreme.loc[1, 'z'] = 1e6
    assert backtest.logistic(train, extreme, ['x', 'z'], 'win', weights)[0] == pytest.approx(base[0])


def test_dry_run_predicts_an_opener_with_a_rookie(tmp_path):
    from pitwall_model import __main__ as cli

    out = synthetic.write(tmp_path / 'collector')
    tables = features.feature_tables(out)
    labels = features.labels(out)
    race = {'race_id': '2027-01-alpha', 'season': 2027, 'round': 1, 'date': '2027-03-01', 'circuit_id': 'alpha'}
    entrants = cli.placeholder_entrants(out, rookie='rookie_x')
    assert 'rookie_x' in set(entrants['driver_id']) and len(entrants) == 4
    result = cli.dry_run(out, tables, labels, race, entrants)
    assert result['p_win'].sum() == pytest.approx(1.0) and result['p_podium'].sum() == pytest.approx(3.0)
    rookie = result.set_index('driver_id').loc['rookie_x']
    assert rookie['is_rookie'] == 1 and (result['is_season_start'] == 1).all()
    for column in set(features.ROOKIE_DEFAULTS) & set(result.columns):
        assert rookie[column] == features.ROOKIE_DEFAULTS[column]


def test_dry_run_takes_its_line_up_from_a_csv(tmp_path):
    from pitwall_model import __main__ as cli

    out = synthetic.write(tmp_path / 'collector')
    lineup = tmp_path / 'lineup.csv'
    lineup.write_text('team,team_colour,driver_code,full_name,driver_number,driver_id,constructor_id\n'
                      'Red,#FF0000,D1,Driver One,1,d1,red\nRed,#FF0000,D2,Driver Two,2,d2,red\n'
                      'Blue,#0000FF,D3,Driver Three,3,d3,blue\nGreen,#00FF00,NEW,New Driver,9,new_driver,green\n')
    entrants = cli.lineup_entrants(lineup)
    assert list(entrants.columns) == ['driver_id', 'driver_number', 'constructor_id']
    race = {'race_id': '2027-01-alpha', 'season': 2027, 'round': 1, 'date': '2027-03-14', 'circuit_id': 'alpha'}
    result = cli.dry_run(out, features.feature_tables(out), features.labels(out), race, entrants)
    assert set(result['driver_id']) == {'d1', 'd2', 'd3', 'new_driver'}
    assert result.set_index('driver_id').loc['new_driver', 'is_rookie'] == 1
    assert result['p_podium'].sum() == pytest.approx(3.0)
