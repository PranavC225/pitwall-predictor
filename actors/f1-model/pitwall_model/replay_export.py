"""Past races for the app's race replay (/replay): one JSON file per race, data/replay/<season>-<round>.json, and an
index.json that lists them and names the races left out.

A file holds, for each car, the race-clock time at which it ended each lap, its tyres and its pit-lane windows; the
safety car, VSC and red-flag periods; and where the start line is on the circuit's outline (data/tracks/), which way
the cars go and how far round the lap they are at each moment of a lap. The app works out positions from these, not
from GPS. The race clock starts with the race and leaves out the time a red flag stopped it for.

`sim` holds the simulator settings as they stood after that race's qualifying (sim_export.py), so the same view can
play a simulated race next to the real one. They come from earlier races, with two exceptions: where a race's own fuel
effect is held fixed, it is the median of the circuit's other races, later ones too (race_pace.circuit_fuel), and at a
circuit's first race since 2023 the number of laps is that race's own (sim_inputs.setup). From 2027 the number of laps
is the calendar's.

The lap, pit, tyre and race-control data is OpenF1's, CC BY-NC-SA 4.0, and so are these files.

    python -m pitwall_model replay-export                         all races there is data for
    python -m pitwall_model replay-export --season S --round N    one race, after its weekend (scripts/weekend/replay.sh)
"""
from __future__ import annotations

import argparse
import json
import os
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
from pitwall_collect.circuits import load_circuit_map
from pitwall_collect.history import read_folder

from . import features, sim_export, sim_inputs
from .publish import NOT_OUT_YET, NotOutYet
from .race_pace import _ts

SEASONS = [2023, 2024, 2025, 2026, 2027]
# Until this long after the race's date, data that is missing may still come: the race is not left out for good yet.
FRESH = timedelta(days=2)
# Circuits that have left the calendar the app predicts; their outlines are in data/tracks/past/.
PAST_CIRCUITS = {'catalunya': 'barcelona', 'imola': 'imola', 'sepang': 'sepang', 'zandvoort': 'zandvoort'}
SOURCE = 'OpenF1 (https://openf1.org), derived'
LICENCE = 'CC BY-NC-SA 4.0'
# After a red flag the cars drive to the pit lane, over the line; one that crosses later than this was parked there.
DRIVE_IN = pd.Timedelta(seconds=200)
# A session start longer before the finish than this belongs to another day (Mexico 2026 has one).
RACE_DAY = pd.Timedelta(hours=12)
# Two readings of the same line crossing that are this close say the same (seconds).
AGREE = 1.0
# No lap is this short: a crossing this soon before the next one belongs to no lap.
SHORTEST_LAP = pd.Timedelta(seconds=30)
FIT_POINTS = 720
PROFILE_STEPS = 60
# The right outline fits a lap to 4-15 m (root mean square); the next best circuit is 140 m or more out.
MAX_FIT_M = 40.0
MAX_LENGTH_ERROR = 0.08
# The collector tables a race file is made from, and their columns.
WANTED = {
    'jolpica/races': ['race_name'],
    'jolpica/results': ['driver_id', 'driver_code', 'constructor_id', 'grid', 'position', 'laps', 'status'],
    'openf1/sessions': ['session_key', 'session_name'],
    'openf1/drivers': ['session_key', 'driver_number', 'name_acronym', 'full_name', 'team_name', 'team_colour'],
    'openf1/laps': ['session_key', 'driver_number', 'lap_number', 'date_start', 'lap_duration',
                    'is_pit_out_lap'],
    'openf1/race_control': ['session_key', 'date', 'category', 'flag', 'message'],
    'openf1/pit': ['session_key', 'driver_number', 'date', 'lane_duration'],
    'openf1/stints': ['session_key', 'driver_number', 'stint_number', 'lap_start', 'lap_end', 'compound',
                      'tyre_age_at_start'],
    'openf1_telemetry/location': ['session_name', 'driver_number', 'lap_number', 'lap_duration',
                                  'lap_date_start', 'date', 'x', 'y'],
}

Row = dict[str, Any]


