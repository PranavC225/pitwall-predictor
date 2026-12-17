"""Renders reports/backtest.md: the development-set backtest of the current feature round, and the log of
every round's single score on the test season."""

from __future__ import annotations

from datetime import date
from pathlib import Path
from typing import Any

import pandas as pd

from pitwall_collect.history import read_folder

from . import backtest, features

NAMES = {'model': 'Logistic regression', 'model_prev': 'Logistic regression, previous round',
         'lightgbm': 'LightGBM (comparison)', 'grid': 'Grid baseline', 'champ': 'Championship-order baseline',
         'uniform': 'Uniform 1/N'}
ORDER = ['model', 'model_prev', 'lightgbm', 'grid', 'champ', 'uniform']
COLUMNS = {'brier_win': 'Brier win', 'brier_podium': 'Brier podium', 'log_loss_win': 'log-loss win',
           'log_loss_podium': 'log-loss podium', 'ece_win': 'calib. error win', 'ece_podium': 'calib. error podium',
           'favourite': 'favourite: given → won', 'races': 'races'}
METRICS = ('brier_win', 'brier_podium', 'log_loss_win')


def md_table(frame: pd.DataFrame, digits: int = 4) -> str:
    def cell(value: object) -> str:
        if isinstance(value, float):
            return f'{value:.{digits}f}'
        return str(value)

    head = '| ' + ' | '.join(str(c) for c in frame.columns) + ' |'
    rule = '| ' + ' | '.join('---' for _ in frame.columns) + ' |'
    rows = ['| ' + ' | '.join(cell(v) for v in row) + ' |' for row in frame.itertuples(index=False)]
    return '\n'.join([head, rule, *rows])


def _summary_records(predictions: pd.DataFrame) -> list[dict[str, Any]]:
    return backtest.summary(predictions).to_dict('records')


def round_entry(round_name: str, scored_on: str, commit: str, note: str, dev: dict[str, pd.DataFrame],
                test: dict[str, pd.DataFrame]) -> dict[str, Any]:
    """One feature round's line in reports/rounds.json: its features, dev scores and its one test score."""
    return {
        'round': round_name, 'scored_on': scored_on, 'commit': commit, 'note': note,
        'features': features.ROUNDS[round_name],
        'dev': {stage: _summary_records(p) for stage, p in dev.items()},
        'test': {stage: _summary_records(p) for stage, p in test.items()},
        'test_races': {stage: int(p['race_id'].nunique()) for stage, p in test.items()},
        'test_calibration': {stage: {t: backtest.calibration(p[f'p_{t}_model'], p[t]).to_dict('records')
                                     for t in ('win', 'podium')} for stage, p in test.items()},
    }


def _display(records: list[dict[str, Any]]) -> pd.DataFrame:
    table = pd.DataFrame(records)
    table['favourite'] = [f'{g:.0%} → {w:.0%}' for g, w in zip(table['favourite_given'], table['favourite_won'],
                                                                 strict=True)]
    table['order'] = table['competitor'].map(ORDER.index)
    table = table.sort_values('order')
    table['competitor'] = table['competitor'].map(NAMES)
    return table[['competitor', *COLUMNS]].rename(columns=COLUMNS)


def _baseline(stage: str) -> str:
    return backtest.BASELINES[stage][0]


def _rounds_section(rounds: list[dict[str, Any]]) -> list[str]:
    lines = ['## Rounds: development set against the test season', '']
    if not rounds:
        return [*lines, 'No round has been scored on the test season yet.', '']
    lines += ['One line per feature round and stage: the logistic regression against the stage\'s baseline, '
              'mean Brier per race. Dev is 2023–2025, test is 2026, scored once when the round was frozen. '
              'If dev keeps improving while test does not, the features are overfitting the dev set.', '']
    rows = []
    for entry in rounds:
        for stage in features.STAGES:
            dev = {r['competitor']: r for r in entry['dev'][stage]}
            test = {r['competitor']: r for r in entry['test'][stage]}
            base = _baseline(stage)
            rows.append({'round': entry['round'], 'stage': stage, 'baseline': NAMES[base].removesuffix(' baseline'),
                         'dev win: model / base': f"{dev['model']['brier_win']:.4f} / {dev[base]['brier_win']:.4f}",
                         'dev podium: model / base':
                             f"{dev['model']['brier_podium']:.4f} / {dev[base]['brier_podium']:.4f}",
                         'test win: model / base':
                             f"{test['model']['brier_win']:.4f} / {test[base]['brier_win']:.4f}",
                         'test podium: model / base':
                             f"{test['model']['brier_podium']:.4f} / {test[base]['brier_podium']:.4f}",
                         'scored': f"{entry['scored_on']} ({entry['commit']})"})
    lines += [md_table(pd.DataFrame(rows)), '']
    lines += [f"- **{e['round']}**: {e['note']}" for e in rounds if e['note']]
    return [*lines, '']


