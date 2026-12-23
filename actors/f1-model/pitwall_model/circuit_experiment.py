"""Does the circuit change who is favourite, and is one model per circuit better than one model for all?

Arms, each run in the same walk-forward over the development seasons (2023-2025) with the r3 settings:
- A: r3, one global logistic regression (control).
- B: one global model with r3 plus circuit_fit.NEW_FEATURES; B_lgbm the same features in LightGBM.
- C: one model per circuit cluster (global model below C_MIN_RACES training races in the cluster).
- D: partial pooling: B's features shared by all circuits plus a copy per cluster with POOL_SCALE, so a cluster
  departs from the global model only as far as its own races support (penalty x 1 / POOL_SCALE^2 on the copies).
- E: one model per circuit (global model below E_MIN_RACES training races at the circuit).
- B_shuffled: B with the circuit profiles swapped between circuits. If it scores as well as B, the circuit signal
  is not real.
The test season (2026) is not read here: the winning arm is scored on it once, as a feature round.
"""

from __future__ import annotations

import warnings
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from sklearn.impute import SimpleImputer
from sklearn.linear_model import LogisticRegression
from sklearn.preprocessing import StandardScaler

from . import backtest, circuit_fit, features
from .backtest import Spec, lightgbm, logistic

C_MIN_RACES = 15
E_MIN_RACES = 3
POOL_SCALE = 0.5
SHUFFLE_SEED = 0
PACE_SHUFFLES = 5
ARMS = ['A', 'B', 'B_lgbm', 'C', 'D', 'E', 'B_shuffled']
SEASON_START_NOTE = (
    'Every race of each development season predicted before the season starts, the way the 2027 pre-season '
    'odds are made: history and training rows end at the season\'s first race, only the circuit changes from race '
    'to race. Here the odds spread is the circuit\'s effect alone. (In the walk-forward `pre_season` above, each '
    'race reads history up to its own date, so its odds also move with form.) This section was added after the '
    'first run, as a better measure of the spread; the decision rule is unchanged.')


def grouped(key: str, min_races: int) -> backtest.Predictor:
    """A logistic regression on the training rows of the test race's group only; the global one below min_races
    training races in the group or with one class only."""
    def predict(train: pd.DataFrame, test: pd.DataFrame, columns: list[str], target: str,
                weights: np.ndarray) -> np.ndarray:
        group = test[key].iloc[0]
        mask = (train[key] == group).to_numpy()
        sub = train[mask]
        if (key == 'cluster' and group < 0) or sub['race_id'].nunique() < min_races or sub[target].nunique() < 2:
            return logistic(train, test, columns, target, weights)
        return logistic(sub, test, columns, target, weights[mask])
    return predict


def pooled(key: str, scale: float) -> backtest.Predictor:
    """Shared coefficients plus a scaled copy of every standardised feature per group (frustratingly easy domain
    adaptation): with scale 0 it is the global model."""
    def predict(train: pd.DataFrame, test: pd.DataFrame, columns: list[str], target: str,
                weights: np.ndarray) -> np.ndarray:
        if train[target].nunique() < 2:
            return np.full(len(test), float(train[target].mean()))
        with warnings.catch_warnings():
            warnings.filterwarnings('ignore', message='Skipping features without any observed values')
            imputer = SimpleImputer(strategy='median', add_indicator=True).fit(train[columns])
            scaler = StandardScaler().fit(imputer.transform(train[columns]))
            z_train = scaler.transform(imputer.transform(train[columns]))
            z_test = scaler.transform(imputer.transform(test[columns]))
        groups = sorted(g for g in train[key].unique() if g >= 0)

        def augment(z: np.ndarray, g: np.ndarray) -> np.ndarray:
            return np.hstack([z] + [z * (g == k)[:, None] * scale for k in groups])

        model = LogisticRegression(alpha=backtest.ALPHA, max_iter=4000)
        model.fit(augment(z_train, train[key].to_numpy()), train[target], sample_weight=weights)
        return model.predict_proba(augment(z_test, test[key].to_numpy()))[:, 1]
    return predict


