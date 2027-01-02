"""The app's qualifying comparison (docs/SPEC.md, "Qualifying comparison"): public/data/quali/.

One file per qualifying session from 2023: each driver's fastest lap in OpenF1's timing data, with its speed, throttle
and brake samples and the place on the lap of each one. The laps are the ones Phase 0 collected (telemetry.py).

Place: a lap is matched to the session's fastest usable lap by position (telemetry.project), so the same distance is
the same place on the track for every driver. A lap is checked before it is shown: its positions have to go once round
the circuit without standing still or jumping, and its sector times have to end where the other laps' sectors end.

    python -m pitwall_model quali-export                         all sessions there is data for
    python -m pitwall_model quali-export --season S --round N    one, after its day (scripts/weekend/quali-laps.sh)
"""

from __future__ import annotations

import argparse
import os
from collections.abc import Callable
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from pitwall_collect.history import read_folder

from . import features, telemetry
from .publish import NOT_OUT_YET, NotOutYet
from .replay_export import (
    FRESH,
    LICENCE,
    SEASONS,
    SOURCE,
    _tables,
    circuit_slugs,
    fit_track,
    named_races,
    outline,
    read_args,
    wanted_races,
    write_files,
)

# OpenF1 sends 104 for throttle and brake while the car's feed is stale; the speed stands still then too.
STALE_ABOVE = 100
GRID_STEP_M = 1.0
MAX_LENGTH_SHARE = 0.03
# A place that does not change for STILL_S while the car is moving, or that changes by JUMP_M more than a car at TOP_KMH
# covers in the time, is not where the car was.
STILL_S = 1.0
STILL_KMH = 50.0
JUMP_M = 50.0
TOP_KMH = 400.0
# How far from the common sector line a lap's sectors may end. Laps are a median of 5 m from it, 95% within 13 m.
SECTOR_M = 25.0
WANTED = {
    'jolpica/races': ['race_name'],
    'jolpica/qualifying': ['driver_code', 'driver_number', 'position', 'q1', 'q2', 'q3'],
    'openf1/drivers': ['session_key', 'driver_number', 'name_acronym', 'full_name', 'team_name', 'team_colour'],
    'openf1/laps': ['session_key', 'driver_number', 'lap_number', 'duration_sector_1', 'duration_sector_2',
                    'duration_sector_3'],
    'openf1_telemetry/car_data': telemetry.CAR_COLUMNS[1:],
    'openf1_telemetry/location': telemetry.LOCATION_COLUMNS,
}

Row = dict[str, Any]


def seconds(text: str | None) -> float | None:
    """An official time, '1:22.824', in seconds."""
    if not isinstance(text, str) or not text:
        return None
    minutes, _, rest = text.rpartition(':')
    return round(60 * int(minutes or 0) + float(rest), 3)


def ranges(flags: np.ndarray) -> list[list[int]]:
    """The first and last index of each run of true values."""
    edges = np.flatnonzero(np.diff(np.r_[False, flags, False].astype(int)))
    return [[int(a), int(b) - 1] for a, b in zip(edges[::2], edges[1::2], strict=True)]


def held(values: np.ndarray, stale: np.ndarray) -> np.ndarray:
    """The values with stale ones replaced by the last good one before them (the first good one at the start)."""
    good = np.flatnonzero(~stale)
    return values[good[np.maximum(np.searchsorted(good, np.arange(len(values)), side='right') - 1, 0)]]


def packed(values: np.ndarray) -> list[int]:
    """Whole numbers as the first one and then the differences, which are shorter to write."""
    return np.diff(np.round(values).astype(int), prepend=0).tolist()


def sector_lines(ends: np.ndarray) -> tuple[list[float] | None, np.ndarray]:
    """Where sectors 1 and 2 end, from where each lap ends them (one row per lap, metres), and which laps agree. The
    lines are the middle of the largest group: the lap with the most others within SECTOR_M of it in both sectors."""
    apart = np.abs(ends[:, None, :] - ends[None, :, :]).max(axis=2)
    near = apart <= SECTOR_M  # false where a sector time is missing
    if not near.any():
        return None, np.zeros(len(ends), dtype=bool)
    lines = np.median(ends[near[near.sum(axis=1).argmax()]], axis=0)
    return lines.tolist(), np.abs(ends - lines).max(axis=1) <= SECTOR_M


def _measured(trace: pd.DataFrame) -> pd.DataFrame:
    """The lap with its distance taken from the positions, which a stale speed does not distort."""
    steps = np.hypot(np.diff(trace['x']), np.diff(trace['y'])) / 10
    return trace.assign(dist_m=np.r_[0.0, np.cumsum(steps)],
                        stale=(trace['throttle'] > STALE_ABOVE) | (trace['brake'] > STALE_ABOVE))


