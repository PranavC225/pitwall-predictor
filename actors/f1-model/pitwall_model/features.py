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
# Feature round 1: aimed at beating the grid after qualifying.
BASE_R1 = ['track_grid_finish_corr', 'team_race_minus_quali_pct', 'team_dnf_rate_season']
QUALI_R1 = ['grid_x_overtake', 'team_fp_longrun_delta_pct']
# Feature round 2: the pre-qualifying baseline's input as features (the grid is already in after qualifying).
CHAMP = ['champ_position', 'champ_points_share']
# Feature round 3: season-start robustness. The fallbacks themselves are applied at fit time (backtest.prepare).
# is_season_start is a fallback input only: constant within a race, it can move a race's odds total but
# never the order, and as a model feature it pushed season openers' raw odds off scale (reports/backtest.md).
SEASON_START = ['is_rookie']
DATA_START = 2018  # first season of collected results: a driver with no start before is a rookie only after it
# Values for a rookie's driver features, which are undefined without an earlier start; is_rookie carries the
# rookie effect, so these are neutral: an even teammate record, no places gained, a midfield finish, no points.
ROOKIE_DEFAULTS = {'driver_h2h_quali': 0.5, 'driver_h2h_race': 0.5, 'driver_positions_gained': 0.0,
                   'driver_last3_finish': 10.0, 'champ_points_share': 0.0}

# Each feature round is a named list per stage; every round's columns are built into one table.
ROUNDS = {
    'r0': {'pre_season': BASE, 'race_week': BASE + FORM, 'post_quali': BASE + FORM + QUALI},
    'r1': {'pre_season': BASE + BASE_R1, 'race_week': BASE + BASE_R1 + FORM,
           'post_quali': BASE + BASE_R1 + FORM + QUALI + QUALI_R1},
    'r2': {'pre_season': BASE + BASE_R1 + CHAMP, 'race_week': BASE + BASE_R1 + FORM + CHAMP,
           'post_quali': BASE + BASE_R1 + FORM + QUALI + QUALI_R1},
    'r3': {'pre_season': BASE + BASE_R1 + CHAMP + SEASON_START,
           'race_week': BASE + BASE_R1 + FORM + CHAMP + SEASON_START,
           'post_quali': BASE + BASE_R1 + FORM + QUALI + QUALI_R1 + SEASON_START},
}
CURRENT_ROUND = 'r3'
FEATURES = ROUNDS[CURRENT_ROUND]
KEYS = ['race_id', 'season', 'round', 'date', 'circuit_id', 'driver_id', 'constructor_id']
BASELINE_INPUTS = ['champ_position']  # inputs of the pre-qualifying baseline, not model features
FALLBACK_INPUTS = ['team_dnf_rate_last_season', 'is_season_start']  # season-opener fallbacks (backtest.prepare)
INPUTS = BASELINE_INPUTS + FALLBACK_INPUTS

TEAM_WINDOW = 5
HALF_LIFE_DAYS = 730.0
MAX_PIT_LANE_S = 60.0
MAX_QUALI_GAP_PCT = 7.0  # the 107% rule: a bigger gap means no clean lap, not slower pace
TRACK_PRIOR_RACES = 3.0  # overtaking difficulty shrinks toward the all-circuit mean as if from 3 races
SEASON_DNF_PRIOR_STARTS = 4.0  # current-season DNF rate shrinks toward the era rate as if from 4 starts
LONG_RUN_MIN_LAPS = 5
LONG_RUN_TOLERANCE = 1.04  # laps more than 4% over the run's median are traffic or cool-down laps
PRACTICE = {'Practice 1', 'Practice 2', 'Practice 3'}
NOT_A_START = {'Did not start', 'Did not qualify', 'Did not prequalify', 'Withdrew'}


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


def _weekend(out: Path, source: str, table: str, race_id: str, columns: list[str]) -> pd.DataFrame:
    """Only the named columns of one race's rows: the entry list, grid, qualifying or practice laps, never its
    results."""
    folder = read_folder(out / 'parquet' / source / table)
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


