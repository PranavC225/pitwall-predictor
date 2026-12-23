"""Does a car's telemetry profile predict where it is faster or slower than its usual pace? The Phase 1 test.

A car profile (telemetry.session_strengths) says how much better or worse than its whole-lap gap a team is in each
class: full throttle, braking, slow, medium and fast corners, in percentage points of the class's time. A circuit's
mix is the share of lap time spent in each class. A team's fit to a circuit is its profile weighted by the mix, so
if profiles mean anything a team's qualifying gap should grow where its fit is poor:

    predicted change = profile . (mix of this race's circuit - mean mix of the circuits of its last RECENT_RACES)
    actual change    = qualifying gap at this race - mean gap over those races

Both are then demeaned across the teams of each race: profiles are measured against the field, the gap against
pole, and a shift every team shares (the pole car suiting the circuit) is not something a team's own fit predicts.
The target is features.History.quali_gap, the one the PR #27 pace check used.

No look-ahead and no test season:
- the profile rolls over sessions of earlier weekends in the same regulation era, keyed by race date so the target
  weekend's own qualifying is never in it; half-life HALF_LIFE_DAYS, shrunk toward 0 as if PRIOR_SESSIONS sessions
  had shown no difference; a row needs MIN_PROFILE_SESSIONS such sessions;
- a circuit's mix is the median over its dry sessions, never including the predicted race's weekend;
- only races whose Qualifying session was dry count, as targets and in the window of earlier races, of which a row
  needs MIN_RECENT; races with fewer than MIN_TEAMS rows are dropped;
- profiles, mixes and target rows come from the development seasons only.

Decision rule, fixed before the first run on real data:
    PASS if all three hold:
    1. the correlation of predicted and actual change has a 95% bootstrap interval, resampling races, above 0;
    2. the correlation beats the 95th percentile of N_SHUFFLES runs with circuit mixes reassigned between circuits,
       no circuit keeping its own;
    3. a walk-forward calibrated prediction (slope through 0 fitted on earlier races only, from
       MIN_CALIBRATION_ROWS rows on) has a lower mean squared error than predicting no change, with the 95%
       bootstrap interval of the difference below 0.
    Otherwise FAIL, or INCONCLUSIVE when fewer than MIN_RACES races survive the filters. FAIL means no car-fit
    effect of correlation DETECTABLE_CORR or more; smaller effects are not ruled out. Either way car fit does not
    enter the win model, and the circuit enters only through the race simulator (overtaking, tyre wear, safety
    cars, strategy).

Power, from the synthetic world in tests/test_pace_fit.py (10 teams, profile noise half the true spread), 20 seeds
each: a true correlation near 0.4 passes in 80% of runs with 39 races and 90% with 57, but in 50% with 21; near
0.3, 75% with 57 races; near 0.2, 40%. The calibration check is the one that fails first.
Reported, not deciding: the same test without demeaning, and with race pace (race_pace.py) as the target.
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from . import features, race_pace, telemetry
from .features import era
from .telemetry import CLASSES

HALF_LIFE_DAYS = 180.0
PRIOR_SESSIONS = 2.0
MIN_PROFILE_SESSIONS = 3
RECENT_RACES = 5
MIN_RECENT = 3
MIN_TEAMS = 5
N_SHUFFLES = 1000
BOOTSTRAP = 2000
MIN_CALIBRATION_ROWS = 30
MIN_RACES = 40  # fewer, and a correlation of DETECTABLE_CORR passes in under 80% of synthetic runs
DETECTABLE_CORR = 0.4
MIN_COVERAGE = 0.9  # share of each season's races with telemetry before the test will run
SEED = 0
SHARES = [f'share_{c}' for c in CLASSES]

Lookup = Callable[[str, str], 'np.ndarray | None']


def dry_qualifying(mix: pd.DataFrame) -> set[str]:
    """Races whose Qualifying session the telemetry marks dry."""
    q = mix[mix['session_name'] == 'Qualifying']
    return set(q.loc[q['dry'].astype(bool), 'race_id'])


def circuit_mixes(mix: pd.DataFrame, seasons: list[int]) -> pd.DataFrame:
    """Dry sessions with a checked reference lap, from the seasons: race_id, circuit_id and the class shares."""
    ok = mix[mix['dry'].astype(bool) & mix['reference_checked'].astype(bool) & mix['season'].isin(seasons)]
    return ok[['race_id', 'circuit_id', *SHARES]].dropna()


def mix_lookup(mixes: pd.DataFrame) -> Lookup:
    """lookup(circuit, race): the circuit's median mix over its sessions from weekends other than race; None when
    it has none."""
    table: dict[tuple[str, str | None], np.ndarray | None] = {}
    for circuit, rows in mixes.groupby('circuit_id'):
        table[(str(circuit), None)] = rows[SHARES].median().to_numpy(float)
        for race in rows['race_id'].unique():
            rest = rows[rows['race_id'] != race]
            table[(str(circuit), race)] = rest[SHARES].median().to_numpy(float) if len(rest) else None

    def lookup(circuit: str, race: str) -> np.ndarray | None:
        return table[(circuit, race)] if (circuit, race) in table else table.get((circuit, None))

    return lookup


def rolling_profile(strengths: pd.DataFrame, team: str, before: pd.Timestamp, season: int) -> tuple[np.ndarray, int]:
    """The team's class strengths over sessions of weekends before `before` in the same era, half-life weighted and
    shrunk toward 0, and how many sessions it rests on. strengths: session_strengths rows with the weekend's race
    date in `date`."""
    rows = strengths[(strengths['constructor_id'] == team) & (strengths['date'] < before)
                     & (strengths['season'].map(era) == era(season))]
    if rows.empty:
        return np.zeros(len(CLASSES)), 0
    w = 0.5 ** ((before - rows['date']).dt.days.to_numpy(float) / HALF_LIFE_DAYS)
    values = rows[list(CLASSES)].to_numpy(float)
    weight = (~np.isnan(values) * w[:, None]).sum(axis=0)
    return np.nansum(values * w[:, None], axis=0) / (weight + PRIOR_SESSIONS), len(rows)


def prepare(target: pd.DataFrame, strengths: pd.DataFrame, lookup: Lookup, races: pd.DataFrame,
            seasons: list[int]) -> list[dict[str, Any]]:
    """One row per team and race of the seasons that the rules allow: its circuit, the circuits of its window of
    earlier races, its rolled profile and its actual change. target: race_id, constructor_id, value. races:
    race_id, circuit_id, date (Timestamp), season."""
    meta = races[['race_id', 'circuit_id', 'date', 'season']]
    target = target[['race_id', 'constructor_id', 'value']].dropna().merge(meta, on='race_id').sort_values('date')
    rows = []
    for team, history in target.groupby('constructor_id'):
        history = history.reset_index(drop=True)
        for i in range(len(history)):
            race = history.iloc[i]
            season = int(race['season'])
            if season not in seasons:
                continue
            past = history.iloc[:i]
            past = past[past['season'].map(era) == era(season)].tail(RECENT_RACES)
            if len(past) < MIN_RECENT:
                continue
            if any(lookup(c, race['race_id']) is None for c in [race['circuit_id'], *past['circuit_id']]):
                continue
            profile, sessions = rolling_profile(strengths, str(team), race['date'], season)
            if sessions < MIN_PROFILE_SESSIONS:
                continue
            rows.append({'race_id': race['race_id'], 'constructor_id': team, 'date': race['date'], 'season': season,
                         'circuit_id': race['circuit_id'], 'past_circuits': tuple(past['circuit_id']),
                         'profile': profile, 'actual': float(race['value'] - past['value'].mean())})
    return rows


def predict(rows: list[dict[str, Any]], lookup: Lookup) -> pd.DataFrame:
    out = []
    for r in rows:
        here = np.asarray(lookup(r['circuit_id'], r['race_id']))
        before = np.mean([np.asarray(lookup(c, r['race_id'])) for c in r['past_circuits']], axis=0)
        out.append({'race_id': r['race_id'], 'constructor_id': r['constructor_id'], 'date': r['date'],
                    'season': r['season'], 'actual': r['actual'], 'predicted': float(r['profile'] @ (here - before))})
    return pd.DataFrame(out, columns=['race_id', 'constructor_id', 'date', 'season', 'actual', 'predicted'])


def scored(frame: pd.DataFrame, demean: bool) -> pd.DataFrame:
    """Races with at least MIN_TEAMS rows; with demean, predicted and actual less their mean over the race."""
    frame = frame[frame.groupby('race_id')['race_id'].transform('size') >= MIN_TEAMS].copy()
    if demean:
        for c in ('predicted', 'actual'):
            frame[c] = frame[c] - frame.groupby('race_id')[c].transform('mean')
    return frame.reset_index(drop=True)


def corr(frame: pd.DataFrame) -> float:
    if len(frame) < 3 or frame['predicted'].std() == 0 or frame['actual'].std() == 0:
        return np.nan
    return float(np.corrcoef(frame['predicted'], frame['actual'])[0, 1])


def race_bootstrap(frame: pd.DataFrame, stat: Callable[[pd.DataFrame], float], rng: np.random.Generator,
                   draws: int) -> tuple[float, float]:
    """95% interval of stat over resamples of whole races."""
    groups = list(frame.groupby('race_id').indices.values())
    values = [stat(frame.iloc[np.concatenate([groups[i] for i in rng.integers(len(groups), size=len(groups))])])
              for _ in range(draws)]
    return float(np.nanquantile(values, 0.025)), float(np.nanquantile(values, 0.975))


def calibrated(frame: pd.DataFrame) -> pd.DataFrame:
    """Walk-forward: each race's predictions scaled by the slope through 0 fitted on the rows of earlier races; races
    before MIN_CALIBRATION_ROWS earlier rows exist are dropped. Adds slope, model_sq and zero_sq (no change)."""
    frame = frame.sort_values('date')
    parts = []
    for _, rows in frame.groupby('race_id', sort=False):
        earlier = frame[frame['date'] < rows['date'].iloc[0]]
        if len(earlier) < MIN_CALIBRATION_ROWS:
            continue
        denom = float((earlier['predicted'] ** 2).sum())
        slope = float((earlier['predicted'] * earlier['actual']).sum()) / denom if denom > 0 else 0.0
        parts.append(rows.assign(slope=slope, model_sq=(rows['actual'] - slope * rows['predicted']) ** 2,
                                 zero_sq=rows['actual'] ** 2))
    if not parts:
        return pd.DataFrame(columns=[*frame.columns, 'slope', 'model_sq', 'zero_sq'])
    return pd.concat(parts, ignore_index=True)


def derangement(items: list[str], rng: np.random.Generator) -> dict[str, str]:
    """A random reassignment of the items in which none keeps its own place."""
    while True:
        perm = [items[i] for i in rng.permutation(len(items))]
        if all(a != b for a, b in zip(items, perm, strict=True)):
            return dict(zip(items, perm, strict=True))


def _remapped(lookup: Lookup, swap: dict[str, str]) -> Lookup:
    def look(circuit: str, race: str) -> np.ndarray | None:
        return lookup(swap[circuit], race)

    return look


def evaluate(target: pd.DataFrame, strengths: pd.DataFrame, mixes: pd.DataFrame, races: pd.DataFrame,
             seasons: list[int], *, demean: bool = True, shuffles: int = N_SHUFFLES,
             draws: int = BOOTSTRAP) -> dict[str, Any]:
    """The decision rule's three checks for one target; mixes from circuit_mixes."""
    rng = np.random.default_rng(SEED)
    lookup = mix_lookup(mixes)
    rows = prepare(target, strengths, lookup, races, seasons)
    frame = scored(predict(rows, lookup), demean)
    result: dict[str, Any] = {'rows': len(frame), 'races': frame['race_id'].nunique(),
                              'teams': frame['constructor_id'].nunique(), 'corr': corr(frame)}
    if np.isnan(result['corr']):
        return result | {'checks': {}, 'passed': False, 'verdict': 'INCONCLUSIVE'}
    result['corr_ci'] = race_bootstrap(frame, corr, rng, draws)
    circuits = sorted(mixes['circuit_id'].unique())
    null = [corr(scored(predict(rows, _remapped(lookup, derangement(circuits, rng))), demean))
            for _ in range(shuffles)]
    result['shuffled_median'] = float(np.nanmedian(null))
    result['shuffled_p95'] = float(np.nanquantile(null, 0.95))
    denom = float((frame['predicted'] ** 2).sum())
    result['slope'] = float((frame['predicted'] * frame['actual']).sum()) / denom if denom > 0 else np.nan
    cal = calibrated(frame)
    result['calibrated_rows'] = len(cal)
    result['mse_model'] = float(cal['model_sq'].mean()) if len(cal) else np.nan
    result['mse_zero'] = float(cal['zero_sq'].mean()) if len(cal) else np.nan
    result['mse_diff_ci'] = (race_bootstrap(cal, lambda f: float((f['model_sq'] - f['zero_sq']).mean()), rng, draws)
                             if len(cal) else (np.nan, np.nan))
    result['checks'] = {'correlation interval above 0': bool(result['corr_ci'][0] > 0),
                        'beats shuffled circuits': bool(result['corr'] > result['shuffled_p95']),
                        'calibrated beats no change': bool(result['mse_diff_ci'][1] < 0)}
    result['passed'] = all(result['checks'].values())
    result['verdict'] = ('PASS' if result['passed'] else 'FAIL' if result['races'] >= MIN_RACES
                         else 'INCONCLUSIVE')
    return result


