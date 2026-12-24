"""Each driver's fastest qualifying lap from OpenF1 telemetry (collected by `pitwall_collect telemetry`), put on
one distance axis per session so drivers can be compared section by section.

The session's fastest lap is the reference. Its distance axis comes from integrating speed; every other lap is
placed on it by matching positions (x, y) to the reference's path near where its own integrated distance says
it is. Each 5 m step of the reference is one class: full throttle, braking, or a slow (< 120 km/h), medium
(120 to 200) or fast (200 and up) corner. A circuit's mix is the share of the reference lap's time in each class;
a lap's class time is the time it spends over the reference's steps of that class.

Samples come about every 0.27 s, 22 m apart at 300 km/h. Minimum corner speeds and time per class are usable;
braking points are not measured. Corners here are speed minima on the reference lap, not the official turn
numbers, which also count flat-out kinks.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from pitwall_collect.circuits import load_circuit_map
from pitwall_collect.history import read_folder
from scipy.signal import find_peaks

from . import features

CLASSES = ('full_throttle', 'braking', 'slow', 'medium', 'fast')
SLOW_KMH, FAST_KMH = 120.0, 200.0
FULL_THROTTLE = 98.0
GRID_M = 5.0
SEARCH_M = 150.0  # a lap's position is matched within this distance of where its integrated distance puts it
# OpenF1 drops a sample now and then: gaps of 1.2 s are common. A lap with a gap over 2 s is incomplete; each
# lap's largest gap is kept (max_gap_s) for stricter filters.
MAX_GAP_S = 2.0
CORNER_PROMINENCE_KMH = 10.0
CORNER_MIN_GAP_M = 80.0
CORNER_WINDOW_M = 60.0  # a lap's minimum speed at a corner: within this distance of the reference apex
CORNER_EDGE_M = 50.0  # entry and exit speeds: this far before and after the reference apex
MAX_CORNER_SPACING_M = 30.0  # samples further apart than this around a corner may miss its apex
DIST_TOLERANCE = 0.03  # a reference lap's integrated distance must be within 3% of the circuit's length
RAIN_LOOKBACK = pd.Timedelta(minutes=10)
SLICKS = ('SOFT', 'MEDIUM', 'HARD')
DRY_SLICK_SHARE = 0.9  # a dry session: at least this share of its fastest laps on slicks, and no rain near the reference
MIN_LAP_M = 1000.0  # a lap whose speed integrates to less is broken data (one 2023 Jeddah lap reports 0 km/h)
DELETION = re.compile(r'CAR (?P<car>\d+) \(\w+\) TIME (?P<min>\d+):(?P<sec>\d+\.\d+) (?P<what>DELETED|WILL BE REINSTATED|REINSTATED)')

CAR_COLUMNS = ['race_id', 'season', 'session_key', 'session_name', 'driver_number', 'lap_number', 'lap_date_start',
               'lap_duration', 'date', 'speed', 'throttle', 'brake']
LOCATION_COLUMNS = ['session_key', 'driver_number', 'date', 'x', 'y']


def _seconds(dates: pd.Series, start: str) -> np.ndarray:
    since = pd.to_datetime(dates, utc=True, format='ISO8601') - pd.Timestamp(start)
    return since.dt.total_seconds().to_numpy(dtype=float)


def lap_trace(car: pd.DataFrame, location: pd.DataFrame | None, start: str, duration: float) -> pd.DataFrame | None:
    """The lap from its start (t = 0) to its end (t = duration): speed, throttle, brake, x, y (NaN without
    location), and dist_m from integrating speed. None if the samples do not span the lap, leave a gap, or
    integrate to less than MIN_LAP_M."""
    t_all = _seconds(car['date'], start)
    order = np.argsort(t_all)
    t_all = t_all[order]
    if len(t_all) < 2 or t_all[0] > 0 or t_all[-1] < duration:
        return None
    inside = (t_all > 0) & (t_all < duration)
    t = np.concatenate([[0.0], t_all[inside], [duration]])
    if np.diff(t).max() > MAX_GAP_S:
        return None
    trace = {c: np.interp(t, t_all, car[c].to_numpy(dtype=float)[order]) for c in ('speed', 'throttle', 'brake')}
    if location is not None and len(location) >= 2:
        t_loc = _seconds(location['date'], start)
        o = np.argsort(t_loc)
        for c in ('x', 'y'):
            trace[c] = np.interp(t, t_loc[o], location[c].to_numpy(dtype=float)[o])
    else:
        trace['x'] = trace['y'] = np.full(len(t), np.nan)
    speed_ms = trace['speed'] / 3.6
    dist = np.concatenate([[0.0], np.cumsum(np.diff(t) * (speed_ms[1:] + speed_ms[:-1]) / 2)])
    if dist[-1] < MIN_LAP_M:
        return None
    return pd.DataFrame({'t': t, **trace, 'dist_m': dist})


def reference_grid(ref: pd.DataFrame, step: float = GRID_M) -> pd.DataFrame:
    """The reference lap every `step` metres along its integrated distance, with the class of each step."""
    length = float(ref['dist_m'].iloc[-1])
    d = np.append(np.arange(0.0, length, step), length)
    grid = pd.DataFrame({'d': d, **{c: np.interp(d, ref['dist_m'], ref[c]) for c in
                                    ('t', 'speed', 'throttle', 'brake', 'x', 'y')}})
    grid['cls'] = classify(grid['speed'].to_numpy(), grid['throttle'].to_numpy(), grid['brake'].to_numpy())
    return grid


def classify(speed: np.ndarray, throttle: np.ndarray, brake: np.ndarray) -> np.ndarray:
    """Brake is reported as 0 or 100, so an interpolated value over half is braking."""
    cls = np.where(speed < SLOW_KMH, 'slow', np.where(speed < FAST_KMH, 'medium', 'fast')).astype(object)
    cls[throttle >= FULL_THROTTLE] = 'full_throttle'
    cls[brake > 50] = 'braking'
    return cls


def project(trace: pd.DataFrame, grid: pd.DataFrame) -> tuple[np.ndarray, bool]:
    """The lap's samples as distances on the reference axis, and whether positions were used. Each sample takes
    the nearest reference point within SEARCH_M of its scaled integrated distance; without positions, the
    scaled integrated distance itself."""
    length = float(grid['d'].iloc[-1])
    guess = trace['dist_m'].to_numpy() / float(trace['dist_m'].iloc[-1]) * length
    ref_xy = grid[['x', 'y']].to_numpy()
    xy = trace[['x', 'y']].to_numpy()
    if np.isnan(ref_xy).any() or np.isnan(xy).any():
        return guess, False
    step = float(grid['d'].iloc[1])
    reach = int(SEARCH_M / step)
    centre = np.clip(np.round(guess / step).astype(int), 0, len(grid) - 1)
    window = np.clip(centre[:, None] + np.arange(-reach, reach + 1)[None, :], 0, len(grid) - 1)
    gaps = np.hypot(*(ref_xy[window] - xy[:, None, :]).transpose(2, 0, 1))
    d = grid['d'].to_numpy()[window[np.arange(len(window)), gaps.argmin(axis=1)]]
    d = np.maximum.accumulate(d)
    d[0], d[-1] = 0.0, length  # a timed lap starts and ends on the line
    return d, True


def class_times(grid: pd.DataFrame, d: np.ndarray, t: np.ndarray) -> dict[str, float]:
    """Seconds the lap spends over the reference's steps of each class. They sum to the lap time."""
    keep = np.concatenate([[True], np.diff(d) > 0])  # equal distances (a sample matched twice) would break interp
    at = np.interp(grid['d'].to_numpy(), d[keep], t[keep])
    step = np.diff(at)
    cls = grid['cls'].to_numpy()[:-1]
    return {c: float(step[cls == c].sum()) for c in CLASSES}


