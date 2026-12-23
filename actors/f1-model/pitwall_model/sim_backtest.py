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

import hashlib
import json
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from . import backtest, circuit_experiment, features, sim_inputs, simulator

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


def _seed(race_id: str) -> int:
    return int.from_bytes(hashlib.sha256(race_id.encode()).digest()[:4], 'little')


class SimPredictor:
    """A backtest predictor (backtest.Spec fn): simulates each race once and serves its win and podium odds."""

    def __init__(self, data: sim_inputs.Data, stage: str, sims: int) -> None:
        self.data, self.stage, self.sims = data, stage, sims
        self.cache: dict[str, tuple[np.ndarray, np.ndarray]] = {}
        self.stats: list[dict[str, Any]] = []

    def __call__(self, train: pd.DataFrame, test: pd.DataFrame, columns: list[str], target: str,
                 weights: np.ndarray) -> np.ndarray:
        race_id = str(test['race_id'].iloc[0])
        if race_id not in self.cache:
            result = sim_inputs.run(sim_inputs.setup(self.data, test, self.stage), self.sims, _seed(race_id))
            self.cache[race_id] = (result.p_win(), result.p_podium())
            self.stats.append(race_stats(race_id, result))
        win, podium = self.cache[race_id]
        return win if target == 'win' else podium


def race_stats(race_id: str, result: simulator.Result) -> dict[str, Any]:
    done = result.classified
    return {'race_id': race_id, 'stops': float(result.stops[done].mean()) if done.any() else np.nan,
            'neutral': float(result.neutral.mean()), 'dnf': float((~done).sum(axis=1).mean()),
            'position_change': float(np.abs(result.grid - result.position)[done].mean()) if done.any() else np.nan}


def realism(stats: list[dict[str, Any]], facts: pd.DataFrame) -> dict[str, dict[str, float]]:
    sim = pd.DataFrame(stats).set_index('race_id')
    actual = facts.set_index('race_id').reindex(sim.index)
    out = {}
    for name in TOLERANCES:
        both = sim[name].notna() & actual[name].notna()
        out[name] = {'sim': float(sim.loc[both, name].mean()), 'actual': float(actual.loc[both, name].mean())}
    return out


def run(out: Path, tables: dict[str, pd.DataFrame], labels: pd.DataFrame, seasons: list[int],
        sims: int = SIMS_PER_RACE) -> dict[str, Any]:
    data = sim_inputs.load(out)
    r3 = {stage: backtest.Spec(backtest.logistic, features.FEATURES[stage], backtest.SETTINGS[features.CURRENT_ROUND])
          for stage in features.STAGES}
    predictions, sims_by_stage = {}, {}
    for stage in ('post_quali', 'race_week'):
        sims_by_stage[stage] = SimPredictor(data, stage, sims)
        predictions[stage] = backtest.walk_forward(tables[stage], labels, stage, seasons, {
            'model': r3[stage], 'sim': backtest.Spec(sims_by_stage[stage], ['season'])})
        print(f'simulate: {stage} done ({predictions[stage]["race_id"].nunique()} races)', flush=True)
    start = circuit_experiment.season_start_rows(out, tables, seasons)
    sims_by_stage['season_start'] = SimPredictor(data, 'season_start', sims)
    predictions['season_start'] = circuit_experiment.season_start_walk(tables['pre_season'], start, labels, {
        'model': r3['pre_season'], 'sim': backtest.Spec(sims_by_stage['season_start'], ['season'])})
    print(f'simulate: season_start done ({predictions["season_start"]["race_id"].nunique()} races)', flush=True)
    for stage, frame in predictions.items():
        frame = frame.assign(raw_podium_sim=frame.get('raw_podium_sim', frame['p_podium_sim']),
                             uncalibrated_win_sim=frame['p_win_sim'])
        predictions[stage], _ = backtest.calibrate_prequential(frame, 'sim', backtest.Settings())
    checks = realism(sims_by_stage['post_quali'].stats, data.facts)
    return {'predictions': predictions, 'realism': checks, 'decision': decision(predictions, checks)}


