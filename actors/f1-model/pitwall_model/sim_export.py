"""Simulator settings for the app's what-ifs (the strategy lab and /api/public/simulate): one JSON file per race and
stage, data/sim/<season>-<round>-<stage>.json, keyed like the model's requests (season, round, driver_code). The
app runs them with its TypeScript port of the simulator (src/lib/sim-engine.ts) and shows a what-if as a change on
top of the published odds (docs/SPEC.md, race simulator).

A file holds the race's simulator.Race settings; each driver's expected pace, team, grid slot (after qualifying)
or qualifying score (before it, for drawing grids) and retirement hazard; and the strategies to draw each car's
from, with how many past finishers ran each. Wet skill comes from the app's drivers table.

    python -m pitwall_model sim-export --season 2027 --stage pre_season [--round N]
    python -m pitwall_model sim-export --parity    # data/sim/fixtures/parity.json, for the port's parity test
"""
from __future__ import annotations

import argparse
import hashlib
import inspect
import json
import os
from collections import Counter
from dataclasses import fields
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from . import entries, features, publish, sim_inputs, simulator

PARAMS = ('fuel', 'team_sd', 'driver_sd', 'lap_sd', 'pit_loss', 'pit_loss_sc', 'sc_hazard', 'sc_laps', 'sc_gap',
          'sc_window', 'start_gap', 'lap1_sd', 'lap1_pass', 'min_gap', 'pass_scale', 'stop_jitter')
PARITY_SIMS = 40000
PARITY_BATCHES = 400
PARITY_SEED = 7


def _r(x: Any) -> float:
    return round(float(x), 6)


def _value(x: Any) -> int | float:
    return int(x) if isinstance(x, (int, np.integer)) else _r(x)


def to_json(setup: sim_inputs.Setup, codes: list[str], **meta: Any) -> dict[str, Any]:
    race, d = setup.race, len(codes)
    hazard = np.broadcast_to(np.asarray(race.dnf_hazard, dtype=float), (d,))
    drivers = [{'driver_code': code, 'pace': _r(race.pace[i]), 'team': int(race.team[i]),
                'grid': int(race.grid[i]) if setup.score is None else None,
                'score': None if setup.score is None else _r(setup.score[i]), 'dnf_hazard': _r(hazard[i])}
               for i, code in enumerate(codes)]
    return {**meta, 'laps': int(race.laps),
            'params': {'wear': {c: _r(v) for c, v in race.wear.items()},
                       'offset': {c: _r(v) for c, v in race.offset.items()},
                       **{k: _value(getattr(race, k)) for k in PARAMS}},
            'drivers': drivers,
            'plans': [{'count': n, 'stints': [[lap, compound] for lap, compound in plan]}
                      for plan, n in Counter(setup.plans).most_common()]}


def from_json(doc: dict[str, Any], rain_prob: float = 0.0, wet_skill: Any = simulator.WET_SKILL_REF) -> sim_inputs.Setup:
    """The setup a settings file describes (the inverse of to_json), with a rain chance and wet skills."""
    drivers, p = doc['drivers'], doc['params']
    plans = tuple(tuple((int(lap), str(c)) for lap, c in plan['stints']) for plan in doc['plans']
                  for _ in range(plan['count']))
    known = drivers[0]['score'] is None
    race = simulator.Race(
        laps=doc['laps'], pace=np.array([x['pace'] for x in drivers]), team=np.array([x['team'] for x in drivers]),
        grid=np.array([x['grid'] if known else i + 1 for i, x in enumerate(drivers)]), plan=(plans[0],) * len(drivers),
        wear=dict(p['wear']), offset=dict(p['offset']), dnf_hazard=np.array([x['dnf_hazard'] for x in drivers]),
        rain_prob=rain_prob, wet_skill=wet_skill, **{k: p[k] for k in PARAMS})
    score = None if known else np.array([x['score'] for x in drivers])
    return sim_inputs.Setup(race, score, plans)


def export_race(out: Path, data: sim_inputs.Data, history: features.History, race: dict[str, Any],
                entered: pd.DataFrame, stage: str, generated_at: str) -> dict[str, Any]:
    entrants = entered[['driver_id', 'driver_number', 'constructor_id']]
    if stage == 'post_quali':
        grid, _ = publish.live_grid(out, race['race_id'], entered)
        entrants = entrants.merge(grid, on='driver_id', how='left')
    rows = features.race_features(out, race, stage, entrants=entrants, history=history)
    codes = dict(zip(entered['driver_id'], entered['driver_code'], strict=True))
    return to_json(sim_inputs.setup(data, rows, stage), [codes[d] for d in rows['driver_id']],
                   season=int(race['season']), round=int(race['round']), stage=stage, generated_at=generated_at)