@dataclass(frozen=True)
class Clock:
    """Seconds since the start of the race, without the cuts."""
    start: pd.Timestamp
    cuts: list[tuple[pd.Timestamp, pd.Timestamp]]

    def __call__(self, when: pd.Timestamp) -> float:
        lost = sum((min(when, end) - begin).total_seconds() for begin, end in self.cuts if when > begin)
        return round(max(0.0, (when - self.start).total_seconds() - lost), 2)


@dataclass(frozen=True)
class RaceTime:
    start: pd.Timestamp
    finish: pd.Timestamp
    stops: list[tuple[pd.Timestamp, pd.Timestamp, pd.Timestamp]]  # red flag, start of the cut, restart

    @property
    def clock(self) -> Clock:
        return Clock(self.start, [(cut, restart) for _, cut, restart in self.stops])


def race_time(control: pd.DataFrame, crossings: pd.Series, entries: pd.Series | None = None) -> RaceTime | None:
    """When the race started, ended and stood still. crossings: every time a car started a new lap. entries: every
    time a car entered the pit lane.

    A red flag stops the race when the last car crosses the line or enters the pit lane, whichever is later, so that
    lap ends where it did. Where the garages come before the line, nobody crosses it. The flag is found by its
    message: from 2026 on the flag column no longer says RED."""
    status = control[control['category'] == 'SessionStatus'].sort_values('date')
    finish = status.loc[status['message'] == 'SESSION FINISHED', 'date'].max()
    starts = status.loc[status['message'] == 'SESSION STARTED', 'date'].dropna()
    starts = starts[finish - starts < RACE_DAY].tolist()
    if not starts:
        return None
    start = starts[0]
    driving_in = crossings if entries is None else pd.concat([crossings, entries])
    stops: list[tuple[pd.Timestamp, pd.Timestamp, pd.Timestamp]] = []
    for red in control.loc[control['message'].str.startswith('RED FLAG', na=False), 'date'].sort_values():
        if not start <= red < finish or (stops and red < stops[-1][2]):
            continue
        restart = next((s for s in starts if s > red), finish)
        parked = min(red + DRIVE_IN, restart)
        last = driving_in[(driving_in > red) & (driving_in <= parked)].max()
        stops.append((red, last if pd.notna(last) else red, restart))
    return RaceTime(start, finish, stops)


def events(control: pd.DataFrame, race: RaceTime, leader: list[float]) -> list[Row]:
    """Safety car, VSC and red-flag periods on the race clock. leader: when the first car ended each lap; a safety
    car that comes in "this lap" leaves the track there."""
    clock = race.clock
    calls = control[(control['category'] == 'SafetyCar') & control['date'].between(race.start, race.finish)]
    marks = [*zip(calls['date'], calls['message'], strict=True), *((red, 'RED') for red, _, _ in race.stops),
             (race.finish, 'FINISH')]
    out = [{'type': 'red', 'from': clock(red), 'to': clock(cut), 'stopped': round((restart - cut).total_seconds())}
           for red, cut, restart in race.stops]
    current: Row | None = None
    for when, message in sorted(marks, key=lambda mark: mark[0]):
        now, deployed = clock(when), 'DEPLOYED' in message
        kind = 'vsc' if 'VIRTUAL' in message or 'VSC' in message else 'sc'
        if current and 'IN THIS LAP' in message:
            current['to'] = next((t for t in leader if t > now), clock(race.finish))
        elif current and 'ENDING' in message:
            current['to'] = now
        elif deployed and current and current['type'] == kind and current['to'] is None:
            continue
        elif deployed or message in ('RED', 'FINISH'):
            if current:
                out.append({**current, 'to': now if current['to'] is None else min(now, current['to'])})
            current = {'type': kind, 'from': now, 'to': None} if deployed else None
    return sorted(out, key=lambda e: e['from'])