def misplaced(t: np.ndarray, d: np.ndarray, speed: np.ndarray) -> bool:
    """Whether the distances stand still although the car is moving, or jump."""
    dt, step = np.diff(t), np.diff(d)
    still = ranges((step < 1) & (speed[1:] > STILL_KMH))
    return any(t[b + 1] - t[a] >= STILL_S for a, b in still) or bool((step > TOP_KMH / 3.6 * dt + JUMP_M).any())


def _placed(laps: dict[int, Row], reference: int) -> tuple[pd.DataFrame, list[float] | None, dict[int, bool]]:
    """Every lap's samples as distances along the reference lap (column `d`), the sector lines on it and which laps'
    sectors end there."""
    grid = telemetry.reference_grid(laps[reference]['trace'], GRID_STEP_M)
    ends = []
    for lap in laps.values():
        lap['trace']['d'], _ = telemetry.project(lap['trace'], grid)
        s1, s2, _ = lap['sectors']
        ends.append([np.interp(s, lap['trace']['t'], lap['trace']['d'], left=np.nan) for s in (s1, s1 + s2)])
    lines, agree = sector_lines(np.array(ends))
    return grid, lines, dict(zip(laps, agree.tolist(), strict=True))


def _official(row: Row | None, time: float) -> Row:
    """The driver's place in the official classification, the part of qualifying the lap is the official time of, and
    the official best when the lap is not one of the official times."""
    if row is None:
        return {'position': None, 'part': None, 'official': None}
    times = {part.upper(): seconds(row[part]) for part in ('q3', 'q2', 'q1')}
    part = next((p for p, t in times.items() if t is not None and abs(t - time) < 0.0005), None)
    best = min((t for t in times.values() if t is not None), default=None)
    return {'position': None if pd.isna(row['position']) else int(row['position']), 'part': part,
            'official': None if part else best}


def session_doc(rows: Callable[[str, str], pd.DataFrame], meta: dict[tuple[int, int], Row], race: Row,
                tracks: Path) -> Row | str:
    """The session's file, or why it is left out: no telemetry ('telemetry') or no lap that fits the circuit's outline
    ('track')."""
    race_id = race['race_id']
    car = rows('openf1_telemetry/car_data', race_id)
    car = car[car['session_name'] == 'Qualifying']
    if car.empty:
        return 'telemetry'
    key = int(car['session_key'].iloc[0])

    def of_session(table: str) -> pd.DataFrame:
        found = rows(table, race_id)
        return found[found['session_key'] == key]

    location = dict(list(of_session('openf1_telemetry/location').groupby('driver_number')))
    timing = {(r['driver_number'], r['lap_number']): r for r in of_session('openf1/laps').to_dict('records')}
    entered = {int(r['driver_number']): r for r in of_session('openf1/drivers').to_dict('records')}
    official = {int(r['driver_number']): r for r in rows('jolpica/qualifying', race_id).to_dict('records')}

    laps: dict[int, Row] = {}
    reasons = {number: 'none' for number in official}
    for number, samples in car.groupby('driver_number'):
        number, first = int(number), samples.iloc[0]
        time = float(first['lap_duration'])
        trace = telemetry.lap_trace(samples, location.get(number), first['lap_date_start'], time)
        if trace is None or trace['x'].isna().any():
            reasons[number] = 'samples'
            continue
        timed = timing.get((number, first['lap_number']), {})
        laps[number] = {'time': time, 'trace': _measured(trace),
                        'sectors': [float(timed.get(f'duration_sector_{i}') or np.nan) for i in (1, 2, 3)]}
    usual = np.median([lap['trace']['dist_m'].iloc[-1] for lap in laps.values()]) if laps else 0
    for number, lap in list(laps.items()):
        if misplaced(*lap['trace'][['t', 'dist_m', 'speed']].to_numpy().T):
            reasons[number] = 'position'
        elif abs(lap['trace']['dist_m'].iloc[-1] / usual - 1) > MAX_LENGTH_SHARE:
            reasons[number] = 'length'
        else:
            continue
        del laps[number]

    slug = circuit_slugs()[race['circuit_id']]
    points = outline(tracks, slug)
    # The fastest lap whose own sectors end where most laps' do, so the shared axis is not set by a misplaced lap.
    for reference in sorted((n for n in laps if not laps[n]['trace']['stale'].any()), key=lambda n: laps[n]['time']):
        grid, lines, agree = _placed(laps, reference)
        if not agree[reference]:
            continue
        lap = laps[reference]
        track = fit_track(lap['trace']['t'].to_numpy(), lap['trace'][['x', 'y']].to_numpy(), lap['time'], points)
        if track is not None:
            break
    else:
        return 'track'

    def who(number: int) -> Row:
        driver, row = entered.get(number, {}), official.get(number, {})
        code = row.get('driver_code') or driver.get('name_acronym') or str(number)
        return {'code': code, 'name': str(driver.get('full_name', code)).title()}

    shown = []
    for number, lap in laps.items():
        if not agree[number] or np.isnan(lap['sectors']).any():
            reasons[number] = 'sectors'
            continue
        if misplaced(*lap['trace'][['t', 'd', 'speed']].to_numpy().T):
            reasons[number] = 'position'
            continue
        reasons.pop(number, None)
        trace, stale = lap['trace'], lap['trace']['stale'].to_numpy()
        more = meta[key, number]
        shown.append({
            **who(number), 'team': entered[number]['team_name'], 'color': f"#{entered[number]['team_colour']}",
            'number': number, **_official(official.get(number), lap['time']), 'time': lap['time'],
            'sectors': lap['sectors'], 'compound': more['compound'] if isinstance(more['compound'], str) else None,
            'deleted': bool(more['deleted']), 'gaps': ranges(stale), 't': packed(trace['t'] * 100),
            'd': packed(trace['d']),
            **{c: packed(held(trace[c].to_numpy(), stale)) for c in ('speed', 'throttle', 'brake')}})
    shown.sort(key=lambda lap: (lap['position'] or 99, lap['time']))
    left_out = [{**who(number), 'reason': reason} for number, reason in sorted(
        reasons.items(), key=lambda item: (official.get(item[0], {}).get('position', 99), item[0]))]
    return {'season': int(race['season']), 'round': int(race['round']), 'name': race['name'], 'circuit': slug,
            'date': race['date'], 'source': SOURCE, 'licence': LICENCE, 'length': round(float(grid['d'].iloc[-1])),
            'track': {'start': track['start'], 'direction': track['direction']},
            'sectors': [round(line) for line in lines], 'laps': shown, 'left_out': left_out}


