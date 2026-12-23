"""Race pace corrected for tyres and fuel: one least-squares fit per race on its clean laps,

    lap time = driver pace + compound offset + wear(compound) x tyre age + fuel x lap number,

with the offset relative to the race's most-used compound. Clean laps are:
- dry: on a slick, no rain recorded within RAIN_LOOKBACK of the lap;
- green flag: not during a safety car, VSC or red flag, nor the lap or two after one (NEUTRAL_EXTRA_LAPS);
- not lap 1, not an in-lap or out-lap;
- on a compound with at least MIN_COMPOUND_LAPS such laps in the race, by a driver with at least MIN_DRIVER_LAPS;
- within OUTLIER_PCT of the driver's median clean lap (traffic, damage, a spin);
- on a compound linked to the most-used one through drivers who ran both: otherwise its offset and its drivers' pace
  cannot be told apart (Spa 2025, where three drivers ran only hards after the rain and everyone else mediums).
One refit drops residuals over OUTLIER_SD robust standard deviations. Lap number stands for fuel burn and track
evolution together. Tyre age counts every lap on the set, including those before the stint (tyre_age_at_start).

Wear and fuel can only be told apart where tyre age and lap number do not rise together: stops on different laps,
compounds in different orders. When lap number is close to a combination of the other terms (variance inflation
over MAX_LAP_VIF; the median race is about 2), fuel is held and only wear is fitted: at the median fitted slope of the
circuit's other races in the same regulation era, or FUEL_PRIOR when it has none. Spa 2025, where everyone ran one
set of slicks after the rain, and Mexico 2023, restarted on fresh sets after a red flag, are two.
A race with over MIXED_WET_SHARE of its laps wet or on a damp track is marked mixed: its lap-number slope is the
track drying, so its parameters are left out of the summaries, though its team pace is kept.

A team's pace in a race is its faster driver's, in percent over the fastest team: the same shape as
features.History.pace, which uses the median clean lap without these corrections.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from pitwall_collect.history import read_folder

from . import features

SLICKS = ('SOFT', 'MEDIUM', 'HARD')
MIN_COMPOUND_LAPS = 50
MIN_DRIVER_LAPS = 10
MIN_RACE_LAPS = 200  # clean laps needed to fit a race at all
FUEL_PRIOR = -0.06  # s per lap; the median over freely fitted 2023-2025 races is -0.058
MAX_LAP_VIF = 10.0
MIXED_WET_SHARE = 0.25
OUTLIER_PCT = 5.0
OUTLIER_SD = 3.0
RAIN_LOOKBACK = pd.Timedelta(minutes=10)
# After a period ends laps are still slow: the safety car's in-lap and the restart lap, or the VSC's end.
NEUTRAL_EXTRA_LAPS = {'sc': 2.0, 'vsc': 1.0, 'red': 2.0}
REASONS = ('lap_1', 'pit', 'neutralised', 'no_tyre', 'wet', 'rare_compound', 'slow', 'few_driver_laps',
           'unlinked_compound', 'residual')


def _ts(values: pd.Series) -> pd.Series:
    return pd.to_datetime(values, utc=True, format='ISO8601')


def neutralised(race_control: pd.DataFrame, typical_lap_s: float) -> list[tuple[pd.Timestamp, pd.Timestamp]]:
    """Time windows of safety car, VSC and red flag in one race, each extended past its end by
    NEUTRAL_EXTRA_LAPS typical laps. A period still open when the messages end runs to the end of time."""
    extra = {k: pd.Timedelta(seconds=v * typical_lap_s) for k, v in NEUTRAL_EXTRA_LAPS.items()}
    windows: list[tuple[pd.Timestamp, pd.Timestamp]] = []
    open_at: dict[str, pd.Timestamp] = {}
    rows = race_control.assign(at=_ts(race_control['date'])).sort_values('at')
    for at, message, flag in zip(rows['at'], rows['message'].fillna('').str.upper(), rows['flag'].fillna(''),
                                 strict=True):
        if 'VIRTUAL SAFETY CAR DEPLOYED' in message or 'VSC DEPLOYED' in message:
            open_at.setdefault('vsc', at)
        elif 'VIRTUAL SAFETY CAR ENDING' in message or 'VSC ENDING' in message:
            if 'vsc' in open_at:
                windows.append((open_at.pop('vsc'), at + extra['vsc']))
        elif 'SAFETY CAR DEPLOYED' in message:
            open_at.setdefault('sc', at)
        elif 'SAFETY CAR IN THIS LAP' in message:
            if 'sc' in open_at:
                windows.append((open_at.pop('sc'), at + extra['sc']))
        elif flag == 'RED':
            windows.append((at, at + extra['red']))
    end_of_time = pd.Timestamp.max.tz_localize('UTC')
    return windows + [(start, end_of_time) for start in open_at.values()]


def label_laps(laps: pd.DataFrame, stints: pd.DataFrame, pit_laps: pd.DataFrame, race_control: pd.DataFrame,
               rain_at: pd.Series) -> pd.DataFrame:
    """Every timed lap of one race with its compound, tyre age (age) and why it is left out (reason; None: clean).
    The first reason that applies is the one recorded, in the order of REASONS."""
    laps = laps.dropna(subset=['lap_duration']).astype({'driver_number': float, 'lap_number': int}).copy()
    stints = stints.astype({'driver_number': float})
    on = laps[['driver_number', 'lap_number']].merge(stints, on='driver_number')
    on = on[(on['lap_start'] <= on['lap_number']) & (on['lap_number'] <= on['lap_end'])]
    on = on.assign(age=on['tyre_age_at_start'] + on['lap_number'] - on['lap_start'])
    laps = laps.merge(on.drop_duplicates(['driver_number', 'lap_number'])[
        ['driver_number', 'lap_number', 'stint_number', 'compound', 'age']], on=['driver_number', 'lap_number'],
        how='left')
    start = _ts(laps['date_start'])
    end = start + pd.to_timedelta(laps['lap_duration'], unit='s')
    laps['reason'] = None

    def leave_out(mask: Any, reason: str) -> None:
        laps.loc[np.asarray(mask, dtype=bool) & laps['reason'].isna().to_numpy(), 'reason'] = reason

    leave_out(laps['lap_number'] == 1, 'lap_1')
    pits = set(zip(pit_laps['driver_number'].astype(float), pit_laps['lap_number'].astype(int), strict=True))
    in_lap = [(d, n) in pits for d, n in zip(laps['driver_number'], laps['lap_number'], strict=True)]
    leave_out(laps['is_pit_out_lap'].astype('boolean').fillna(False).astype(bool) | np.array(in_lap), 'pit')
    typical = float(laps['lap_duration'].median())
    hit = np.zeros(len(laps), dtype=bool)
    for a, b in neutralised(race_control, typical):
        hit |= ((start <= b) & (end >= a)).to_numpy()
    leave_out(hit, 'neutralised')
    leave_out(laps['compound'].isna() | (laps['compound'] == 'UNKNOWN'), 'no_tyre')
    rain = np.array([bool(((rain_at >= s - RAIN_LOOKBACK) & (rain_at <= e)).any()) for s, e in zip(start, end,
                                                                                                   strict=True)])
    leave_out(~laps['compound'].isin(SLICKS) | rain, 'wet')
    clean = laps['reason'].isna()
    counts = laps[clean].groupby('compound')['lap_number'].transform('size')
    leave_out(clean & (counts.reindex(laps.index).fillna(0) < MIN_COMPOUND_LAPS), 'rare_compound')
    clean = laps['reason'].isna()
    median = laps[clean].groupby('driver_number')['lap_duration'].transform('median').reindex(laps.index)
    leave_out(clean & (laps['lap_duration'] > median * (1 + OUTLIER_PCT / 100)), 'slow')
    clean = laps['reason'].isna()
    n = laps[clean].groupby('driver_number')['lap_number'].transform('size').reindex(laps.index)
    leave_out(clean & (n < MIN_DRIVER_LAPS), 'few_driver_laps')
    # Last, so no later filter can drop the laps that link two compounds. A driver loses all laps or none here.
    clean = laps['reason'].isna()
    if clean.any():
        leave_out(clean & ~laps['compound'].isin(linked_compounds(laps[clean])), 'unlinked_compound')
    return laps


def linked_compounds(clean: pd.DataFrame) -> set[str]:
    """The most-used compound and every compound reachable from it through drivers who ran both."""
    ran = clean.groupby('driver_number')['compound'].agg(set)
    reached = {str(clean['compound'].value_counts().idxmax())}
    grew = True
    while grew:
        grew = False
        for compounds in ran:
            if compounds & reached and not compounds <= reached:
                reached |= compounds
                grew = True
    return reached


def lap_vif(columns: list[np.ndarray], lap: np.ndarray) -> float:
    """Variance inflation of the lap-number term: 1 / (1 - R^2) of lap number on the other columns."""
    x = np.column_stack(columns)
    fitted = x @ np.linalg.lstsq(x, lap, rcond=None)[0]
    unexplained = float(((lap - fitted) ** 2).sum() / ((lap - lap.mean()) ** 2).sum())
    return 1 / unexplained if unexplained > 1e-9 else np.inf


def fit_race(clean: pd.DataFrame, fuel: float | None = None) -> tuple[dict[str, Any], np.ndarray]:
    """Least squares on one race's clean laps; with fuel given, or when the laps cannot identify it (lap_vif over
    MAX_LAP_VIF), that slope is held (at fuel, else FUEL_PRIOR) instead of fitted. Returns the parameters
    (fuel_fixed says which) and a mask of the laps the robust refit kept. pace[driver] is the driver's lap time at
    lap 0 on new tyres of the reference compound."""
    ref = str(clean['compound'].value_counts().idxmax())
    drivers = sorted(clean['driver_number'].unique())
    compounds = sorted(clean['compound'].unique())
    columns = [(clean['driver_number'] == d).to_numpy(float) for d in drivers]
    columns += [(clean['compound'] == c).to_numpy(float) for c in compounds if c != ref]
    columns += [((clean['compound'] == c) * clean['age']).to_numpy(float) for c in compounds]
    if np.linalg.matrix_rank(np.column_stack(columns)) < len(columns):
        raise ValueError('rank-deficient design: driver pace, compound offset and wear cannot all be identified')
    y = clean['lap_duration'].to_numpy(float)
    lap = clean['lap_number'].to_numpy(float)
    vif = lap_vif(columns, lap)
    if fuel is None:
        if vif <= MAX_LAP_VIF:
            x = np.column_stack([*columns, lap])
        else:
            fuel = FUEL_PRIOR
    if fuel is not None:
        y = y - fuel * lap
        x = np.column_stack(columns)
    beta = np.linalg.lstsq(x, y, rcond=None)[0]
    resid = y - x @ beta
    scale = 1.4826 * np.median(np.abs(resid - np.median(resid)))
    keep = np.abs(resid) <= OUTLIER_SD * scale if scale > 0 else np.ones(len(y), dtype=bool)
    beta = np.linalg.lstsq(x[keep], y[keep], rcond=None)[0]
    resid = y - x @ beta
    if fuel is not None:
        beta = np.append(beta, fuel)
        y = y + fuel * lap
        resid = y - np.column_stack([x, lap]) @ beta
    n_d = len(drivers)
    others = [c for c in compounds if c != ref]
    params = {'ref_compound': ref, 'fuel_fixed': fuel is not None, 'lap_vif': vif,
              'pace': dict(zip(drivers, beta[:n_d], strict=True)),
              'offset': {ref: 0.0, **dict(zip(others, beta[n_d:n_d + len(others)], strict=True))},
              'wear': dict(zip(compounds, beta[n_d + len(others):-1], strict=True)), 'fuel': float(beta[-1]),
              'resid_sd': float(resid[keep].std()), 'r2': float(1 - resid[keep].var() / y[keep].var())}
    return params, keep


def circuit_fuel(race_id: str, fitted: pd.DataFrame) -> float | None:
    """The median fuel slope of the other races at race_id's circuit in its regulation era. fitted: race_id,
    circuit_id, season and fuel_s_per_lap of races whose slope was fitted, including race_id's own row for its place."""
    me = fitted[fitted['race_id'] == race_id]
    if me.empty:
        return None
    circuit, season = me['circuit_id'].iloc[0], int(me['season'].iloc[0])
    others = fitted[(fitted['circuit_id'] == circuit) & (fitted['race_id'] != race_id) & fitted['fuel_fitted']
                    & (fitted['season'].map(features.era) == features.era(season))]
    return float(others['fuel_s_per_lap'].median()) if len(others) else None


