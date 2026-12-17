"""Renders reports/backtest.md from walk-forward predictions."""

from __future__ import annotations

from datetime import date
from pathlib import Path

import pandas as pd

from pitwall_collect.history import read_folder

from . import backtest, features

NAMES = {'model': 'Logistic regression', 'lightgbm': 'LightGBM', 'grid': 'Grid baseline',
         'uniform': 'Uniform (reference)'}
PAIRS = [('model', 'grid'), ('lightgbm', 'grid'), ('lightgbm', 'model')]


def md_table(frame: pd.DataFrame, digits: int = 4) -> str:
    def cell(value: object) -> str:
        if isinstance(value, float):
            return f'{value:.{digits}f}'
        return str(value)

    head = '| ' + ' | '.join(frame.columns) + ' |'
    rule = '| ' + ' | '.join('---' for _ in frame.columns) + ' |'
    rows = ['| ' + ' | '.join(cell(v) for v in row) + ' |' for row in frame.itertuples(index=False)]
    return '\n'.join([head, rule, *rows])


def gate(runs: dict[tuple[int, str], pd.DataFrame]) -> tuple[bool, pd.DataFrame]:
    """LightGBM is tried only if the model beats the grid on 2026 post_quali Brier, for win and for podium."""
    table = backtest.summary(runs[2026, 'post_quali']).set_index('competitor')
    passed = all(table.loc['model', m] < table.loc['grid', m] for m in ('brier_win', 'brier_podium'))
    return passed, table


def _clarity(predictions: pd.DataFrame) -> str:
    """Says whether any model's Brier edge over the grid is clear of zero in the race bootstrap."""
    present = set(backtest.competitors(predictions))
    clear, counts = [], []
    for name in [n for n in ('model', 'lightgbm') if n in present]:
        for metric in ('brier_win', 'brier_podium'):
            result = backtest.paired(predictions, name, 'grid', metric)
            counts.append(f'{NAMES[name]} {metric} {result["a_better"]} of {result["races"]}')
            if result['ci_high'] < 0:
                clear.append(f'{NAMES[name]} on {metric}')
    if clear:
        return 'The edge over the grid is clear of zero (95% bootstrap over races) for: ' + ', '.join(clear) + '.'
    return ('None of these edges is clear of zero: every 95% bootstrap interval over races includes no '
            f'difference. Races where the model scored better than the grid: {"; ".join(counts)}. Treat the gate '
            'as passed on the agreed rule, not as proof that the model is better than the grid.')


def _second_check(runs: dict[tuple[int, str], pd.DataFrame]) -> str:
    """The 2025 post_quali result under the same rule as the gate."""
    if (2025, 'post_quali') not in runs:
        return ''
    table = backtest.summary(runs[2025, 'post_quali']).set_index('competitor')
    parts = []
    for name in [n for n in ('model', 'lightgbm') if n in table.index]:
        beats = [m for m in ('brier_win', 'brier_podium') if table.loc[name, m] < table.loc['grid', m]]
        verdict = 'would pass' if len(beats) == 2 else 'would fail'
        parts.append(f'{NAMES[name]} {verdict} the same rule (win Brier {table.loc[name, "brier_win"]:.4f}, '
                     f'podium {table.loc[name, "brier_podium"]:.4f})')
    return (f'Second check, 2025 `post_quali` against the grid (win Brier {table.loc["grid", "brier_win"]:.4f}, '
            f'podium {table.loc["grid", "brier_podium"]:.4f}): ' + '; '.join(parts) + '.')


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


