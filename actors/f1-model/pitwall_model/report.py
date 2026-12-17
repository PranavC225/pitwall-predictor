"""Renders reports/backtest.md: the development-set backtest of the current feature round, and the log of
every round's single score on the test season."""

from __future__ import annotations

from dataclasses import asdict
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
        'settings': asdict(backtest.SETTINGS[round_name]),
        'test_temperature': {stage: p.attrs.get('temperature') for stage, p in test.items()},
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


def _settings_text(settings: backtest.Settings) -> str:
    podium = {'rescale': 'podium model rescaled to sum to 3 (capped at 1)',
              'logit': 'podium model, log-odds shifted per race to sum to 3',
              'harville': f'Harville from the win odds, λ = {settings.lam:g}'}[settings.podium]
    recency = ('off' if settings.season_decay is None
               else f'earlier seasons × {settings.season_decay:g}^(races so far this season)')
    return f"podium odds: {podium}; recency weighting: {recency}; calibration: {'on' if settings.calibrate else 'off'}"


HANDLING = {
    'team_dnf_rate_season': 'at an opener: last season\'s rate (`team_dnf_rate_last_season`); a team new this '
                            'season: imputer',
    'champ_position': 'at an opener: last season\'s final order; a driver with no last season: the back',
    'champ_points_share': 'at an opener: last season\'s share; rookie: 0',
    'driver_h2h_quali': 'rookie: 0.5', 'driver_h2h_race': 'rookie: 0.5', 'driver_positions_gained': 'rookie: 0',
    'driver_last3_finish': 'rookie: 10th',
}
ERA_SCOPED = {'team_quali_gap_pct', 'team_race_pace_delta_pct', 'team_pit_lane_s', 'team_dnf_rate', 'team_gap_trend',
              'team_race_minus_quali_pct'}


def _round1_table(tables: dict[str, pd.DataFrame]) -> pd.DataFrame:
    """Share of rows with a known value, before the season-start fallbacks, at season openers and at rookies'
    debuts (2019-2026), for every feature that is ever undefined there."""
    columns = list(dict.fromkeys(c for s in features.STAGES for c in features.FEATURES[s]))
    merged = tables['post_quali'].merge(tables['pre_season'][['race_id', 'driver_id', 'champ_points_share']],
                                        on=['race_id', 'driver_id'])
    merged = merged[merged['season'].between(2019, 2026)]
    columns = [c for c in columns if c in merged]
    era_start = merged['season'].map(features.era) == merged['season']
    opener = merged['is_season_start'] == 1
    groups = {'normal opener': opener & ~era_start, 'era-start opener (2022, 2026)': opener & era_start,
              'rookie debut': merged['is_rookie'] == 1, 'other races': ~opener & (merged['is_rookie'] == 0)}
    known = pd.DataFrame({name: merged.loc[mask, columns].notna().mean() for name, mask in groups.items()})
    known = known[(known.drop(columns='other races') < 0.99).any(axis=1)]
    handling = [HANDLING.get(c, 'era start, new or renamed team: imputer (not filled across the era reset)'
                             if c in ERA_SCOPED else 'imputer') for c in known.index]
    return known.assign(handling=handling).rename_axis('feature').reset_index()