def _race(laps: pd.DataFrame, stints: pd.DataFrame, pits: pd.DataFrame, race_control: pd.DataFrame,
          rain_at: pd.Series, fuel: float | None = None) -> tuple[dict[str, Any], list[dict[str, Any]]] | None:
    """One race's summary and driver paces; fuel, when given, is the slope to hold (from circuit_fuel)."""
    labelled = label_laps(laps, stints, pits, race_control, rain_at)
    clean = labelled[labelled['reason'].isna()]
    if len(clean) < MIN_RACE_LAPS:
        return None
    params, keep = fit_race(clean, fuel)
    labelled.loc[clean.index[~keep], 'reason'] = 'residual'
    used = labelled['reason'].isna()
    wet_share = float((labelled['reason'] == 'wet').mean())
    race = {'ref_compound': params['ref_compound'], 'fuel_s_per_lap': params['fuel'],
            'fuel_fixed': params['fuel_fixed'], 'fuel_from': 'circuit' if fuel is not None else
            'prior' if params['fuel_fixed'] else 'fit', 'lap_vif': params['lap_vif'], 'resid_sd': params['resid_sd'],
            'r2': params['r2'], 'laps_total': len(labelled), 'laps_used': int(used.sum()),
            **{f'out_{r}': int((labelled['reason'] == r).sum()) for r in REASONS},
            **{f'offset_{c}': params['offset'].get(c, np.nan) for c in SLICKS},
            **{f'wear_{c}': params['wear'].get(c, np.nan) for c in SLICKS},
            'wet_share': wet_share, 'mixed': wet_share > MIXED_WET_SHARE}
    per_driver = labelled[used].groupby('driver_number').size()
    best = min(params['pace'].values())
    drivers = [{'driver_number': d, 'laps': int(per_driver.get(d, 0)), 'pace_s': p,
                'pace_pct': (p - best) / best * 100} for d, p in params['pace'].items()]
    return race, drivers