def line_times(laps: pd.DataFrame, completed: int, clock: Clock) -> list[float] | None:
    """Race-clock time at the end of each completed lap: the start of the next lap, or the lap's start plus its
    time. None if one is unknown.

    Some rows start at a wrong moment. Where the lap times on both sides of a crossing agree on another moment, that one
    is used. After the last lap a car is no longer racing and a wrong start is always a late one, so the earlier of the
    two readings is used; a last lap with no row at all is taken to be as long as the lap before. A crossing only
    seconds before the next one is not the end of a lap either: the lap time is used, which leaves out a stoppage."""
    starts = dict(zip(laps['lap_number'], laps['start'], strict=True))
    seconds = dict(zip(laps['lap_number'], pd.to_timedelta(laps['lap_duration'].astype(float), unit='s'), strict=True))
    out: list[float] = []
    for lap in range(1, completed + 1):
        if lap == completed > 2 and lap not in starts:
            return [*out, round(2 * out[-1] - out[-2], 2)]
        following = starts.get(lap + 1, pd.NaT)
        timed = starts.get(lap, pd.NaT) + seconds.get(lap, pd.NaT)
        timed_back = starts.get(lap + 2, pd.NaT) - seconds.get(lap + 1, pd.NaT)
        # An unknown time gives nan here, and every comparison with it is false.
        outvoted = abs((timed - timed_back).total_seconds()) < AGREE < abs((timed - following).total_seconds())
        late = lap == completed and timed < following
        end = timed if pd.isna(following) or outvoted or late else following
        if pd.isna(end):
            return None
        before = out[-1] if out else 0.0
        if starts.get(lap + 2, pd.NaT) - following < SHORTEST_LAP and lap in seconds and pd.notna(seconds[lap]):
            out.append(round(before + seconds[lap].total_seconds(), 2))
        else:
            out.append(max(clock(end), before))
    return out


def pit_windows(pits: pd.DataFrame, clock: Clock) -> list[list[float]]:
    """Entry and exit of each visit to the pit lane. OpenF1 dates a visit at its exit."""
    known = pits.dropna(subset=['date', 'lane_duration']).sort_values('date')
    return [[clock(end - pd.Timedelta(seconds=float(lane))), clock(end)]
            for end, lane in zip(known['date'], known['lane_duration'], strict=True)]


def stint_laps(stints: pd.DataFrame, laps: pd.DataFrame) -> pd.DataFrame:
    """A race's stints with their laps put right where OpenF1 counts them one lap early.

    A stint starts on the lap the car leaves the pits. In some races nearly every stint is listed a lap before that,
    and only the few that do start on such a lap are right.
    """
    out = set(map(tuple, laps.loc[laps['is_pit_out_lap'].eq(True), ['driver_number', 'lap_number']].to_numpy()))
    later = (stints['stint_number'] > stints.groupby('driver_number')['stint_number'].transform('min')).to_numpy()
    here, following = (np.array([(car, lap + n) in out for car, lap in
                                 zip(stints['driver_number'], stints['lap_start'], strict=True)], dtype=bool)
                       for n in (0, 1))
    right = later & here & ~following
    if (later & following & ~here).sum() <= right.sum():
        return stints
    return stints.assign(lap_start=stints['lap_start'] + (later & ~right), lap_end=stints['lap_end'] + ~right)


def tyres(stints: pd.DataFrame, completed: int, out: set[int]) -> tuple[str, list[Row]]:
    """The starting compound, and each change: the lap it ended and the new compound.

    OpenF1 starts a stint at every trip through the pit lane, also when the safety car leads the field through it,
    and leaves in stints that ran no lap. Neither is a change of tyres. A stint listed on a lap that is not in out,
    the laps on which the car left the pits, started on the next one that is, or never.
    """
    ran: list[Row] = []
    for stint in stints[stints['lap_start'] <= max(completed, 1)].sort_values('stint_number').to_dict('records'):
        if ran and stint['lap_end'] < stint['lap_start']:
            continue
        while len(ran) > 1 and ran[-1]['lap_start'] >= stint['lap_start']:
            ran.pop()
        if ran and stint['compound'] == ran[-1]['compound']:
            age = ran[-1]['tyre_age_at_start'] + stint['lap_start'] - ran[-1]['lap_start']
            if stint['tyre_age_at_start'] == age:
                continue
        ran.append(stint)
    for i in range(len(ran) - 1, 0, -1):
        end = ran[i + 1]['lap_start'] if i + 1 < len(ran) else completed + 1
        start = min((lap for lap in out if ran[i]['lap_start'] <= lap < end), default=None)
        if start is None:
            del ran[i]
        else:
            ran[i] = {**ran[i], 'lap_start': start}
    names = [s['compound'] if isinstance(s['compound'], str) and s['compound'] else 'UNKNOWN' for s in ran]
    if not names:
        return 'UNKNOWN', []
    return names[0], [{'lap': int(s['lap_start']) - 1, 'compound': c}
                      for s, c in zip(ran[1:], names[1:], strict=True)]