def arms(stage: str) -> dict[str, Spec]:
    settings = backtest.SETTINGS['r3']
    base = features.ROUNDS['r3'][stage]
    wide = base + circuit_fit.NEW_FEATURES
    return {'A': Spec(logistic, base, settings), 'B': Spec(logistic, wide, settings),
            'B_lgbm': Spec(lightgbm, wide, settings), 'C': Spec(grouped('cluster', C_MIN_RACES), wide, settings),
            'D': Spec(pooled('cluster', POOL_SCALE), wide, settings),
            'E': Spec(grouped('circuit_id', E_MIN_RACES), wide, settings)}


def shuffled(profiles: pd.DataFrame, seed: int = SHUFFLE_SEED) -> pd.DataFrame:
    """The same profiles given to other circuits: a permutation with no circuit keeping its own."""
    rng = np.random.default_rng(seed)
    n = len(profiles)
    while True:
        order = rng.permutation(n)
        if not (order == np.arange(n)).any():
            break
    out = profiles.copy()
    out[circuit_fit.PROFILE] = profiles[circuit_fit.PROFILE].to_numpy()[order]
    return out


def run(out: Path, tracks: Path, tables: dict[str, pd.DataFrame], labels: pd.DataFrame,
        seasons: list[int]) -> dict[str, Any]:
    profiles = circuit_fit.circuit_profiles(out, tracks)
    groups = circuit_fit.clusters(profiles)
    fit = circuit_fit.Fit(out, features.History(out, '9999-12-31'))
    rows = tables['pre_season']
    extra = circuit_fit.fit_features(fit, rows, profiles, circuit_fit.similarity(profiles))
    fake = shuffled(profiles)
    extra_fake = circuit_fit.fit_features(fit, rows, fake, circuit_fit.similarity(fake))
    real = circuit_fit.with_fit(tables, extra, groups)
    swapped = circuit_fit.with_fit(tables, extra_fake, groups)

    predictions = {}
    for stage in features.STAGES:
        main = backtest.walk_forward(real[stage], labels, stage, seasons, arms(stage))
        fake_run = backtest.walk_forward(swapped[stage], labels, stage, seasons, {'B_shuffled': arms(stage)['B']})
        main = main.merge(fake_run[['race_id', 'driver_id', 'p_win_B_shuffled', 'p_podium_B_shuffled']],
                          on=['race_id', 'driver_id'])
        predictions[stage] = main
        print(f'circuits: {stage} done ({main["race_id"].nunique()} races)')

    start = season_start_rows(out, tables, seasons)
    start_real = circuit_fit.with_fit({'s': start}, circuit_fit.fit_features(
        fit, start, profiles, circuit_fit.similarity(profiles)), groups)['s']
    start_fake = circuit_fit.with_fit({'s': start}, circuit_fit.fit_features(
        fit, start, fake, circuit_fit.similarity(fake)), groups)['s']
    main = season_start_walk(real['pre_season'], start_real, labels, arms('pre_season'))
    fake_run = season_start_walk(swapped['pre_season'], start_fake, labels, {'B_shuffled': arms('pre_season')['B']})
    predictions['season_start'] = main.merge(
        fake_run[['race_id', 'driver_id', 'p_win_B_shuffled', 'p_podium_B_shuffled']], on=['race_id', 'driver_id'])
    print(f'circuits: season_start done ({main["race_id"].nunique()} races)')
    pace = pace_check(fit, features.History(out, '9999-12-31'), tables['pre_season'], profiles, seasons)
    return {'profiles': profiles.assign(cluster=profiles['circuit_id'].map(groups.to_dict())),
            'extra': extra, 'predictions': predictions, 'pace': pace}


