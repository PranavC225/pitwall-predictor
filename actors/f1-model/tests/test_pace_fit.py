import numpy as np
import pandas as pd
import pytest

from pitwall_model import pace_fit
from pitwall_model.telemetry import CLASSES

SEASONS = [2023, 2024, 2025]
CIRCUITS = [f'c{i:02d}' for i in range(12)]
TEAMS = [f't{i}' for i in range(10)]


def world(effect: float, seed: int = 0, per_season: int = 20):
    """Three seasons of per_season races over 12 circuits with distinct mixes. Each team has a true class profile;
    every qualifying session measures it with noise. The team's gap is a constant, plus effect x profile . mix,
    plus noise."""
    rng = np.random.default_rng(seed)
    shares = rng.dirichlet([4, 2, 2, 2, 4], size=len(CIRCUITS))
    truth = rng.normal(0, 2.0, size=(len(TEAMS), len(CLASSES)))
    base = rng.normal(1.0, 0.5, size=len(TEAMS))
    races, mix, strengths, target = [], [], [], []
    for n in range(3 * per_season):
        season, k = SEASONS[n // per_season], n % per_season
        c = (7 * n) % len(CIRCUITS)
        race_id, date = f'{season}-{k + 1:02d}-{CIRCUITS[c]}', pd.Timestamp('2023-03-01') + pd.Timedelta(days=18 * n)
        races.append({'race_id': race_id, 'circuit_id': CIRCUITS[c], 'date': date, 'season': season})
        mix.append({'race_id': race_id, 'circuit_id': CIRCUITS[c], 'season': season, 'session_name': 'Qualifying',
                    'dry': True, 'reference_checked': True,
                    **{f'share_{cl}': v for cl, v in zip(CLASSES, shares[c] + rng.normal(0, 0.005, 5), strict=True)}})
        for t, team in enumerate(TEAMS):
            strengths.append({'race_id': race_id, 'season': season, 'constructor_id': team, 'date': date,
                              **dict(zip(CLASSES, truth[t] + rng.normal(0, 1.0, 5), strict=True))})
            fit = effect * float(truth[t] @ shares[c])
            target.append({'race_id': race_id, 'constructor_id': team, 'value': base[t] + fit + rng.normal(0, 0.1)})
    return pd.DataFrame(target), pd.DataFrame(strengths), pd.DataFrame(mix), pd.DataFrame(races)


def run(effect: float, seed: int = 0, per_season: int = 20) -> dict:
    target, strengths, mix, races = world(effect, seed, per_season)
    return pace_fit.evaluate(target, strengths, pace_fit.circuit_mixes(mix, SEASONS), races, SEASONS,
                             shuffles=100, draws=300)


def test_rolling_profile_weights_earlier_weekends_of_the_era_and_shrinks():
    before = pd.Timestamp('2024-06-01')
    rows = pd.DataFrame([
        {'constructor_id': 't', 'season': 2024, 'date': before - pd.Timedelta(days=180), **dict.fromkeys(CLASSES, 1.0)},
        {'constructor_id': 't', 'season': 2024, 'date': before, **dict.fromkeys(CLASSES, 50.0)},  # target weekend
        {'constructor_id': 't', 'season': 2021, 'date': before - pd.Timedelta(days=900),
         **dict.fromkeys(CLASSES, 50.0)},  # an earlier regulation era
        {'constructor_id': 'u', 'season': 2024, 'date': before - pd.Timedelta(days=10), **dict.fromkeys(CLASSES, 50.0)},
    ])
    profile, sessions = pace_fit.rolling_profile(rows, 't', before, 2024)
    assert sessions == 1
    assert profile == pytest.approx(np.full(len(CLASSES), 0.5 / (0.5 + pace_fit.PRIOR_SESSIONS)))


def test_a_circuit_mix_never_includes_the_predicted_weekend():
    mixes = pd.DataFrame({'race_id': ['a', 'a', 'b', 'z'], 'circuit_id': ['x', 'x', 'x', 'y'],
                          **{s: [0.9, 0.9, 0.1, 0.5] for s in pace_fit.SHARES}})
    look = pace_fit.mix_lookup(mixes)
    assert look('x', 'a') == pytest.approx(np.full(5, 0.1))
    assert look('x', 'b') == pytest.approx(np.full(5, 0.9))
    assert look('x', 'other') == pytest.approx(np.full(5, 0.9))
    assert look('y', 'z') is None and look('w', 'a') is None


def test_a_strength_dated_on_the_target_weekend_is_not_used():
    target, strengths, mix, races = world(effect=1.0)
    lookup = pace_fit.mix_lookup(pace_fit.circuit_mixes(mix, SEASONS))
    rows = pace_fit.prepare(target, strengths, lookup, races, SEASONS)
    last = rows[-1]
    spike = {'race_id': last['race_id'], 'season': last['season'], 'constructor_id': last['constructor_id'],
             'date': last['date'], **dict.fromkeys(CLASSES, 1e6)}
    again = pace_fit.prepare(target, pd.concat([strengths, pd.DataFrame([spike])]), lookup, races, SEASONS)
    same = next(r for r in again if (r['race_id'], r['constructor_id']) == (last['race_id'], last['constructor_id']))
    assert same['profile'] == pytest.approx(last['profile'])


def test_calibration_fits_on_earlier_races_only():
    rng = np.random.default_rng(1)
    frame = pd.DataFrame({'race_id': [f'r{i // 5:02d}' for i in range(60)],
                          'constructor_id': [f't{i % 5}' for i in range(60)],
                          'date': [pd.Timestamp('2024-01-01') + pd.Timedelta(days=7 * (i // 5)) for i in range(60)],
                          'predicted': rng.normal(size=60), 'actual': rng.normal(size=60)})
    before = pace_fit.calibrated(frame)
    changed = frame.assign(actual=np.where(frame['race_id'] == 'r11', frame['actual'] + 100, frame['actual']))
    after = pace_fit.calibrated(changed)
    assert before['race_id'].iloc[0] == 'r06'  # the first race with 30 earlier rows
    assert before['slope'].tolist() == after['slope'].tolist()  # r11 is last: no earlier slope sees it


def test_derangement_moves_every_circuit():
    rng = np.random.default_rng(0)
    for _ in range(20):
        swap = pace_fit.derangement(CIRCUITS, rng)
        assert sorted(swap.values()) == CIRCUITS and all(a != b for a, b in swap.items())


def test_a_planted_car_fit_passes():
    result = run(effect=1.0)
    assert result['passed'], result
    assert result['corr'] > 0.5 and abs(result['shuffled_median']) < 0.2


def test_a_target_unrelated_to_car_fit_fails():
    result = run(effect=0.0)
    assert not result['passed'], result
    assert abs(result['shuffled_median']) < 0.1


def test_a_car_fit_of_the_detectable_size_passes():
    result = run(effect=0.12)  # true correlation near 0.45: passed in 20 of 20 seeds with 57 races
    assert result['verdict'] == 'PASS', result


def test_too_few_races_is_inconclusive_not_fail():
    result = run(effect=0.0, per_season=8)
    assert result['races'] < pace_fit.MIN_RACES and result['verdict'] == 'INCONCLUSIVE', result
