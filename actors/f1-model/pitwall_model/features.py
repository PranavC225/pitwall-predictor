"""One row per driver per race, built only from what was known before that race.

History comes from pitwall_collect.history.read_before(..., race date), so no row of the race itself or any
later race is read. The entry list (and for post_quali the grid and qualifying) of the race itself is read with
read_folder, cut to those columns of that one race. Missing data stays NaN; only real counts are 0.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.compute as pc

from pitwall_collect.circuits import load_circuit_map
from pitwall_collect.history import read_before, read_folder

STAGES = ('pre_season', 'race_week', 'post_quali')

BASE = [
    # team pace (last 5 races of the team in the same regulation era)
    'team_quali_gap_pct', 'team_race_pace_delta_pct', 'team_pit_lane_s',
    # reliability (same era)
    'team_dnf_rate',
    # driver skill (all eras, decayed by age)
    'driver_h2h_quali', 'driver_h2h_race', 'driver_positions_gained',
    # experience (Pitwall's history starts in 2018)
    'driver_log_starts_since_2018', 'driver_starts_here_since_2018', 'driver_has_raced_here',
    'driver_seasons_since_2018',
    # track traits (all earlier races at the circuit)
    'track_pole_win_rate', 'track_positions_changed', 'track_dnf_rate', 'track_sc_rate',
]
FORM = ['driver_last3_finish', 'team_gap_trend']
QUALI = ['grid', 'quali_gap_pct', 'front_row', 'pole_x_track_pole_win']
FEATURES = {'pre_season': BASE, 'race_week': BASE + FORM, 'post_quali': BASE + FORM + QUALI}
KEYS = ['race_id', 'season', 'round', 'date', 'circuit_id', 'driver_id', 'constructor_id']

TEAM_WINDOW = 5
HALF_LIFE_DAYS = 730.0
MAX_PIT_LANE_S = 60.0
MAX_QUALI_GAP_PCT = 7.0  # the 107% rule: a bigger gap means no clean lap, not slower pace
NOT_A_START ={'Did not start', 'Did not qualify', 'Did not prequalify', 'Withdrew'}


def era(season: int) -> int:
    """First season of the regulation era: 2018-2021, 2022-2025, 2026 on."""
    return 2026 if season >= 2026 else 2022 if season >= 2022 else 2018


def jolpica_circuit(app_slug: str) -> str:
    """The Jolpica circuitId for an app circuit slug (circuits_map.csv), for predicting app races."""
    for row in load_circuit_map():
        if row['app_slug'] == app_slug:
            return row['jolpica_circuit_id']
    raise KeyError(app_slug)


def _pandas(table: pa.Table | None, columns: list[str]) -> pd.DataFrame:
    if table is None:
        return pd.DataFrame(columns=columns)
    frame = table.select([c for c in columns if c in table.column_names]).to_pandas()
    for column in columns:
        if column not in frame:
            frame[column] = np.nan
    return frame[columns]


def list_races(out: Path) -> pd.DataFrame:
    races = _pandas(read_folder(out / 'parquet' / 'jolpica' / 'races'),
                    ['race_id', 'season', 'round', 'circuit_id', 'date'])
    return races.sort_values(['date', 'race_id']).reset_index(drop=True)


def _weekend(out: Path, table: str, race_id: str, columns: list[str]) -> pd.DataFrame:
    """Only the named columns of one race's rows: the entry list, grid or qualifying, never its results."""
    folder = read_folder(out / 'parquet' / 'jolpica' / table)
    if folder is None:
        return pd.DataFrame(columns=columns)
    return _pandas(folder.filter(pc.equal(folder.column('race_id'), race_id)), columns)


def _seconds(text: Any) -> float:
    if not isinstance(text, str) or not text.strip():
        return np.nan
    try:
        minutes, _, seconds = text.strip().rpartition(':')
        return (float(minutes) * 60 if minutes else 0.0) + float(seconds)
    except ValueError:
        return np.nan


def _quali_gaps(quali: pd.DataFrame) -> pd.DataFrame:
    """Gap of each driver's best qualifying lap to pole, in percent; NaN without a time."""
    if quali.empty:
        return pd.DataFrame({'race_id': pd.Series(dtype=object), 'driver_id': pd.Series(dtype=object),
                             'quali_gap_pct': pd.Series(dtype=float), 'quali_position': pd.Series(dtype=float)})
    best = quali[['q1', 'q2', 'q3']].map(_seconds).min(axis=1)
    pole = best.groupby(quali['race_id']).transform('min')
    return pd.DataFrame({'race_id': quali['race_id'], 'driver_id': quali['driver_id'],
                         'quali_gap_pct': (best - pole) / pole * 100,
                         'quali_position': quali['position'].astype(float)})


