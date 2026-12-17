"""Walk-forward backtest: for each race of a season, train on every earlier race and predict that one."""

from __future__ import annotations

import json
import warnings
from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

from .features import FEATURES, era

LOG_LOSS_MIN = 1e-6  # as in src/lib/model.ts
ERA_WEIGHTS = (1.0, 0.3, 0.1)  # target season's era, one era back, two eras back
ERA_INDEX = {2018: 0, 2022: 1, 2026: 2}
ALPHA = 10.0  # L2 strength (alpha = 1/C in scikit-learn 1.10)
CALIBRATION_EDGES = (0.0, 0.02, 0.05, 0.1, 0.2, 0.35, 0.5, 0.7, 0.9, 1.0)

Predictor = Callable[[pd.DataFrame, pd.DataFrame, list[str], str, np.ndarray], np.ndarray]


def era_weight(season: int, target: int = 2026) -> float:
    """Spec weights relative to the target season: with target 2026, 1.0 for 2026, 0.3 for 2022-25, 0.1 before."""
    back = max(ERA_INDEX[era(target)] - ERA_INDEX[era(season)], 0)
    return ERA_WEIGHTS[min(back, 2)]


def _bounded_scale(p: np.ndarray, total: float, lo: np.ndarray, hi: float) -> np.ndarray:
    """Scales p to sum to total with lo <= p <= hi, fixing entries that hit a bound and rescaling the rest."""
    p = np.clip(np.asarray(p, dtype=float), lo, hi)
    fixed = np.zeros(len(p), dtype=bool)
    for _ in range(len(p) + 1):
        free_sum = p[~fixed].sum()
        target = total - p[fixed].sum()
        if free_sum <= 0:
            p[~fixed] = target / max(int((~fixed).sum()), 1)
        else:
            p[~fixed] *= target / free_sum
        over, under = (p > hi) & ~fixed, (p < lo) & ~fixed
        if not (over.any() or under.any()):
            break
        p[over], p[under] = hi, lo[under]
        fixed |= over | under
    return p


def normalise_win(p: np.ndarray) -> np.ndarray:
    return _bounded_scale(p, 1.0, np.zeros(len(p)), 1.0)


def normalise_podium(p: np.ndarray, floor: np.ndarray | None = None) -> np.ndarray:
    """Sums to 3, each in [floor, 1]; floor is the driver's win odds, so podium odds never fall below them."""
    floor = np.zeros(len(p)) if floor is None else np.asarray(floor, dtype=float)
    return _bounded_scale(np.maximum(p, floor), min(3.0, float(len(p))), floor, 1.0)


def brier(p: np.ndarray, y: np.ndarray) -> float:
    return float(np.mean((np.asarray(p, dtype=float) - np.asarray(y, dtype=float)) ** 2))


def log_loss(p: np.ndarray, y: np.ndarray) -> float:
    p = np.clip(np.asarray(p, dtype=float), LOG_LOSS_MIN, 1 - LOG_LOSS_MIN)
    y = (np.asarray(y) > 0).astype(float)
    return float(-np.mean(y * np.log(p) + (1 - y) * np.log(1 - p)))


def favourite_rate(predictions: pd.DataFrame, p: str, y: str) -> float:
    """Share of races the favourite won; drivers tied for the top odds count as an even pick between them."""
    top = predictions[predictions[p] == predictions.groupby('race_id')[p].transform('max')]
    return float(top.groupby('race_id')[y].mean().mean())


def calibration(p: np.ndarray, y: np.ndarray) -> pd.DataFrame:
    frame = pd.DataFrame({'p': np.asarray(p, dtype=float), 'y': np.asarray(y, dtype=float)})
    frame['bin'] = pd.cut(frame['p'], CALIBRATION_EDGES, include_lowest=True)
    table = frame.groupby('bin', observed=True).agg(n=('y', 'size'), mean_predicted=('p', 'mean'),
                                                    observed=('y', 'mean'))
    table = table.reset_index()
    table['bin'] = table['bin'].astype(str)
    return table


def ece(p: np.ndarray, y: np.ndarray) -> float:
    """Expected calibration error: |mean predicted - observed| per calibration bin, weighted by bin size."""
    table = calibration(p, y)
    return float(np.average((table['mean_predicted'] - table['observed']).abs(), weights=table['n']))


