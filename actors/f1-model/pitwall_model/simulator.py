"""Lap-by-lap Monte Carlo race simulator, vectorised over simulated races with numpy.

Each simulated race draws a race-day pace for every team (team_sd) and driver (driver_sd) on top of the expected
pace, then runs lap by lap:
- lap time = pace + fuel x lap number + wear(compound) x tyre age + offset(compound) + noise (lap_sd);
- lap 1: cars start start_gap seconds apart per grid slot, with extra noise (lap1_sd); a car whose first lap would
  put it ahead of the car in front gets by with chance lap1_pass (the first-lap scramble);
- later green laps: a car whose lap would bring it within min_gap of the car ahead, or past it, gets by with chance
  1 - exp(-advantage / pass_scale), where advantage is how much faster its underlying lap is (race-day pace, tyres
  and fuel, without the lap's noise); otherwise it is held min_gap behind (dirty air), so slower cars form trains.
  A car it would come out over FREE_PASS_S ahead of (one in the pits, or crawling) is out of reach and passed freely;
- a safety car (or VSC) starts on a green lap from lap 2 with chance sc_hazard and lasts sc_laps laps: every car
  laps at the same speed, the field closes up to sc_gap apart, and a stop costs pit_loss_sc instead of pit_loss;
- a car retires on any lap with chance dnf_hazard;
- pit stops follow each driver's plan, each stop lap moved by up to stop_jitter laps per simulated race; a stop due
  within sc_window laps is taken under a safety car instead;
- rain (a what-if, not fitted): with chance rain_prob a race turns wet from a lap drawn between lap 2 and five laps
  from the end, and stays wet. A wet lap is WET_SLICK_PCT slower on slicks and WET_INTER_PCT slower on intermediates,
  less WET_SKILL_PCT per unit of wet_skill above WET_SKILL_REF; wear and compound offsets stop counting. Each car
  stops for intermediates up to RAIN_REACT laps after the rain starts and makes no planned stop after it, and safety
  cars come RAIN_SC_FACTOR times as often.
The finishing order ranks cars by laps completed, then total time. Tyre age starts at 0 on new tyres. Every random
draw is made whatever the race's settings, so two settings run with one seed share their draws (common random
numbers): a what-if differs from its baseline only through the setting changed.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

COMPOUNDS = ('SOFT', 'MEDIUM', 'HARD')
INTER = len(COMPOUNDS)  # the intermediate's index in compound arrays: rain only, never in a plan
SC_LAP_FACTOR = 1.4  # a safety-car lap against a racing lap
FREE_PASS_S = 3.0
WET_SLICK_PCT = 12.0
WET_INTER_PCT = 7.0
WET_SKILL_REF = 0.8
WET_SKILL_PCT = 5.0
RAIN_SC_FACTOR = 2.0
RAIN_REACT = 2
Plan = tuple[tuple[int, str], ...]  # ((0, start compound), (stop lap, next compound), ...)


@dataclass(frozen=True)
class Race:
    laps: int
    pace: np.ndarray  # expected clean-air lap time at lap 0 on new tyres of the reference compound, s
    team: np.ndarray  # team index per driver, for the shared race-day draw
    grid: np.ndarray  # grid slot per driver, 1 = pole
    plan: tuple[Plan, ...]
    wear: dict[str, float] = field(default_factory=lambda: {'SOFT': 0.075, 'MEDIUM': 0.056, 'HARD': 0.044})
    offset: dict[str, float] = field(default_factory=lambda: {'SOFT': -0.21, 'MEDIUM': 0.0, 'HARD': 0.13})
    fuel: float = -0.058
    team_sd: float = 0.3
    driver_sd: float = 0.15
    lap_sd: float = 0.4
    pit_loss: float = 22.0
    pit_loss_sc: float = 12.0
    sc_hazard: float = 0.02
    sc_laps: int = 4
    sc_gap: float = 0.5
    sc_window: int = 8
    dnf_hazard: float | np.ndarray = 0.0015
    start_gap: float = 0.3
    lap1_sd: float = 0.8
    lap1_pass: float = 0.5
    min_gap: float = 0.4
    pass_scale: float = 0.5
    stop_jitter: int = 2
    rain_prob: float = 0.0
    wet_skill: float | np.ndarray = WET_SKILL_REF


@dataclass(frozen=True)
class Result:
    position: np.ndarray  # (sims, drivers) finishing position, 1 = winner; retired cars after classified ones
    classified: np.ndarray  # (sims, drivers) still running at the end
    stops: np.ndarray  # (sims, drivers)
    neutral: np.ndarray  # (sims,) safety-car periods
    grid: np.ndarray  # (sims, drivers) grid slot the race started from

    def p_win(self) -> np.ndarray:
        return (self.position == 1).mean(axis=0)

    def p_podium(self) -> np.ndarray:
        return (self.position <= 3).mean(axis=0)


def _compound_values(values: dict[str, float]) -> np.ndarray:
    known = [v for v in values.values() if np.isfinite(v)]
    fallback = float(np.mean(known)) if known else 0.0
    return np.array([values.get(c, fallback) if np.isfinite(values.get(c, np.nan)) else fallback
                     for c in COMPOUNDS])


def _plans(race: Race, n: int, rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    d = len(race.pace)
    stops = max(len(p) for p in race.plan) - 1
    start = np.array([COMPOUNDS.index(p[0][1]) for p in race.plan])
    lap = np.full((n, d, max(stops, 1)), np.iinfo(np.int32).max, dtype=np.int64)
    nxt = np.zeros((d, max(stops, 1)), dtype=np.int64)
    for i, p in enumerate(race.plan):
        for k, (at, compound) in enumerate(p[1:]):
            jitter = rng.integers(-race.stop_jitter, race.stop_jitter + 1, n) if race.stop_jitter else 0
            lap[:, i, k] = np.clip(at + jitter, 2, race.laps - 1)
            nxt[i, k] = COMPOUNDS.index(compound)
    return start, lap, nxt


def simulate(race: Race, n: int, seed: int) -> Result:
    rng = np.random.default_rng(seed)
    d = len(race.pace)
    teams = np.asarray(race.team, dtype=np.int64)
    day = (np.asarray(race.pace, dtype=float)[None, :] + rng.normal(0, race.team_sd, (n, teams.max() + 1))[:, teams]
           + rng.normal(0, race.driver_sd, (n, d)))
    wear, offset = np.append(_compound_values(race.wear), 0.0), np.append(_compound_values(race.offset), 0.0)
    start, stop_lap, next_compound = _plans(race, n, rng)
    max_stops = max(len(p) for p in race.plan) - 1
    rains = rng.random(n) < race.rain_prob
    rain_from = rng.integers(2, max(race.laps - 4, 3), n)
    react = rng.integers(0, RAIN_REACT + 1, (n, d))
    wet_gain = (np.broadcast_to(np.asarray(race.wet_skill, dtype=float), (d,)) - WET_SKILL_REF) * WET_SKILL_PCT / 100
    hazard = np.broadcast_to(np.asarray(race.dnf_hazard, dtype=float), (d,))
    grid = np.asarray(race.grid, dtype=float)
    sc_lap = SC_LAP_FACTOR * float(np.median(race.pace))
    rows, cols = np.arange(n)[:, None], np.arange(d)[None, :]

    total = np.tile((grid - 1) * race.start_gap, (n, 1))
    compound = np.tile(start, (n, 1))
    age = np.zeros((n, d))
    stops = np.zeros((n, d), dtype=np.int64)
    alive = np.ones((n, d), dtype=bool)
    laps_done = np.zeros((n, d), dtype=np.int64)
    sc_left = np.zeros(n, dtype=np.int64)
    neutral = np.zeros(n, dtype=np.int64)

    for lap in range(1, race.laps + 1):
        wet = rains & (lap >= rain_from)
        if lap >= 2:
            chance = race.sc_hazard * np.where(wet, RAIN_SC_FACTOR, 1.0)
            begins = (sc_left == 0) & (rng.random(n) < chance)
            sc_left[begins] = race.sc_laps
            neutral += begins
        sc = sc_left > 0

        k = np.minimum(stops, max(max_stops, 1) - 1)
        planned = stop_lap[rows, cols, k]
        pit = alive & (stops < max_stops) & ((lap >= planned) | (sc[:, None] & (planned - lap <= race.sc_window)))
        to_inter = alive & wet[:, None] & (compound != INTER) & (lap >= rain_from[:, None] + react)
        pit = (pit & ~wet[:, None]) | to_inter
        if lap == 1:
            pit[:] = False

        dry = day + race.fuel * lap + wear[compound] * age + offset[compound]
        slow = np.where(compound == INTER, WET_INTER_PCT, WET_SLICK_PCT) / 100 - wet_gain
        pace = np.where(wet[:, None], day * (1 + slow) + race.fuel * lap, dry)
        lap_time = np.where(sc[:, None], sc_lap, pace + rng.normal(0, race.lap_sd, (n, d)))
        if lap == 1:
            lap_time = lap_time + rng.normal(0, race.lap1_sd, (n, d))
        loss = np.where(sc[:, None], race.pit_loss_sc, race.pit_loss)
        retire = alive & (rng.random((n, d)) < hazard)
        alive &= ~retire

        before = np.where(alive | retire, total, np.inf)
        tentative = np.where(alive, total + lap_time + pit * loss, np.inf)
        total = _resolve(before, tentative, pace, sc, race, rng, first=lap == 1)

        age = np.where(pit, 0.0, age + 1)
        compound = np.where(to_inter, INTER, np.where(pit, next_compound[cols, k], compound))
        stops += pit
        laps_done += alive
        sc_left = np.maximum(sc_left - 1, 0)

    key = np.where(np.isfinite(total), total, 0.0)
    order = np.lexsort((key, -laps_done), axis=1)
    position = np.empty_like(order)
    np.put_along_axis(position, order, np.broadcast_to(np.arange(1, d + 1), (n, d)).copy(), axis=1)
    return Result(position=position, classified=alive, stops=stops, neutral=neutral,
                  grid=np.broadcast_to(grid.astype(np.int64), (n, d)).copy())


def _resolve(before: np.ndarray, tentative: np.ndarray, pace: np.ndarray, sc: np.ndarray, race: Race,
             rng: np.random.Generator, first: bool = False) -> np.ndarray:
    """Total times after a lap, given those before it (the running order), each car's own lap (tentative) and its
    underlying lap time (pace). On the first lap a car that would come out ahead gets by with chance lap1_pass."""
    n, d = before.shape
    order = np.argsort(before, axis=1, kind='stable')
    lap = np.take_along_axis(tentative, order, axis=1)
    speed = np.take_along_axis(pace, order, axis=1)
    out = lap.copy()
    rows = np.arange(n)
    for i in range(1, d):
        cur = lap[:, i]
        # The car to pass or queue behind: the last of the cars ahead at the lap's start that is still within
        # FREE_PASS_S of this one (a car in the pits has dropped out of reach).
        ahead = out[:, :i]
        reach = np.isfinite(ahead) & np.isfinite(cur)[:, None]
        reach &= ahead < np.where(np.isfinite(cur), cur, 0.0)[:, None] + FREE_PASS_S
        j = np.argmax(np.where(reach, ahead, -np.inf), axis=1)
        front = np.where(reach.any(axis=1), ahead[rows, j], np.inf)
        if first:
            chance = np.where(cur < front, race.lap1_pass, 0.0)
        else:
            chance = 1 - np.exp(-np.maximum(speed[rows, j] - speed[:, i], 0.0) / race.pass_scale)
        held = np.isfinite(front) & (cur < front + race.min_gap) & (rng.random(n) >= chance)
        out[:, i] = np.where(held, front + race.min_gap, cur)
    # Safety car: every car laps alike, so the order holds except for stops, and the field closes up.
    rank = np.argsort(np.argsort(lap, axis=1, kind='stable'), axis=1)
    leader = np.min(lap, axis=1, keepdims=True)
    leader = np.where(np.isfinite(leader), leader, 0.0)
    closed = np.where(np.isfinite(lap), leader + rank * race.sc_gap, np.inf)
    out = np.where(sc[:, None], closed, out)
    total = np.empty_like(out)
    np.put_along_axis(total, order, out, axis=1)
    return total