def run(out: Path, calendar: pd.DataFrame, lineup: pd.DataFrame, stage: str, rounds: list[int] | None,
        out_dir: Path) -> int:
    races = calendar.sort_values(['season', 'round'])
    if rounds:
        races = races[races['round'].isin(rounds)]
    if races.empty:
        print('no race on the calendar matches')
        return 1
    data = sim_inputs.load(out)
    history = features.History(out, '9999-12-31')
    driver_ids = entries.known_driver_ids(out)
    generated_at = datetime.now(UTC).replace(microsecond=0).isoformat().replace('+00:00', 'Z')
    out_dir.mkdir(parents=True, exist_ok=True)
    for row in races.to_dict('records'):
        race = publish.race_dict(pd.Series(row))
        entered, _, _ = entries.entry_list(out, race['race_id'], stage, lineup, driver_ids)
        doc = export_race(out, data, history, race, entered, stage, generated_at)
        path = out_dir / f"{doc['season']}-{doc['round']}-{stage}.json"
        path.write_text(json.dumps(doc, separators=(',', ':')) + '\n')
        print(f"round {doc['round']} {row['name']}: {doc['laps']} laps, {len(doc['drivers'])} drivers, "
              f"{len(doc['plans'])} strategies; wrote {path}")
    return 0


def engine_hash() -> str:
    """The simulator's code the parity fixture was made with: the engine and the batch runner."""
    source = Path(simulator.__file__).read_text() + inspect.getsource(sim_inputs.run)
    return hashlib.sha256(source.encode()).hexdigest()[:16]


def parity_cases() -> list[dict[str, Any]]:
    """Synthetic races for the port's parity test: a dry race from a known grid, and a wet-weather one with grids
    drawn from a qualifying score."""
    d, laps = 20, 50
    pace = 90 + 0.08 * np.arange(d) + 0.05 * np.sin(np.arange(d))
    team = np.arange(d) // 2
    one_stop, two_stop = ((0, 'MEDIUM'), (25, 'HARD')), ((0, 'SOFT'), (16, 'HARD'), (34, 'HARD'))
    plans = (one_stop, one_stop, one_stop, two_stop)
    race = simulator.Race(laps=laps, pace=pace, team=team, grid=np.r_[2, 1, np.arange(3, d + 1)],
                          plan=(one_stop,) * d, sc_hazard=0.02, dnf_hazard=np.full(d, 0.002), pass_scale=0.8)
    codes = [f'D{i:02d}' for i in range(d)]
    dry = sim_inputs.Setup(race, None, plans)
    wet = sim_inputs.Setup(race, 0.1 * np.arange(d) + 0.2 * np.cos(np.arange(d)), plans)
    wet_skill = np.round(np.linspace(0.97, 0.7, d)[np.argsort(np.sin(np.arange(d)))], 3)
    return [{'name': 'dry_known_grid', 'setup': to_json(dry, codes), 'rain_prob': 0.0,
             'wet_skill': [simulator.WET_SKILL_REF] * d},
            {'name': 'wet_drawn_grid', 'setup': to_json(wet, codes), 'rain_prob': 0.6,
             'wet_skill': [float(x) for x in wet_skill]}]


def stats(result: simulator.Result) -> dict[str, Any]:
    done = result.classified
    return {'p_win': [_r(x) for x in result.p_win()], 'p_podium': [_r(x) for x in result.p_podium()],
            'stops': _r(result.stops[done].mean()), 'neutral': _r(result.neutral.mean()),
            'dnf': _r((~done).sum(axis=1).mean()),
            'position_change': _r(np.abs(result.grid - result.position)[done].mean())}


def write_parity(path: Path) -> None:
    cases = []
    for case in parity_cases():
        setup = from_json(case['setup'], case['rain_prob'], np.array(case['wet_skill']))
        result = sim_inputs.run(setup, PARITY_SIMS, PARITY_SEED, batches=PARITY_BATCHES)
        cases.append({**case, 'sims': PARITY_SIMS, 'expected': stats(result)})
        print(f"parity: {case['name']} done")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({'engine': engine_hash(), 'grid_sd_pct': sim_inputs.GRID_SD_PCT,
                                'race_fields': [f.name for f in fields(simulator.Race)], 'cases': cases},
                               indent=1) + '\n')


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog='pitwall_model sim-export')
    parser.add_argument('--season', type=int)
    parser.add_argument('--stage', choices=features.STAGES)
    parser.add_argument('--round', type=int, action='append', dest='rounds', help='one race (repeatable)')
    parser.add_argument('--parity', action='store_true', help='write the parity fixture instead')
    parser.add_argument('--lineup', type=Path)
    parser.add_argument('--calendar', type=Path)
    parser.add_argument('--data', type=Path, default=Path(os.environ.get('PITWALL_DATA', 'data')))
    parser.add_argument('--out', type=Path, default=Path(os.environ.get('PITWALL_SIM', '../../data/sim')))
    args = parser.parse_args(argv)
    if args.parity:
        write_parity(args.out / 'fixtures' / 'parity.json')
        return 0
    if args.season is None or args.stage is None:
        parser.error('--season and --stage are required')
    calendar = publish.load_calendar(args.calendar or Path(f'calendar_{args.season}.csv'))
    calendar = calendar[calendar['season'] == args.season]
    lineup = publish.load_lineup(args.lineup or Path(f'lineup_{args.season}.csv'))
    return run(args.data, calendar, lineup, args.stage, args.rounds, args.out)