def corners(grid: pd.DataFrame) -> pd.DataFrame:
    """Speed minima of the reference lap, numbered in lap order, with their class by apex speed."""
    speed = grid['speed'].to_numpy()
    apex, _ = find_peaks(-speed, prominence=CORNER_PROMINENCE_KMH, distance=max(1, int(CORNER_MIN_GAP_M / GRID_M)))
    rows = [{'corner': i + 1, 'dist_m': float(grid['d'].iloc[a]), 'ref_min_kmh': float(speed[a]),
             'cls': 'slow' if speed[a] < SLOW_KMH else 'medium' if speed[a] < FAST_KMH else 'fast', 'index': int(a)}
            for i, a in enumerate(apex)]
    return pd.DataFrame(rows, columns=['corner', 'dist_m', 'ref_min_kmh', 'cls', 'index'])


def _corner_rows(apexes: pd.DataFrame, grid: pd.DataFrame, d: np.ndarray, trace: pd.DataFrame,
                 keep: np.ndarray) -> list[dict[str, Any]]:
    """Per corner: the lap's minimum speed near the reference apex, its speed CORNER_EDGE_M before and after,
    and the widest spacing between its samples around the corner (large: the apex may fall between samples)."""
    on = grid['d'].to_numpy()
    speed_on = np.interp(on, d[keep], trace['speed'].to_numpy()[keep])
    reach = int(CORNER_WINDOW_M / GRID_M)
    rows = []
    for c in apexes.itertuples():
        lo, hi = max(0, c.index - reach), min(len(grid), c.index + reach + 1)
        near = d[max(0, np.searchsorted(d, on[lo]) - 1):np.searchsorted(d, on[hi - 1], side='right') + 1]
        rows.append({'corner': c.corner, 'dist_m': c.dist_m, 'cls': c.cls, 'ref_min_kmh': c.ref_min_kmh,
                     'min_kmh': float(speed_on[lo:hi].min()),
                     'entry_kmh': float(np.interp(c.dist_m - CORNER_EDGE_M, on, speed_on)),
                     'exit_kmh': float(np.interp(c.dist_m + CORNER_EDGE_M, on, speed_on)),
                     'max_spacing_m': float(np.diff(near).max()) if len(near) > 1 else np.nan})
    return rows