def _even(points: np.ndarray, n: int) -> tuple[np.ndarray, float]:
    """n points evenly spaced along a closed path, as complex numbers about their centre, and the path's length."""
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(points, axis=0).T))]
    at = np.linspace(0, s[-1], n, endpoint=False)
    z = np.interp(at, s, points[:, 0]) + 1j * np.interp(at, s, points[:, 1])
    return z - z.mean(), float(s[-1])


def fit_track(t: np.ndarray, xy: np.ndarray, duration: float, points: np.ndarray) -> Row | None:
    """Where on the outline a timed lap starts (a fraction of its length), which way it goes round, and its profile:
    the share of the lap's distance covered at PROFILE_STEPS + 1 even moments. None if the lap does not fit.

    t: seconds since the lap's start; xy: OpenF1 locations, 1/10 m in a frame turned against the outline's."""
    on_lap = (t >= 0) & (t <= duration)
    steps = np.linspace(0, duration, 40 * PROFILE_STEPS + 1)
    lap = np.column_stack([np.interp(steps, t[on_lap], xy[on_lap, i], period=duration) for i in (0, 1)]) / 10
    a, length = _even(lap, FIT_POINTS)
    fits = []
    for direction in (1, -1):
        b, outline_length = _even(points[::direction], FIT_POINTS)
        # The best turn and scale leave |b|^2 - |<a, b>|^2 / |a|^2; the FFT gives <a, b> for every start at once.
        match = np.abs(np.fft.ifft(np.conj(np.fft.fft(a)) * np.fft.fft(b)))
        shift = int(match.argmax())
        left = (np.abs(b) ** 2).sum() - match[shift] ** 2 / (np.abs(a) ** 2).sum()
        fits.append((float(np.sqrt(max(left, 0.0) / FIT_POINTS)), direction, shift / FIT_POINTS))
    error, direction, start = min(fits)
    if error > MAX_FIT_M or abs(length / outline_length - 1) > MAX_LENGTH_ERROR:
        return None
    covered = np.r_[0, np.cumsum(np.hypot(*np.diff(lap, axis=0).T))]
    return {'start': round(start if direction == 1 else (1 - start) % 1, 4), 'direction': direction,
            'profile': [round(float(x), 4) for x in (covered / covered[-1])[::40]]}


def circuit_slugs() -> dict[str, str]:
    """Jolpica circuit id -> name of the outline file."""
    return {row['jolpica_circuit_id']: row['app_slug'] for row in load_circuit_map()} | PAST_CIRCUITS


def outline(tracks: Path, slug: str) -> np.ndarray:
    path = next(p for p in (tracks / f'{slug}.json', tracks / 'past' / f'{slug}.json') if p.exists())
    return np.array(json.loads(path.read_text())['points'], dtype=float)


def _tables(out: Path, wanted: dict[str, list[str]]) -> Callable[[str, str], pd.DataFrame]:
    """Reads each collector table once; the function returned gives one race's rows of it."""
    tables = {name: dict(list(features._pandas(read_folder(out / 'parquet' / name), ['race_id', *columns])
                              .groupby('race_id'))) for name, columns in wanted.items()}

    def rows(name: str, race_id: str) -> pd.DataFrame:
        found = tables[name].get(race_id)
        return pd.DataFrame(columns=['race_id', *wanted[name]]) if found is None else found
    return rows


def _track(location: pd.DataFrame, points: np.ndarray) -> Row | None:
    """The fit of the weekend's fastest qualifying lap."""
    laps = location[location['session_name'] == 'Qualifying']
    if laps.empty:
        return None
    best = laps.loc[laps['lap_duration'].idxmin()]
    lap = laps[(laps['driver_number'] == best['driver_number']) & (laps['lap_number'] == best['lap_number'])]
    t = (_ts(lap['date']) - _ts(lap['lap_date_start'])).dt.total_seconds().to_numpy()
    return fit_track(t, lap[['x', 'y']].to_numpy(dtype=float), float(best['lap_duration']), points)


