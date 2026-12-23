"""The race simulator against r3 on the development seasons: the decision rule, fixed before the first score.

What is compared. Every development race (2023-2025) is predicted walk-forward at each stage, from data before
its date only, by three arms on the same races:
- 'model': r3, the current win model (backtest.walk_forward's default);
- 'sim': the race simulator (simulator.py), SIMS_PER_RACE simulated races, its win odds calibrated with a
  temperature fitted on earlier races only (backtest.calibrate_prequential);
- the stage's baseline: grid order after qualifying, championship order before.
Stages: post_quali (grid known), race_week (grid simulated from qualifying pace), and season_start (every race of
a season predicted from data before its first race, as the 2027 odds are).

The score is the win Brier score per race. Differences are paired over races with a 95% bootstrap interval
(backtest.paired, BOOTSTRAP draws, seed 0).

The decision, per stage:
- The simulator replaces r3 at a stage only if sim - model has its interval's upper end below 0 and every realism
  check passes. At season_start it must also beat championship order the same way, since r3 does not.
- Otherwise the simulator is used for what-ifs only: the app shows its change against a baseline strategy on top
  of the r3 odds, never its own odds.

Realism checks, simulated against actual, mean per race over the development races:
- pit stops per classified finisher, within STOPS_TOLERANCE;
- safety-car and VSC periods, within NEUTRAL_TOLERANCE;
- retirements, within DNF_TOLERANCE;
- |grid slot - finishing position| of classified finishers, within POSITION_TOLERANCE.

Every version of the simulator scored on the development races is logged in reports/simulator-runs.json with its
commit, and the report shows all of them, so a pass after many tries is visible as such. The 2026 season is not
scored until Pranav says so, and then once.
"""
from __future__ import annotations

from typing import Any

import pandas as pd

from . import backtest

SIMS_PER_RACE = 2000
BOOTSTRAP = 5000
STAGES = ('post_quali', 'race_week', 'season_start')
STOPS_TOLERANCE = 0.3
NEUTRAL_TOLERANCE = 0.3
DNF_TOLERANCE = 0.5
POSITION_TOLERANCE = 1.0
TOLERANCES = {'stops': STOPS_TOLERANCE, 'neutral': NEUTRAL_TOLERANCE, 'dnf': DNF_TOLERANCE,
              'position_change': POSITION_TOLERANCE}
CHAMP = 'champ'


def realism_passes(realism: dict[str, dict[str, float]]) -> dict[str, bool]:
    """Per check: is the simulated mean within its tolerance of the actual? realism: check -> {sim, actual}."""
    return {name: abs(realism[name]['sim'] - realism[name]['actual']) <= tol for name, tol in TOLERANCES.items()}


def stage_decision(predictions: pd.DataFrame, stage: str, realistic: bool) -> dict[str, Any]:
    """The rule for one stage: does the simulator replace r3 there?"""
    against = {'model': backtest.paired(predictions, 'sim', 'model', 'brier_win', draws=BOOTSTRAP)}
    if stage == 'season_start':
        against[CHAMP] = backtest.paired(predictions, 'sim', CHAMP, 'brier_win', draws=BOOTSTRAP)
    beats = all(r['ci_high'] < 0 for r in against.values())
    return {'stage': stage, 'against': against, 'beats': beats, 'realistic': realistic,
            'replaces_r3': beats and realistic}


def decision(predictions: dict[str, pd.DataFrame], realism: dict[str, dict[str, float]]) -> list[dict[str, Any]]:
    realistic = all(realism_passes(realism).values())
    return [stage_decision(predictions[s], s, realistic) for s in STAGES if s in predictions]