EMPTY_RC = pd.DataFrame(columns=['date', 'category', 'flag', 'message'])
EMPTY_PIT = pd.DataFrame(columns=['driver_number', 'lap_number'])
NO_RAIN = pd.Series([], dtype='datetime64[ns, UTC]')


def race_sessions(out: Path) -> dict[str, dict[Any, Any]]:
    """Race-session OpenF1 rows keyed by session_key: laps, stints, pits, race control, and rain times."""
    def read(table: str, columns: list[str]) -> pd.DataFrame:
        return features._pandas(read_folder(out / 'parquet' / 'openf1' / table), columns)

    sessions = read('sessions', ['race_id', 'session_key', 'session_name'])
    keys = set(sessions.loc[sessions['session_name'] == 'Race', 'session_key'])

    def race_rows(frame: pd.DataFrame) -> dict[Any, pd.DataFrame]:
        return {k: g for k, g in frame[frame['session_key'].isin(keys)].groupby('session_key')}

    weather = read('weather', ['session_key', 'date', 'rainfall'])
    return {'laps': race_rows(read('laps', ['race_id', 'session_key', 'driver_number', 'lap_number', 'date_start',
                                            'lap_duration', 'is_pit_out_lap'])),
            'stints': race_rows(read('stints', ['session_key', 'driver_number', 'stint_number', 'lap_start',
                                                'lap_end', 'compound', 'tyre_age_at_start'])),
            'pits': race_rows(read('pit', ['session_key', 'driver_number', 'lap_number']).dropna()),
            'control': race_rows(read('race_control', ['session_key', 'date', 'category', 'flag', 'message'])),
            'rain': {k: _ts(g['date']) for k, g in race_rows(weather[weather['rainfall'].fillna(0) > 0]).items()}}


