"""Walk-forward backtest: for each race of a season, train on every earlier race and predict that one."""

from __future__ import annotations

import json
import warnings
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from scipy.optimize import minimize_scalar
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import Pipeline, make_pipeline
from sklearn.preprocessing import StandardScaler

from .features import CURRENT_ROUND, FEATURES, ROOKIE_DEFAULTS, era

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


PODIUM_BOUNDS = (1e-12, 1.0 - 1e-12)  # podium odds stay strictly inside (0, 1)
WIN_FLOOR = 1e-9


def normalise_podium(p: np.ndarray, floor: np.ndarray | None = None) -> np.ndarray:
    """The 'rescale' podium method (rounds r0 and r1, and the baselines): scales separate podium odds to sum to
    3, each between the driver's win odds and just under 1."""
    floor = np.zeros(len(p)) if floor is None else np.asarray(floor, dtype=float)
    return _bounded_scale(np.maximum(p, floor), min(3.0, float(len(p))), floor, PODIUM_BOUNDS[1])


def harville(p_win: np.ndarray, lam: float = 1.0) -> np.ndarray:
    """Podium odds from win odds by a Plackett-Luce (Harville) race order: first place is drawn by the win odds,
    second and third by p**lam among the drivers left (lam = 1 is plain Harville; lam < 1 gives favourites fewer
    second and third places). Sums to 3, each at least the win odds."""
    p = np.clip(np.asarray(p_win, dtype=float), WIN_FLOOR, None)
    p = p / p.sum()
    n = len(p)
    if n <= 3:
        return np.ones(n)
    s = p ** lam
    s = s / s.sum()
    with np.errstate(divide='ignore', invalid='ignore'):
        first_second = p[:, None] * s[None, :] / (1.0 - s[:, None])  # [i, j]: i first, j second
        np.fill_diagonal(first_second, 0.0)
        left = 1.0 - s[:, None] - s[None, :]
        third = first_second[:, :, None] * s[None, None, :] / left[:, :, None]  # [i, j, k]: k third
    idx = np.arange(n)
    third[idx, :, idx] = 0.0
    third[:, idx, idx] = 0.0
    third = np.nan_to_num(third, nan=0.0, posinf=0.0, neginf=0.0)
    podium = p + first_second.sum(axis=0) + third.sum(axis=(0, 1))
    return np.clip(podium, *PODIUM_BOUNDS)


def logit_shift(raw: np.ndarray, p_win: np.ndarray) -> np.ndarray:
    """Podium odds from a separate podium model: one shift c of every driver's log-odds per race, chosen so the
    odds sum to 3, with each at least the driver's win odds. Keeps the model's order and stays inside (0, 1)."""
    lo, hi = PODIUM_BOUNDS
    n = len(raw)
    if n <= 3:
        return np.full(n, hi)
    z = np.log(np.clip(raw, lo, hi)) - np.log1p(-np.clip(raw, lo, hi))
    floor = np.clip(np.asarray(p_win, dtype=float), lo, hi)

    def podium(c: float) -> np.ndarray:
        return np.clip(np.maximum(1.0 / (1.0 + np.exp(-(z + c))), floor), lo, hi)

    a, b = -60.0, 60.0
    for _ in range(200):
        mid = (a + b) / 2
        a, b = (mid, b) if podium(mid).sum() < 3.0 else (a, mid)
    return podium((a + b) / 2)


def temperature(p_win: np.ndarray, a: float) -> np.ndarray:
    """Per-race temperature: p ** a, renormalised. a > 1 sharpens, a < 1 softens."""
    q = np.clip(np.asarray(p_win, dtype=float), WIN_FLOOR, None) ** a
    return q / q.sum()


def prepare(frame: pd.DataFrame, settings: Settings) -> pd.DataFrame:
    """Season-start handling, row by row (so nothing is learned from other rows): a rookie's undefined driver
    features take ROOKIE_DEFAULTS, and at a season opener the current-season DNF rate takes last season's."""
    if not settings.season_start:
        return frame
    out = frame.copy()
    rookie = out['is_rookie'] == 1
    for column, value in ROOKIE_DEFAULTS.items():
        if column in out:
            out.loc[rookie & out[column].isna(), column] = value
    opener = (out['is_season_start'] == 1) & out['team_dnf_rate_season'].isna()
    out.loc[opener, 'team_dnf_rate_season'] = out.loc[opener, 'team_dnf_rate_last_season']
    return out