def _session(car: pd.DataFrame, location: dict[Any, pd.DataFrame], meta: pd.DataFrame,
             track_length: float | None) -> dict[str, list[dict[str, Any]]]:
    """meta: per driver_number, the lap's compound, rain_near and deleted flags."""
    laps = car.drop_duplicates('driver_number').set_index('driver_number')
    traces = {}
    for driver, rows in car.groupby('driver_number'):
        lap = laps.loc[driver]
        traces[driver] = lap_trace(rows, location.get(driver), lap['lap_date_start'], float(lap['lap_duration']))
    complete = {d: tr for d, tr in traces.items() if tr is not None}
    base = {k: laps.iloc[0][k] for k in ('race_id', 'season', 'session_key', 'session_name')}
    out: dict[str, list[dict[str, Any]]] = {'laps': [], 'corners': [], 'mix': []}
    if not complete:
        out['mix'].append({**base, 'laps_total': len(traces), 'laps_complete': 0})
        return out

    def flag(driver: Any, name: str) -> Any:
        return meta.at[driver, name] if driver in meta.index else None

    def ratio(trace: pd.DataFrame) -> float:
        return float(trace['dist_m'].iloc[-1]) / track_length if track_length else np.nan

    # The reference: the fastest complete lap that was not deleted and whose distance matches the circuit.
    checked = {d: tr for d, tr in complete.items()
               if not flag(d, 'deleted') and (not track_length or abs(ratio(tr) - 1) <= DIST_TOLERANCE)}
    pool = checked or complete
    ref_driver = min(pool, key=lambda d: float(laps.loc[d, 'lap_duration']))
    grid = reference_grid(complete[ref_driver])
    apexes = corners(grid)
    ref_times = class_times(grid, grid['d'].to_numpy(), grid['t'].to_numpy())
    ref_lap = float(laps.loc[ref_driver, 'lap_duration'])
    compounds = [flag(d, 'compound') for d in traces]
    slick_share = sum(c in SLICKS for c in compounds) / len(compounds)
    compound = flag(ref_driver, 'compound')
    dry = compound in SLICKS and not flag(ref_driver, 'rain_near') and slick_share >= DRY_SLICK_SHARE
    for driver, trace in traces.items():
        row = {**base, 'driver_number': int(driver), 'lap_number': int(laps.loc[driver, 'lap_number']),
               'lap_duration': float(laps.loc[driver, 'lap_duration']), 'complete': trace is not None,
               'is_reference': driver == ref_driver, 'session_dry': dry, 'compound': flag(driver, 'compound'),
               'rain_near': bool(flag(driver, 'rain_near')), 'deleted': bool(flag(driver, 'deleted'))}
        if trace is not None:
            d, projected = project(trace, grid)
            keep = np.concatenate([[True], np.diff(d) > 0])
            scaled = trace['dist_m'].to_numpy() / float(trace['dist_m'].iloc[-1]) * float(grid['d'].iloc[-1])
            times = class_times(grid, d, trace['t'].to_numpy())
            dt = np.diff(trace['t'].to_numpy())
            row.update({'projected': projected, 'dist_integrated_m': float(trace['dist_m'].iloc[-1]),
                        'dist_ratio': ratio(trace), 'max_gap_s': float(dt.max()),
                        'samples_per_s': (len(trace) - 2) / row['lap_duration'],
                        'shift_m': float(np.median(np.abs(scaled - d))),
                        'own_full_throttle_share': float(dt[trace['throttle'].to_numpy()[:-1] >= FULL_THROTTLE].sum()
                                                         / row['lap_duration']),
                        **{f'time_{c}': v for c, v in times.items()},
                        **{f'ref_time_{c}': v for c, v in ref_times.items()}})
            out['corners'] += [{**base, 'driver_number': int(driver), **c}
                               for c in _corner_rows(apexes, grid, d, trace, keep)]
        out['laps'].append(row)
    hz = [(len(tr) - 2) / float(laps.loc[d, 'lap_duration']) for d, tr in complete.items()]
    out['mix'].append({**base, 'reference_driver': int(ref_driver), 'reference_lap_s': ref_lap,
                       'reference_compound': compound, 'reference_checked': bool(checked),
                       'reference_dist_ratio': ratio(complete[ref_driver]), 'slick_share': slick_share, 'dry': dry,
                       'laps_total': len(traces), 'laps_complete': len(complete),
                       'length_integrated_m': float(grid['d'].iloc[-1]), 'median_hz': float(np.median(hz)),
                       'corners': len(apexes), 'slowest_corner_kmh': float(apexes['ref_min_kmh'].min())
                       if len(apexes) else np.nan,
                       **{f'share_{c}': v / ref_lap for c, v in ref_times.items()}})
    return out


