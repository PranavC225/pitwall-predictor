"""python -m pitwall_model: build features from the collector's data, run the walk-forward backtest on the
development set (2023-2025) and write the report.

python -m pitwall_model test --round r1 --commit <sha> scores the test season (2026) for a frozen feature round
and adds it to reports/rounds.json; it refuses a round already scored. Nothing is written to the app.
"""

from __future__ import annotations

import argparse
import json
import os
import time
from dataclasses import asdict, replace
from datetime import date
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from . import backtest, features, report

DEV_SEASONS = [2023, 2024, 2025]
TEST_SEASONS = [2026]


def load_features(out: Path, cache: Path, rebuild: bool) -> dict[str, pd.DataFrame]:
    paths = {stage: cache / f'{stage}.parquet' for stage in features.STAGES}
    if not rebuild and all(p.exists() for p in paths.values()):
        tables = {stage: pd.read_parquet(p) for stage, p in paths.items()}
        if all(set(features.stage_columns(s)) <= set(t.columns) for s, t in tables.items()):
            return tables
    started = time.monotonic()
    tables = features.feature_tables(out)
    cache.mkdir(parents=True, exist_ok=True)
    for stage, table in tables.items():
        table.to_parquet(paths[stage], index=False)
    print(f'features: {len(tables["post_quali"])} rows in {time.monotonic() - started:.0f} s')
    return tables


def predictors(round_name: str, stage: str, previous: bool) -> dict[str, backtest.Spec]:
    columns, settings = features.ROUNDS[round_name][stage], backtest.SETTINGS[round_name]
    chosen = {'model': backtest.Spec(backtest.logistic, columns, settings),
              'lightgbm': backtest.Spec(backtest.lightgbm, columns, settings)}
    names = list(features.ROUNDS)
    if previous and names.index(round_name) > 0:
        prev = names[names.index(round_name) - 1]
        chosen['model_prev'] = backtest.Spec(backtest.logistic, features.ROUNDS[prev][stage], backtest.SETTINGS[prev])
    return chosen


def run(tables: dict[str, pd.DataFrame], labels: pd.DataFrame, seasons: list[int], round_name: str,
        previous: bool, dev: dict[str, pd.DataFrame] | None = None) -> dict[str, pd.DataFrame]:
    """Walk-forward over the seasons. With calibration on, the model is calibrated prequentially on the
    development set, or, for the test season (dev given), with one temperature fitted on the dev predictions."""
    settings = backtest.SETTINGS[round_name]
    runs = {}
    for stage in features.STAGES:
        started = time.monotonic()
        predictions = backtest.walk_forward(tables[stage], labels, stage, seasons,
                                            predictors(round_name, stage, previous))
        if settings.calibrate:
            predictions['uncalibrated_win_model'] = predictions['p_win_model']
            if dev is None:
                predictions, _ = backtest.calibrate_prequential(predictions, 'model', settings)
            else:
                a = backtest.fit_temperature(dev[stage], 'uncalibrated_win_model')
                predictions = backtest.apply_temperature(predictions, 'model', a, settings)
                predictions.attrs['temperature'] = a
        runs[stage] = predictions
        print(f'{round_name} {stage} {seasons[0]}-{seasons[-1]}: {runs[stage].race_id.nunique()} races '
              f'in {time.monotonic() - started:.0f} s')
    return runs


TUNING = {'lam': [1.0, 0.85, 0.7], 'half_life_days': [None, 1460.0, 730.0, 365.0]}


def _pooled(runs: dict[str, pd.DataFrame]) -> dict[str, Any]:
    per_stage = {stage: backtest.summary(p).set_index('competitor').loc['model'][
        ['brier_win', 'brier_podium', 'log_loss_win', 'log_loss_podium']].to_dict() for stage, p in runs.items()}
    pooled = {m: float(np.mean([s[m] for s in per_stage.values()])) for m in next(iter(per_stage.values()))}
    return {'stages': per_stage, 'pooled': pooled}


def _adopt(candidate: dict[str, float], current: dict[str, float]) -> bool:
    """The rule fixed before tuning: not worse on win or podium Brier (pooled), better on at least one."""
    win, podium = (candidate[m] - current[m] for m in ('brier_win', 'brier_podium'))
    return win <= 0 and podium <= 0 and (win < 0 or podium < 0)