def coverage(mix: pd.DataFrame, races: pd.DataFrame, seasons: list[int]) -> pd.DataFrame:
    """Per season: races, races with telemetry, races with a dry Qualifying session."""
    dry = dry_qualifying(mix)
    rows = []
    for season in seasons:
        ids = set(races.loc[races['season'] == season, 'race_id'])
        rows.append({'season': season, 'races': len(ids), 'telemetry': len(ids & set(mix['race_id'])),
                     'dry_qualifying': len(ids & dry)})
    return pd.DataFrame(rows)


def run(out: Path, cache: Path, seasons: list[int]) -> str:
    """The test on the saved telemetry tables (python -m pitwall_model telemetry first); refuses to run while any
    season's telemetry covers under MIN_COVERAGE of its races."""
    laps = pd.read_parquet(cache / 'telemetry_laps.parquet')
    mix = pd.read_parquet(cache / 'telemetry_mix.parquet')
    races = features.list_races(out)[['race_id', 'season', 'circuit_id', 'date']]
    races = races.assign(date=pd.to_datetime(races['date']))
    cov = coverage(mix, races, seasons)
    short = cov[cov['telemetry'] < MIN_COVERAGE * cov['races']]
    if len(short):
        raise SystemExit('pace-fit needs the full telemetry of the development seasons; short: '
                         + ', '.join(f"{r.season} ({r.telemetry} of {r.races})" for r in short.itertuples()))
    strengths = telemetry.session_strengths(laps)
    strengths = strengths[strengths['season'].isin(seasons)].merge(races[['race_id', 'date']], on='race_id')
    mixes = circuit_mixes(mix, seasons)
    dry = dry_qualifying(mix)
    quali = features.History(out, '9999-12-31').quali_gap
    quali = quali[quali['race_id'].isin(dry)]
    pace = race_pace.build(out)
    mixed = set(pace['races'].loc[pace['races']['mixed'], 'race_id'])
    pace_target = pace['teams'][~pace['teams']['race_id'].isin(mixed)]
    results = {'qualifying gap, demeaned (decides)': evaluate(quali, strengths, mixes, races, seasons),
               'qualifying gap, not demeaned': evaluate(quali, strengths, mixes, races, seasons, demean=False),
               'race pace, demeaned': evaluate(pace_target, strengths, mixes, races, seasons)}
    return render(results, cov, seasons)