def openf1_quali_gaps(laps: pd.DataFrame, sessions: pd.DataFrame, entrants: pd.DataFrame) -> pd.DataFrame:
    """Qualifying gap from OpenF1 laps of the weekend's Qualifying session, for a race whose Jolpica qualifying
    has no lap times: each driver's fastest lap against the fastest, in percent."""
    keys = sessions.loc[sessions['session_name'] == 'Qualifying', 'session_key']
    laps = laps[laps['session_key'].isin(set(keys)) & laps['lap_duration'].notna()]
    best = laps.groupby('driver_number')['lap_duration'].min()
    if best.empty:
        return pd.DataFrame({'driver_id': pd.Series(dtype=object), 'quali_gap_pct': pd.Series(dtype=float)})
    gap = ((best - best.min()) / best.min() * 100).rename('quali_gap_pct').reset_index()
    numbers = entrants[['driver_id', 'driver_number']].dropna().astype({'driver_number': float})
    return numbers.merge(gap.astype({'driver_number': float}), on='driver_number')[['driver_id', 'quali_gap_pct']]


STINT_COLUMNS = ['race_id', 'session_key', 'driver_number', 'stint_number', 'lap_start', 'lap_end']


def practice_long_runs(laps: pd.DataFrame, stints: pd.DataFrame, sessions: pd.DataFrame,
                       entrants: pd.DataFrame) -> pd.DataFrame:
    """Per race and team: long-run pace in practice, as % slower than the fastest team, averaged over sessions.

    A long run is a tyre stint with at least LONG_RUN_MIN_LAPS clean laps: out-laps, in-laps and laps more than
    4% over the stint median are dropped. A driver's value is his fastest long run in the session, a team's the
    faster of its drivers. Cars not on the race entry list (practice stand-ins) are left out.
    """
    columns = ['race_id', 'constructor_id', 'team_fp_longrun_delta_pct']
    practice = set(sessions.loc[sessions['session_name'].isin(PRACTICE), 'session_key'])
    laps = laps[laps['session_key'].isin(practice) & laps['lap_duration'].notna()].copy()
    stints = stints[stints['session_key'].isin(practice)]
    if laps.empty or stints.empty:
        return pd.DataFrame(columns=columns)
    laps['driver_number'] = laps['driver_number'].astype(float)
    pit_out = laps['is_pit_out_lap'].astype('boolean').fillna(False).astype(bool)
    in_laps = laps.loc[pit_out, ['session_key', 'driver_number', 'lap_number']].assign(
        lap_number=lambda f: f['lap_number'] - 1, in_lap=True)
    laps = laps[~pit_out].merge(in_laps, on=['session_key', 'driver_number', 'lap_number'], how='left')
    laps = laps[laps['in_lap'].isna()]
    stints = stints.astype({'driver_number': float})
    runs = laps.merge(stints[['session_key', 'driver_number', 'stint_number', 'lap_start', 'lap_end']],
                      on=['session_key', 'driver_number'])
    runs = runs[(runs['lap_number'] > runs['lap_start']) & (runs['lap_number'] < runs['lap_end'])]
    key = ['race_id', 'session_key', 'driver_number', 'stint_number']
    runs = runs[runs['lap_duration'] <= LONG_RUN_TOLERANCE * runs.groupby(key)['lap_duration'].transform('median')]
    per_run = runs.groupby(key)['lap_duration'].agg(['size', 'median']).reset_index()
    per_run = per_run[per_run['size'] >= LONG_RUN_MIN_LAPS]
    driver = per_run.groupby(['race_id', 'session_key', 'driver_number'])['median'].min().reset_index()
    teams = entrants[['race_id', 'driver_number', 'constructor_id']].dropna().astype({'driver_number': float})
    team = driver.merge(teams, on=['race_id', 'driver_number'])
    team = team.groupby(['race_id', 'session_key', 'constructor_id'])['median'].min().reset_index()
    best = team.groupby('session_key')['median'].transform('min')
    team['delta'] = (team['median'] - best) / best * 100
    # Capped like the qualifying gap: a bigger gap means a broken run, not pace.
    result = team.groupby(['race_id', 'constructor_id'])['delta'].mean().clip(upper=MAX_QUALI_GAP_PCT).reset_index()
    return result.rename(columns={'delta': 'team_fp_longrun_delta_pct'})


def _standings(results: pd.DataFrame, sprints: pd.DataFrame) -> pd.DataFrame:
    points = results.groupby('driver_id')['points'].sum().add(
        sprints.groupby('driver_id')['points'].sum(), fill_value=0.0)
    finishes = results.dropna(subset=['position'])
    countback = pd.crosstab(finishes['driver_id'], finishes['position'].astype(int))
    return countback.reindex(points.index, fill_value=0).assign(points=points)


