"""Circuit profiles and features that let the circuit change who is favourite (reports/circuit-models.md).

A feature that is the same for every driver of a race (the track_* features) cannot reorder the drivers once the
odds are normalised per race. These features combine the circuit with the car or the driver, so they differ within
a race:
- team_fit_quali, team_fit_pace: how much better or worse than its own average the team was at circuits like this
  one, in qualifying gap and race pace, over its earlier races of the same regulation era (negative: better).
- team_trap_x_speed: the team's speed-trap level (its recent races) times how much the circuit rewards top speed.
- driver_fit_quali_h2h: the driver's qualifying record against the teammate at circuits like this one, against the
  driver's own average (positive: better), so the car is factored out.
- quali_x_overtake, pace_x_passing: qualifying pace weighted by how hard overtaking is here, race pace by how easy.

The profile is a circuit's layout and speed, not its results: geometry from data/tracks/ (bacinger/f1-circuits) and
speeds from qualifying laps of every collected season. Every feature reads only races before the race's date.
"""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import pandas as pd
from pitwall_collect.circuits import load_circuit_map
from pitwall_collect.history import read_folder

from . import features
from .features import History, era

PROFILE = ['twist_deg_per_km', 'longest_straight_m', 'mean_speed', 'top_speed']
NEW_FEATURES = ['team_fit_quali', 'team_fit_pace', 'team_trap_x_speed', 'driver_fit_quali_h2h',
                'quali_x_overtake', 'pace_x_passing']

STEP_M = 10.0  # outline resampling step
STRAIGHT_WINDOW_STEPS = 10  # 100 m
STRAIGHT_MAX_TURN_DEG = 5.0  # heading change over the window that still counts as straight
# Pre-registered settings (not tuned on results).
BANDWIDTH = 0.75  # similarity kernel width, in standard deviations of the profile
FIT_PRIOR = 2.0  # each fit shrinks toward 0 as if from 2 races with no deviation
TEAM_HALF_LIFE_DAYS = 365.0
DRIVER_HALF_LIFE_DAYS = 730.0
TRAP_WINDOW = 5
N_CLUSTERS = 4


def geometry(points: list[list[float]]) -> dict[str, float]:
    """Total turning per km and the longest straight of a closed outline in metres (data/tracks/<slug>.json)."""
    p = np.asarray(points, dtype=float)
    if np.allclose(p[0], p[-1]):
        p = p[:-1]
    ring = np.vstack([p, p[:1]])
    seg = np.hypot(*np.diff(ring, axis=0).T)
    along = np.concatenate([[0.0], np.cumsum(seg)])
    length = float(along[-1])
    at = np.arange(0.0, length, STEP_M)
    xy = np.column_stack([np.interp(at, along, ring[:, 0]), np.interp(at, along, ring[:, 1])])
    step = np.diff(np.vstack([xy, xy[:1]]), axis=0)
    heading = np.arctan2(step[:, 1], step[:, 0])
    turn = np.angle(np.exp(1j * (np.roll(heading, -1) - heading)))  # wrapped to [-pi, pi]
    twist = float(np.degrees(np.abs(turn).sum()) / (length / 1000))
    n, w = len(turn), STRAIGHT_WINDOW_STEPS
    window = np.abs(np.convolve(np.concatenate([turn, turn[:w - 1]]), np.ones(w), mode='valid'))[:n]
    straight = np.degrees(window) < STRAIGHT_MAX_TURN_DEG
    if straight.all():
        return {'twist_deg_per_km': twist, 'longest_straight_m': length}
    # The longest run of straight windows, around the lap's start and finish too.
    rolled = np.roll(straight, -int(np.argmin(straight)))
    best = run = 0
    for s in rolled:
        run = run + 1 if s else 0
        best = max(best, run)
    return {'twist_deg_per_km': twist, 'longest_straight_m': float((best + w - 1) * STEP_M) if best else 0.0}


def _zscore(values: pd.Series) -> pd.Series:
    sd = values.std()
    return (values - values.mean()) / sd if sd and not math.isnan(sd) else values * 0.0


def _quali_laps(out: Path) -> pd.DataFrame:
    """OpenF1 qualifying laps with their speed-trap speed."""
    sessions = features._pandas(read_folder(out / 'parquet' / 'openf1' / 'sessions'),
                                ['race_id', 'session_key', 'session_name'])
    laps = features._pandas(read_folder(out / 'parquet' / 'openf1' / 'laps'),
                            ['race_id', 'session_key', 'driver_number', 'st_speed'])
    keys = set(sessions.loc[sessions['session_name'] == 'Qualifying', 'session_key'])
    return laps[laps['session_key'].isin(keys)].astype({'st_speed': float, 'driver_number': float})