def lap_facts(out: Path) -> dict[tuple[int, int], Row]:
    """Per (session, car number): the tyre compound and whether race control deleted the lap's time."""
    car = features._pandas(read_folder(out / 'parquet' / 'openf1_telemetry' / 'car_data'), telemetry.CAR_COLUMNS)
    laps = car[car['session_name'] == 'Qualifying'].drop_duplicates(['session_key', 'driver_number'])
    if laps.empty:
        return {}
    return {(int(r['session_key']), int(r['driver_number'])): r
            for r in telemetry.lap_meta(out, laps).to_dict('records')}


def still_to_come(rows: Callable[[str, str], pd.DataFrame], race: Row, doc: Row) -> list[str]:
    """The codes of the drivers with an official time but no timed lap in OpenF1's data."""
    official = rows('jolpica/qualifying', race['race_id'])
    timed = set(official.loc[official[['q1', 'q2', 'q3']].notna().any(axis=1), 'driver_code'])
    return [lap['code'] for lap in doc['left_out'] if lap['reason'] == 'none' and lap['code'] in timed]


def export(out: Path, tracks: Path, quali: Path, seasons: list[int], *, only: tuple[int, int] | None = None,
           today: date | None = None) -> None:
    """only: (season, round) of the one session to write."""
    rows, meta = _tables(out, WANTED), lap_facts(out)
    today = today or datetime.now(UTC).date()

    def make(race: Row) -> Row | str:
        doc = session_doc(rows, meta, race, tracks)
        if isinstance(doc, str):
            return doc
        missing = still_to_come(rows, race, doc)
        if missing and today < date.fromisoformat(race['date']) + FRESH:
            raise NotOutYet(f"{race['race_id']}: no timed lap yet for {', '.join(missing)}")
        without = ', '.join(f"{lap['code']} {lap['reason']}" for lap in doc['left_out'])
        print(f"{race['race_id']}: {len(doc['laps'])} laps" + (f' (without {without})' if without else ''))
        return doc

    write_files(quali, wanted_races(named_races(out, rows, seasons), only), make,
                lambda doc: {'circuit': doc['circuit'], 'date': doc['date']}, only=only, today=today)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog='pitwall_model quali-export')
    parser.add_argument('--data', type=Path, default=Path(os.environ.get('PITWALL_DATA', 'data')))
    parser.add_argument('--tracks', type=Path, default=Path(os.environ.get('PITWALL_TRACKS', 'tracks')))
    parser.add_argument('--out', type=Path, default=Path(os.environ.get('PITWALL_QUALI', 'quali')))
    args = read_args(parser, argv)
    try:
        export(args.data, args.tracks, args.out, SEASONS, only=args.only, today=args.today)
    except NotOutYet as error:
        print(f'{error}; nothing was written')
        return NOT_OUT_YET
    return 0