def championship_order(results: pd.DataFrame, sprints: pd.DataFrame, season: int,
                       entrants: list[str]) -> dict[str, int]:
    """Drivers' championship order among the entrants, from earlier races of the season (race and sprint
    points); ties go to more wins, then more seconds, and so on, then to last season's order. Before the first
    race of a season, last season's order. Drivers with no points and no last season go to the back."""
    current = _standings(results[results['season'] == season], sprints[sprints['season'] == season])
    last = _standings(results[results['season'] == season - 1], sprints[sprints['season'] == season - 1])
    last_rank = {d: i for i, d in enumerate(_order(last))}

    def key(driver: str) -> tuple[Any, ...]:
        row = current.loc[driver] if driver in current.index else None
        points = float(row['points']) if row is not None else 0.0
        countback = tuple(-int(row.get(p, 0)) for p in range(1, 31)) if row is not None else (0,) * 30
        return (-points, *countback, last_rank.get(driver, len(last_rank)), driver)

    return {driver: i + 1 for i, driver in enumerate(sorted(entrants, key=key))}


def points_share(results: pd.DataFrame, sprints: pd.DataFrame, season: int, entrants: list[str]) -> dict[str, float]:
    """Each entrant's share of the points scored so far this season (race and sprint); before the season's first
    race, last season's share. NaN for a driver with no race in that season, or when no points exist yet."""
    standings = _standings(results[results['season'] == season], sprints[sprints['season'] == season])
    if standings.empty:
        standings = _standings(results[results['season'] == season - 1], sprints[sprints['season'] == season - 1])
    total = float(standings['points'].sum()) if not standings.empty else 0.0
    if total <= 0:
        return {driver: np.nan for driver in entrants}
    return {driver: float(standings.loc[driver, 'points']) / total if driver in standings.index else np.nan
            for driver in entrants}


def _order(standings: pd.DataFrame) -> list[str]:
    columns = [c for c in range(1, 31) if c in standings.columns]
    return list(standings.sort_values(['points', *columns], ascending=False).index)


class History:
    """Everything known before one race date, read through read_before."""

    def __init__(self, out: Path, before: str) -> None:
        def read(source: str, table: str, columns: list[str]) -> pd.DataFrame:
            return _pandas(read_before(out, source, table, before), columns)

        races = read('jolpica', 'races', ['race_id', 'season', 'circuit_id', 'date'])
        results = read('jolpica', 'results', ['race_id', 'driver_id', 'driver_number', 'constructor_id', 'grid',
                                              'position', 'points', 'status'])
        quali = read('jolpica', 'qualifying', ['race_id', 'driver_id', 'position', 'q1', 'q2', 'q3'])
        sprints = read('jolpica', 'sprint_results', ['race_id', 'driver_id', 'points'])
        sessions = read('openf1', 'sessions', ['race_id', 'session_key', 'session_name'])
        laps = read('openf1', 'laps', ['race_id', 'session_key', 'driver_number', 'lap_number', 'lap_duration',
                                       'is_pit_out_lap'])
        stints = read('openf1', 'stints', STINT_COLUMNS)
        pit = read('openf1', 'pit', ['race_id', 'session_key', 'driver_number', 'lap_number', 'lane_duration',
                                     'pit_duration'])
        race_control = read('openf1', 'race_control', ['race_id', 'session_key', 'message'])

        results = results.merge(races, on='race_id', how='inner')
        for column in ('grid', 'position', 'driver_number', 'points'):
            results[column] = results[column].astype(float)
        results['started'] = ~results['status'].isin(NOT_A_START)
        status = results['status'].astype(object).fillna('').astype(str)
        results['classified'] = (status == 'Finished') | (status == 'Lapped') | status.str.startswith('+')
        self.results = results.merge(_quali_gaps(quali), on=['race_id', 'driver_id'], how='left')
        self.sprints = sprints.merge(races, on='race_id', how='inner').astype({'points': float})

        # Per-race aggregates: each uses only its own race's rows, so cutting them by date later is the same
        # as computing them from a read_before at that date.
        race_sessions = set(sessions.loc[sessions['session_name'] == 'Race', 'session_key'])
        self.longrun = practice_long_runs(laps, stints, sessions, self.results)  # a weekend input, never cut
        laps, pit = self._race_rows(laps, race_sessions), self._race_rows(pit, race_sessions)
        self.quali_gap = self._team_quali_gap()
        self.pace = self._race_pace(laps, pit)
        self.pit_lane = self._pit_lane(pit)
        self.sc = self._safety_car_races(race_control[race_control['session_key'].isin(race_sessions)], races)
        self.track_corr = self._grid_finish_corr()
        both = self.pace.merge(self.quali_gap, on=['race_id', 'constructor_id', 'date', 'season'],
                               suffixes=('_pace', '_quali'))
        self.race_minus_quali = both.assign(value=both['value_pace'] - both['value_quali'])

    def until(self, before: str) -> History:
        """The same history cut to races before a date."""
        cut = object.__new__(History)
        for name in ('results', 'sprints', 'quali_gap', 'pace', 'pit_lane', 'sc', 'track_corr', 'race_minus_quali'):
            frame = getattr(self, name)
            setattr(cut, name, frame[frame['date'] < before])
        return cut

    def _grid_finish_corr(self) -> pd.DataFrame:
        """Per race: Spearman correlation of grid slot and finishing position among classified starters.
        Near 1 means the race finished in grid order: overtaking was hard."""
        rows = self.results[self.results['started'] & self.results['classified'] & (self.results['grid'] > 0)]
        rows = rows.dropna(subset=['grid', 'position'])
        if rows.empty:
            return pd.DataFrame(columns=['race_id', 'value', 'circuit_id', 'date', 'season'])
        ranked = rows.assign(g=rows.groupby('race_id')['grid'].rank(), p=rows.groupby('race_id')['position'].rank())
        values = ranked.groupby('race_id')[['g', 'p']].apply(
            lambda r: r['g'].corr(r['p']) if len(r) >= 3 else np.nan).rename('value').reset_index()
        meta = self.results[['race_id', 'circuit_id', 'date', 'season']].drop_duplicates('race_id')
        return values.merge(meta, on='race_id').dropna(subset=['value'])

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