def _season_start_section(tables: dict[str, pd.DataFrame], openers: pd.DataFrame | None) -> list[str]:
    lines = ['## Season openers', '',
             'The first real prediction will be the 2027 opener, so round r3 makes round 1 of a season explicit.', '',
             '**The three off-scale races of r2\'s raw podium model** (diagnosed on 2026-12-18 from each feature\'s '
             'share of the podium log-odds):', '',
             '- **Albert Park 2023 (sum 0.03) and Jeddah 2023 (5.23): an OpenF1 cold start, not a season start.** '
             'Race pace, race-minus-qualifying pace and practice long runs are known for every driver of the test '
             'race but for 1–2% of training rows, all from one or two 2023 races. Median imputation fills the rest, '
             'so the scaler learns a near-zero spread and a real value lands at z ≈ 45–53: −12 log-odds per driver '
             'at Albert Park. A guard that admits a feature only once it is known in 5 training races fixed both '
             'races but cost dev Brier at every stage (pooled win 0.02997 → 0.03037), since early-2023 race pace '
             'was informative. It is not in r3: OpenF1 now covers four seasons, so this cannot recur.',
             '- **Miami 2025 (4.92): an upstream gap.** Jolpica has the qualifying order but blank Q1–Q3 times, so '
             '`quali_gap_pct` was missing for all 20 drivers and its missing-value flag added +1.5 log-odds to each. '
             'From r3, a race with no Jolpica times takes the gap from OpenF1\'s Qualifying-session laps (fastest '
             'lap per driver). At Miami 2025 that gives all 20 gaps, rank correlation 0.997 with Jolpica\'s order; '
             'at Suzuka 2025 the two sources agree exactly.',
             '- **The season-start case:** at Bahrain 2023 the current-season DNF rate was missing for every '
             'driver, as at every opener. Its missing-value flag worked as a season-start flag and added +0.28.', '',
             '**Features undefined at round 1**, share of rows known (2019–2026, before the fallbacks):', '',
             md_table(_round1_table(tables), 2), '',
             'Rookies get `is_rookie` (a model feature) and the defaults above; a rookie is a driver with no start in '
             'the data before the race, from 2019 (the data starts in 2018, so 2019\'s "rookies" include drivers '
             'returning after a gap). The defaults are fixed constants, never learned from other rows. '
             '`is_season_start` is set at every opener and drives the fallbacks, but is not a model feature: it is '
             'the same for every driver in a race, so it can move a race\'s odds total but never the order. As a '
             'feature it took a positive coefficient from a handful of training openers and lifted every opener\'s '
             'raw podium log-odds by 0.15–0.34, failing 19 of 48 opener checks against 13 without it. Imputation '
             'and scaling are fitted on training rows only (`tests/test_backtest.py`).', '']
    if openers is None or openers.empty:
        return lines
    rounds = list(dict.fromkeys(openers['round']))
    wide = openers.pivot_table(index='race_id', columns=['stage', 'target', 'round'], values='sum')
    centre = {'win': 1.0, 'podium': 3.0}
    rows = []
    for race_id, row in wide.iterrows():
        record: dict[str, Any] = {'opener': race_id}
        for stage in features.STAGES:
            for target in ('win', 'podium'):
                record[f'{stage} {target}'] = ' / '.join(
                    f'{row[(stage, target, r)]:.2f}' + ('' if abs(row[(stage, target, r)] - centre[target])
                                                       <= 0.2 * centre[target] else '*') for r in rounds)
        rows.append(record)
    failing = {r: int(((openers['round'] == r) & ((openers['sum'] - openers['target'].map(centre)).abs()
                                                  > 0.2 * openers['target'].map(centre))).sum()) for r in rounds}
    lines += [f'**Raw odds summed over each opener, before rescaling** ({" / ".join(rounds)}; `*` is more than '
              '20% from 1 for win or 3 for podium):', '', md_table(pd.DataFrame(rows)), '',
              'Cells off by more than 20%: ' + ', '.join(f'{r}: {n} of {len(openers[openers["round"] == r])}'
                                                        for r, n in failing.items()) + '. '
              '`tests/test_openers.py` checks every cell on the real data. The cells still off under r3 are marked '
              'as expected failures with their cause: the era starts (2022, and 2026 after qualifying), where '
              'team pace and reliability are undefined by the era reset and are not filled across it; and the '
              'Bahrain openers of 2023 and 2024, a race-level shift from features near-constant within the race '
              '(team qualifying-gap level, starts at a circuit raced every year) rather than a season-start gap. '
              'The 2027 opener is not an era start but is at Bahrain, so its raw totals may run high; the per-race '
              'rescaling to 1 and 3 fixes the total, not the order.', '']
    return lines


def _podium_stats(predictions: pd.DataFrame, name: str) -> dict[str, Any]:
    p, y = predictions[f'p_podium_{name}'], predictions['podium']
    sums = predictions.groupby('race_id')[f'p_podium_{name}'].sum()
    scores = backtest.per_race_scores(predictions, name)
    return {'max': float(p.max()), 'median': float(p.median()), '99th pct': float(p.quantile(0.99)),
            'rows ≥ 0.999': int((p >= 0.999).sum()),
            'rows ≤ 1e-6 (of them on the podium)': f'{int((p <= 1e-6).sum())} ({int(((p <= 1e-6) & (y == 1)).sum())})',
            'podiums given < 1%': int(((p < 0.01) & (y == 1)).sum()),
            'sum per race': f'{sums.min():.3f}–{sums.max():.3f}',
            'Brier podium': float(scores['brier_podium'].mean()), 'log-loss podium': float(scores['log_loss_podium'].mean())}