def _summary_section(season: int, runs: dict[tuple[int, str], pd.DataFrame]) -> list[str]:
    lines = [f'## {season}', '']
    for stage in features.STAGES:
        predictions = runs[season, stage]
        table = backtest.summary(predictions)
        table['competitor'] = table['competitor'].map(NAMES)
        lines += [f'### {season} · {stage}', '',
                  md_table(table.rename(columns={'favourite_wins': 'favourite won'})), '']
        present = set(backtest.competitors(predictions))
        rows = []
        for a, b in [(a, b) for a, b in PAIRS if {a, b} <= present]:
            for metric in ('brier_win', 'brier_podium', 'log_loss_win', 'log_loss_podium'):
                result = backtest.paired(predictions, a, b, metric)
                rows.append({'pair': f'{NAMES[a]} − {NAMES[b]}', 'metric': metric,
                             'mean per race': result['mean_diff'],
                             '95% bootstrap interval': f"[{result['ci_low']:.4f}, {result['ci_high']:.4f}]",
                             'races first better': f"{result['a_better']} of {result['races']}"})
        if rows:
            lines += ['Race by race (negative means the first scored better):', '', md_table(pd.DataFrame(rows)), '']
    return lines


def _calibration_section(runs: dict[tuple[int, str], pd.DataFrame]) -> list[str]:
    lines = ['## Calibration', '',
             'Predictions binned by probability: n is drivers in the bin, `observed` the share that won or made '
             'the podium. Bins with few drivers are noisy.', '']
    for season in sorted({s for s, _ in runs}, reverse=True):
        for stage in features.STAGES:
            predictions = runs[season, stage]
            for competitor in [c for c in ('model', 'lightgbm', 'grid') if f'p_win_{c}' in predictions]:
                for target in ('win', 'podium'):
                    table = backtest.calibration(predictions[f'p_{target}_{competitor}'], predictions[target])
                    lines += [f'**{season} · {stage} · {NAMES[competitor]} · {target}**', '', md_table(table, 3), '']
    return lines


def _coverage(tables: dict[str, pd.DataFrame]) -> str:
    table = tables['post_quali']
    rows = []
    for column in features.FEATURES['post_quali']:
        known = table.groupby('season')[column].apply(lambda s: s.notna().mean())
        rows.append({'feature': column, **{str(s): f'{v:.0%}' for s, v in known.items()}})
    return md_table(pd.DataFrame(rows))


