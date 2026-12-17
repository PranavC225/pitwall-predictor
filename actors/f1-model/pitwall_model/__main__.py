"""python -m pitwall_model: build features from the collector's data, run the walk-forward backtest, write the report.

Writes only the feature cache (data/features) and the report; nothing goes to the app.
"""

from __future__ import annotations

import argparse
import os
import time
from pathlib import Path

import pandas as pd

from . import backtest, features, report


def load_features(out: Path, cache: Path, rebuild: bool) -> dict[str, pd.DataFrame]:
    paths = {stage: cache / f'{stage}.parquet' for stage in features.STAGES}
    if not rebuild and all(p.exists() for p in paths.values()):
        return {stage: pd.read_parquet(p) for stage, p in paths.items()}
    started = time.monotonic()
    tables = features.feature_tables(out)
    cache.mkdir(parents=True, exist_ok=True)
    for stage, table in tables.items():
        table.to_parquet(paths[stage], index=False)
    print(f'features: {len(tables["post_quali"])} rows in {time.monotonic() - started:.0f} s')
    return tables


def main() -> None:
    parser = argparse.ArgumentParser(prog='pitwall_model')
    parser.add_argument('--data', type=Path, default=Path(os.environ.get('PITWALL_DATA', 'data')))
    parser.add_argument('--cache', type=Path, default=Path('data/features'))
    parser.add_argument('--report', type=Path,
                        default=Path(os.environ.get('PITWALL_REPORTS', 'reports')) / 'backtest.md')
    parser.add_argument('--rebuild', action='store_true')
    parser.add_argument('--seasons', type=int, nargs='+', default=[2026, 2025])
    args = parser.parse_args()

    tables = load_features(args.data, args.cache, args.rebuild)
    labels = features.labels(args.data)
    def run_all(predictors: dict[str, backtest.Predictor]) -> dict[tuple[int, str], pd.DataFrame]:
        runs = {}
        for season in args.seasons:
            for stage in features.STAGES:
                started = time.monotonic()
                runs[season, stage] = backtest.walk_forward(tables[stage], labels, stage, season, predictors)
                print(f'{season} {stage} {"+".join(predictors)}: {runs[season, stage].race_id.nunique()} races '
                      f'in {time.monotonic() - started:.0f} s')
        return runs

    runs = run_all({'model': backtest.logistic})
    # LightGBM is tried only if the logistic regression beats the grid baseline (report.gate).
    if report.gate(runs)[0]:
        runs = run_all({'model': backtest.logistic, 'lightgbm': backtest.lightgbm})
    args.report.parent.mkdir(parents=True, exist_ok=True)
    args.report.write_text(report.render(tables, runs, args.data))
    print(f'wrote {args.report}')


if __name__ == '__main__':
    main()