def _interval(ci: tuple[float, float], fmt: str) -> str:
    return f'[{ci[0]:{fmt}}, {ci[1]:{fmt}}]'


def render(results: dict[str, dict[str, Any]], cov: pd.DataFrame, seasons: list[int]) -> str:
    primary = next(iter(results.values()))
    verdict = primary['verdict']
    meaning = {
        'PASS': 'Car fit moves the gap, so a later arm adds it to the model and checks the win Brier score.',
        'FAIL': (f'No car-fit effect of correlation {DETECTABLE_CORR:g} or more; smaller ones are not ruled out. Car '
                 'fit stays out of the win model, and the circuit enters through the race simulator instead.'),
        'INCONCLUSIVE': (f"Only {primary['races']} races survived the filters, under the {MIN_RACES} the test needs "
                         'to find an effect of its size reliably. Car fit stays out of the win model.')}
    lines = ['# Car fit', '',
             ('Does a car\'s qualifying-telemetry profile predict where it gains or loses against its recent form? '
              'Method and the decision rule, fixed before the first run, in `pitwall_model/pace_fit.py`; built by '
              f"`python -m pitwall_model pace-fit`. Development seasons only ({', '.join(map(str, seasons))})."), '',
             f'**Verdict: {verdict}.** {meaning[verdict]}', '',
             '## Coverage', '', '| season | races | with telemetry | dry qualifying |', '| --- | --- | --- | --- |']
    lines += [f'| {r.season} | {r.races} | {r.telemetry} | {r.dry_qualifying} |' for r in cov.itertuples()]
    lines += ['', '## Results', '',
              ('Correlation of predicted and actual change, its 95% interval over races, the 95th percentile of '
               f'{N_SHUFFLES} runs with circuit mixes reassigned, the slope through 0 (1 if profiles are exactly '
               'right), and the walk-forward calibrated mean squared error against predicting no change.'), '',
              ('| target | rows | races | correlation | interval | shuffled p95 | slope | MSE model | MSE no change '
               '| MSE difference interval | passes |'),
              '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |']
    for name, r in results.items():
        if 'corr_ci' not in r:
            lines.append(f"| {name} | {r['rows']} | {r['races']} | n/a | | | | | | | no |")
            continue
        lines.append(f"| {name} | {r['rows']} | {r['races']} | {r['corr']:+.3f} | {_interval(r['corr_ci'], '+.3f')} "
                     f"| {r['shuffled_p95']:+.3f} | {r['slope']:+.2f} | {r['mse_model']:.4f} | {r['mse_zero']:.4f} "
                     f"| {_interval(r['mse_diff_ci'], '+.4f')} | {'yes' if r['passed'] else 'no'} |")
    lines += ['', 'Checks on the deciding target:', '']
    lines += [f"- {name}: {'yes' if ok else 'no'}" for name, ok in primary.get('checks', {}).items()]
    return '\n'.join(lines) + '\n'