def _baseline(stage: str) -> str:
    return 'grid' if stage == 'post_quali' else CHAMP


def summary(result: dict[str, Any]) -> dict[str, dict[str, float]]:
    out = {}
    for stage, frame in result['predictions'].items():
        means = {arm: float(backtest.per_race_scores(frame, arm)['brier_win'].mean())
                 for arm in ('sim', 'model', _baseline(stage))}
        diff = backtest.paired(frame, 'sim', 'model', 'brier_win', draws=BOOTSTRAP)
        out[stage] = {**means, 'races': int(frame['race_id'].nunique()), 'diff': diff['mean_diff'],
                      'ci_low': diff['ci_low'], 'ci_high': diff['ci_high']}
    return out


def log_run(path: Path, version: str, commit: str, result: dict[str, Any]) -> list[dict[str, Any]]:
    """Appends this scored version to the log of every version scored on the development races."""
    runs = json.loads(path.read_text()) if path.exists() else []
    runs.append({'version': version, 'commit': commit, 'stages': summary(result), 'realism': result['realism'],
                 'realistic': all(realism_passes(result['realism']).values())})
    path.write_text(json.dumps(runs, indent=2) + '\n')
    return runs


def render(result: dict[str, Any], runs: list[dict[str, Any]], seasons: list[int]) -> str:
    scores = summary(result)
    lines = ['# Race simulator', '',
             ('A lap-by-lap Monte Carlo race simulator (`pitwall_model/simulator.py`, inputs in `sim_inputs.py`) '
              f'against r3 on the development seasons ({", ".join(map(str, seasons))}), walk-forward. Decision rule, '
              'fixed before the first score: `pitwall_model/sim_backtest.py`. Built by `python -m pitwall_model '
              'simulate`.'), '']
    for d in result['decision']:
        outcome = ('replaces r3' if d['replaces_r3'] else 'does not replace r3: what-ifs only')
        lines.append(f"- **{d['stage']}:** the simulator {outcome}.")
    lines += ['', '## Scores', '',
              ('Win Brier score, mean per race (lower is better); the simulator calibrated with a temperature fitted '
               'on earlier races. Difference simulator - r3 with a 95% bootstrap interval over races.'), '',
              '| stage | races | simulator | r3 | baseline | simulator - r3 | interval |',
              '| --- | --- | --- | --- | --- | --- | --- |']
    for stage, s in scores.items():
        lines.append(f"| {stage} | {s['races']} | {s['sim']:.4f} | {s['model']:.4f} | {_baseline(stage)} "
                     f"{s[_baseline(stage)]:.4f} | {s['diff']:+.4f} | [{s['ci_low']:+.4f}, {s['ci_high']:+.4f}] |")
    passes = realism_passes(result['realism'])
    lines += ['', '## Realism', '', 'Mean per race after qualifying, simulated against actual.', '',
              '| check | simulated | actual | tolerance | passes |', '| --- | --- | --- | --- | --- |']
    names = {'stops': 'stops per classified finisher', 'neutral': 'safety-car and VSC periods',
             'dnf': 'retirements', 'position_change': 'grid-to-finish change, classified'}
    for name, r in result['realism'].items():
        lines.append(f"| {names[name]} | {r['sim']:.2f} | {r['actual']:.2f} | {TOLERANCES[name]} | "
                     f"{'yes' if passes[name] else 'no'} |")
    lines += ['', '## Every version scored', '',
              'All versions scored on the development races, in order (`reports/simulator-runs.json`).', '',
              '| version | commit | post_quali sim - r3 | race_week | season_start | realistic |',
              '| --- | --- | --- | --- | --- | --- |']
    for r in runs:
        cells = ' | '.join(f"{r['stages'][s]['diff']:+.4f}" if s in r['stages'] else '' for s in STAGES)
        lines.append(f"| {r['version']} | {r['commit'][:7]} | {cells} | {'yes' if r['realistic'] else 'no'} |")
    return '\n'.join(lines) + '\n'
