"""python -m pitwall_model: build features from the collector's data, run the walk-forward backtest on the
development set (2023-2025) and write the report.

python -m pitwall_model test --round r1 --commit <sha> scores the test season (2026) for a frozen feature round
and adds it to reports/rounds.json; it refuses a round already scored. Nothing is written to the app.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import time
from dataclasses import asdict, replace
from datetime import date
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from pitwall_collect.history import read_folder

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


def opener_sums(tables: dict[str, pd.DataFrame], labels: pd.DataFrame, rounds: list[str],
                seasons: list[int] | None = None) -> pd.DataFrame:
    """The logistic regression's raw win and podium odds summed over each season opener, before any rescaling:
    one row per round, stage, target and opener. seasons defaults to 2019-2026."""
    seasons = list(range(2019, 2027)) if seasons is None else seasons
    rows: list[dict[str, Any]] = []
    for stage in features.STAGES:
        table = tables[stage]
        openers = table.loc[table.groupby('season')['date'].transform('min') == table['date'], 'race_id'].unique()
        specs = {}
        for round_name in rounds:
            def recording(train, test, columns, target, weights, round_name=round_name):  # type: ignore[no-untyped-def]
                p = backtest.logistic(train, test, columns, target, weights)
                # B023 is a false positive: walk_forward below calls recording within this stage's iteration.
                rows.append({'round': round_name, 'stage': stage, 'target': target,  # noqa: B023
                             'race_id': test['race_id'].iloc[0], 'sum': float(p.sum())})
                return p
            specs[round_name] = backtest.Spec(recording, features.ROUNDS[round_name][stage],
                                              backtest.SETTINGS[round_name])
        backtest.walk_forward(table, labels, stage, seasons, specs, races=list(openers))
    return pd.DataFrame(rows)


TUNING = {'lam': [1.0, 0.85, 0.7], 'season_decay': [None, 0.97, 0.94, 0.9]}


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
    for decay in TUNING['season_decay'][1:]:
        candidate = replace(base_settings, season_decay=decay)
        score = record(f'r2 + within-season recency, decay {decay:g} per race', 'r2', candidate)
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


# Race date from the app's 2027 calendar (drizzle/migrations/0005_races_2027_official_calendar.sql).
OPENER_2027 = {'race_id': '2027-01-bahrain', 'season': 2027, 'round': 1, 'date': '2027-03-14',
               'circuit_id': 'bahrain'}


def lineup_entrants(path: Path) -> pd.DataFrame:
    """A race's entry list from a line-up CSV such as lineup_2027.csv."""
    lineup = pd.read_csv(path)
    return lineup[['driver_id', 'driver_number', 'constructor_id']].sort_values('driver_id').reset_index(drop=True)


def placeholder_entrants(out: Path, rookie: str = 'rookie_placeholder') -> pd.DataFrame:
    """The last race's entry list, with the seat of the driver who scored fewest points that season given to a
    driver with no history: a stand-in 2027 line-up for the dry run."""
    races = features.list_races(out)
    results = features._pandas(read_folder(out / 'parquet' / 'jolpica' / 'results'),
                               ['race_id', 'season', 'driver_id', 'driver_number', 'constructor_id', 'points'])
    last = races[races['race_id'].isin(set(results['race_id']))].sort_values('date').iloc[-1]
    entrants = results[results['race_id'] == last['race_id']].drop_duplicates('driver_id')
    points = results[results['season'] == last['season']].groupby('driver_id')['points'].sum()
    seat = min(entrants['driver_id'], key=lambda d: (points.get(d, 0.0), d))
    entrants = entrants[['driver_id', 'driver_number', 'constructor_id']].reset_index(drop=True)
    entrants.loc[entrants['driver_id'] == seat, ['driver_id', 'driver_number']] = [rookie, 99]
    return entrants.sort_values('driver_id').reset_index(drop=True)


def dry_run(out: Path, tables: dict[str, pd.DataFrame], labels: pd.DataFrame, race: dict[str, Any],
            entrants: pd.DataFrame, stage: str = 'pre_season') -> pd.DataFrame:
    """Odds for a race that has not happened: its features from all history before it, a model trained on every
    labelled race before it. Writes nothing."""
    table = features.race_features(out, race, stage, entrants=entrants)
    data = tables[stage].merge(labels[['race_id', 'driver_id', 'win', 'podium']], on=['race_id', 'driver_id'])
    train = data[data['date'] < race['date']].dropna(subset=['win'])
    weights = train['season'].map(lambda s: backtest.era_weight(int(s), int(race['season']))).to_numpy(dtype=float)
    settings = backtest.SETTINGS[features.CURRENT_ROUND]
    spec = backtest.Spec(backtest.logistic, features.ROUNDS[features.CURRENT_ROUND][stage], settings)
    p_win, p_podium, _ = backtest.fit_predict(train, table, spec, weights)
    return backtest.prepare(table, settings).assign(p_win=p_win, p_podium=p_podium)


def print_dry_run(result: pd.DataFrame, columns: list[str]) -> None:
    for target in ('win', 'podium'):
        top = result.sort_values(f'p_{target}', ascending=False).head(5)
        print(f'top 5, {target}: ' + ', '.join(f"{r.driver_id} ({r.constructor_id}) {getattr(r, 'p_' + target):.1%}"
                                                for r in top.itertuples()))
    ranked = result.sort_values('p_win', ascending=False).reset_index(drop=True)
    if not (ranked['is_rookie'] == 1).any():
        print('rookies: none (every driver has an earlier start in the data)')
    for row in ranked[ranked['is_rookie'] == 1].itertuples():
        print(f'rookie {row.driver_id} ({row.constructor_id}): win {row.p_win:.1%}, podium {row.p_podium:.1%}, '
              f'rank {row.Index + 1} of {len(ranked)}')
    print(f"sums: win {result['p_win'].sum():.3f}, podium {result['p_podium'].sum():.3f}; "
          f"season start flag {int(result['is_season_start'].min())}-{int(result['is_season_start'].max())}")
    missing = result[columns].isna().sum()
    print('features left to the imputer: ' + (', '.join(f'{c} ({n})' for c, n in missing[missing > 0].items())
                                              or 'none'))