def _shrunk_track_corr(per_race: pd.DataFrame, circuit: str) -> float:
    """Mean grid-finish correlation at the circuit, shrunk toward the all-circuit mean; NaN with no race here."""
    here = per_race.loc[per_race['circuit_id'] == circuit, 'value']
    if here.empty:
        return np.nan
    n = float(len(here))
    return float((n * here.mean() + TRACK_PRIOR_RACES * per_race['value'].mean()) / (n + TRACK_PRIOR_RACES))


def _shrunk_rate(outcomes: pd.Series, prior: float) -> float:
    """This season's DNF rate, shrunk toward the era rate; NaN before the team's first start of the season."""
    if outcomes.empty or np.isnan(prior):
        return np.nan
    return float((outcomes.sum() + SEASON_DNF_PRIOR_STARTS * prior) / (len(outcomes) + SEASON_DNF_PRIOR_STARTS))


def stage_columns(stage: str) -> list[str]:
    """Every round's features for a stage, in order: the feature table holds them all."""
    columns: list[str] = []
    for features in ROUNDS.values():
        columns += [c for c in features[stage] if c not in columns]
    return columns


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
        'track_grid_finish_corr': _shrunk_track_corr(history.track_corr, circuit),
    }
    season_start = int(not (results['season'] == season).any())
    last_season = started[started['season'] == season - 1]
    last_season_dnf = _mean(1.0 - last_season['classified'].astype(float))
    champ = championship_order(results, history.sprints, season, list(entrants['driver_id']))
    share = points_share(results, history.sprints, season, list(entrants['driver_id']))

    rows = []
    for entrant in entrants.itertuples(index=False):
        driver, team = entrant.driver_id, entrant.constructor_id
        mine = started[started['driver_id'] == driver]
        team_era = started[(started['constructor_id'] == team) & (started['season'].map(era) == era(season))]
        team_era_dnf = _mean(1.0 - team_era['classified'].astype(float))
        team_season = team_era[team_era['season'] == season]
        team_last = last_season[last_season['constructor_id'] == team]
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
            'team_dnf_rate': team_era_dnf,
            'team_dnf_rate_season': _shrunk_rate(1.0 - team_season['classified'].astype(float), team_era_dnf),
            'team_race_minus_quali_pct': _mean(_last_in_era(history.race_minus_quali, team, season)),
            # Last season's rate, shrunk the same way toward last season's all-team rate; crosses an era reset.
            'team_dnf_rate_last_season': _shrunk_rate(1.0 - team_last['classified'].astype(float), last_season_dnf),
            'is_season_start': season_start,
            'is_rookie': int(season > DATA_START and mine.empty),
            'champ_position': champ[driver],
            'champ_points_share': share[driver],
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
             everything: History | None = None, entrants: pd.DataFrame | None = None) -> dict[str, pd.DataFrame]:
    """entrants: the race's entry list (driver_id, driver_number, constructor_id); read from the collector
    output when not given. A race that has not happened yet, such as a dry run, passes its own."""
    with_grid = 'post_quali' in stages
    entry_columns = ['driver_id', 'driver_number', 'constructor_id'] + (['grid'] if with_grid else [])
    if entrants is None:
        entrants = _weekend(out, 'jolpica', 'results', race['race_id'], entry_columns)
    entrants = entrants.drop_duplicates('driver_id').sort_values('driver_id').reset_index(drop=True)
    history = History(out, race['date']) if everything is None else everything.until(race['date'])
    base = _features(history, race, entrants)
    for key in KEYS:
        if key not in base:
            base[key] = race[key]

    tables = {}
    for stage in stages:
        columns = stage_columns(stage)
        columns = [c for c in columns if c not in INPUTS]
        table = base[KEYS + INPUTS + [c for c in columns if c in base.columns]].copy()
        if stage == 'post_quali':
            table = table.merge(_weekend_long_runs(out, race, entrants, everything), on='constructor_id', how='left')
            table['grid_x_overtake'] = np.log(entrants['grid'].astype(float).where(
                entrants['grid'] != 0, float(len(entrants))).to_numpy()) * table['track_grid_finish_corr']
            grid = entrants['grid'].astype(float)
            grid = grid.where(grid != 0, float(len(entrants)))  # 0 = pit-lane start: back of the grid
            quali = _quali_gaps(_weekend(out, 'jolpica', 'qualifying', race['race_id'],
                                         ['race_id', 'driver_id', 'position', 'q1', 'q2', 'q3']))
            table['grid'] = grid.to_numpy()
            if quali['quali_gap_pct'].isna().all():
                # Jolpica sometimes has the qualifying order but no times (Miami 2025): use OpenF1's laps.
                quali = openf1_quali_gaps(
                    _weekend(out, 'openf1', 'laps', race['race_id'], ['session_key', 'driver_number', 'lap_duration']),
                    _weekend(out, 'openf1', 'sessions', race['race_id'], ['session_key', 'session_name']), entrants)
            table = table.merge(quali[['driver_id', 'quali_gap_pct']], on='driver_id', how='left')
            table['quali_gap_pct'] = table['quali_gap_pct'].clip(upper=MAX_QUALI_GAP_PCT)
            table['front_row'] = np.where(table['grid'].isna(), np.nan, (table['grid'] <= 2).astype(float))
            table['pole_x_track_pole_win'] = np.where(
                table['grid'].isna(), np.nan, (table['grid'] == 1) * table['track_pole_win_rate'])
        tables[stage] = table[KEYS + INPUTS + columns]
    return tables


