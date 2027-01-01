"""Simulator inputs per race (simulator.Race), from data before the race's date only.

Race facts come from each race's own data (race_facts): distance, safety-car and VSC periods, pit loss (in-lap +
out-lap - 2 clean laps, green-flag stops only), stops and compounds of classified finishers, retirements and
grid-to-finish changes. A race's setup reads the facts, race-pace fits (race_pace.build) and results of earlier
races only:
- team pace: a least-squares map, fitted on earlier races, from the team's rolled corrected race pace (weighted by
  age with half-life HALF_LIFE_DAYS, its regulation era only; the rolled qualifying gap while it has under
  MIN_RACES fitted races) and, after qualifying, its qualifying gap that weekend. Both sides are taken relative to
  each race's mean. The map's residual sd is the race-day team draw (team_sd);
- driver: a least-squares map, fitted on two-car teams in earlier races, from the driver's rolled gap to the faster
  car of the team (shrunk toward the field's median gap) and, after qualifying, the qualifying gap, both relative to
  the team's mean; its residual sd is the race-day driver draw (driver_sd);
- circuit: wear, compound offsets (against the medium), fuel slope and lap noise from race_pace, pit loss and
  safety-car periods from the facts, each the circuit's mean shrunk toward the all-circuit value (toward street or
  permanent circuits for safety cars) as if from SHRINK_RACES races;
- overtaking: pass_scale from the circuit's grid-finish rank correlation (features.History.track_corr);
- retirements: the team's share of starts not classified in its era, shrunk toward the era's share;
- strategy: each batch of BATCHES simulated races gives every car a strategy (compounds and stop laps) drawn from
  those of the circuit's classified finishers in earlier races (all circuits' at a new one);
- grid: the real one after qualifying; before it, each batch draws one from the team's rolled qualifying gap plus
  GRID_SD_PCT noise.
"""
from __future__ import annotations

from dataclasses import dataclass, field, fields, replace
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from . import features, race_pace, simulator

HALF_LIFE_DAYS = 120.0
MIN_RACES = 3
SHRINK_RACES = 2.0
MIN_FIT_ROWS = 40
TEAM_SD_PCT = 0.5  # race-day team draw before MIN_FIT_ROWS rows exist
DRIVER_SD_PCT = 0.2
DRIVER_GAP_PCT = 0.2  # a driver's gap to the faster team car with no history
LAP_S = 95.0
PIT_LOSS_S = 22.0
PIT_SC_FACTOR = 0.55  # a stop under a safety car against a green-flag stop
SC_LAPS = 4
GRID_SD_PCT = 0.3
BATCHES = 20
PASS_BASE = 0.5
PASS_SLOPE = 4.0
PASS_CENTER = 0.6
DISTANCE = 57
# Race distances at circuits with no OpenF1 race (their last races, 2020-2021).
SCHEDULED_LAPS = {'portimao': 66, 'istanbul': 58}
STREET = frozenset({'monaco', 'baku', 'marina_bay', 'jeddah', 'vegas', 'miami', 'albert_park', 'villeneuve',
                    'madring'})
DEFAULT_PLAN = ('MEDIUM', 'HARD')
DEFAULT_FRACTIONS = (0.45,)