class History:
    """Everything known before one race date, read through read_before."""

    def __init__(self, out: Path, before: str) -> None:
        def read(source: str, table: str, columns: list[str]) -> pd.DataFrame:
            return _pandas(read_before(out, source, table, before), columns)

        races = read('jolpica', 'races', ['race_id', 'season', 'circuit_id', 'date'])
        results = read('jolpica', 'results', ['race_id', 'driver_id', 'driver_number', 'constructor_id', 'grid',
                                              'position', 'status'])
        quali = read('jolpica', 'qualifying', ['race_id', 'driver_id', 'position', 'q1', 'q2', 'q3'])
        sessions = read('openf1', 'sessions', ['race_id', 'session_key', 'session_name'])
        laps = read('openf1', 'laps', ['race_id', 'session_key', 'driver_number', 'lap_number', 'lap_duration',
                                       'is_pit_out_lap'])
        pit = read('openf1', 'pit', ['race_id', 'session_key', 'driver_number', 'lap_number', 'lane_duration',
                                     'pit_duration'])
        race_control = read('openf1', 'race_control', ['race_id', 'session_key', 'message'])

        results = results.merge(races, on='race_id', how='inner')
        for column in ('grid', 'position', 'driver_number'):
            results[column] = results[column].astype(float)
        results['started'] = ~results['status'].isin(NOT_A_START)
        status = results['status'].astype(object).fillna('').astype(str)
        results['classified'] = (status == 'Finished') | (status == 'Lapped') | status.str.startswith('+')
        self.results = results.merge(_quali_gaps(quali), on=['race_id', 'driver_id'], how='left')

        # Per-race aggregates: each uses only its own race's rows, so cutting them by date later is the same
        # as computing them from a read_before at that date.
        race_sessions = set(sessions.loc[sessions['session_name'] == 'Race', 'session_key'])
        laps, pit = self._race_rows(laps, race_sessions), self._race_rows(pit, race_sessions)
        self.quali_gap = self._team_quali_gap()
        self.pace = self._race_pace(laps, pit)
        self.pit_lane = self._pit_lane(pit)
        self.sc = self._safety_car_races(race_control[race_control['session_key'].isin(race_sessions)], races)

    def until(self, before: str) -> History:
        """The same history cut to races before a date."""
        cut = object.__new__(History)
        for name in ('results', 'quali_gap', 'pace', 'pit_lane', 'sc'):
            frame = getattr(self, name)
            setattr(cut, name, frame[frame['date'] < before])
        return cut

    @staticmethod
    def _race_rows(table: pd.DataFrame, race_sessions: set[Any]) -> pd.DataFrame:
        rows = table[table['session_key'].isin(race_sessions)].copy()
        rows['driver_number'] = rows['driver_number'].astype(float)
        return rows

    def _driver_team(self) -> pd.DataFrame:
        return self.results[['race_id', 'driver_number', 'constructor_id', 'date', 'season']].dropna(
            subset=['driver_number'])

    def _race_pace(self, laps: pd.DataFrame, pits: pd.DataFrame) -> pd.DataFrame:
        """Per race and team: best driver's median clean race lap, as % slower than the fastest team."""
        laps = laps[(laps['lap_number'] > 1) & ~laps['is_pit_out_lap'].astype('boolean').fillna(False).astype(bool)
                    & laps['lap_duration'].notna()]
        in_laps = pits[['session_key', 'driver_number', 'lap_number']].drop_duplicates().assign(in_lap=True)
        laps = laps.merge(in_laps, on=['session_key', 'driver_number', 'lap_number'], how='left')
        laps = laps[laps['in_lap'].isna()]
        fastest = laps.groupby('session_key')['lap_duration'].transform('min')
        laps = laps[laps['lap_duration'] <= 1.07 * fastest]  # drops safety-car and slow laps
        driver = laps.groupby(['race_id', 'driver_number'])['lap_duration'].median().reset_index()
        team = driver.merge(self._driver_team(), on=['race_id', 'driver_number'])
        team = team.groupby(['race_id', 'constructor_id', 'date', 'season'])['lap_duration'].min().reset_index()
        best = team.groupby('race_id')['lap_duration'].transform('min')
        return team.assign(value=(team['lap_duration'] - best) / best * 100)

    def _pit_lane(self, pits: pd.DataFrame) -> pd.DataFrame:
        """Per race and team: median pit-lane time, race sessions only (the pit table covers every session)."""
        pits = pits.assign(lane=pits['lane_duration'].astype(float).fillna(pits['pit_duration'].astype(float)))
        pits = pits[pits['lane'] < MAX_PIT_LANE_S]  # longer: red-flag or repair stops, not pit-crew pace
        pits = pits.merge(self._driver_team(), on=['race_id', 'driver_number'])
        team = pits.groupby(['race_id', 'constructor_id', 'date', 'season'])['lane'].median().reset_index()
        return team.rename(columns={'lane': 'value'})

    def _team_quali_gap(self) -> pd.DataFrame:
        team = self.results.groupby(['race_id', 'constructor_id', 'date', 'season'])['quali_gap_pct'].min()
        return team.reset_index().rename(columns={'quali_gap_pct': 'value'})

    @staticmethod
    def _safety_car_races(rc: pd.DataFrame, races: pd.DataFrame) -> pd.DataFrame:
        """Per race with race-session race control: did a safety car come out?"""
        deployed = rc['message'].astype(object).fillna('').astype(str).str.upper().str.contains(
            'SAFETY CAR DEPLOYED', regex=False)
        sc = rc.assign(sc=deployed).groupby('race_id')['sc'].any().reset_index()
        return sc.merge(races[['race_id', 'date']], on='race_id', how='inner')