def known_columns(train: pd.DataFrame, columns: list[str], min_races: int | None) -> list[str]:
    """The columns known for at least one driver in at least min_races training races (all when off). A feature
    known in a handful of races gets a near-zero spread in the scaler, so a real test value lands far off scale."""
    if min_races is None:
        return columns
    races = train[columns].notna().groupby(train['race_id']).any().sum()
    return [c for c in columns if races[c] >= min_races]


def season_weights(train: pd.DataFrame, season: int, decay: float | None) -> np.ndarray:
    """Within-season recency: once k races of the predicted season are in the training rows, rows of earlier
    seasons weigh decay**k and this season's rows 1, so this season counts more as it goes on (all 1 when off)."""
    if decay is None:
        return np.ones(len(train))
    current = (train['season'] == season).to_numpy()
    k = train.loc[current, 'race_id'].nunique()
    return np.where(current, 1.0, decay ** k)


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


def logistic_model(train: pd.DataFrame, columns: list[str], target: str, weights: np.ndarray) -> Pipeline:
    """The fitted L2 logistic regression; imputation and missing-value indicators are fitted on training rows
    only. Its steps: simpleimputer, standardscaler, logisticregression."""
    model = make_pipeline(SimpleImputer(strategy='median', add_indicator=True), StandardScaler(),
                          LogisticRegression(alpha=ALPHA, max_iter=2000))
    with warnings.catch_warnings():
        # A feature with no value yet in training (e.g. OpenF1 features before the first 2023 race) is dropped.
        warnings.filterwarnings('ignore', message='Skipping features without any observed values')
        return model.fit(train[columns], train[target], logisticregression__sample_weight=weights)


def logistic(train: pd.DataFrame, test: pd.DataFrame, columns: list[str], target: str,
             weights: np.ndarray) -> np.ndarray:
    if train[target].nunique() < 2:
        return np.full(len(test), float(train[target].mean()) if len(train) else 0.5)
    model = logistic_model(train, columns, target, weights)
    with warnings.catch_warnings():
        warnings.filterwarnings('ignore', message='Skipping features without any observed values')
        return model.predict_proba(test[columns])[:, 1]


@dataclass(frozen=True)
class Settings:
    """Model settings of a feature round, besides its features."""
    podium: str = 'rescale'  # 'rescale' (r0, r1), 'harville' (from the win odds) or 'logit' (podium model)
    lam: float = 1.0  # Harville discount for second and third place
    season_decay: float | None = None  # within-season recency, on top of the era weights (season_weights)
    calibrate: bool = False  # per-race temperature on the win odds, fitted on the development set
    season_start: bool = False  # rookie defaults and last-season fallbacks (prepare), from round r3
    min_known_races: int | None = None  # coverage guard: a feature enters the fit once known in this many races


@dataclass(frozen=True)
class Spec:
    fn: Predictor
    columns: list[str]
    settings: Settings = field(default_factory=Settings)


CALIBRATION_MIN_RACES = 10
# Settings per feature round; r2's are chosen on the development set (see reports/tuning_r2.json).
SETTINGS = {'r0': Settings(), 'r1': Settings(), 'r2': Settings(podium='logit', season_decay=0.97),
            'r3': Settings(podium='logit', season_decay=0.97, season_start=True)}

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


def fit_predict(train: pd.DataFrame, test: pd.DataFrame, spec: Spec,
                weights: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray | None]:
    """One race's win odds (sum 1), podium odds (sum 3) and raw podium odds (None for Harville) from a predictor
    trained on the given rows: the step the backtest and a real prediction share."""
    settings = spec.settings
    train, test = prepare(train, settings), prepare(test, settings)
    columns = known_columns(train, spec.columns, settings.min_known_races)
    w = weights * season_weights(train, int(test['season'].iloc[0]), settings.season_decay)

    def predict(target: str) -> np.ndarray:
        if not columns:  # no feature has enough history yet: the training base rate
            return np.full(len(test), float(np.average(train[target], weights=w)))
        return spec.fn(train, test, columns, target, w)

    p_win = normalise_win(predict('win'))
    if settings.podium == 'harville':
        return p_win, harville(p_win, settings.lam), None
    raw = predict('podium')
    podium = logit_shift(raw, p_win) if settings.podium == 'logit' else normalise_podium(raw, floor=p_win)
    return p_win, podium, raw