def deleted_times(race_control: pd.DataFrame) -> set[tuple[int, int, int]]:
    """(session_key, car number, lap time in ms) of every lap time deleted and not reinstated. Messages read like
    'CAR 55 (SAI) TIME 1:32.408 DELETED - TRACK LIMITS AT TURN 8 LAP 3 18:03:06'; some carry no lap number, so laps
    are matched by time."""
    deleted, reinstated = set(), set()
    for session_key, message in zip(race_control['session_key'], race_control['message'].fillna(''), strict=True):
        found = DELETION.search(message)
        if found:
            ms = round((int(found['min']) * 60 + float(found['sec'])) * 1000)
            key = (int(session_key), int(found['car']), ms)
            (reinstated if 'REINSTATED' in found['what'] else deleted).add(key)
    return deleted - reinstated


def lap_meta(out: Path, laps: pd.DataFrame) -> pd.DataFrame:
    """Per fetched lap (session_key, driver_number): compound from stints, rain within RAIN_LOOKBACK before the
    lap's start or during it, and whether race control deleted the lap time."""
    keys = laps[['session_key', 'driver_number', 'lap_number', 'lap_date_start', 'lap_duration']].copy()
    sessions = set(keys['session_key'])
    stints = features._pandas(read_folder(out / 'parquet' / 'openf1' / 'stints'),
                              ['session_key', 'driver_number', 'lap_start', 'lap_end', 'compound'])
    stints = stints[stints['session_key'].isin(sessions)].merge(keys[['session_key', 'driver_number', 'lap_number']],
                                                                on=['session_key', 'driver_number'])
    inside = (stints['lap_start'] <= stints['lap_number']) & (stints['lap_number'] <= stints['lap_end'].fillna(999))
    compound = stints[inside].drop_duplicates(['session_key', 'driver_number'])[
        ['session_key', 'driver_number', 'compound']]
    weather = features._pandas(read_folder(out / 'parquet' / 'openf1' / 'weather'), ['session_key', 'date', 'rainfall'])
    weather = weather[weather['session_key'].isin(sessions) & (weather['rainfall'].fillna(0) > 0)]
    rain_at = {k: pd.to_datetime(g['date'], utc=True, format='ISO8601') for k, g in weather.groupby('session_key')}
    race_control = features._pandas(read_folder(out / 'parquet' / 'openf1' / 'race_control'),
                                    ['session_key', 'message'])
    gone = deleted_times(race_control[race_control['session_key'].isin(sessions)])
    start = pd.to_datetime(keys['lap_date_start'], utc=True, format='ISO8601')
    end = start + pd.to_timedelta(keys['lap_duration'], unit='s')
    keys['rain_near'] = [bool(((r >= s - RAIN_LOOKBACK) & (r <= e)).any()) if (r := rain_at.get(k)) is not None
                         else False for k, s, e in zip(keys['session_key'], start, end, strict=True)]
    keys['deleted'] = [any((int(k), int(n), round(t * 1000) + off) in gone for off in (-1, 0, 1))
                       for k, n, t in zip(keys['session_key'], keys['driver_number'], keys['lap_duration'], strict=True)]
    return keys.merge(compound, on=['session_key', 'driver_number'], how='left')[
        ['session_key', 'driver_number', 'compound', 'rain_near', 'deleted']]


