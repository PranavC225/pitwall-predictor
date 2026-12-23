import numpy as np
import pandas as pd

from pitwall_model import sim_backtest

REALISTIC = {'stops': {'sim': 1.4, 'actual': 1.3}, 'neutral': {'sim': 1.0, 'actual': 1.1},
             'dnf': {'sim': 1.5, 'actual': 1.8}, 'position_change': {'sim': 2.5, 'actual': 3.0}}


def predictions(races: int = 60, sharp: dict[str, float] | None = None, seed: int = 0) -> pd.DataFrame:
    """Ten drivers a race, driver 0 always wins; each arm puts `sharp` of its win odds on driver 0."""
    rng = np.random.default_rng(seed)
    sharp = sharp or {}
    rows = []
    for r in range(races):
        for d in range(10):
            row = {'race_id': f'r{r:03d}', 'driver_id': f'd{d}', 'win': float(d == 0), 'podium': float(d < 3)}
            for arm, s in sharp.items():
                s = float(np.clip(s + rng.normal(0, 0.02), 0.01, 0.99))
                row[f'p_win_{arm}'] = s if d == 0 else (1 - s) / 9
                row[f'p_podium_{arm}'] = 0.3
            rows.append(row)
    return pd.DataFrame(rows)


def test_the_simulator_replaces_r3_only_when_clearly_better_and_realistic():
    frame = predictions(sharp={'sim': 0.6, 'model': 0.3})
    got = sim_backtest.decision({'post_quali': frame}, REALISTIC)[0]
    assert got['beats'] and got['replaces_r3']
    off = REALISTIC | {'stops': {'sim': 2.0, 'actual': 1.3}}
    assert not sim_backtest.decision({'post_quali': frame}, off)[0]['replaces_r3']


def test_no_difference_keeps_r3():
    frame = predictions(sharp={'sim': 0.4, 'model': 0.4})
    assert not sim_backtest.decision({'race_week': frame}, REALISTIC)[0]['replaces_r3']


def test_season_start_must_also_beat_championship_order():
    frame = predictions(sharp={'sim': 0.5, 'model': 0.3, 'champ': 0.7})
    got = sim_backtest.decision({'season_start': frame}, REALISTIC)[0]
    assert got['against']['model']['ci_high'] < 0 and not got['replaces_r3']