def main() -> None:
    if sys.argv[1:2] == ['publish']:
        from . import publish
        sys.exit(publish.main(sys.argv[2:]))
    if sys.argv[1:2] == ['publish-results']:
        from . import results
        sys.exit(results.main(sys.argv[2:]))
    if sys.argv[1:2] == ['sim-export']:
        from . import sim_export
        sys.exit(sim_export.main(sys.argv[2:]))
    if sys.argv[1:2] == ['replay-export']:
        from . import replay_export
        sys.exit(replay_export.main(sys.argv[2:]))
    if sys.argv[1:2] == ['quali-export']:
        from . import quali_export
        sys.exit(quali_export.main(sys.argv[2:]))
    parser = argparse.ArgumentParser(prog='pitwall_model')
    parser.add_argument('command', nargs='?', choices=['dev', 'test', 'tune', 'dryrun', 'circuits', 'telemetry', 'race-pace', 'pace-fit', 'simulate'], default='dev')
    parser.add_argument('--round', default=features.CURRENT_ROUND, choices=list(features.ROUNDS))
    parser.add_argument('--commit', help='git commit of the frozen features (test only)')
    parser.add_argument('--note', default='')
    parser.add_argument('--data', type=Path, default=Path(os.environ.get('PITWALL_DATA', 'data')))
    parser.add_argument('--cache', type=Path, default=Path('data/features'))
    parser.add_argument('--reports', type=Path, default=Path(os.environ.get('PITWALL_REPORTS', 'reports')))
    parser.add_argument('--rebuild', action='store_true')
    parser.add_argument('--tracks', type=Path, default=Path(os.environ.get('PITWALL_TRACKS', '../../data/tracks')))
    parser.add_argument('--lineup', type=Path, help='dryrun: line-up CSV; without it, a placeholder line-up')
    args = parser.parse_args()

    if args.command == 'telemetry':
        from . import telemetry
        built = telemetry.build(args.data, args.tracks)
        telemetry.save(built, args.cache)
        args.reports.mkdir(parents=True, exist_ok=True)
        (args.reports / 'telemetry.md').write_text(telemetry.render(built, DEV_SEASONS))
        print(f"telemetry: {len(built['mix'])} sessions, {len(built['laps'])} laps; wrote {args.reports / 'telemetry.md'}")
        return
    if args.command == 'race-pace':
        from . import race_pace
        built = race_pace.build(args.data)
        race_pace.save(built, args.cache)
        args.reports.mkdir(parents=True, exist_ok=True)
        (args.reports / 'race-pace.md').write_text(race_pace.render(built, args.data, DEV_SEASONS))
        print(f"race-pace: {len(built['races'])} races fitted; wrote {args.reports / 'race-pace.md'}")
        return
    if args.command == 'pace-fit':
        from . import pace_fit
        args.reports.mkdir(parents=True, exist_ok=True)
        (args.reports / 'pace-fit.md').write_text(pace_fit.run(args.data, args.cache, DEV_SEASONS))
        print(f"pace-fit: wrote {args.reports / 'pace-fit.md'}")
        return
    log = args.reports / 'rounds.json'
    tables = load_features(args.data, args.cache, args.rebuild)
    labels = features.labels(args.data)
    if args.command == 'simulate':
        from . import sim_backtest
        if not args.note or not args.commit:
            raise SystemExit('simulate logs every scored version: give --note <version> and --commit <git sha>')
        result = sim_backtest.run(args.data, tables, labels, DEV_SEASONS)
        args.reports.mkdir(parents=True, exist_ok=True)
        runs = sim_backtest.log_run(args.reports / 'simulator-runs.json', args.note, args.commit, result)
        (args.reports / 'simulator.md').write_text(sim_backtest.render(result, runs, DEV_SEASONS))
        print(f"simulate: wrote {args.reports / 'simulator.md'}")
        return
    if args.command == 'dryrun':
        entrants = lineup_entrants(args.lineup) if args.lineup else placeholder_entrants(args.data)
        source = args.lineup.name if args.lineup else "the last race's, one seat to a rookie"
        print(f"2027 opener dry run ({OPENER_2027['race_id']}, {OPENER_2027['date']}, pre_season, round "
              f"{features.CURRENT_ROUND}); line-up: {source}. Nothing is written.")
        print_dry_run(dry_run(args.data, tables, labels, OPENER_2027, entrants),
                      features.ROUNDS[features.CURRENT_ROUND]['pre_season'])
        return
    if args.command == 'circuits':
        from . import circuit_experiment
        result = circuit_experiment.run(args.data, args.tracks, tables, labels, DEV_SEASONS)
        args.reports.mkdir(parents=True, exist_ok=True)
        (args.reports / 'circuit-models.md').write_text(circuit_experiment.render(result, DEV_SEASONS))
        print(f'wrote {args.reports / "circuit-models.md"}')
        return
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
    openers = opener_sums(tables, labels, list(features.ROUNDS)[-2:])
    (args.reports / 'backtest.md').write_text(report.render(tables, dev, backtest.read_rounds(log), args.data,
                                                            tuning, openers))
    print(f'wrote {args.reports / "backtest.md"}')


if __name__ == '__main__':
    main()