def _facts(laps: pd.DataFrame, stints: pd.DataFrame, pits: pd.DataFrame, control: pd.DataFrame,
           results: pd.DataFrame) -> dict[str, Any]:
    laps = laps.dropna(subset=['lap_duration']).astype({'driver_number': float})
    typical = float(laps['lap_duration'].median())
    distance = int(laps['lap_number'].max())
    start = race_pace._ts(laps['date_start'])
    end = start + pd.to_timedelta(laps['lap_duration'], unit='s')
    windows = race_pace.neutralised(control, typical)
    hit = np.zeros(len(laps), dtype=bool)
    for a, b in windows:
        hit |= ((start <= b) & (end >= a)).to_numpy()
    lengths = [(min(b, end.max()) - a).total_seconds() / typical - 1.5 for a, b in windows]

    pit_laps = {(float(d), int(n)) for d, n in pits[['driver_number', 'lap_number']].itertuples(index=False)}
    keyed = laps.assign(neutral=hit).set_index(['driver_number', 'lap_number'])
    out_lap = laps['is_pit_out_lap'].astype('boolean').fillna(False).astype(bool).to_numpy()
    in_lap = np.array([(d, n) in pit_laps for d, n in zip(laps['driver_number'], laps['lap_number'], strict=True)])
    clean = laps[(laps['lap_number'] > 1).to_numpy() & ~hit & ~out_lap & ~in_lap]
    median = clean.groupby('driver_number')['lap_duration'].median()
    losses = []
    for d, n in sorted(pit_laps):
        if n > 1 and (d, n) in keyed.index and (d, n + 1) in keyed.index and d in median.index:
            a, b = keyed.loc[(d, n)], keyed.loc[(d, n + 1)]
            if not (a['neutral'] or b['neutral']):
                losses.append(float(a['lap_duration'] + b['lap_duration'] - 2 * median[d]))
    losses = [x for x in losses if 5 < x < 60]

    # A stint over by lap 2 is a tyre change under a first-lap red flag, not a stop.
    stints = stints[stints['lap_end'].fillna(distance) > 2]
    stints = stints.sort_values(['driver_number', 'stint_number']).astype({'driver_number': float})
    sequence = stints.groupby('driver_number')['compound'].agg(tuple)
    ends = stints.groupby('driver_number')['lap_end'].agg(list)
    started = results[results['started']]
    classified = set(started.loc[started['classified'], 'driver_number'].astype(float))
    finishers = [d for d in sequence.index if d in classified]
    slick = [d for d in finishers if set(sequence[d]) <= set(race_pace.SLICKS) and np.isfinite(ends[d][:-1]).all()]
    plans = ';'.join('-'.join(sequence[d]) + '@' + ','.join(f'{e / distance:.3f}' for e in ends[d][:-1])
                     for d in slick)
    moved = started[started['classified'] & (started['grid'] > 0)].dropna(subset=['grid', 'position'])
    return {'laps': distance, 'neutral': len(windows),
            'neutral_laps': float(np.median(lengths)) if lengths else np.nan,
            'pit_loss': float(np.median(losses)) if len(losses) >= 3 else np.nan,
            'stops': float(np.mean([len(sequence[d]) - 1 for d in finishers])) if finishers else np.nan,
            'plans': plans,
            'dnf': int((~started['classified']).sum()), 'starters': len(started),
            'position_change': float((moved['grid'] - moved['position']).abs().mean()) if len(moved) else np.nan}


def race_facts(out: Path, history: features.History | None = None) -> pd.DataFrame:
    """One row per OpenF1 race, from its own data only."""
    tables = race_pace.race_sessions(out)
    results = (history or features.History(out, '9999-12-31')).results
    rows = []
    for key, laps in tables['laps'].items():
        if key not in tables['stints']:
            continue
        race_id = laps['race_id'].iloc[0]
        rows.append({'race_id': race_id, **_facts(
            laps, tables['stints'][key], tables['pits'].get(key, race_pace.EMPTY_PIT),
            tables['control'].get(key, race_pace.EMPTY_RC), results[results['race_id'] == race_id])})
    meta = features.list_races(out)[['race_id', 'season', 'circuit_id', 'date']]
    return _dated(pd.DataFrame(rows).merge(meta, on='race_id'))


def _dated(frame: pd.DataFrame) -> pd.DataFrame:
    return frame.assign(date=pd.to_datetime(frame['date']))


@dataclass
class Data:
    facts: pd.DataFrame
    fits: pd.DataFrame  # race_pace races, offsets against the medium
    teams: pd.DataFrame  # race_pace teams
    driver_gaps: pd.DataFrame  # race_id, date, driver_id, constructor_id, gap (% behind the faster car of the team)
    quali: pd.DataFrame  # race_id, date, season, constructor_id, value (team's best qualifying gap, %)
    results: pd.DataFrame
    track_corr: pd.DataFrame
    team_rows: pd.DataFrame  # per race and team: rolled pace before it, qualifying gap there, actual pace
    driver_rows: pd.DataFrame  # driver_gaps plus the rolled gap before the race and the qualifying gap there
    race_laps: dict[tuple[int, str], int] = field(default_factory=dict)  # calendar_laps()