def render(tables: dict[str, pd.DataFrame], runs: dict[tuple[int, str], pd.DataFrame], out: Path) -> str:
    passed, gate_table = gate(runs)
    facts = _grid_facts(out)
    seasons = sorted({s for s, _ in runs}, reverse=True)
    model_2026 = gate_table.loc['model']
    grid_2026 = gate_table.loc['grid']
    lines = [
        '# Walk-forward backtest',
        '',
        f'Generated {date.today().isoformat()} by `actors/f1-model` (`python -m pitwall_model`). '
        'Nothing was written to the app or its database.',
        '',
        '## Result',
        '',
        f'At `post_quali` over the {int(model_2026["races"])} races of 2026, the logistic regression scored a '
        f'win Brier of {model_2026["brier_win"]:.4f} against the grid baseline\'s {grid_2026["brier_win"]:.4f}, '
        f'and a podium Brier of {model_2026["brier_podium"]:.4f} against {grid_2026["brier_podium"]:.4f}. '
        + ('It beats the grid on both, so LightGBM was tried as well.' if passed else
           'It does not beat the grid on both, so LightGBM was not tried, as agreed.'),
        '',
        *([f'LightGBM at the same stage: win Brier {gate_table.loc["lightgbm", "brier_win"]:.4f}, podium Brier '
           f'{gate_table.loc["lightgbm", "brier_podium"]:.4f}.', ''] if 'lightgbm' in gate_table.index else []),
        _clarity(runs[2026, 'post_quali']),
        '',
        _second_check(runs),
        '',
        'The gate was fixed before the run: lower mean per-race Brier than the grid baseline for win and for '
        'podium, at `post_quali`, over 2026. 2025 is a second check, not part of the gate.',
        '',
        '## Set-up',
        '',
        f'- Data: {facts["races"]} races from 2018 to 2026, read only through `history.read_before` and '
        '`read_folder`. One row per driver per race: '
        f'{len(tables["post_quali"])} rows.',
        '- Walk-forward: for each race of the test season, train on every race with an earlier date and predict '
        'that race. Each feature row is built only from races before its own date.',
        '- Competitors: L2 logistic regression for win and for podium '
        f'(alpha {backtest.ALPHA:g}, median imputation with missing-value indicators fitted on training rows '
        'only, standardised). Grid baseline at `post_quali`: each grid slot\'s historical win and podium rate '
        'from earlier races, smoothed toward the overall rate. A uniform 1/n row is shown as a reference.',
        '- Odds are normalised per race: win odds sum to 1; podium odds sum to 3, are capped at 1 and never fall '
        'below the same driver\'s win odds.',
        '- Scores match `src/lib/model.ts`: Brier is the mean squared error over the drivers of one race, '
        'log-loss is binary and clamped to [1e-6, 1 − 1e-6], and the tables show the mean over races. '
        'The app\'s `log_loss` column is the win log-loss.',
        '- Favourite won: the share of races in which the driver with the highest win odds won.',
        '',
    ]
    for season in seasons:
        lines += _summary_section(season, runs)
    lines += _calibration_section(runs)
    lines += [
        '## Feature coverage',
        '',
        'Share of driver rows with a known value, per season (NaN is kept as unknown, never 0):',
        '',
        _coverage(tables),
        '',
        '## Choices and caveats',
        '',
        f'- **Grid source.** The grid comes from Jolpica `results.grid`, which already holds penalties and the '
        f'sprint-set grids of 2021–2022. In {facts["differs"]} of {facts["races"]} races at least one driver\'s '
        f'grid slot differs from their qualifying position, and in {facts["pole_not_p1"]} races the driver '
        'starting first did not top qualifying. Grid 0 means a pit-lane start: those drivers '
        f'({facts["pit_lane_starts"]} in all) are placed at the back. The qualifying gap is from the weekend\'s '
        'qualifying times, capped at 7% (the 107% rule).',
        '- **Era weights.** 1.0 / 0.3 / 0.1, relative to the test season: for 2026, 2026 rows weigh 1.0, '
        '2022–2025 0.3 and 2018–2021 0.1, as in the spec. For the 2025 check the same rule gives 2022–2025 '
        '1.0 and 2018–2021 0.3. The weights were not tuned.',
        '- **Team pace and reliability** use only the team\'s races in the current regulation era (2018–21, '
        '2022–25, 2026). So 2026 round 1 has no team pace: that is correct, not a gap. Constructor ids also '
        'change with renames, which resets a team\'s history.',
        '- **Experience** counts starts since 2018 only, because the history starts there. Veterans are '
        'undercounted, which biases the experience effect the spec wants to measure.',
        '- **Reliability** treats any status other than Finished, Lapped or “+n Laps” as a DNF. '
        f'Jolpica\'s status detail shrinks from 2023 (distinct statuses per season: {_statuses(out)}), so '
        'mechanical failures cannot be told apart from crashes.',
        '- **`pre_season` against `race_week`.** There is no archived forecast or news, so `race_week` adds only '
        'recent form (last-3 finishes and the team-gap trend). Weather from the race itself is never used as a '
        'stand-in forecast.',
        '- **Pit stops** use race-session rows only, and lane times of 60 s or more (red flags, repairs) are '
        'dropped. OpenF1 has no pit data for 2023 rounds 1–6, so those are unknown. Race pace uses race laps '
        'within 107% of the fastest lap, without lap 1, in-laps and out-laps.',
        '- **Small samples.** One season is 23–24 races, so a difference in mean Brier needs the race-by-race '
        'count and the bootstrap interval next to it.',
        '',
        '## Leakage checks',
        '',
        '`tests/test_features.py` runs on a synthetic collector output:',
        '',
        '- For every race k, the collector output from k onward is deleted, except k\'s calendar row and entry '
        'list (and its qualifying and grid for `post_quali`). Every feature of k must be unchanged, at every stage.',
        '- k\'s finishing positions, statuses, points and laps are scrambled; no feature of k may change.',
        '- The full feature table, built with one read and then cut per race, must equal the rows built from '
        'the truncated data.',
        '',
        'The same truncation was also run once by hand on the real data, on 2026-12-17, for 2026-02-shanghai, '
        '2026-12-zandvoort and 2023-08-villeneuve. Every feature at every stage matched the full table.',
        '',
    ]
    return '\n'.join(lines)