def _paired_table(predictions: pd.DataFrame, stage: str) -> str:
    present = set(backtest.competitors(predictions))
    pairs = [('model', _baseline(stage)), ('model', 'model_prev'), ('lightgbm', 'model')]
    rows = []
    for a, b in [(a, b) for a, b in pairs if {a, b} <= present]:
        for metric in METRICS:
            result = backtest.paired(predictions, a, b, metric)
            rows.append({'pair': f'{NAMES[a]} − {NAMES[b]}', 'metric': COLUMNS[metric],
                         'mean per race': result['mean_diff'],
                         '95% bootstrap interval': f"[{result['ci_low']:.4f}, {result['ci_high']:.4f}]",
                         'races first better': f"{result['a_better']} of {result['races']}"})
    return md_table(pd.DataFrame(rows))


def _per_season(predictions: pd.DataFrame, stage: str) -> str:
    base = _baseline(stage)
    rows = []
    for season, part in predictions.groupby('season'):
        table = backtest.summary(part).set_index('competitor')
        rows.append({'season': int(season), 'races': int(table.loc['model', 'races']),
                     'Brier win: model': table.loc['model', 'brier_win'], 'Brier win: base': table.loc[base, 'brier_win'],
                     'Brier podium: model': table.loc['model', 'brier_podium'],
                     'Brier podium: base': table.loc[base, 'brier_podium']})
    return md_table(pd.DataFrame(rows))


def _dev_section(dev: dict[str, pd.DataFrame]) -> list[str]:
    races = dev['post_quali']['race_id'].nunique()
    lines = [f'## Development set: 2023–2025, round {features.CURRENT_ROUND}', '',
             f'{races} races, each predicted by a model trained on every earlier race. '
             '"Calibration error" is the size-weighted gap between predicted and observed rates across the '
             'calibration bins (0 is perfect). "Favourite: given → won" is the favourite\'s average win odds '
             'against how often the favourite won.', '']
    for stage in features.STAGES:
        predictions = dev[stage]
        lines += [f'### Dev · {stage}', '', md_table(_display(_summary_records(predictions))), '',
                  'Race by race (negative means the first scored better):', '',
                  _paired_table(predictions, stage), '',
                  'By season:', '', _per_season(predictions, stage), '']
    return lines


def _test_section(rounds: list[dict[str, Any]]) -> list[str]:
    if not rounds:
        return []
    entry = rounds[-1]
    lines = [f"## Test season 2026, round {entry['round']} (scored once on {entry['scored_on']})", '']
    for stage in features.STAGES:
        lines += [f'### Test · {stage}', '', md_table(_display(entry['test'][stage])), '']
    return lines


def _calibration_section(dev: dict[str, pd.DataFrame], rounds: list[dict[str, Any]]) -> list[str]:
    lines = ['## Calibration of the logistic regression', '',
             'Predictions binned by probability: n is drivers in the bin, `observed` the share that won or made '
             'the podium. Bins with few drivers are noisy.', '']
    for stage in features.STAGES:
        for target in ('win', 'podium'):
            table = backtest.calibration(dev[stage][f'p_{target}_model'], dev[stage][target])
            lines += [f'**Dev 2023–2025 · {stage} · {target}**', '', md_table(table, 3), '']
    if rounds:
        entry = rounds[-1]
        for stage in features.STAGES:
            for target in ('win', 'podium'):
                table = pd.DataFrame(entry['test_calibration'][stage][target])
                lines += [f"**Test 2026, round {entry['round']} · {stage} · {target}**", '', md_table(table, 3), '']
    return lines