def pace_check(fit: circuit_fit.Fit, history: features.History, rows: pd.DataFrame, profiles: pd.DataFrame,
               seasons: list[int], shuffles: int = PACE_SHUFFLES, draws: int = 500) -> list[dict[str, Any]]:
    """Is circuit fit visible in pace, where each race gives every team's gap and not one winner? Correlation of
    team_fit_quali with the team's qualifying gap at the race minus its recent average (team_quali_gap_pct), with a
    95% bootstrap interval over races, for the real profiles and for shuffled ones."""
    rows = rows[rows['season'].isin(seasons)]
    actual = history.quali_gap[['race_id', 'constructor_id', 'value']].rename(columns={'value': 'gap'})
    rng = np.random.default_rng(0)
    out = []
    for name, p in [('real', profiles)] + [(f'shuffled {k}', shuffled(profiles, k)) for k in range(shuffles)]:
        x = circuit_fit.fit_features(fit, rows, p, circuit_fit.similarity(p)).merge(
            rows[['race_id', 'driver_id', 'constructor_id', 'team_quali_gap_pct']], on=['race_id', 'driver_id'])
        t = x.drop_duplicates(['race_id', 'constructor_id']).merge(actual, on=['race_id', 'constructor_id'])
        t = t.dropna(subset=['gap', 'team_fit_quali', 'team_quali_gap_pct']).reset_index(drop=True)
        resid = t['gap'] - t['team_quali_gap_pct']
        by_race = [g.index.to_numpy() for _, g in t.groupby('race_id')]
        boot = []
        for _ in range(draws):
            idx = np.concatenate([by_race[i] for i in rng.integers(len(by_race), size=len(by_race))])
            boot.append(np.corrcoef(t.loc[idx, 'team_fit_quali'], resid.loc[idx])[0, 1])
        out.append({'profiles': name, 'corr': float(np.corrcoef(t['team_fit_quali'], resid)[0, 1]),
                    'ci_low': float(np.quantile(boot, 0.025)), 'ci_high': float(np.quantile(boot, 0.975)),
                    'team_races': len(t)})
    return out


def decision(predictions: dict[str, pd.DataFrame]) -> str:
    """The decision rule applied: the first arm in order that passes, or none."""
    def beats_a(arm: str) -> bool:
        return all(backtest.paired(predictions[s], arm, 'A', 'brier_win')['ci_high'] < 0
                   for s in ('pre_season', 'race_week'))
    shuffle_ok = all(backtest.paired(predictions[s], 'B', 'B_shuffled', 'brier_win')['ci_high'] < 0
                     for s in ('pre_season', 'race_week'))
    for arm in ('B', 'D', 'C', 'E'):
        if beats_a(arm) and shuffle_ok:
            return f'**Outcome.** Arm {arm} passes; it is the candidate to score once on 2026.'
    return ('**Outcome.** No arm passes: none beats A with the interval below 0 at both stages. r3 stays, and '
            'nothing is scored on 2026.')


def season_start_rows(out: Path, tables: dict[str, pd.DataFrame], seasons: list[int]) -> pd.DataFrame:
    """Every race of the seasons as predicted before the season's first race, the way the 2027 pre-season odds
    are made: pre_season features with history cut at the season's start, at the race's own circuit. In the
    walk-forward, pre_season rows read history up to each race's date, so their odds also move with form."""
    everything = features.History(out, '9999-12-31')
    races = features.list_races(out)
    races = races[races['season'].isin(seasons) & races['race_id'].isin(set(tables['pre_season']['race_id']))]
    parts = []
    for season, season_races in races.groupby('season'):
        first = season_races['date'].min()
        for race in season_races.to_dict('records'):
            parts.append(features._compute(out, {**race, 'date': first}, ('pre_season',), everything)['pre_season'])
    return pd.concat(parts, ignore_index=True)


def season_start_walk(train_table: pd.DataFrame, start: pd.DataFrame, labels: pd.DataFrame,
                      predictors: dict[str, Spec]) -> pd.DataFrame:
    """Each season-start row scored by models trained on every race before the season, with the
    championship-order baseline and uniform odds as in backtest.walk_forward."""
    keys, targets = ['race_id', 'driver_id'], labels[['race_id', 'driver_id', 'win', 'podium']]
    data = train_table.merge(targets, on=keys).dropna(subset=['win'])
    tests = start.merge(targets, on=keys).dropna(subset=['win'])
    parts = []
    for _, test in tests.groupby('race_id', sort=False):
        test = test.copy()
        train = data[data['date'] < test['date'].iloc[0]]
        season = int(test['season'].iloc[0])
        weights = train['season'].map(lambda s, target=season: backtest.era_weight(int(s), target)).to_numpy(dtype=float)
        for name, spec in predictors.items():
            p_win, p_podium, _ = backtest.fit_predict(train, test, spec, weights)
            test[f'p_win_{name}'], test[f'p_podium_{name}'] = p_win, p_podium
        base_win, base_podium = backtest.SlotBaseline('champ_position').fit(train).predict(
            test['champ_position'].to_numpy())
        test['p_win_champ'], test['p_podium_champ'] = base_win, base_podium
        test['p_win_uniform'] = 1.0 / len(test)
        test['p_podium_uniform'] = min(3.0, len(test)) / len(test)
        parts.append(test)
    return pd.concat(parts, ignore_index=True)