def _podium_section(dev: dict[str, pd.DataFrame]) -> list[str]:
    """How the logistic regression's podium odds are made, before and after round r2's change of method."""
    names = list(features.ROUNDS)
    previous = names[names.index(features.CURRENT_ROUND) - 1]
    rows, raw_rows = [], []
    for stage in features.STAGES:
        predictions = dev[stage]
        for name, round_name in (('model_prev', previous), ('model', features.CURRENT_ROUND)):
            if f'p_podium_{name}' not in predictions:
                continue
            method = backtest.SETTINGS[round_name].podium
            rows.append({'stage': stage, 'round': round_name, 'method': method, **_podium_stats(predictions, name)})
            raw = f'raw_podium_{name}'
            if raw in predictions:
                sums = predictions.groupby('race_id')[raw].sum()
                capped = predictions[f'p_podium_{name}'] >= backtest.PODIUM_BOUNDS[1] - 1e-9
                misses = capped & (predictions['podium'] == 0)
                if method != 'rescale':
                    capped = misses = pd.Series(False, index=predictions.index)
                odd = sums[(sums < 1) | (sums > 4.5)].round(2)
                raw_rows.append({'stage': stage, 'round': round_name, 'method': method, 'raw max': float(predictions[raw].max()),
                                 'raw sum per race (min / median / max)':
                                     f'{sums.min():.2f} / {sums.median():.2f} / {sums.max():.2f}',
                                 'raw < 0.001': f'{(predictions[raw] < 1e-3).mean():.0%}',
                                 'max of raw × 3 / race sum (before any cap)': float(
                                     (predictions[raw] * 3 / predictions.groupby('race_id')[raw].transform('sum')).max()),
                                 'set to 1 by the method': f'{int(capped.sum())} rows, {int(misses.sum())} missed',
                                 'races with raw sum < 1 or > 4.5':
                                     ', '.join(f'{r} ({s:g})' for r, s in odd.items()) or 'none'})
    lines = ['## Podium odds', '',
             'Rounds r0 and r1 fitted a separate podium logistic regression and rescaled its odds per race to sum '
             'to 3, capped at 1 and floored at the driver\'s win odds. The raw podium odds do not sum to 3, and '
             'in a race where the model is off scale they are scaled by up to ~100×. The cap then gives some '
             'drivers a certain podium. A capped driver who misses the podium costs −log(1e-6) ≈ 13.8 in '
             'log-loss. At `post_quali` five such rows held 19% of r1\'s podium log-loss: without their cost it '
             'falls from 0.261 to 0.211, under the grid\'s 0.234. So the cap, not the podium signal, caused the gap. '
             'Few podium finishers sat in the low tail: 4 of 248 rows with raw odds under 0.001 '
             '(5% of the log-loss).', '',
             'Two replacements were tried on dev (see the tuning table). **Log-odds shift (chosen):** the podium '
             'model is kept, and per race one constant is added to every driver\'s log-odds so the odds sum to 3, '
             'each at least the driver\'s win odds. Nothing is capped, the model\'s order survives and every '
             'value stays strictly inside (0, 1). **Harville (Plackett–Luce)** from the win odds, with a discount '
             'λ for second and third place: better podium log-loss than the rescale, worse podium Brier, since it '
             'throws away the podium model\'s own signal. `tests/test_backtest.py` checks that every podium '
             'probability of every competitor at every stage lies in (0, 1) and that each race sums to 3. The '
             'baselines keep their own podium rates.', '',
             'At `post_quali` three races are off scale in the raw podium model (raw sum < 1 or > 4.5); two are in the first weeks '
             'of 2023. A likely cause, not yet checked: OpenF1 features first appear in a test race while almost no '
             'training row has them, so the missing-value indicators rest on a handful of rows. A candidate for r3; '
             'not changed in r2.', '',
             'Raw odds of the podium model (dev):', '', md_table(pd.DataFrame(raw_rows), 4), '',
             'Final podium odds of the logistic regression (dev):', '', md_table(pd.DataFrame(rows), 4), '']
    return lines