def calendar_laps() -> dict[tuple[int, str], int]:
    """The race's laps per season and circuit, from the calendar files: 2027 races are shorter than earlier ones."""
    rows = [row for path in sorted(Path(__file__).parents[1].glob('calendar_*.csv'))
            for row in pd.read_csv(path).to_dict('records')]
    return {(int(r['season']), str(r['circuit_id'])): int(r['laps']) for r in rows}


def load(out: Path) -> Data:
    history = features.History(out, '9999-12-31')
    pace = race_pace.build(out)
    fits = _dated(pace['races'])
    medium = fits['offset_MEDIUM'].fillna(0.0)
    for c in race_pace.SLICKS:
        fits[f'offset_{c}'] = fits[f'offset_{c}'] - medium
    teams = _dated(pace['teams'])
    drivers = _dated(pace['drivers'])
    drivers = drivers[drivers['laps'] >= race_pace.MIN_DRIVER_LAPS].dropna(subset=['constructor_id', 'driver_id'])
    best = drivers.groupby(['race_id', 'constructor_id'])['pace_pct'].transform('min')
    gaps = drivers.assign(gap=drivers['pace_pct'] - best)[['race_id', 'date', 'driver_id', 'constructor_id', 'gap']]
    quali = _dated(history.quali_gap.dropna(subset=['value']))
    data = Data(facts=race_facts(out, history), fits=fits, teams=teams, driver_gaps=gaps, quali=quali,
                results=_dated(history.results), track_corr=_dated(history.track_corr), team_rows=pd.DataFrame(),
                driver_rows=pd.DataFrame(), race_laps=calendar_laps())
    data.team_rows = _team_rows(data)
    data.driver_rows = _driver_rows(data)
    return data


def _weights(dates: pd.Series, before: pd.Timestamp) -> np.ndarray:
    return 0.5 ** ((before - dates).dt.days.to_numpy(dtype=float) / HALF_LIFE_DAYS)


def rolled_team(data: Data, before: pd.Timestamp, season: int) -> pd.DataFrame:
    """Per team: rolled corrected race pace and rolled qualifying gap from its era's races before a date."""
    def roll(frame: pd.DataFrame, name: str) -> pd.DataFrame:
        rows = frame[(frame['date'] < before) & (frame['season'].map(features.era) == features.era(season))]
        rows = rows.dropna(subset=['value'])
        w = _weights(rows['date'], before)
        rows = rows.assign(w=w, wv=w * rows['value'].to_numpy(dtype=float))
        sums = rows.groupby('constructor_id')[['w', 'wv']].sum()
        return pd.DataFrame({name: sums['wv'] / sums['w'], f'n_{name}': rows.groupby('constructor_id').size()})
    out = roll(data.teams, 'race').join(roll(data.quali, 'quali'), how='outer')
    out['rolled'] = np.where(out['n_race'].fillna(0) >= MIN_RACES, out['race'], out['quali'])
    return out


def _team_rows(data: Data) -> pd.DataFrame:
    rows = []
    for race_id, race in data.teams.groupby('race_id'):
        date, season = race['date'].iloc[0], int(race['season'].iloc[0])
        rolled = rolled_team(data, date, season)['rolled']
        quali = data.quali[data.quali['race_id'] == race_id].set_index('constructor_id')['value']
        for r in race.itertuples(index=False):
            rows.append({'race_id': race_id, 'date': date, 'constructor_id': r.constructor_id, 'actual': r.value,
                         'rolled': rolled.get(r.constructor_id, np.nan), 'quali': quali.get(r.constructor_id, np.nan)})
    return pd.DataFrame(rows)


def team_map(data: Data, before: pd.Timestamp, with_quali: bool) -> tuple[np.ndarray, float]:
    """Coefficients on (rolled[, quali]) relative to each race's mean, and the residual sd, from races before."""
    columns = ['rolled', 'quali'] if with_quali else ['rolled']
    rows = data.team_rows[data.team_rows['date'] < before].dropna(subset=['actual', *columns])
    if len(rows) < MIN_FIT_ROWS:
        return np.array([1.0, 0.0][:len(columns)]), TEAM_SD_PCT
    centred = rows[['actual', *columns]] - rows.groupby('race_id')[['actual', *columns]].transform('mean')
    x, y = centred[columns].to_numpy(), centred['actual'].to_numpy()
    beta = np.linalg.lstsq(x, y, rcond=None)[0]
    return beta, float(np.std(y - x @ beta))


