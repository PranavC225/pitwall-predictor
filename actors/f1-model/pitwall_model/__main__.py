"""python -m pitwall_model: build features from the collector's data, run the walk-forward backtest on the
development set (2023-2025) and write the report.

python -m pitwall_model test --round r1 --commit <sha> scores the test season (2026) for a frozen feature round
and adds it to reports/rounds.json; it refuses a round already scored. Nothing is written to the app.
"""

from __future__ import annotations

import argparse
import os
import time
from datetime import date
from pathlib import Path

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


def predictors(round_name: str, stage: str, previous: bool) -> dict[str, tuple[backtest.Predictor, list[str]]]:
    columns = features.ROUNDS[round_name][stage]
    chosen = {'model': (backtest.logistic, columns), 'lightgbm': (backtest.lightgbm, columns)}
    names = list(features.ROUNDS)
    if previous and names.index(round_name) > 0:
        chosen['model_prev'] = (backtest.logistic, features.ROUNDS[names[names.index(round_name) - 1]][stage])
    return chosen


def run(tables: dict[str, pd.DataFrame], labels: pd.DataFrame, seasons: list[int], round_name: str,
        previous: bool) -> dict[str, pd.DataFrame]:
    runs = {}
    for stage in features.STAGES:
        started = time.monotonic()
        runs[stage] = backtest.walk_forward(tables[stage], labels, stage, seasons,
                                            predictors(round_name, stage, previous))
        print(f'{round_name} {stage} {seasons[0]}-{seasons[-1]}: {runs[stage].race_id.nunique()} races '
              f'in {time.monotonic() - started:.0f} s')
    return runs


def main() -> None:
    parser = argparse.ArgumentParser(prog='pitwall_model')
    parser.add_argument('command', nargs='?', choices=['dev', 'test'], default='dev')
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
    if args.command == 'test':
        if not args.commit:
            parser.error('test needs --commit, the commit the feature round was frozen at')
        if any(r['round'] == args.round for r in backtest.read_rounds(log)):
            parser.error(f'round {args.round} was already scored on the test season')
        dev = run(tables, labels, DEV_SEASONS, args.round, previous=False)
        test = run(tables, labels, TEST_SEASONS, args.round, previous=False)
        backtest.append_round(log, report.round_entry(args.round, date.today().isoformat(), args.commit,
                                                      args.note, dev, test))
    dev = run(tables, labels, DEV_SEASONS, features.CURRENT_ROUND, previous=True)
    args.reports.mkdir(parents=True, exist_ok=True)
    (args.reports / 'backtest.md').write_text(report.render(tables, dev, backtest.read_rounds(log), args.data))
    print(f'wrote {args.reports / "backtest.md"}')


if __name__ == '__main__':
    main()