def build(out: Path, tracks: Path) -> dict[str, pd.DataFrame]:
    """Laps, corners and circuit mix for every collected session."""
    car = features._pandas(read_folder(out / 'parquet' / 'openf1_telemetry' / 'car_data'), CAR_COLUMNS)
    location = features._pandas(read_folder(out / 'parquet' / 'openf1_telemetry' / 'location'), LOCATION_COLUMNS)
    by_lap = {k: g for k, g in location.groupby(['session_key', 'driver_number'])}
    meta = lap_meta(out, car.drop_duplicates(['session_key', 'driver_number']))
    meta_by = {k: g.set_index('driver_number') for k, g in meta.groupby('session_key')}
    races = features.list_races(out)[['race_id', 'circuit_id']]
    circuit_of = dict(zip(races['race_id'], races['circuit_id'], strict=True))
    lengths = {}
    for row in load_circuit_map():
        path = tracks / f"{row['app_slug']}.json"
        if path.exists():
            lengths[row['jolpica_circuit_id']] = float(json.loads(path.read_text())['length_m'])
    parts: dict[str, list[dict[str, Any]]] = {'laps': [], 'corners': [], 'mix': []}
    for session_key, rows in car.groupby('session_key', sort=False):
        drivers = {d: by_lap[(session_key, d)] for d in rows['driver_number'].unique() if (session_key, d) in by_lap}
        length = lengths.get(circuit_of.get(rows['race_id'].iloc[0]))
        for name, part in _session(rows, drivers, meta_by[session_key], length).items():
            parts[name] += part
    tables = {name: pd.DataFrame(rows) for name, rows in parts.items()}

    teams = features._pandas(read_folder(out / 'parquet' / 'openf1' / 'drivers'),
                             ['session_key', 'driver_number', 'name_acronym', 'team_name'])
    teams = teams.drop_duplicates(['session_key', 'driver_number'])
    entrants = features._pandas(read_folder(out / 'parquet' / 'jolpica' / 'results'),
                                ['race_id', 'driver_number', 'driver_id', 'constructor_id'])
    entrants = entrants.dropna(subset=['driver_number']).astype({'driver_number': float}).drop_duplicates(
        ['race_id', 'driver_number'])
    for name, frame in tables.items():
        frame = frame.merge(races, on='race_id', how='left')
        if name != 'mix':
            frame = frame.merge(teams, on=['session_key', 'driver_number'], how='left')
            frame = frame.astype({'driver_number': float}).merge(entrants, on=['race_id', 'driver_number'],
                                                                how='left')
        tables[name] = frame
    tables['mix']['track_length_m'] = tables['mix']['circuit_id'].map(lengths)
    return tables


def save(tables: dict[str, pd.DataFrame], cache: Path) -> None:
    cache.mkdir(parents=True, exist_ok=True)
    for name, frame in tables.items():
        frame.to_parquet(cache / f'telemetry_{name}.parquet', index=False)


def comparable(laps: pd.DataFrame) -> pd.DataFrame:
    """Laps fit for comparing cars: from a dry session; complete, not deleted, no rain near, on the same slick as
    the session's reference lap, with an integrated distance that matches the circuit (or no circuit length known)."""
    ref = laps.loc[laps['is_reference'].astype(bool), ['session_key', 'compound']].rename(
        columns={'compound': 'reference_compound'})
    x = laps.merge(ref, on='session_key', how='left')
    ok = (x['session_dry'].astype(bool) & x['complete'].astype(bool) & ~x['deleted'].astype(bool) & ~x['rain_near'].astype(bool)
          & x['compound'].isin(SLICKS) & (x['compound'] == x['reference_compound'])
          & ((x['dist_ratio'] - 1).abs().le(DIST_TOLERANCE) | x['dist_ratio'].isna()))
    return x[ok].drop(columns='reference_compound')