def spread(predictions: pd.DataFrame, competitor: str, min_mean: float = 0.05) -> float:
    """Mean over drivers (with average win odds above min_mean) of the standard deviation of their win odds
    across a season's races: how much the odds move from race to race."""
    p = predictions.assign(p=predictions[f'p_win_{competitor}'])
    per = p.groupby(['season', 'driver_id'])['p'].agg(['mean', 'std'])
    return float(per.loc[per['mean'] > min_mean, 'std'].mean())


def favourites(predictions: pd.DataFrame, competitor: str) -> float:
    """Distinct favourites per season, averaged over seasons."""
    col = f'p_win_{competitor}'
    top = predictions.loc[predictions.groupby('race_id')[col].idxmax(), ['season', 'driver_id']]
    return float(top.groupby('season')['driver_id'].nunique().mean())


def by_cluster(predictions: pd.DataFrame, competitor: str, control: str = 'A') -> dict[int, tuple[float, int]]:
    """Mean per-race Brier (win) difference competitor - control within each circuit cluster, and its races."""
    a = backtest.per_race_scores(predictions, competitor).set_index('race_id')['brier_win']
    b = backtest.per_race_scores(predictions, control).set_index('race_id')['brier_win']
    cluster = predictions.drop_duplicates('race_id').set_index('race_id')['cluster']
    diff = (a - b).groupby(cluster.reindex(a.index)).agg(['mean', 'size'])
    return {int(k): (float(v['mean']), int(v['size'])) for k, v in diff.iterrows()}