def _weekend_long_runs(out: Path, race: dict[str, Any], entrants: pd.DataFrame,
                       everything: History | None) -> pd.DataFrame:
    """This weekend's practice long runs, a post_quali input: from the one batch read, or read for this race."""
    if everything is not None:
        rows = everything.longrun[everything.longrun['race_id'] == race['race_id']]
    else:
        def weekend(table: str, columns: list[str]) -> pd.DataFrame:
            return _weekend(out, 'openf1', table, race['race_id'], columns)

        rows = practice_long_runs(
            weekend('laps', ['race_id', 'session_key', 'driver_number', 'lap_number', 'lap_duration',
                             'is_pit_out_lap']),
            weekend('stints', STINT_COLUMNS), weekend('sessions', ['race_id', 'session_key', 'session_name']),
            entrants.assign(race_id=race['race_id']))
    return rows[['constructor_id', 'team_fp_longrun_delta_pct']].astype({'team_fp_longrun_delta_pct': float})


def race_features(out: Path, race: dict[str, Any], stage: str, entrants: pd.DataFrame | None = None,
                  history: History | None = None) -> pd.DataFrame:
    """history: one History(out, '9999-12-31') read, cut at this race, for many races in a row."""
    return _compute(out, race, (stage,), everything=history, entrants=entrants)[stage]


def feature_tables(out: Path, stages: tuple[str, ...] = STAGES) -> dict[str, pd.DataFrame]:
    """Every race's rows, each built with its own race-date cutoff (one read, then cut per race)."""
    everything = History(out, '9999-12-31')
    parts: dict[str, list[pd.DataFrame]] = {stage: [] for stage in stages}
    raced = set(labels(out)['race_id'])
    for race in list_races(out).to_dict('records'):
        if race['race_id'] not in raced:
            continue  # collected after qualifying, before the race: no entry list or result yet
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