def laps_completed(result: Row, driven: pd.DataFrame) -> int:
    """The laps in the result. Jolpica lists some disqualified cars with 0 although they raced: those get their last
    timed lap, which for the other cars is the number listed in all but 7 of 1,355 cases (one lap short there)."""
    if result['laps'] or result['status'] != 'Disqualified':
        return int(result['laps'])
    timed = driven.loc[driven['lap_duration'].notna(), 'lap_number']
    return int(timed.max()) if len(timed) else 0


def file_name(race: Row) -> str:
    return f"{int(race['season'])}-{int(race['round']):02d}.json"


def _session_track(quali: Path | None, race: Row) -> Row | None:
    """The track from the race's own file in quali (quali_export.py): its fastest lap has the metres driven at each
    moment. The line is within 0.01 of a lap of the one measured from the telemetry, the profile within 0.007."""
    if quali is None or not (quali / file_name(race)).exists():
        return None
    session = json.loads((quali / file_name(race)).read_text())
    lap = min(session['laps'], key=lambda lap: lap['time'])
    t, d = np.cumsum(lap['t']) / 100, np.cumsum(lap['d'])  # the file has the steps, in 1/100 s and metres
    covered = np.interp(np.linspace(0, lap['time'], PROFILE_STEPS + 1), t, d) / d[-1]
    return {'start': session['track']['start'], 'direction': session['track']['direction'],
            'profile': [round(float(x), 4) for x in covered], 'lap_from': int(race['season'])}


def _stored_track(replay: Path, race: Row, slug: str) -> Row | None:
    """The track in the replay of the nearest year's race at the circuit."""
    there = [r for r in read_index(replay)['races'] if r['circuit'] == slug]
    if not there:
        return None
    nearest = min(there, key=lambda r: abs(r['season'] - race['season']))
    return json.loads((replay / file_name(nearest)).read_text())['track']


def track_of(rows: Callable[[str, str], pd.DataFrame], race: Row, points: np.ndarray, slug: str,
             same_circuit: list[Row], quali: Path | None, replay: Path) -> Row | None:
    """The start line, direction and lap profile: from the weekend's own telemetry, else its qualifying file, else
    another year at the circuit (same_circuit: the other races there), its telemetry before its replay. From year to
    year the line moves on the outline by 0.01 of a lap or less, 0.02 at most."""
    def measured(r: Row) -> Row | None:
        fit = _track(rows('openf1_telemetry/location', r['race_id']), points)
        return fit and {**fit, 'lap_from': int(r['season'])}

    nearest = sorted(same_circuit, key=lambda other: abs(other['season'] - race['season']))
    return (measured(race) or _session_track(quali, race) or next(filter(None, map(measured, nearest)), None)
            or _stored_track(replay, race, slug))