def _tuning_section(tuning: dict[str, Any] | None) -> list[str]:
    if not tuning:
        return []
    rows = [{'step': s['step'], 'features': s['features'], **{COLUMNS[m]: s['pooled'][m] for m in
            ('brier_win', 'brier_podium', 'log_loss_win', 'log_loss_podium')}} for s in tuning['steps']]
    chosen = backtest.Settings(**tuning['chosen'])
    return [f'## Tuning round {features.CURRENT_ROUND} on the development set', '',
            'Each setting was tried in turn with the logistic regression on 2023–2025, scores pooled over the '
            f'three stages (mean of the stage means). Rule, fixed before the runs: {tuning["rule"]}. Every value '
            'tried is listed. Calibration is scored prequentially: each race uses a temperature fitted only on '
            f'earlier dev races, none for the first {backtest.CALIBRATION_MIN_RACES}.', '',
            md_table(pd.DataFrame(rows), 5), '', f'Chosen: {_settings_text(chosen)}.', '']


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
           out: Path, tuning: dict[str, Any] | None = None, openers: pd.DataFrame | None = None) -> str:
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
        '- **Default model:** the L2 logistic regression. LightGBM runs as a comparison only, with the same '
        'features and settings.',
        f'- **Round {features.CURRENT_ROUND} settings:** {_settings_text(backtest.SETTINGS[features.CURRENT_ROUND])}. '
        'A round is its features plus these settings; "previous round" runs with its own settings.',
        f'- **Feature rounds:** `r0` is the first backtest\'s feature set; `{features.CURRENT_ROUND}` adds '
        + ', '.join(f'`{c}`' for c in new) + '.',
        '- **Competitors at every stage:** the logistic regression, LightGBM, uniform odds (1/N win, 3/N podium) '
        'and a baseline. After qualifying the baseline is the grid: each grid slot\'s historical win and podium '
        'rate. Before qualifying (`pre_season`, `race_week`) it is the championship order before the race, '
        'turned into odds the same way: each championship position\'s historical win and podium rate.',
        '- **Scores** match `src/lib/model.ts`: Brier is the mean squared error over the drivers of one race, '
        'log-loss is binary and clamped to [1e-6, 1 − 1e-6]; tables show the mean over races. Odds are '
        'normalised per race: win odds sum to 1; podium odds sum to 3, lie inside (0, 1) and never fall '
        'below the same driver\'s win odds (see Podium odds for how).',
        '',
    ]
    lines += _rounds_section(rounds)
    lines += _dev_section(dev)
    lines += _test_section(rounds)
    lines += _season_start_section(tables, openers)
    lines += _podium_section(dev)
    lines += _tuning_section(tuning)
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
        '## Round r2',
        '',
        '- `champ_points_share` (`pre_season`, `race_week`): the driver\'s share of all race and sprint points '
        'scored so far this season; before the first race, last season\'s share. Unknown for a driver with no '
        'race in that season. `champ_position`, the baseline\'s input, is a feature at the same stages. After '
        'qualifying the grid takes their place, so `post_quali` keeps r1\'s features.',
        '- **Podium odds** by a per-race log-odds shift of the podium model (see Podium odds).',
        '- **Within-season recency:** once k races of the predicted season are in training, rows of earlier '
        'seasons are weighted era weight × d^k and this season\'s rows keep their era weight, so this season '
        'counts more as it goes on. At the first race of a season nothing changes.',
        '- **Calibration** (tried, not adopted): one temperature a per stage, p_win ∝ p_win^a, fitted by win '
        'log-loss, scored prequentially on dev. It made win Brier and log-loss worse, so r2 runs without it. '
        'Had it been adopted, the test season would use one temperature fitted on all dev predictions.',
        '',
        '## Round r3',
        '',
        '- `is_rookie`: no start in the data before this race (from 2019). A rookie\'s undefined driver features '
        'take fixed defaults (see Season openers) instead of the imputer\'s median and missing flag.',
        '- **Season-opener fallbacks:** the current-season DNF rate takes last season\'s; the championship '
        'features already used last season\'s order and share. `is_season_start` drives them and is not a model '
        'feature.',
        '- **Qualifying gap from OpenF1** when Jolpica has no qualifying times (Miami 2025).',
        '- **No new tuning:** r3 keeps r2\'s settings. A coverage guard was tried and not kept (see Season '
        'openers). On dev the fallbacks and `is_rookie` move pooled Brier from 0.02997 / 0.07542 (win / podium) '
        'to 0.02990 / 0.07532.',
        '- **2027 opener dry run:** `python -m pitwall_model dryrun` builds `pre_season` features for 2027 round 1 '
        'at Bahrain (placeholder date 2027-03-07) from all history, with the last 2026 race\'s line-up and the '
        'lowest scorer\'s seat given to a rookie, and prints the top 5. It writes nothing.',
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
        'the back. From r2 it is also a model feature before qualifying.',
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