class SlotBaseline:
    """Historical win and podium rate per slot of an order (grid slot, or championship position before the
    race), smoothed toward the overall rate and normalised per race. Spec: Grid baseline."""

    def __init__(self, column: str = 'grid', strength: float = 2.0) -> None:
        self.column = column
        self.strength = strength

    def fit(self, train: pd.DataFrame) -> SlotBaseline:
        rows = train.dropna(subset=[self.column])
        self.slots = rows.groupby(self.column).agg(n=('win', 'size'), wins=('win', 'sum'),
                                                   podiums=('podium', 'sum'))
        self.prior = {'wins': float(rows['win'].mean()), 'podiums': float(rows['podium'].mean())}
        return self

    def _rate(self, grid: float, column: str) -> float:
        # An unseen slot pools every slot at or behind it.
        slots = self.slots.loc[[grid]] if grid in self.slots.index else self.slots[self.slots.index >= grid]
        prior = self.prior[column]
        return (float(slots[column].sum()) + self.strength * prior) / (float(slots['n'].sum()) + self.strength)

    def predict(self, grid: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        grid = grid.astype(float)
        grid = np.where(np.isnan(grid), float(len(grid)), grid)
        win = normalise_win(np.array([self._rate(g, 'wins') for g in grid]))
        podium = np.array([self._rate(g, 'podiums') for g in grid])
        return win, normalise_podium(podium, floor=win)


GridBaseline = SlotBaseline
BASELINES = {'post_quali': ('grid', 'grid'), 'race_week': ('champ', 'champ_position'),
             'pre_season': ('champ', 'champ_position')}


def logistic(train: pd.DataFrame, test: pd.DataFrame, columns: list[str], target: str,
             weights: np.ndarray) -> np.ndarray:
    """L2 logistic regression; imputation and missing-value indicators are fitted on training rows only."""
    if train[target].nunique() < 2:
        return np.full(len(test), float(train[target].mean()) if len(train) else 0.5)
    model = make_pipeline(SimpleImputer(strategy='median', add_indicator=True), StandardScaler(),
                          LogisticRegression(alpha=ALPHA, max_iter=2000))
    with warnings.catch_warnings():
        # A feature with no value yet in training (e.g. OpenF1 features before the first 2023 race) is dropped.
        warnings.filterwarnings('ignore', message='Skipping features without any observed values')
        model.fit(train[columns], train[target], logisticregression__sample_weight=weights)
        return model.predict_proba(test[columns])[:, 1]


LGBM_PARAMS = {'n_estimators': 300, 'learning_rate': 0.03, 'num_leaves': 7, 'min_child_samples': 40,
               'subsample': 0.8, 'subsample_freq': 1, 'colsample_bytree': 0.8, 'reg_lambda': 1.0,
               'random_state': 0, 'verbose': -1}


def lightgbm(train: pd.DataFrame, test: pd.DataFrame, columns: list[str], target: str,
             weights: np.ndarray) -> np.ndarray:
    """Small gradient-boosted trees with fixed settings; LightGBM handles NaN itself."""
    from lightgbm import LGBMClassifier

    if train[target].nunique() < 2:
        return np.full(len(test), float(train[target].mean()) if len(train) else 0.5)
    model = LGBMClassifier(**LGBM_PARAMS)
    model.fit(train[columns].astype(float), train[target], sample_weight=weights)
    return model.predict_proba(test[columns].astype(float))[:, 1]


def walk_forward(table: pd.DataFrame, labels: pd.DataFrame, stage: str, seasons: list[int],
                 predictors: dict[str, tuple[Predictor, list[str]]] | None = None) -> pd.DataFrame:
    """One row per driver of every race in the seasons, each race trained on every earlier race. Odds come from
    each predictor (name: (function, feature columns); default 'model', the logistic regression on the current
    round's features), the stage's baseline (grid after qualifying, championship order before) and uniform 1/N."""
    predictors = predictors or {'model': (logistic, FEATURES[stage])}
    baseline, order_column = BASELINES[stage]
    data = table.merge(labels[['race_id', 'driver_id', 'win', 'podium']], on=['race_id', 'driver_id'], how='left')
    data = data.dropna(subset=['win'])
    parts = []
    for race_id in data.loc[data['season'].isin(seasons)].sort_values('date')['race_id'].unique():
        test = data[data['race_id'] == race_id].copy()
        train = data[data['date'] < test['date'].iloc[0]]
        season = int(test['season'].iloc[0])
        weights = train['season'].map(lambda s: era_weight(int(s), season)).to_numpy(dtype=float)
        for name, (predictor, columns) in predictors.items():
            test[f'p_win_{name}'] = normalise_win(predictor(train, test, columns, 'win', weights))
            test[f'p_podium_{name}'] = normalise_podium(predictor(train, test, columns, 'podium', weights),
                                                        floor=test[f'p_win_{name}'].to_numpy())
        base_win, base_podium = SlotBaseline(order_column).fit(train).predict(test[order_column].to_numpy())
        test[f'p_win_{baseline}'], test[f'p_podium_{baseline}'] = base_win, base_podium
        test['p_win_uniform'] = 1.0 / len(test)
        test['p_podium_uniform'] = min(3.0, len(test)) / len(test)
        test['train_max_date'] = train['date'].max()
        test['train_races'] = train['race_id'].nunique()
        parts.append(test)
    return pd.concat(parts, ignore_index=True)


def competitors(predictions: pd.DataFrame) -> list[str]:
    return [c.removeprefix('p_win_') for c in predictions.columns if c.startswith('p_win_')]


def per_race_scores(predictions: pd.DataFrame, competitor: str) -> pd.DataFrame:
    rows = []
    for race_id, race in predictions.groupby('race_id', sort=False):
        p_win, p_podium = race[f'p_win_{competitor}'], race[f'p_podium_{competitor}']
        rows.append({'race_id': race_id, 'brier_win': brier(p_win, race['win']),
                     'brier_podium': brier(p_podium, race['podium']),
                     'log_loss_win': log_loss(p_win, race['win']),
                     'log_loss_podium': log_loss(p_podium, race['podium'])})
    return pd.DataFrame(rows)


def summary(predictions: pd.DataFrame) -> pd.DataFrame:
    """Mean of per-race scores (the app scores each race), calibration error, and the favourite's average win
    odds against how often the favourite won."""
    rows = []
    for competitor in competitors(predictions):
        scores = per_race_scores(predictions, competitor)
        p_win, p_podium = predictions[f'p_win_{competitor}'], predictions[f'p_podium_{competitor}']
        top = predictions.groupby('race_id')[f'p_win_{competitor}'].max()
        rows.append({'competitor': competitor, **scores.drop(columns='race_id').mean().to_dict(),
                     'ece_win': ece(p_win, predictions['win']), 'ece_podium': ece(p_podium, predictions['podium']),
                     'favourite_given': float(top.mean()),
                     'favourite_won': favourite_rate(predictions, f'p_win_{competitor}', 'win'),
                     'races': len(scores)})
    return pd.DataFrame(rows)


def read_rounds(path: Path) -> list[dict[str, Any]]:
    return json.loads(path.read_text()) if path.exists() else []


def append_round(path: Path, entry: dict[str, Any]) -> None:
    """Adds a feature round's scores to the log. A round is scored on the test season once: never again."""
    rounds = read_rounds(path)
    if any(r['round'] == entry['round'] for r in rounds):
        raise ValueError(f"round {entry['round']} was already scored on the test season")
    path.write_text(json.dumps([*rounds, entry], indent=1) + '\n')


def paired(predictions: pd.DataFrame, a: str, b: str, metric: str, seed: int = 0,
           draws: int = 5000) -> dict[str, float]:
    """Per-race difference a - b (negative: a better), races a wins, and a 95% bootstrap interval over races."""
    diff = (per_race_scores(predictions, a)[metric] - per_race_scores(predictions, b)[metric]).to_numpy()
    rng = np.random.default_rng(seed)
    means = rng.choice(diff, size=(draws, len(diff))).mean(axis=1)
    return {'mean_diff': float(diff.mean()), 'a_better': int((diff < 0).sum()), 'races': len(diff),
            'ci_low': float(np.quantile(means, 0.025)), 'ci_high': float(np.quantile(means, 0.975))}