def session_strengths(laps: pd.DataFrame) -> pd.DataFrame:
    """Per session and constructor, from its faster driver's comparable lap: gap_pct, the gap to the session's
    fastest comparable lap in percent; and per class, the team's time there against the field's median time there,
    minus the same for the whole lap, in percentage points (negative: stronger in that class than over a lap).
    Against the field, not the fastest lap, so the fastest car's own profile is not read into everyone else's.
    A class the reference lap spends under half a second in is NaN."""
    ok = comparable(laps).sort_values('lap_duration').drop_duplicates(['session_key', 'constructor_id'])
    session = ok.groupby('session_key')
    ok['gap_pct'] = (ok['lap_duration'] / session['lap_duration'].transform('min') - 1) * 100
    whole = ok['lap_duration'] / session['lap_duration'].transform('median')
    for c in CLASSES:
        median = session[f'time_{c}'].transform('median')
        ok[c] = np.where(ok[f'ref_time_{c}'] > 0.5, (ok[f'time_{c}'] / median - whole) * 100, np.nan)
    return ok[['session_key', 'race_id', 'season', 'session_name', 'constructor_id', 'team_name', 'gap_pct',
               *CLASSES]].reset_index(drop=True)


def team_profiles(laps: pd.DataFrame) -> pd.DataFrame:
    """session_strengths averaged per constructor and season. Season means: a model must roll the session rows over
    earlier sessions only."""
    ok = session_strengths(laps)
    means = ok.groupby(['season', 'constructor_id'])[['gap_pct', *CLASSES]].mean()
    names = ok.groupby(['season', 'constructor_id'])['team_name'].last()
    sessions = ok.groupby(['season', 'constructor_id']).size().rename('sessions')
    return means.join(names).join(sessions).reset_index()