def walk_forward(table: pd.DataFrame, labels: pd.DataFrame, stage: str, seasons: list[int],
                 predictors: dict[str, Spec] | None = None, races: list[str] | None = None) -> pd.DataFrame:
    """One row per driver of every race in the seasons, each race trained on every earlier race. Odds come from
    each predictor (default 'model': the logistic regression with the current round's features and settings),
    the stage's baseline (grid after qualifying, championship order before) and uniform 1/N. Calibration is a
    separate step (calibrate_prequential, apply_temperature): it needs predictions of other races."""
    predictors = predictors or {'model': Spec(logistic, FEATURES[stage], SETTINGS[CURRENT_ROUND])}
    baseline, order_column = BASELINES[stage]
    data = table.merge(labels[['race_id', 'driver_id', 'win', 'podium']], on=['race_id', 'driver_id'], how='left')
    data = data.dropna(subset=['win'])
    parts = []
    chosen = data[data['season'].isin(seasons) & (data['race_id'].isin(races) if races is not None else True)]
    for race_id in chosen.sort_values('date')['race_id'].unique():
        test = data[data['race_id'] == race_id].copy()
        train = data[data['date'] < test['date'].iloc[0]]
        season = int(test['season'].iloc[0])
        weights = train['season'].map(lambda s: era_weight(int(s), season)).to_numpy(dtype=float)
        for name, spec in predictors.items():
            p_win, p_podium, raw = fit_predict(train, test, spec, weights)
            test[f'p_win_{name}'], test[f'p_podium_{name}'] = p_win, p_podium
            if raw is not None:
                test[f'raw_podium_{name}'] = raw
        base_win, base_podium = SlotBaseline(order_column).fit(train).predict(test[order_column].to_numpy())
        test[f'p_win_{baseline}'], test[f'p_podium_{baseline}'] = base_win, base_podium
        test['p_win_uniform'] = 1.0 / len(test)
        test['p_podium_uniform'] = min(3.0, len(test)) / len(test)
        test['train_max_date'] = train['date'].max()
        test['train_races'] = train['race_id'].nunique()
        parts.append(test)
    return pd.concat(parts, ignore_index=True)


def fit_temperature(predictions: pd.DataFrame, column: str) -> float:
    """The per-race temperature a that minimises the win log-loss of these predictions."""
    races = [(g[column].to_numpy(dtype=float), g['win'].to_numpy(dtype=float))
             for _, g in predictions.groupby('race_id', sort=False)]

    def loss(a: float) -> float:
        return float(np.mean([log_loss(temperature(p, a), y) for p, y in races]))

    return float(minimize_scalar(loss, bounds=(0.2, 5.0), method='bounded').x)


def apply_temperature(predictions: pd.DataFrame, name: str, a: float, settings: Settings) -> pd.DataFrame:
    """Recomputes a competitor's win odds with temperature a, then its podium odds by the round's method."""
    out = predictions.copy()
    for _, race in out.groupby('race_id', sort=False):
        p_win = temperature(race[f'p_win_{name}'].to_numpy(), a)
        out.loc[race.index, f'p_win_{name}'] = p_win
        if settings.podium == 'harville':
            podium = harville(p_win, settings.lam)
        elif settings.podium == 'logit':
            podium = logit_shift(race[f'raw_podium_{name}'].to_numpy(), p_win)
        else:
            podium = normalise_podium(race[f'raw_podium_{name}'].to_numpy(), floor=p_win)
        out.loc[race.index, f'p_podium_{name}'] = podium
    return out


def calibrate_prequential(predictions: pd.DataFrame, name: str, settings: Settings,
                          min_races: int = CALIBRATION_MIN_RACES) -> tuple[pd.DataFrame, list[float]]:
    """Calibrates each race with a temperature fitted on the predictions of earlier races only (none for the
    first min_races), so calibrated scores on the development set stay out of sample."""
    out = predictions.copy()
    order = out.drop_duplicates('race_id').sort_values('date')['race_id'].tolist()
    factors = []
    for k, race_id in enumerate(order):
        a = 1.0 if k < min_races else fit_temperature(predictions[predictions['race_id'].isin(order[:k])],
                                                      f'p_win_{name}')
        factors.append(a)
        rows = out['race_id'] == race_id
        out.loc[rows] = apply_temperature(out.loc[rows], name, a, settings)
    return out, factors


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