def render(result: dict[str, Any], seasons: list[int]) -> str:
    profiles = result['profiles']
    lines = [
        '# Circuit models', '',
        ('Generated by `python -m pitwall_model circuits` (`pitwall_model/circuit_experiment.py`). Development set '
        f'only ({seasons[0]}–{seasons[-1]}, walk-forward); the 2026 test season is not read.'), '',
        ('**Question.** Before qualifying, the r3 model gives each driver nearly the same odds at every circuit. '
        'Every track feature is the same for all drivers of a race, so after the odds are normalised per race it '
        'can raise or lower everyone together but cannot reorder them. Do features that combine the circuit '
        'with the car or the driver change that, and is one model per circuit better than one model for all?'), '',
        '## Arms', '',
        '| arm | model |', '| --- | --- |',
        '| A | r3, one global logistic regression (control) |',
        '| B | one global model: r3 plus the circuit-fit features |',
        "| B_lgbm | B's features in LightGBM |",
        f'| C | one model per circuit cluster (global below {C_MIN_RACES} training races in the cluster) |',
        (f'| D | partial pooling: shared coefficients plus a per-cluster copy scaled by {POOL_SCALE} '
        f'(penalty × {1 / POOL_SCALE ** 2:g}) |'),
        f'| E | one model per circuit (global below {E_MIN_RACES} training races at the circuit) |',
        '| B_shuffled | B with circuit profiles swapped between circuits: the shuffle test |', '',
        'Circuit-fit features (`pitwall_model/circuit_fit.py`), all differing within a race: '
        + ', '.join(f'`{c}`' for c in circuit_fit.NEW_FEATURES) + '. '
        f'Pre-registered settings, not tuned on results: kernel width {circuit_fit.BANDWIDTH}, prior '
        f'{circuit_fit.FIT_PRIOR:g} races, {circuit_fit.N_CLUSTERS} clusters, team half-life '
        f'{circuit_fit.TEAM_HALF_LIFE_DAYS:g} days, team fits within the regulation era only.', '',
        ('**Decision rule (fixed before the run).** Adopt the simplest arm (B, then D, then C, then E) that beats A '
        'on Brier (win) at `pre_season` and `race_week` with the 95% interval below 0, and that is better than its '
        'shuffled version. Only that arm is then scored on 2026, once.'), '',
        decision(result['predictions']), '',
        '## Circuit profiles', '',
        ('Standard deviations across circuits. Geometry from `data/tracks/`; mean speed is lap length over pole time '
        'and top speed the median qualifying speed-trap maximum, both z-scored within each season. Empty: not '
        'measured (no outline, or no OpenF1 data).'), '',
        '| circuit | cluster | turning /km | longest straight | mean speed | top speed |',
        '| --- | --- | --- | --- | --- | --- |',
    ]
    for r in profiles.sort_values(['cluster', 'circuit_id']).to_dict('records'):
        cells = ['' if pd.isna(r[c]) else f'{r[c]:+.2f}' for c in circuit_fit.PROFILE]
        lines.append(f"| {r['circuit_id']} | {r['cluster']} | " + ' | '.join(cells) + ' |')

    for stage, pred in result['predictions'].items():
        names = [a for a in ARMS if f'p_win_{a}' in pred] + [c for c in backtest.competitors(pred) if c not in ARMS]
        summary = backtest.summary(pred).set_index('competitor')
        note = [SEASON_START_NOTE, ''] if stage == 'season_start' else []
        lines += ['', f'## {stage}', '', *note,
                  ('| competitor | Brier win | Brier podium | log-loss win | favourite: given → won | odds spread '
                  '| favourites a season |'), '| --- | --- | --- | --- | --- | --- | --- |']
        for name in names:
            s = summary.loc[name]
            lines.append(f"| {name} | {s['brier_win']:.4f} | {s['brier_podium']:.4f} | {s['log_loss_win']:.4f} | "
                         f"{s['favourite_given']:.0%} → {s['favourite_won']:.0%} | {spread(pred, name):.3f} | "
                         f"{favourites(pred, name):.1f} |")
        lines += ['', 'Race by race against A (negative: better than A), with a 95% bootstrap interval:', '',
                  '| arm | Brier win | interval | races better | Brier podium | interval |',
                  '| --- | --- | --- | --- | --- | --- |']
        for name in [a for a in ARMS if a != 'A']:
            w = backtest.paired(pred, name, 'A', 'brier_win')
            p = backtest.paired(pred, name, 'A', 'brier_podium')
            lines.append(f"| {name} | {w['mean_diff']:+.4f} | [{w['ci_low']:+.4f}, {w['ci_high']:+.4f}] | "
                         f"{w['a_better']} of {w['races']} | {p['mean_diff']:+.4f} | "
                         f"[{p['ci_low']:+.4f}, {p['ci_high']:+.4f}] |")
        s = backtest.paired(pred, 'B', 'B_shuffled', 'brier_win')
        clusters = sorted(by_cluster(pred, 'B'))
        lines += ['', (f"Shuffle test: B − B_shuffled, Brier win {s['mean_diff']:+.4f} "
                      f"[{s['ci_low']:+.4f}, {s['ci_high']:+.4f}] (negative: the real profiles help)."), '',
                  'By circuit cluster, Brier win against A (mean per race, races):', '',
                  '| arm | ' + ' | '.join(f'cluster {k}' for k in clusters) + ' |',
                  '| --- |' + ' --- |' * len(clusters)]
        for name in ['B', 'C', 'D', 'E']:
            cells = by_cluster(pred, name)
            lines.append(f'| {name} | ' + ' | '.join(f'{cells[k][0]:+.4f} ({cells[k][1]})' for k in clusters) + ' |')
    lines += ['', '## Pace check', '',
              ('Each race has one winner but a qualifying gap for every team, so a circuit effect too small to '
               'move win odds measurably could still show in pace. Correlation of `team_fit_quali` with the '
               "team's qualifying gap at the race minus its recent average (negative: the fit points the right "
               'way), 95% bootstrap interval over races. If shuffled profiles give the same correlation, the fit '
               'measures something other than the circuit, such as a trend in the team\'s form.'), '',
              '| profiles | correlation | interval | team-races |', '| --- | --- | --- | --- |']
    lines += [f"| {r['profiles']} | {r['corr']:+.3f} | [{r['ci_low']:+.3f}, {r['ci_high']:+.3f}] | "
              f"{r['team_races']} |" for r in result['pace']]
    return '\n'.join(lines) + '\n'