def build(out: Path) -> dict[str, pd.DataFrame]:
    """Per race: the fit's parameters (races), each driver's pace (drivers) and each team's (teams)."""
    tables = race_sessions(out)
    stints, pits, control, rain = tables['stints'], tables['pits'], tables['control'], tables['rain']
    meta = features.list_races(out)[['race_id', 'season', 'circuit_id', 'date']]
    inputs, fits = {}, {}
    for key, race_laps in tables['laps'].items():
        if key not in stints:
            continue
        inputs[key] = (race_laps, stints[key], pits.get(key, EMPTY_PIT), control.get(key, EMPTY_RC),
                       rain.get(key, NO_RAIN))
        got = _race(*inputs[key])
        if got is not None:
            fits[key] = (race_laps['race_id'].iloc[0], got)
    # A held slope comes from the circuit's own races where it has any.
    fitted = pd.DataFrame([{'race_id': race_id, 'fuel_s_per_lap': got[0]['fuel_s_per_lap'],
                            'fuel_fitted': not got[0]['fuel_fixed']} for race_id, got in fits.values()],
                          columns=['race_id', 'fuel_s_per_lap', 'fuel_fitted']).merge(meta, on='race_id')
    races, drivers = [], []
    for key, (race_id, got) in fits.items():
        held = circuit_fuel(race_id, fitted) if got[0]['fuel_fixed'] else None
        if held is not None:
            got = _race(*inputs[key], fuel=held) or got
        races.append({'race_id': race_id, 'session_key': key, **got[0]})
        drivers += [{'race_id': race_id, **row} for row in got[1]]

    entrants = features._pandas(read_folder(out / 'parquet' / 'jolpica' / 'results'),
                                ['race_id', 'driver_number', 'driver_id', 'constructor_id'])
    entrants = entrants.dropna(subset=['driver_number']).astype({'driver_number': float}).drop_duplicates(
        ['race_id', 'driver_number'])
    race_frame = pd.DataFrame(races).merge(meta, on='race_id', how='left')
    driver_frame = pd.DataFrame(drivers).merge(entrants, on=['race_id', 'driver_number'], how='left').merge(
        meta, on='race_id', how='left')
    counted = driver_frame[driver_frame['laps'] >= MIN_DRIVER_LAPS].dropna(subset=['constructor_id'])
    team = counted.groupby(['race_id', 'constructor_id', 'date', 'season'])['pace_s'].min().reset_index()
    fastest = team.groupby('race_id')['pace_s'].transform('min')
    team = team.assign(value=(team['pace_s'] - fastest) / fastest * 100)
    return {'races': race_frame, 'drivers': driver_frame, 'teams': team}