def race_doc(rows: Callable[[str, str], pd.DataFrame], race: Row, tracks: Path, same_circuit: list[Row],
             quali: Path | None, replay: Path) -> Row | str:
    """The race's file, or why it is left out: no race clock ('clock'), a lap with no known end or no lap data at all
    ('laps') or no qualifying lap on the outline ('track'). See track_of for the last three arguments."""
    race_id = race['race_id']
    sessions = rows('openf1/sessions', race_id)
    key = sessions.loc[sessions['session_name'] == 'Race', 'session_key']

    def raced(table: str) -> pd.DataFrame:
        found = rows(f'openf1/{table}', race_id)
        return found[found['session_key'].isin(key)]

    laps, control, pits, stints = raced('laps'), raced('race_control'), raced('pit'), raced('stints')
    stints = stint_laps(stints, laps)
    laps = laps.assign(start=_ts(laps['date_start']))
    control, pits = control.assign(date=_ts(control['date'])), pits.assign(date=_ts(pits['date']))
    entries = (pits['date'] - pd.to_timedelta(pits['lane_duration'].astype(float), unit='s')).dropna()
    when = race_time(control, laps.loc[laps['lap_number'] > 1, 'start'].dropna(), entries)
    if when is None:
        return 'clock'
    clock = when.clock
    results = rows('jolpica/results', race_id).sort_values('position')
    entered = {d['name_acronym']: d for d in raced('drivers').to_dict('records')}
    if results.empty or not entered:
        return 'laps'
    cars = []
    for r in results.to_dict('records'):
        # A car that never started may be missing from OpenF1; its team mate has the team's name and colour.
        mates = results.loc[results['constructor_id'] == r['constructor_id'], 'driver_code']
        driver = entered.get(r['driver_code'], {})
        team = driver or next((entered[c] for c in mates if c in entered), None)
        if team is None:
            return 'laps'
        number = driver.get('driver_number')
        driven = laps[laps['driver_number'] == number]
        completed = laps_completed(r, driven)
        times = line_times(driven, completed, clock)
        if times is None:
            return 'laps'
        out = laps.loc[(laps['driver_number'] == number) & laps['is_pit_out_lap'].eq(True), 'lap_number']
        first, stops = tyres(stints[stints['driver_number'] == number], completed, set(out))
        cars.append({'code': r['driver_code'], 'name': str(driver.get('full_name', r['driver_code'])).title(),
                     'team': team['team_name'], 'color': f"#{team['team_colour']}", 'grid': int(r['grid']),
                     'finish': int(r['position']), 'status': r['status'], 'times': times, 'start': first,
                     'stops': stops, 'pits': pit_windows(pits[pits['driver_number'] == number], clock)})
    slug = circuit_slugs()[race['circuit_id']]
    points = outline(tracks, slug)
    track = track_of(rows, race, points, slug, same_circuit, quali, replay)
    if track is None:
        return 'track'
    distance = max(len(c['times']) for c in cars)
    leader = [min(c['times'][lap] for c in cars if len(c['times']) > lap) for lap in range(distance)]
    return {'season': int(race['season']), 'round': int(race['round']), 'name': race['name'], 'date': race['date'],
            'circuit': slug, 'laps': distance, 'source': SOURCE, 'licence': LICENCE, 'track': track, 'cars': cars,
            'events': events(control, when, leader)}


def simulator_settings(out: Path) -> Callable[[Row, dict[str, str]], Row | None]:
    """A function of a race and its driver codes: the simulator's settings after qualifying, from earlier races but for
    the two exceptions above. None for the first race with lap data, which has nothing before it to set the simulator
    up with."""
    data, history = sim_inputs.load(out), features.History(out, '9999-12-31')

    def settings(race: Row, codes: dict[str, str]) -> Row | None:
        if not (data.facts['date'] < race['date']).any():
            return None
        entrants = features.race_features(out, race, 'post_quali', history=history)
        return sim_export.to_json(sim_inputs.setup(data, entrants, 'post_quali'),
                                  [codes[d] for d in entrants['driver_id']])
    return settings


def read_index(folder: Path) -> Row:
    path = folder / 'index.json'
    return json.loads(path.read_text()) if path.exists() else {'races': [], 'left_out': []}


def write_files(folder: Path, races: list[Row], make: Callable[[Row], Row | str], line: Callable[[Row], Row], *,
                only: tuple[int, int] | None, today: date | None) -> None:
    """Writes each race's file and its line in the folder's index.json. The files and lines of other races stay.

    make: the race's file, or why it cannot be shown; line: what its line in the index has besides the season, round
    and name. A race that cannot be shown is listed as left out, unless it is on the site already (then that file
    stays) or it is so recent that the data may still come: with `only` that raises NotOutYet, without it the race is
    passed over."""
    today = today or datetime.now(UTC).date()
    if only is not None and not races:
        raise NotOutYet(f'{only[0]}-{only[1]:02d}: not in the collector data yet')
    index = read_index(folder)
    shown, left_out = ({(r['season'], r['round']): r for r in index[part]} for part in ('races', 'left_out'))
    for race in races:
        key = (int(race['season']), int(race['round']))
        which = {'season': key[0], 'round': key[1], 'name': race['name']}
        path = folder / file_name(race)
        try:
            doc = make(race)
            if isinstance(doc, str) and today < date.fromisoformat(race['date']) + FRESH:
                raise NotOutYet(f"{race['race_id']}: not all of its data is there yet ({doc})")
        except NotOutYet as error:
            if only is not None:
                raise
            print(error)
            continue
        if isinstance(doc, str):
            if key in shown and path.exists():
                print(f"{race['race_id']}: cannot be made from this data ({doc}); the file there is stays")
                continue
            shown.pop(key, None)
            left_out[key] = {**which, 'reason': doc}
            print(f"{race['race_id']}: left out ({doc})")
            continue
        folder.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(doc, separators=(',', ':'), ensure_ascii=False, allow_nan=False) + '\n')
        shown[key] = {**which, **line(doc)}
        left_out.pop(key, None)
        print(f"{race['race_id']}: {path.stat().st_size / 1000:.0f} kB")
    folder.mkdir(parents=True, exist_ok=True)
    index = {'source': SOURCE, 'licence': LICENCE, 'races': [shown[key] for key in sorted(shown)],
             'left_out': [left_out[key] for key in sorted(left_out)]}
    (folder / 'index.json').write_text(json.dumps(index, indent=1, ensure_ascii=False, allow_nan=False) + '\n')