def _coverage(tables: dict[str, pd.DataFrame]) -> str:
    table = tables['post_quali']
    rows = []
    for column in features.BASELINE_INPUTS + features.FEATURES['post_quali']:
        known = table.groupby('season')[column].apply(lambda s: s.notna().mean())
        rows.append({'feature': column, **{str(s): f'{v:.0%}' for s, v in known.items()}})
    return md_table(pd.DataFrame(rows))


def _grid_facts(out: Path) -> dict[str, int]:
    results = read_folder(out / 'parquet' / 'jolpica' / 'results').to_pandas()
    quali = read_folder(out / 'parquet' / 'jolpica' / 'qualifying').to_pandas()
    both = results.merge(quali[['race_id', 'driver_id', 'position']].rename(columns={'position': 'q'}),
                         on=['race_id', 'driver_id'], how='left')
    pole = both[both['grid'] == 1]
    return {'races': results['race_id'].nunique(),
            'differs': both.loc[both['grid'] != both['q'], 'race_id'].nunique(),
            'pole_not_p1': int((pole['q'] != 1).sum()),
            'pit_lane_starts': int((results['grid'] == 0).sum())}


def _statuses(out: Path) -> str:
    results = read_folder(out / 'parquet' / 'jolpica' / 'results').to_pandas()
    counts = results.groupby('season')['status'].nunique()
    return ', '.join(f'{season}: {n}' for season, n in counts.items())


