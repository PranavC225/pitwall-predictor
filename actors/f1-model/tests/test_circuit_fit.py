import itertools
from types import SimpleNamespace

import numpy as np
import pandas as pd
import pytest

from pitwall_model import backtest, circuit_experiment, circuit_fit


def rectangle(width: float, height: float, step: float = 50.0) -> list[list[float]]:
    corners = [(0, 0), (width, 0), (width, height), (0, height), (0, 0)]
    points = []
    for (x0, y0), (x1, y1) in itertools.pairwise(corners):
        n = int(max(abs(x1 - x0), abs(y1 - y0)) // step)
        points += [[x0 + (x1 - x0) * i / n, y0 + (y1 - y0) * i / n] for i in range(n)]
    return points + [points[0]]


def test_geometry_of_a_rectangle():
    geo = circuit_fit.geometry(rectangle(1000, 200))
    # Four quarter turns over 2.4 km; the long side is straight except where a window reaches a corner.
    assert geo['twist_deg_per_km'] == pytest.approx(360 / 2.4, rel=0.01)
    assert 950 <= geo['longest_straight_m'] <= 1000


def test_similarity_uses_shared_dimensions_only():
    profiles = pd.DataFrame({'circuit_id': ['a', 'b', 'c', 'd'],
                             'twist_deg_per_km': [0.0, 0.1, 2.0, np.nan],
                             'longest_straight_m': [0.0, 0.1, -2.0, np.nan],
                             'mean_speed': [np.nan, np.nan, np.nan, 1.0],
                             'top_speed': [np.nan, np.nan, np.nan, np.nan]})
    sim = circuit_fit.similarity(profiles)
    assert np.allclose(np.diag(sim), 1.0)
    assert np.allclose(sim, sim.T)
    assert sim.loc['a', 'b'] > 0.9 > sim.loc['a', 'c']
    assert sim.loc['a', 'd'] == 0.0  # no dimension in common


def fit_inputs() -> SimpleNamespace:
    """Team red: 0.2% off pole at alpha, 1.0% at beta (its average 0.6%); one row in 2021 (another era) and one on
    the predicted race's date, which must both be ignored."""
    rows = [('2025-01-alpha', '2025-03-02', 2025, 'alpha', 0.2), ('2025-02-beta', '2025-03-16', 2025, 'beta', 1.0),
            ('2025-03-alpha', '2025-03-30', 2025, 'alpha', 0.2), ('2025-04-beta', '2025-04-13', 2025, 'beta', 1.0),
            ('2021-01-alpha', '2021-03-28', 2021, 'alpha', 9.0), ('2025-05-alpha', '2025-04-27', 2025, 'alpha', 9.0)]
    quali = pd.DataFrame(rows, columns=['race_id', 'date', 'season', 'circuit_id', 'value']).assign(constructor_id='red')
    h2h = pd.DataFrame({'race_id': quali['race_id'], 'driver_id': 'd1', 'date': quali['date'],
                        'circuit_id': quali['circuit_id'], 'won': [1.0, 0.0, 1.0, 0.0, 0.0, 0.0]})
    return SimpleNamespace(quali=quali, pace=quali, h2h=h2h, trap=quali.assign(value=1.5))


def predicted(circuit: str) -> pd.DataFrame:
    return pd.DataFrame([{'race_id': f'2025-05-{circuit}', 'date': '2025-04-27', 'season': 2025,
                          'circuit_id': circuit, 'driver_id': 'd1', 'constructor_id': 'red',
                          'team_quali_gap_pct': 0.6, 'team_race_pace_delta_pct': 0.4,
                          'track_grid_finish_corr': 0.5}])


def test_team_fit_is_negative_where_the_team_is_better_than_its_average():
    profiles = pd.DataFrame({'circuit_id': ['alpha', 'beta'], 'twist_deg_per_km': [0.0, 3.0],
                             'longest_straight_m': [np.nan, np.nan], 'mean_speed': [np.nan, np.nan],
                             'top_speed': [1.0, -1.0]})
    sim = pd.DataFrame(np.eye(2), index=['alpha', 'beta'], columns=['alpha', 'beta'])
    fit = fit_inputs()
    alpha = circuit_fit.fit_features(fit, predicted('alpha'), profiles, sim).iloc[0]
    beta = circuit_fit.fit_features(fit, predicted('beta'), profiles, sim).iloc[0]
    # Only the four 2025 races before the date count (mean 0.6): at alpha, deviations of -0.4 at 56 and 28 days.
    w = 0.5 ** (np.array([56.0, 28.0]) / circuit_fit.TEAM_HALF_LIFE_DAYS)
    assert alpha['team_fit_quali'] == pytest.approx((w * -0.4).sum() / (w.sum() + circuit_fit.FIT_PRIOR))
    assert alpha['team_fit_quali'] < 0 < beta['team_fit_quali']
    assert alpha['driver_fit_quali_h2h'] > 0 > beta['driver_fit_quali_h2h']
    assert alpha['team_trap_x_speed'] == pytest.approx(1.5) and beta['team_trap_x_speed'] == pytest.approx(-1.5)
    assert alpha['quali_x_overtake'] == pytest.approx(0.3) and alpha['pace_x_passing'] == pytest.approx(0.2)


def training(n_races: int = 40, seed: int = 0) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    rows = []
    for r in range(n_races):
        x = rng.normal(size=6)
        winner = int(np.argmax(x + rng.normal(scale=0.5, size=6)))
        for d in range(6):
            rows.append({'race_id': f'r{r}', 'circuit_id': f'c{r % 5}', 'cluster': r % 3, 'x': x[d],
                         'y': np.nan if (r + d) % 7 == 0 else rng.normal(), 'win': int(d == winner)})
    return pd.DataFrame(rows)


def test_pooling_with_scale_zero_is_the_global_model():
    data = training()
    train, test = data[data['race_id'] != 'r39'], data[data['race_id'] == 'r39']
    w = np.ones(len(train))
    pooled = circuit_experiment.pooled('cluster', 0.0)(train, test, ['x', 'y'], 'win', w)
    assert np.allclose(pooled, backtest.logistic(train, test, ['x', 'y'], 'win', w), atol=1e-6)
    shared = circuit_experiment.pooled('cluster', 0.5)(train, test, ['x', 'y'], 'win', w)
    assert not np.allclose(shared, pooled)


def test_grouped_model_falls_back_to_the_global_one_with_few_races():
    data = training()
    train, test = data[data['race_id'] != 'r39'], data[data['race_id'] == 'r39']
    w = np.ones(len(train))
    few = circuit_experiment.grouped('circuit_id', 100)(train, test, ['x'], 'win', w)
    assert np.allclose(few, backtest.logistic(train, test, ['x'], 'win', w))
    own = circuit_experiment.grouped('circuit_id', 3)(train, test, ['x'], 'win', w)
    here = (train['circuit_id'] == 'c4').to_numpy()
    assert np.allclose(own, backtest.logistic(train[here], test, ['x'], 'win', w[here]))


def test_shuffled_profiles_move_every_circuit():
    profiles = pd.DataFrame({'circuit_id': list('abcde'), **{c: np.arange(5.0) for c in circuit_fit.PROFILE}})
    fake = circuit_experiment.shuffled(profiles)
    assert (fake['twist_deg_per_km'] != profiles['twist_deg_per_km']).all()
    assert sorted(fake['twist_deg_per_km']) == sorted(profiles['twist_deg_per_km'])