def named_races(out: Path, rows: Callable[[str, str], pd.DataFrame], seasons: list[int]) -> list[Row]:
    races = features.list_races(out)
    return [{**race, 'name': rows('jolpica/races', race['race_id'])['race_name'].iloc[0]}
            for race in races[races['season'].isin(seasons)].to_dict('records')]


def wanted_races(races: list[Row], only: tuple[int, int] | None) -> list[Row]:
    return [race for race in races if only is None or (race['season'], race['round']) == only]


def export(out: Path, tracks: Path, replay: Path, seasons: list[int], *, quali: Path | None = None,
           only: tuple[int, int] | None = None, today: date | None = None) -> None:
    """only: (season, round) of the one race to write; quali: the folder of the qualifying files."""
    rows, settings = _tables(out, WANTED), simulator_settings(out)
    races = named_races(out, rows, seasons)

    def make(race: Row) -> Row | str:
        same_circuit = [r for r in races if r['circuit_id'] == race['circuit_id'] and r is not race]
        doc = race_doc(rows, race, tracks, same_circuit, quali, replay)
        if isinstance(doc, str):
            return doc
        entrants = rows('jolpica/results', race['race_id'])
        sim = settings(race, dict(zip(entrants['driver_id'], entrants['driver_code'], strict=True)))
        print(f"{race['race_id']}: {doc['laps']} laps, {len(doc['cars'])} cars, {len(doc['events'])} periods")
        return doc if sim is None else {**doc, 'sim': sim}

    write_files(replay, wanted_races(races, only), make, lambda doc: {
        'circuit': doc['circuit'], 'date': doc['date'], 'laps': doc['laps'], 'sim': 'sim' in doc},
        only=only, today=today)


def read_args(parser: argparse.ArgumentParser, argv: list[str]) -> argparse.Namespace:
    """The arguments, with the options for one race; args.only is the (season, round) asked for, or None."""
    parser.add_argument('--season', type=int)
    parser.add_argument('--round', type=int)
    parser.add_argument('--today', type=date.fromisoformat, help='the date to go by, YYYY-MM-DD (for rehearsals)')
    args = parser.parse_args(argv)
    if (args.season is None) != (args.round is None):
        parser.error('--season and --round go together')
    args.only = None if args.season is None else (args.season, args.round)
    return args


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog='pitwall_model replay-export')
    parser.add_argument('--data', type=Path, default=Path(os.environ.get('PITWALL_DATA', 'data')))
    parser.add_argument('--tracks', type=Path, default=Path(os.environ.get('PITWALL_TRACKS', 'tracks')))
    parser.add_argument('--quali', type=Path, default=Path(os.environ.get('PITWALL_QUALI', 'quali')))
    parser.add_argument('--out', type=Path, default=Path(os.environ.get('PITWALL_REPLAY', 'replay')))
    args = read_args(parser, argv)
    try:
        export(args.data, args.tracks, args.out, SEASONS, quali=args.quali, only=args.only, today=args.today)
    except NotOutYet as error:
        print(f'{error}; nothing was written')
        return NOT_OUT_YET
    return 0