def circuit_profiles(out: Path, tracks: Path) -> pd.DataFrame:
    """One row per Jolpica circuit: PROFILE in standard deviations across circuits (NaN where unmeasured), plus
    length_m. Speeds are z-scored within each season first, so faster cars in one era do not move a circuit."""
    geo = []
    for row in load_circuit_map():
        path = tracks / f"{row['app_slug']}.json"
        if path.exists():
            track = json.loads(path.read_text())
            geo.append({'circuit_id': row['jolpica_circuit_id'], 'length_m': float(track['length_m']),
                        **geometry(track['points'])})
    geo_frame = pd.DataFrame(geo, columns=['circuit_id', 'length_m', 'twist_deg_per_km', 'longest_straight_m'])

    races = features._pandas(read_folder(out / 'parquet' / 'jolpica' / 'races'), ['race_id', 'season', 'circuit_id'])
    quali = features._pandas(read_folder(out / 'parquet' / 'jolpica' / 'qualifying'), ['race_id', 'q1', 'q2', 'q3'])
    pole = quali[['q1', 'q2', 'q3']].map(features._seconds).min(axis=1).groupby(quali['race_id']).min()
    speed = races.merge(pole.rename('pole_s').reset_index(), on='race_id').merge(
        geo_frame[['circuit_id', 'length_m']], on='circuit_id')
    speed = speed.assign(mean_speed=speed['length_m'] / speed['pole_s'] * 3.6).dropna(subset=['mean_speed'])

    laps = _quali_laps(out)
    trap = laps.groupby(['race_id', 'driver_number'])['st_speed'].max().groupby('race_id').median()
    trap = races.merge(trap.rename('top_speed').reset_index(), on='race_id').dropna(subset=['top_speed'])

    def per_season(frame: pd.DataFrame, column: str) -> pd.Series:
        z = frame.groupby('season')[column].transform(_zscore)
        return z.groupby(frame['circuit_id']).mean()

    profile = geo_frame.set_index('circuit_id')
    profile = profile.join(per_season(speed, 'mean_speed').rename('mean_speed'), how='outer')
    profile = profile.join(per_season(trap, 'top_speed').rename('top_speed'), how='outer')
    for column in PROFILE:
        profile[column] = _zscore(profile[column])
    profile.index.name = 'circuit_id'
    return profile.reset_index()


def similarity(profiles: pd.DataFrame) -> pd.DataFrame:
    """Kernel similarity between circuits on the profile dimensions both have: 1 for the same circuit, 0 when no
    dimension is shared."""
    z = profiles[PROFILE].to_numpy(dtype=float)
    ids = list(profiles['circuit_id'])
    sim = np.zeros((len(ids), len(ids)))
    for i in range(len(ids)):
        diff = (z - z[i]) ** 2
        shared = (~np.isnan(diff)).sum(axis=1)
        d2 = np.nansum(diff, axis=1) / np.maximum(shared, 1)
        sim[i] = np.where(shared > 0, np.exp(-d2 / (2 * BANDWIDTH ** 2)), 0.0)
        sim[i, i] = 1.0
    return pd.DataFrame(sim, index=ids, columns=ids)


def clusters(profiles: pd.DataFrame, k: int = N_CLUSTERS, seed: int = 0) -> pd.Series:
    """Circuit cluster by k-means on the circuits with the whole profile; others join the nearest centroid on the
    dimensions they have (at least two), or get -1."""
    from sklearn.cluster import KMeans

    frame = profiles.set_index('circuit_id')[PROFILE]
    full = frame.dropna()
    model = KMeans(n_clusters=k, n_init=20, random_state=seed).fit(full.to_numpy())
    out = pd.Series(-1, index=frame.index, dtype=int)
    out[full.index] = model.labels_
    for circuit, row in frame[frame.isna().any(axis=1)].iterrows():
        have = row.notna().to_numpy()
        if have.sum() >= 2:
            d = ((model.cluster_centers_[:, have] - row.to_numpy()[have]) ** 2).sum(axis=1)
            out[circuit] = int(np.argmin(d))
    return out