def render(tables: dict[str, pd.DataFrame], dev: dict[str, pd.DataFrame], rounds: list[dict[str, Any]],
           out: Path) -> str:
    facts = _grid_facts(out)
    new = [c for s in features.STAGES for c in features.FEATURES[s]
           if c not in features.ROUNDS['r0'][s]]
    new = list(dict.fromkeys(new))
    lines = [
        '# Walk-forward backtest',
        '',
        f'Generated {date.today().isoformat()} by `actors/f1-model` (`python -m pitwall_model`). '
        'Nothing was written to the app or its database.',
        '',
        '## Protocol',
        '',
        '- **Development set:** walk-forward over every race of 2023, 2024 and 2025, each trained on every '
        'earlier race. All feature work is judged here.',
        '- **Test season:** 2026, scored once at the end of each feature round with '
        '`python -m pitwall_model test --round <round> --commit <sha>`. The command refuses a round that '
        '`reports/rounds.json` already holds, so a round cannot be rescored after a look at 2026.',
        '- **Default model:** the L2 logistic regression. LightGBM runs as a comparison only.',
        f'- **Feature rounds:** `r0` is the first backtest\'s feature set; `{features.CURRENT_ROUND}` adds '
        + ', '.join(f'`{c}`' for c in new) + '.',
        '- **Competitors at every stage:** the logistic regression, LightGBM, uniform odds (1/N win, 3/N podium) '
        'and a baseline. After qualifying the baseline is the grid: each grid slot\'s historical win and podium '
        'rate. Before qualifying (`pre_season`, `race_week`) it is the championship order before the race, '
        'turned into odds the same way: each championship position\'s historical win and podium rate.',
        '- **Scores** match `src/lib/model.ts`: Brier is the mean squared error over the drivers of one race, '
        'log-loss is binary and clamped to [1e-6, 1 − 1e-6]; tables show the mean over races. Odds are '
        'normalised per race: win odds sum to 1; podium odds sum to 3, are capped at 1 and never fall below '
        'the same driver\'s win odds.',
        '',
    ]
    lines += _rounds_section(rounds)
    lines += _dev_section(dev)
    lines += _test_section(rounds)
    lines += _calibration_section(dev, rounds)
    lines += [
        '## Feature coverage',
        '',
        'Share of driver rows with a known value, per season (NaN is kept as unknown, never 0):',
        '',
        _coverage(tables),
        '',
        '## Features of round r1',
        '',
        '- `track_grid_finish_corr`: overtaking difficulty. For each earlier race at the circuit, the Spearman '
        'correlation between grid slot and finishing position among classified starters (near 1: the race '
        'finished in grid order). Averaged over those races and shrunk toward the all-circuit mean as if from '
        f'{features.TRACK_PRIOR_RACES:g} average races. Unknown at a circuit with no earlier race. '
        '`track_positions_changed` (r0) stays.',
        '- `grid_x_overtake` (`post_quali`): log(grid slot) × `track_grid_finish_corr`, so a slot further back '
        'costs more where overtaking is hard. Unknown when the track value is unknown.',
        '- `team_race_minus_quali_pct`: per earlier race, the team\'s race-pace gap minus its qualifying gap (both '
        'in % of the fastest team), averaged over its last 5 races in the era with both. Positive: slower in the '
        'race than in qualifying. OpenF1 only, so from 2023.',
        '- `team_fp_longrun_delta_pct` (`post_quali`): this weekend\'s practice long-run pace. Tyre stints in '
        f'Practice 1–3 with at least {features.LONG_RUN_MIN_LAPS} laps after dropping out-laps, in-laps and laps '
        'more than 4% over the stint median; a driver\'s fastest long run, the faster driver per team, as % '
        'slower than the fastest team, averaged over sessions. Practice stand-ins not on the race entry list '
        'are left out. Only practice sessions of the weekend are read, never its qualifying, sprint or race laps.',
        '- `team_dnf_rate_season`: the team\'s DNF rate in earlier races of this season, shrunk toward its era '
        f'rate as if from {features.SEASON_DNF_PRIOR_STARTS:g} starts. Unknown before its first start of the '
        'season.',
        '',
        '## Choices and caveats',
        '',
        f'- **Grid source.** The grid comes from Jolpica `results.grid`, which holds penalties and the sprint-set '
        f'grids of 2021–2022. In {facts["differs"]} of {facts["races"]} races at least one driver\'s grid slot '
        f'differs from their qualifying position, and in {facts["pole_not_p1"]} races the driver starting first '
        'did not top qualifying. Grid 0 means a pit-lane start: those drivers '
        f'({facts["pit_lane_starts"]} in all) are placed at the back. The qualifying gap is capped at 7%.',
        '- **Championship order** counts race and sprint points from earlier races of the season. Ties go to '
        'more wins, then more second places, and so on, then to last season\'s order. Before a season\'s '
        'first race the order is last season\'s final order; drivers with no points and no last season go to '
        'the back. It is a baseline input only, not a model feature.',
        '- **Era weights** 1.0 / 0.3 / 0.1, relative to the season of the race being predicted.',
        '- **Team pace and reliability** use only the team\'s races in the current regulation era (2018–21, '
        '2022–25, 2026). Renamed constructors start a new history.',
        '- **Experience** counts starts since 2018 only.',
        '- **Reliability** treats any status other than Finished, Lapped or “+n Laps” as a DNF. Jolpica\'s '
        f'status detail shrinks from 2023 (distinct statuses per season: {_statuses(out)}).',
        '- **`pre_season` against `race_week`.** Both are cut at the race date; `race_week` adds only recent form.',
        '- **OpenF1 features** (race pace, pit stops, practice long runs, safety cars) start in 2023. For the '
        '2023 dev races no earlier race has them, so the model cannot use them there.',
        '- **Small samples.** A season is 22–24 races; read differences in means with the race-by-race counts '
        'and bootstrap intervals next to them.',
        '',
        '## Leakage checks',
        '',
        '`tests/test_features.py` runs on a synthetic collector output:',
        '',
        '- For every race k, the collector output from k onward is deleted, except k\'s calendar row and entry '
        'list. For `post_quali` it also keeps k\'s qualifying, grid and practice-session rows. Every feature of k '
        'must be unchanged, at every stage.',
        '- k\'s finishing positions, statuses, points and laps are scrambled, and so are its race-session laps '
        'and stints; no feature of k may change.',
        '- The full feature table, built with one read and then cut per race, must equal the rows built from '
        'the truncated data.',
        '',
        'The truncation was also run by hand on the real data for three races on 2026-12-17 (r0 features); '
        'every feature matched.',
        '',
    ]
    return '\n'.join(lines)