def _shrunk(values: pd.Series, prior: float, k: float = SHRINK_RACES) -> float:
    values = values.dropna()
    return float((values.sum() + k * prior) / (len(values) + k))


def _circuit(frame: pd.DataFrame, column: str, circuit: str, before: pd.Timestamp, default: float,
             group: pd.Series | None = None) -> float:
    """The circuit's mean of a column over races before a date, shrunk toward the median of all (or a group's)."""
    past = frame[frame['date'] < before]
    pool = past[group.reindex(past.index).fillna(False).to_numpy(dtype=bool)] if group is not None else past
    prior = float(pool[column].median()) if pool[column].notna().any() else default
    return _shrunk(past.loc[past['circuit_id'] == circuit, column], prior)


def rolled_driver(data: Data, before: pd.Timestamp, drivers: list[str]) -> dict[str, float]:
    """Per driver: rolled gap to the faster car of the team before a date, shrunk toward the field's median gap."""
    past = data.driver_gaps[data.driver_gaps['date'] < before]
    prior = float(past['gap'].median()) if len(past) else DRIVER_GAP_PCT
    out = {}
    for driver in drivers:
        own = past[past['driver_id'] == driver]
        w = _weights(own['date'], before)
        out[driver] = float((np.dot(w, own['gap']) + SHRINK_RACES * prior) / (w.sum() + SHRINK_RACES))
    return out


def _within(values: np.ndarray, teams: np.ndarray) -> np.ndarray:
    return values - pd.Series(values).groupby(teams).transform('mean').to_numpy()


def _driver_rows(data: Data) -> pd.DataFrame:
    rows = [race.assign(rolled=race['driver_id'].map(rolled_driver(data, race['date'].iloc[0], race['driver_id'].tolist())))
            for _, race in data.driver_gaps.groupby('race_id')]
    quali = data.results[['race_id', 'driver_id', 'quali_gap_pct']].drop_duplicates(['race_id', 'driver_id'])
    out = pd.concat(rows, ignore_index=True).merge(quali, on=['race_id', 'driver_id'], how='left')
    return out.assign(quali=out['quali_gap_pct'].clip(upper=features.MAX_QUALI_GAP_PCT))


def driver_map(data: Data, before: pd.Timestamp, with_quali: bool) -> tuple[np.ndarray, float]:
    """Coefficients on (rolled gap[, qualifying gap]) for a driver's race gap to the teammate, each taken relative to
    the team's mean, fitted on two-car teams in races before a date; and a driver's race-day sd."""
    columns = ['rolled', 'quali'] if with_quali else ['rolled']
    rows = data.driver_rows[data.driver_rows['date'] < before].dropna(subset=['gap', *columns])
    rows = rows[rows.groupby(['race_id', 'constructor_id'])['driver_id'].transform('size') == 2]
    if len(rows) < MIN_FIT_ROWS:
        return np.array([1.0, 0.0][:len(columns)]), DRIVER_SD_PCT
    centred = rows[['gap', *columns]] - rows.groupby(['race_id', 'constructor_id'])[['gap', *columns]].transform('mean')
    x, y = centred[columns].to_numpy(), centred['gap'].to_numpy()
    beta = np.linalg.lstsq(x, y, rcond=None)[0]
    # A pair's two centred residuals are plus and minus half its difference, so one driver's own draw is sqrt(2)
    # times their sd.
    return beta, float(np.std(y - x @ beta) * np.sqrt(2))


def dnf_rates(data: Data, before: pd.Timestamp, season: int, teams: list[str]) -> dict[str, float]:
    past = data.results[(data.results['date'] < before) & data.results['started']
                        & (data.results['season'].map(features.era) == features.era(season))]
    era_rate = float((~past['classified']).mean()) if len(past) else 0.1
    k = features.SEASON_DNF_PRIOR_STARTS
    out = {}
    for team in teams:
        own = past[past['constructor_id'] == team]
        out[team] = float(((~own['classified']).sum() + k * era_rate) / (len(own) + k))
    return out