def tune(tables: dict[str, pd.DataFrame], labels: pd.DataFrame, out: Path) -> None:
    """Chooses round r2's settings on the development set, step by step, with the logistic regression only."""
    def dev_run(round_features: str, settings: backtest.Settings) -> dict[str, pd.DataFrame]:
        runs = {}
        for stage in features.STAGES:
            spec = backtest.Spec(backtest.logistic, features.ROUNDS[round_features][stage], settings)
            runs[stage] = backtest.walk_forward(tables[stage], labels, stage, DEV_SEASONS, {'model': spec})
            if settings.calibrate:
                runs[stage], _ = backtest.calibrate_prequential(runs[stage], 'model', settings)
        return runs

    steps: list[dict[str, Any]] = []

    def record(step: str, round_features: str, settings: backtest.Settings) -> dict[str, float]:
        result = _pooled(dev_run(round_features, settings))
        steps.append({'step': step, 'features': round_features, 'settings': asdict(settings), **result})
        print(step, round_features, settings, {k: round(v, 5) for k, v in result['pooled'].items()})
        return result['pooled']

    record('r1 as scored (rescaled podium, retired)', 'r1', backtest.Settings())
    # The rescale is retired by decision; the podium method only moves podium odds, so pick the replacement
    # with the lowest pooled podium Brier.
    methods = [('r1 with log-odds shift of the podium model', backtest.Settings(podium='logit'))]
    methods += [(f'r1 with Harville podium, lambda {lam:g}', backtest.Settings(podium='harville', lam=lam))
                for lam in TUNING['lam']]
    tried = [(record(step, 'r1', settings), settings) for step, settings in methods]
    best_settings = min(tried, key=lambda pair: (pair[0]['brier_podium'], pair[0]['log_loss_podium']))[1]
    best = record('r2 features', 'r2', best_settings)
    base_settings = best_settings
    for half_life in TUNING['half_life_days'][1:]:
        candidate = replace(base_settings, half_life_days=half_life)
        score = record(f'r2 + recency half-life {half_life:g} days', 'r2', candidate)
        if _adopt(score, best):
            best, best_settings = score, candidate
    candidate = replace(best_settings, calibrate=True)
    score = record('r2 + per-race temperature (prequential)', 'r2', candidate)
    if _adopt(score, best):
        best, best_settings = score, candidate
    out.write_text(json.dumps({'rule': 'the podium method is the replacement with the lowest pooled podium Brier '
                                       '(the rescale is retired); after it, adopt a setting only if the pooled dev '
                                       'mean per-race Brier is not higher for win or podium and lower for at '
                                       'least one',
                               'chosen': asdict(best_settings), 'steps': steps}, indent=1) + '\n')
    print('chosen', best_settings)


def main() -> None:
    parser = argparse.ArgumentParser(prog='pitwall_model')
    parser.add_argument('command', nargs='?', choices=['dev', 'test', 'tune'], default='dev')
    parser.add_argument('--round', default=features.CURRENT_ROUND, choices=list(features.ROUNDS))
    parser.add_argument('--commit', help='git commit of the frozen features (test only)')
    parser.add_argument('--note', default='')
    parser.add_argument('--data', type=Path, default=Path(os.environ.get('PITWALL_DATA', 'data')))
    parser.add_argument('--cache', type=Path, default=Path('data/features'))
    parser.add_argument('--reports', type=Path, default=Path(os.environ.get('PITWALL_REPORTS', 'reports')))
    parser.add_argument('--rebuild', action='store_true')
    args = parser.parse_args()

    log = args.reports / 'rounds.json'
    tables = load_features(args.data, args.cache, args.rebuild)
    labels = features.labels(args.data)
    if args.command == 'tune':
        tune(tables, labels, args.reports / f'tuning_{features.CURRENT_ROUND}.json')
        return
    if args.command == 'test':
        if not args.commit:
            parser.error('test needs --commit, the commit the feature round was frozen at')
        if any(r['round'] == args.round for r in backtest.read_rounds(log)):
            parser.error(f'round {args.round} was already scored on the test season')
        dev = run(tables, labels, DEV_SEASONS, args.round, previous=False)
        test = run(tables, labels, TEST_SEASONS, args.round, previous=False, dev=dev)
        backtest.append_round(log, report.round_entry(args.round, date.today().isoformat(), args.commit,
                                                      args.note, dev, test))
    dev = run(tables, labels, DEV_SEASONS, features.CURRENT_ROUND, previous=True)
    args.reports.mkdir(parents=True, exist_ok=True)
    tuning_path = args.reports / f'tuning_{features.CURRENT_ROUND}.json'
    tuning = json.loads(tuning_path.read_text()) if tuning_path.exists() else None
    (args.reports / 'backtest.md').write_text(report.render(tables, dev, backtest.read_rounds(log), args.data,
                                                            tuning))
    print(f'wrote {args.reports / "backtest.md"}')


if __name__ == '__main__':
    main()