def save(tables: dict[str, pd.DataFrame], cache: Path) -> None:
    cache.mkdir(parents=True, exist_ok=True)
    for name, frame in tables.items():
        frame.to_parquet(cache / f'race_pace_{name}.parquet', index=False)


def _iqr(values: pd.Series, fmt: str) -> str:
    v = values.dropna()
    if v.empty:
        return 'n/a'
    return f'{v.median():{fmt}} [{v.quantile(0.25):{fmt}}, {v.quantile(0.75):{fmt}}]'


def render(tables: dict[str, pd.DataFrame], out: Path, dev_seasons: list[int]) -> str:
    races = tables['races'][tables['races']['season'].isin(dev_seasons)]
    teams = tables['teams'][tables['teams']['season'].isin(dev_seasons)]
    lines = ['# Race pace', '',
             ('Race pace corrected for tyres and fuel, one fit per race; method in `pitwall_model/race_pace.py`, '
              'built by `python -m pitwall_model race-pace`. Development seasons only '
              f"({', '.join(map(str, dev_seasons))})."), '',
             '## Coverage', '',
             '| season | races fitted | median clean laps | median laps | residual sd (s) | R² |',
             '| --- | --- | --- | --- | --- | --- |']
    for season, g in races.groupby('season'):
        lines.append(f"| {season} | {len(g)} | {g['laps_used'].median():.0f} | {g['laps_total'].median():.0f} | "
                     f"{g['resid_sd'].median():.2f} | {g['r2'].median():.2f} |")
    total = races['laps_total'].sum()
    mixed = races[races['mixed']]
    dry = races[~races['mixed']]
    lines += ['', 'Laps left out, by first reason, as a share of all timed laps: '
              + ', '.join(f"{r.replace('_', ' ')} {races[f'out_{r}'].sum() / total:.1%}" for r in REASONS) + '.',
              '', '## Parameters', '',
              (f'Median and middle half over the {len(dry)} races that were not mixed; mixed (over '
               f"{MIXED_WET_SHARE:.0%} of laps wet): {', '.join(mixed['race_id']) or 'none'}. Wear is seconds lost "
               'per lap of tyre age; fuel is seconds per lap of race distance (fuel burn and track evolution '
               f"together, negative when laps get faster), over races where it was fitted ({int((~dry['fuel_fixed']).sum())}; "
               'held at the circuit\'s median in '
               f"{', '.join(dry.loc[dry['fuel_from'] == 'circuit', 'race_id']) or 'none'}, at {FUEL_PRIOR:+.2f} in "
               f"{', '.join(dry.loc[dry['fuel_from'] == 'prior', 'race_id']) or 'none'}); offsets "
               'are against the medium in races where both compounds were fitted.'), '',
              '| parameter | value |', '| --- | --- |',
              f"| fuel and track (s per lap) | {_iqr(dry.loc[~dry['fuel_fixed'], 'fuel_s_per_lap'], '+.3f')} |"]
    for c in SLICKS:
        lines.append(f"| wear {c.lower()} (s per lap of age) | {_iqr(dry[f'wear_{c}'], '+.3f')} |")
    for c in ('SOFT', 'HARD'):
        lines.append(f"| {c.lower()} against medium (s) | "
                     f"{_iqr(dry[f'offset_{c}'] - dry['offset_MEDIUM'], '+.2f')} |")
    lines += ['', '## Wear by circuit', '', 'Median over seasons, mixed races left out; empty: compound not fitted.', '',
              '| circuit | races | soft | medium | hard | fuel and track | residual sd |',
              '| --- | --- | --- | --- | --- | --- | --- |']
    per = dry.groupby('circuit_id').agg(races=('race_id', 'size'), soft=('wear_SOFT', 'median'),
                                          medium=('wear_MEDIUM', 'median'), hard=('wear_HARD', 'median'),
                                          fuel=('fuel_s_per_lap', 'median'), sd=('resid_sd', 'median'))
    for circuit, r in per.sort_values('medium', ascending=False).iterrows():
        cells = ' | '.join('' if pd.isna(r[c]) else f'{r[c]:+.3f}' for c in ('soft', 'medium', 'hard', 'fuel'))
        lines.append(f'| {circuit} | {r.races:.0f} | {cells} | {r.sd:.2f} |')
    lines += ['', '## Against the uncorrected pace', '']
    crude = features.History(out, '9999-12-31').pace
    both = teams.merge(crude[['race_id', 'constructor_id', 'value']], on=['race_id', 'constructor_id'],
                       suffixes=('', '_crude'))
    rho = both.groupby('race_id')[['value', 'value_crude']].apply(lambda g: g['value'].corr(g['value_crude'],
                                                                                          method='spearman'))
    results = features._pandas(read_folder(out / 'parquet' / 'jolpica' / 'results'),
                               ['race_id', 'constructor_id', 'position'])
    winners = results[results['position'].astype(float) == 1][['race_id', 'constructor_id']]
    fastest = both.loc[both.groupby('race_id')['value'].idxmin(), ['race_id', 'constructor_id']]
    fastest_crude = both.loc[both.groupby('race_id')['value_crude'].idxmin(), ['race_id', 'constructor_id']]

    def share(f: pd.DataFrame) -> float:
        return float(f.merge(winners, on=['race_id', 'constructor_id']).shape[0] / max(len(f), 1))

    lines += [(f'Rank correlation of team pace with `features.History.pace` (median clean lap, uncorrected), median '
               f'over races: {rho.median():.2f}. The fastest team by corrected pace won the race in '
               f'{share(fastest):.0%} of races, by uncorrected pace in {share(fastest_crude):.0%}.')]
    return '\n'.join(lines) + '\n'