def _last_in_era(per_race: pd.DataFrame, team: str, season: int) -> pd.Series:
    rows = per_race[(per_race['constructor_id'] == team) & (per_race['season'].map(era) == era(season))]
    return rows.dropna(subset=['value']).sort_values('date')['value'].tail(TEAM_WINDOW)


def _mean(values: pd.Series) -> float:
    return float(values.mean()) if len(values) else np.nan


def _trend(values: pd.Series) -> float:
    if len(values) < 3:
        return np.nan
    return float(np.polyfit(np.arange(len(values)), values.to_numpy(dtype=float), 1)[0])


def _decayed_mean(values: pd.Series, dates: pd.Series, before: str) -> float:
    keep = values.notna()
    if not keep.any():
        return np.nan
    age = (pd.Timestamp(before) - pd.to_datetime(dates[keep])).dt.days.to_numpy(dtype=float)
    weights = 0.5 ** (age / HALF_LIFE_DAYS)
    return float(np.average(values[keep].to_numpy(dtype=float), weights=weights))


def _teammate_wins(results: pd.DataFrame, column: str) -> pd.DataFrame:
    """1 when the driver placed ahead of the one teammate in that race, 0 when behind."""
    rows = results.dropna(subset=[column])
    pairs = rows.groupby(['race_id', 'constructor_id'])[column].transform('size') == 2
    rows = rows[pairs]
    best = rows.groupby(['race_id', 'constructor_id'])[column].transform('min')
    return rows.assign(won=(rows[column] == best).astype(float))