def _plan(compounds: tuple[str, ...], fractions: list[float], laps: int) -> simulator.Plan:
    return ((0, compounds[0]), *((round(f * laps), c) for f, c in zip(fractions, compounds[1:], strict=True)))


def strategies(data: Data, circuit: str, before: pd.Timestamp, laps: int) -> tuple[simulator.Plan, ...]:
    """Every classified finisher's slick strategy in the circuit's races before a date (all circuits' without one),
    its stops moved to this race's distance."""
    past = data.facts[(data.facts['date'] < before) & (data.facts['plans'] != '')]
    here = past[past['circuit_id'] == circuit]
    pool = here if len(here) else past
    if pool.empty:
        return (_plan(DEFAULT_PLAN, list(DEFAULT_FRACTIONS), laps),)
    out = []
    for entry in ';'.join(pool['plans']).split(';'):
        sequence, fractions = entry.split('@')
        out.append(_plan(tuple(sequence.split('-')), [float(f) for f in fractions.split(',') if f], laps))
    return tuple(out)


@dataclass(frozen=True)
class Setup:
    race: simulator.Race
    score: np.ndarray | None  # qualifying score per driver to draw grids from; None once the grid is known
    plans: tuple[simulator.Plan, ...]  # strategies to draw each car's from


def setup(data: Data, rows: pd.DataFrame, stage: str) -> Setup:
    """The race's simulator setup from data before its date (rows: its entrants at a stage, with date)."""
    race_id, circuit = rows['race_id'].iloc[0], rows['circuit_id'].iloc[0]
    before, season = pd.Timestamp(rows['date'].iloc[0]), int(rows['season'].iloc[0])
    # Aborted starts shorten races, so the usual distance is the most laps the circuit ran before (the race's own at
    # its first visit, which may be a lap or two short). Safety cars and retirements were counted over that
    # distance, so it sets their rates per lap; the calendar's laps, where given, are what this race runs over.
    # Races run over the calendar's laps are shorter than the usual distance, so they do not set it.
    full = data.facts[[key not in data.race_laps for key in zip(data.facts['season'], data.facts['circuit_id'])]]
    earlier = full.loc[(full['circuit_id'] == circuit) & (full['date'] < before), 'laps']
    own = full.loc[full['race_id'] == race_id, 'laps']
    usual = (int(earlier.max()) if len(earlier) else int(own.iloc[0]) if len(own)
             else SCHEDULED_LAPS.get(circuit, DISTANCE))
    laps = data.race_laps.get((season, circuit), usual)
    teams = rows['constructor_id'].tolist()
    team_index = {t: i for i, t in enumerate(dict.fromkeys(teams))}

    rolled = rolled_team(data, before, season)['rolled']
    fallback = rows.groupby('constructor_id')['team_quali_gap_pct'].min()
    base = np.array([rolled.get(t, np.nan) for t in teams], dtype=float)
    base = np.where(np.isnan(base), fallback.reindex(teams).to_numpy(dtype=float), base)
    base = np.where(np.isnan(base), np.nanmax(base) if np.isfinite(base).any() else 0.0, base)
    with_quali = stage == 'post_quali'
    beta, team_sd = team_map(data, before, with_quali)
    x = [base - base.mean()]
    if with_quali:
        quali = rows.groupby('constructor_id')['quali_gap_pct'].transform('min').to_numpy(dtype=float)
        quali = np.where(np.isnan(quali), np.nanmax(quali) if np.isfinite(quali).any() else 0.0, quali)
        x.append(quali - quali.mean())
    team_pct = np.column_stack(x) @ beta
    rolled_gaps = rolled_driver(data, before, rows['driver_id'].tolist())
    by_team = np.array(teams)
    beta_d, driver_sd = driver_map(data, before, with_quali)
    xd = [_within(np.array([rolled_gaps[d] for d in rows['driver_id']]), by_team)]
    if with_quali:
        q = rows['quali_gap_pct'].to_numpy(dtype=float)
        xd.append(_within(np.where(np.isnan(q), np.nanmax(q) if np.isfinite(q).any() else 0.0, q), by_team))
    gap = np.column_stack(xd) @ beta_d
    gap = gap - pd.Series(gap).groupby(by_team).transform('min').to_numpy()
    pct = team_pct + gap

    fastest = data.teams[(data.teams['date'] < before) & (data.teams['value'] == 0)]
    fastest = fastest.merge(data.facts[['race_id', 'circuit_id']], on='race_id')
    here = fastest[fastest['circuit_id'] == circuit]
    lap_s = float(here['pace_s'].mean()) if len(here) else LAP_S
    fits = data.fits[~data.fits['mixed'].astype(bool)]
    street = data.facts['circuit_id'].isin(STREET) == (circuit in STREET)
    neutral = _circuit(data.facts, 'neutral', circuit, before, 1.0, group=street)
    past_facts = data.facts[data.facts['date'] < before]
    sc_laps = (int(np.clip(round(past_facts['neutral_laps'].median()), 2, 6))
               if past_facts['neutral_laps'].notna().any() else SC_LAPS)
    pit_loss = _circuit(data.facts, 'pit_loss', circuit, before, PIT_LOSS_S)
    corr = _circuit(data.track_corr, 'value', circuit, before, PASS_CENTER)
    dnf = dnf_rates(data, before, season, teams)
    grid = rows['grid'].to_numpy(dtype=float) if with_quali else np.full(len(rows), np.nan)
    known = np.where(np.isnan(grid) | (grid <= 0), np.inf, grid)
    plans = strategies(data, circuit, before, laps)
    race = simulator.Race(
        laps=laps, pace=lap_s * (1 + pct / 100), team=np.array([team_index[t] for t in teams]),
        grid=_slots(known), plan=(plans[0],) * len(rows),
        wear={c: _circuit(fits, f'wear_{c}', circuit, before, 0.06) for c in race_pace.SLICKS},
        offset={c: _circuit(fits, f'offset_{c}', circuit, before, 0.0) for c in race_pace.SLICKS},
        fuel=_circuit(fits, 'fuel_s_per_lap', circuit, before, -0.058),
        team_sd=lap_s * team_sd / 100, driver_sd=lap_s * driver_sd / 100,
        lap_sd=_circuit(fits, 'resid_sd', circuit, before, 0.4), pit_loss=pit_loss,
        pit_loss_sc=PIT_SC_FACTOR * pit_loss, sc_hazard=float(neutral / max(usual - neutral * sc_laps, 1)),
        sc_laps=sc_laps, dnf_hazard=np.array([-np.log1p(-min(dnf[t], 0.9)) / usual for t in teams]),
        pass_scale=PASS_BASE * float(np.exp(PASS_SLOPE * (corr - PASS_CENTER))))
    if with_quali:
        return Setup(race, None, plans)
    score = rows['team_quali_gap_pct'].to_numpy(dtype=float)
    score = np.where(np.isnan(score), np.nanmax(score) if np.isfinite(score).any() else 0.0, score)
    return Setup(race, score + gap, plans)


def _slots(value: np.ndarray) -> np.ndarray:
    return pd.Series(value).rank(method='first').to_numpy(dtype=int)


def run(setup: Setup, n: int, seed: int, batches: int = BATCHES) -> simulator.Result:
    """n simulated races in batches; each batch draws every car's strategy from the setup's and, before
    qualifying, a grid from the qualifying score."""
    rng = np.random.default_rng(seed)
    d = len(setup.race.pace)
    parts = []
    for b in range(batches):
        race = replace(setup.race, plan=tuple(setup.plans[i] for i in rng.integers(len(setup.plans), size=d)))
        if setup.score is not None:
            race = replace(race, grid=_slots(setup.score + rng.normal(0, GRID_SD_PCT, d)))
        parts.append(simulator.simulate(race, n // batches, seed + 1 + b))
    return simulator.Result(**{f.name: np.concatenate([getattr(p, f.name) for p in parts])
                               for f in fields(simulator.Result)})