class Fit:
    """Per-race inputs of the fit features, read once from the collector output; cut by date per race."""

    def __init__(self, out: Path, history: History) -> None:
        circuit = history.results[['race_id', 'circuit_id']].drop_duplicates('race_id')
        self.quali = history.quali_gap.merge(circuit, on='race_id').dropna(subset=['value'])
        self.pace = history.pace.merge(circuit, on='race_id').dropna(subset=['value'])
        h2h = features._teammate_wins(history.results, 'quali_position')
        self.h2h = h2h[['race_id', 'driver_id', 'date', 'circuit_id', 'won']]
        laps = _quali_laps(out)
        best = laps.groupby(['race_id', 'driver_number'])['st_speed'].max().reset_index()
        best = best.merge(history._driver_team(), on=['race_id', 'driver_number'])
        team = best.groupby(['race_id', 'constructor_id', 'date', 'season'])['st_speed'].max().reset_index()
        team['value'] = team.groupby('race_id')['st_speed'].transform(_zscore)
        self.trap = team.dropna(subset=['value'])


def _fit(rows: pd.DataFrame, sim: pd.Series, before: pd.Timestamp, half_life: float, value: str = 'value') -> float:
    """Similarity- and recency-weighted mean deviation from the rows' own mean, shrunk toward 0; NaN without rows."""
    if rows.empty:
        return np.nan
    v = rows[value].to_numpy(dtype=float)
    age = (before - pd.to_datetime(rows['date'])).dt.days.to_numpy(dtype=float)
    w = sim.reindex(rows['circuit_id'].to_numpy()).fillna(0.0).to_numpy() * 0.5 ** (age / half_life)
    return float((w * (v - v.mean())).sum() / (w.sum() + FIT_PRIOR))


def _in_era(frame: pd.DataFrame, before: pd.Timestamp, target_era: int) -> pd.DataFrame:
    cut = frame[pd.to_datetime(frame['date']) < before]
    return cut[cut['season'].map(era) == target_era]


def fit_features(fit: Fit, table: pd.DataFrame, profiles: pd.DataFrame, sim: pd.DataFrame) -> pd.DataFrame:
    """NEW_FEATURES for the rows of a feature table (KEYS plus team_quali_gap_pct, team_race_pace_delta_pct and
    track_grid_finish_corr), one row per (race_id, driver_id)."""
    top = profiles.set_index('circuit_id')['top_speed']
    rows = []
    races = table[['race_id', 'date', 'season', 'circuit_id']].drop_duplicates('race_id')
    for race in races.itertuples(index=False):
        before, target_era = pd.Timestamp(race.date), era(int(race.season))
        here = sim[race.circuit_id] if race.circuit_id in sim.index else pd.Series({race.circuit_id: 1.0})

        quali, pace, trap = (_in_era(f, before, target_era) for f in (fit.quali, fit.pace, fit.trap))
        h2h = fit.h2h[pd.to_datetime(fit.h2h['date']) < before]
        speed = float(top.get(race.circuit_id, np.nan))
        for e in table[table['race_id'] == race.race_id].itertuples(index=False):
            team = e.constructor_id
            team_trap = trap[trap['constructor_id'] == team].sort_values('date')['value'].tail(TRAP_WINDOW)
            rows.append({
                'race_id': race.race_id, 'driver_id': e.driver_id,
                'team_fit_quali': _fit(quali[quali['constructor_id'] == team], here, before, TEAM_HALF_LIFE_DAYS),
                'team_fit_pace': _fit(pace[pace['constructor_id'] == team], here, before, TEAM_HALF_LIFE_DAYS),
                'team_trap_x_speed': float(team_trap.mean()) * speed if len(team_trap) else np.nan,
                'driver_fit_quali_h2h': _fit(h2h[h2h['driver_id'] == e.driver_id], here, before,
                                             DRIVER_HALF_LIFE_DAYS, value='won'),
            })
    out = pd.DataFrame(rows, columns=['race_id', 'driver_id'] + NEW_FEATURES[:4])
    base = table[['race_id', 'driver_id', 'team_quali_gap_pct', 'team_race_pace_delta_pct', 'track_grid_finish_corr']]
    out = out.merge(base, on=['race_id', 'driver_id'], how='left')
    out['quali_x_overtake'] = out['team_quali_gap_pct'] * out['track_grid_finish_corr']
    out['pace_x_passing'] = out['team_race_pace_delta_pct'] * (1.0 - out['track_grid_finish_corr'])
    return out[['race_id', 'driver_id'] + NEW_FEATURES]


def with_fit(tables: dict[str, pd.DataFrame], extra: pd.DataFrame, groups: pd.Series) -> dict[str, pd.DataFrame]:
    """Each stage's table with NEW_FEATURES and the circuit's cluster (-1 when the circuit has none)."""
    out = {}
    for stage, table in tables.items():
        merged = table.drop(columns=[c for c in NEW_FEATURES if c in table]).merge(
            extra, on=['race_id', 'driver_id'], how='left')
        merged['cluster'] = merged['circuit_id'].map(groups.to_dict()).fillna(-1).astype(int)
        out[stage] = merged
    return out