def _features(history: History, race: dict[str, Any], entrants: pd.DataFrame) -> pd.DataFrame:
    before, season, circuit = race['date'], int(race['season']), race['circuit_id']
    results = history.results
    started = results[results['started']]
    quali_gap, pace, pit = history.quali_gap, history.pace, history.pit_lane
    quali_h2h = _teammate_wins(results, 'quali_position')
    race_h2h = _teammate_wins(started, 'position')
    gained = started[started['grid'] > 0]
    gained = gained.assign(value=gained['grid'] - gained['position'])

    here = results[results['circuit_id'] == circuit]
    here_started = here[here['started']]
    winners = here[here['position'] == 1]
    changed = here_started[here_started['classified'] & (here_started['grid'] > 0)]
    sc = history.sc
    sc_here = sc[sc['race_id'].isin(set(here['race_id']))]
    track = {
        'track_pole_win_rate': _mean((winners['grid'] == 1).astype(float)),
        'track_positions_changed': _mean(
            (changed['grid'] - changed['position']).abs().groupby(changed['race_id']).mean()),
        'track_dnf_rate': _mean(1.0 - here_started['classified'].astype(float)),
        'track_sc_rate': _mean(sc_here['sc'].astype(float)),
    }

    rows = []
    for entrant in entrants.itertuples(index=False):
        driver, team = entrant.driver_id, entrant.constructor_id
        mine = started[started['driver_id'] == driver]
        team_era = started[(started['constructor_id'] == team) & (started['season'].map(era) == era(season))]
        gaps = _last_in_era(quali_gap, team, season)
        q = quali_h2h[quali_h2h['driver_id'] == driver]
        r = race_h2h[race_h2h['driver_id'] == driver]
        g = gained[gained['driver_id'] == driver]
        starts_here = int((here_started['driver_id'] == driver).sum())
        rows.append({
            'driver_id': driver,
            'constructor_id': team,
            'team_quali_gap_pct': _mean(gaps),
            'team_race_pace_delta_pct': _mean(_last_in_era(pace, team, season)),
            'team_pit_lane_s': _mean(_last_in_era(pit, team, season)),
            'team_dnf_rate': _mean(1.0 - team_era['classified'].astype(float)),
            'driver_h2h_quali': _decayed_mean(q['won'], q['date'], before),
            'driver_h2h_race': _decayed_mean(r['won'], r['date'], before),
            'driver_positions_gained': _decayed_mean(g['value'], g['date'], before),
            'driver_log_starts_since_2018': float(np.log1p(len(mine))),
            'driver_starts_here_since_2018': starts_here,
            'driver_has_raced_here': int(starts_here > 0),
            'driver_seasons_since_2018': int(mine['season'].nunique()),
            **track,
            'driver_last3_finish': _mean(mine.sort_values('date')['position'].tail(3)),
            'team_gap_trend': _trend(gaps),
        })
    return pd.DataFrame(rows)


def _compute(out: Path, race: dict[str, Any], stages: tuple[str, ...],
             everything: History | None = None) -> dict[str, pd.DataFrame]:
    with_grid = 'post_quali' in stages
    entry_columns = ['driver_id', 'driver_number', 'constructor_id'] + (['grid'] if with_grid else [])
    entrants = _weekend(out, 'results', race['race_id'], entry_columns)
    entrants = entrants.drop_duplicates('driver_id').sort_values('driver_id').reset_index(drop=True)
    history = History(out, race['date']) if everything is None else everything.until(race['date'])
    base = _features(history, race, entrants)
    for key in KEYS:
        if key not in base:
            base[key] = race[key]

    tables = {}
    for stage in stages:
        table = base[KEYS + [c for c in FEATURES[stage] if c in base.columns]].copy()
        if stage == 'post_quali':
            grid = entrants['grid'].astype(float)
            grid = grid.where(grid != 0, float(len(entrants)))  # 0 = pit-lane start: back of the grid
            quali = _quali_gaps(_weekend(out, 'qualifying', race['race_id'],
                                         ['race_id', 'driver_id', 'position', 'q1', 'q2', 'q3']))
            table['grid'] = grid.to_numpy()
            table = table.merge(quali[['driver_id', 'quali_gap_pct']], on='driver_id', how='left')
            table['quali_gap_pct'] = table['quali_gap_pct'].clip(upper=MAX_QUALI_GAP_PCT)
            table['front_row'] = np.where(table['grid'].isna(), np.nan, (table['grid'] <= 2).astype(float))
            table['pole_x_track_pole_win'] = np.where(
                table['grid'].isna(), np.nan, (table['grid'] == 1) * table['track_pole_win_rate'])
        tables[stage] = table[KEYS + FEATURES[stage]]
    return tables


def race_features(out: Path, race: dict[str, Any], stage: str) -> pd.DataFrame:
    return _compute(out, race, (stage,))[stage]


def feature_tables(out: Path, stages: tuple[str, ...] = STAGES) -> dict[str, pd.DataFrame]:
    """Every race's rows, each built with its own race-date cutoff (one read, then cut per race)."""
    everything = History(out, '9999-12-31')
    parts: dict[str, list[pd.DataFrame]] = {stage: [] for stage in stages}
    for race in list_races(out).to_dict('records'):
        for stage, table in _compute(out, race, stages, everything).items():
            parts[stage].append(table)
    return {stage: pd.concat(tables, ignore_index=True) for stage, tables in parts.items()}


def feature_table(out: Path, stage: str) -> pd.DataFrame:
    return feature_tables(out, (stage,))[stage]


def labels(out: Path) -> pd.DataFrame:
    """Targets, for training and scoring only: never passed to the feature code."""
    results = _pandas(read_folder(out / 'parquet' / 'jolpica' / 'results'), ['race_id', 'driver_id', 'position'])
    position = results['position'].astype(float)
    return results.assign(win=(position == 1).astype(int), podium=(position <= 3).astype(int))