def render(tables: dict[str, pd.DataFrame], dev_seasons: list[int]) -> str:
    mix, laps, corner_rows = tables['mix'], tables['laps'], tables['corners']
    good = comparable(laps)
    lines = ['# Qualifying telemetry', '',
             ("Each driver's fastest lap in Qualifying and Sprint Qualifying, from OpenF1 `car_data` and `location` "
              '(about 3.7 Hz). Built by `python -m pitwall_model telemetry`; method in `pitwall_model/telemetry.py`. '
              'The circuit mix uses every season; car profiles use the development seasons only.'), '',
             '## Coverage', '',
             ('Complete: the samples span the lap with no gap over '
              f'{MAX_GAP_S:g} s and integrate to at least {MIN_LAP_M:g} m. Dry session: at least {DRY_SLICK_SHARE:.0%} of '
              'its laps on slicks and no rain near the reference lap. Comparable: from a dry session, complete, '
              f'not deleted, no rain within {RAIN_LOOKBACK.seconds // 60} '
              "minutes, on a slick and on the session's reference compound, distance within "
              f'{DIST_TOLERANCE:.0%} of the circuit\'s.'), '',
             ('| season | weekends | sessions | dry sessions | laps | complete | deleted | rain near | comparable | '
             'samples a second |'), '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |']
    for season, g in mix.groupby('season'):
        lp = laps[laps['season'] == season]
        lines.append(f"| {season} | {g['race_id'].nunique()} | {len(g)} | {int(g['dry'].fillna(False).sum())} | "
                     f"{len(lp)} | {lp['complete'].mean():.0%} | {int(lp['deleted'].sum())} | "
                     f"{int(lp['rain_near'].sum())} | {(good['season'] == season).sum() / len(lp):.0%} | "
                     f"{g['median_hz'].median():.2f} |")
    done = mix.dropna(subset=['length_integrated_m'])
    gaps = laps.loc[laps['complete'].astype(bool), 'max_gap_s']
    err = (done['reference_dist_ratio'] - 1) * 100
    off = done[~done['reference_checked'].astype(bool) | (err.abs() > DIST_TOLERANCE * 100)]
    lines += ['', (f'Largest gap between samples per complete lap: median {gaps.median():.2f} s; '
                   f'{(gaps > 1.0).mean():.0%} of laps have one over 1 s.'),
              '', '## Distance check', '',
              (f'Integrated distance of the reference lap against the circuit length in `data/tracks/`: median '
               f'{err.median():+.1f}%, middle half [{err.quantile(0.25):+.1f}%, {err.quantile(0.75):+.1f}%], over '
               f'{err.notna().sum()} sessions with a known length. Laps matched by position: '
               f'{laps["projected"].mean():.0%}. Median distance between where integration and position put a '
               f'sample: {laps["shift_m"].median():.0f} m.'), '']
    if off.empty:
        lines.append('Every reference lap is within the tolerance.')
    else:
        lines += ['Sessions whose reference lap is outside the tolerance, or had to be taken unchecked:', '',
                  '| session | circuit | reference distance vs circuit |', '| --- | --- | --- |']
        lines += [f'| {r.race_id} {r.session_name} | {r.circuit_id} | {(r.reference_dist_ratio - 1) * 100:+.1f}% |'
                  for r in off.itertuples()]
    dry = done[done['dry'].astype(bool) & done['reference_checked'].astype(bool)]
    lines += ['', '## Circuit mix', '',
              (f"Share of the reference lap's time in each class, median over dry sessions ({len(dry)} of "
               f'{len(done)}); corners are speed minima of the reference lap, with the slowest apex speed.'), '',
              '| circuit | sessions | full throttle | braking | slow | medium | fast | corners | slowest km/h |',
              '| --- | --- | --- | --- | --- | --- | --- | --- | --- |']
    per = dry.groupby('circuit_id').agg(
        sessions=('session_key', 'size'), corners=('corners', 'median'), slowest=('slowest_corner_kmh', 'median'),
        **{c: (f'share_{c}', 'median') for c in CLASSES}).sort_values('full_throttle', ascending=False)
    for circuit, r in per.iterrows():
        shares = ' | '.join(f'{r[c]:.0%}' for c in CLASSES)
        lines.append(f'| {circuit} | {r.sessions:.0f} | {shares} | {r.corners:.0f} | {r.slowest:.0f} |')
    profiles = team_profiles(laps[laps['season'].isin(dev_seasons)])
    lines += ['', '## Car profiles', '',
              ("Per team and season, its faster driver's gap to the session's fastest lap (%), comparable laps only; "
               "then in each class its time against the field's median time there, minus the same for the whole "
               'lap, in percentage points: negative means the car is stronger there than over a lap. Mean over the '
               "season's sessions. A 3.7 Hz sample rate puts about 0.05 s of noise on each class time of a lap."), '']
    for season, g in profiles.groupby('season'):
        lines += [f'### {season}', '', '| team | sessions | gap | full throttle | braking | slow | medium | fast |',
                  '| --- | --- | --- | --- | --- | --- | --- | --- |']
        for _, r in g.sort_values('gap_pct').iterrows():
            lines.append(f"| {r['team_name']} | {r['sessions']} | {r['gap_pct']:.2f}% | "
                         + ' | '.join(f'{r[c]:+.2f}' for c in CLASSES) + ' |')
        lines.append('')
    reliable = corner_rows['max_spacing_m'] <= MAX_CORNER_SPACING_M
    refs = corner_rows.merge(mix.loc[mix['dry'].astype(bool), ['session_key', 'reference_driver']],
                             left_on=['session_key', 'driver_number'], right_on=['session_key', 'reference_driver'])
    slow = refs.loc[refs.groupby('circuit_id')['ref_min_kmh'].idxmin()]
    lines += ['## Corners', '',
              (f'Corner rows (lap × corner) with samples no more than {MAX_CORNER_SPACING_M:g} m apart around the '
               f'corner: {reliable.mean():.0%}; the rest may miss the apex and should not be used for minimum speeds.'),
              '', 'Slowest corner per circuit on a dry reference lap:', '',
              '| circuit | corner (speed minimum, in lap order) | km/h |', '| --- | --- | --- |']
    lines += [f'| {r.circuit_id} | {r.corner} at {r.dist_m:.0f} m | {r.ref_min_kmh:.0f} |'
              for r in slow.sort_values('ref_min_kmh').itertuples()]
    return '\n'.join(lines) + '\n'
