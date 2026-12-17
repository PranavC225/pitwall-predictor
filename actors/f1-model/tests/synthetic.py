"""A small collector output folder for tests, in the same layout and columns the collector writes.

Seven races: one in 2022 (Jolpica only, as before OpenF1), three in 2025 and three in 2026, at two circuits.
Practice-session pit rows have absurd lane times, so any feature that reads them shows it.
"""

from __future__ import annotations

import random
from pathlib import Path

from pitwall_collect.tables import write_parquet

INTS = {'season', 'round', 'driver_number', 'grid', 'position', 'laps', 'lap_number', 'session_key', 'meeting_key'}

RACES = [
    (2022, 1, 'alpha', '2022-03-20'),
    (2025, 1, 'alpha', '2025-03-02'),
    (2025, 2, 'beta', '2025-03-16'),
    (2025, 3, 'alpha', '2025-03-30'),
    (2026, 1, 'beta', '2026-03-08'),
    (2026, 2, 'alpha', '2026-03-22'),
    (2026, 3, 'beta', '2026-04-05'),
]
# driver_id -> (car number, team); d4 changes team in 2026
DRIVERS = {'d1': (1, 'red'), 'd2': (2, 'red'), 'd3': (3, 'blue'), 'd4': (4, 'blue')}
TEAM_PACE = {'red': 90.0, 'blue': 90.6, 'green': 91.0}
# Sprint points by sprint finishing order d4, d3, d2, d1.
SPRINTS = {'2025-02-beta': [8, 7, 6, 5]}
BLANK_QUALI_TIMES = {'2026-03-beta'}  # Jolpica has the order but no times, as at Miami 2025


def race_id(season: int, rnd: int, circuit: str) -> str:
    return f'{season}-{rnd:02d}-{circuit}'


def team_of(driver: str, season: int) -> str:
    return 'green' if (driver == 'd4' and season == 2026) else DRIVERS[driver][1]


def _fmt(seconds: float) -> str:
    return f'{int(seconds // 60)}:{seconds % 60:06.3f}'


def write(out: Path, seed: int = 7) -> Path:
    rng = random.Random(seed)
    extra = random.Random(seed + 1)  # for data added later, so earlier draws stay the same
    quali_laps = random.Random(seed + 2)
    parquet = out / 'parquet'
    for index, (season, rnd, circuit, date) in enumerate(RACES):
        rid = race_id(season, rnd, circuit)
        part = f'{season}-{rnd:02d}.parquet'
        keys = {'race_id': rid, 'season': season, 'round': rnd}
        write_parquet([{**keys, 'race_name': f'{circuit} GP', 'circuit_id': circuit, 'date': date, 'is_sprint': False}],
                      parquet / 'jolpica' / 'races' / part, int_columns=INTS)

        drivers = list(DRIVERS)
        quali_time = {d: TEAM_PACE[team_of(d, season)] - 2 + rng.uniform(0, 0.4) for d in drivers}
        quali_order = sorted(drivers, key=quali_time.get)
        grid = {d: i + 1 for i, d in enumerate(quali_order)}
        if index == 3:
            grid['d2'] = 0  # pit-lane start
        finish = sorted(drivers, key=lambda d: TEAM_PACE[team_of(d, season)] + rng.uniform(0, 1.2))
        retired = finish[-1] if index % 2 else None
        write_parquet([{**keys, 'driver_id': d, 'driver_code': d.upper(), 'driver_number': DRIVERS[d][0],
                        'constructor_id': team_of(d, season), 'grid': grid[d], 'position': finish.index(d) + 1,
                        'position_text': str(finish.index(d) + 1), 'points': float(max(0, 25 - 7 * finish.index(d))),
                        'laps': 50 if d != retired else 20, 'status': 'Retired' if d == retired else 'Finished'}
                       for d in drivers], parquet / 'jolpica' / 'results' / part, int_columns=INTS)
        if rid in SPRINTS:
            write_parquet([{**keys, 'driver_id': d, 'driver_number': DRIVERS[d][0], 'constructor_id': team_of(d, season),
                            'position': i + 1, 'points': float(SPRINTS[rid][i])}
                           for i, d in enumerate(['d4', 'd3', 'd2', 'd1'])],
                          parquet / 'jolpica' / 'sprint_results' / part, int_columns=INTS)
        write_parquet([{**keys, 'driver_id': d, 'driver_code': d.upper(), 'driver_number': DRIVERS[d][0],
                        'constructor_id': team_of(d, season), 'position': i + 1, 'q1': _fmt(quali_time[d] + 0.5),
                        'q2': _fmt(quali_time[d] + 0.2), 'q3': _fmt(quali_time[d]) if i < 3 else None}
                       for i, d in enumerate(quali_order)], parquet / 'jolpica' / 'qualifying' / part, int_columns=INTS)
        if rid in BLANK_QUALI_TIMES:
            write_parquet([{**keys, 'driver_id': d, 'driver_code': d.upper(), 'driver_number': DRIVERS[d][0],
                            'constructor_id': team_of(d, season), 'position': i + 1, 'q1': '', 'q2': '', 'q3': ''}
                           for i, d in enumerate(quali_order)], parquet / 'jolpica' / 'qualifying' / part,
                          int_columns=INTS)

        if season < 2023:
            continue
        practice_key, race_key, quali_key = index * 10 + 1, index * 10 + 2, index * 10 + 3
        write_parquet([{**keys, 'session_key': practice_key, 'meeting_key': index, 'session_name': 'Practice 1'},
                       {**keys, 'session_key': quali_key, 'meeting_key': index, 'session_name': 'Qualifying'},
                       {**keys, 'session_key': race_key, 'meeting_key': index, 'session_name': 'Race'}],
                      parquet / 'openf1' / 'sessions' / part, int_columns=INTS)
        laps, pits, stints = [], [], []
        for d in drivers:
            pace = TEAM_PACE[team_of(d, season)]
            number = DRIVERS[d][0]
            for key in (practice_key, race_key):
                for lap in range(1, 7):
                    slow = 30.0 if lap == 1 else 0.0
                    laps.append({**keys, 'session_key': key, 'driver_number': number, 'lap_number': lap,
                                 'lap_duration': pace + slow + rng.uniform(0, 0.3), 'is_pit_out_lap': lap == 4})
                lane = 999.0 if key == practice_key else 22.0 + (0.5 if team_of(d, season) == 'blue' else 0.0)
                pits.append({**keys, 'session_key': key, 'driver_number': number, 'lap_number': 3,
                             'lane_duration': lane})
                stints.append({**keys, 'session_key': key, 'driver_number': number, 'stint_number': 1,
                               'lap_start': 1, 'lap_end': 6})
            # Practice long run: out-lap 7, eight laps at race pace + 1.5 s, in-lap 16.
            for lap in range(7, 17):
                slow = 25.0 if lap in (7, 16) else 0.0
                laps.append({**keys, 'session_key': practice_key, 'driver_number': number, 'lap_number': lap,
                             'lap_duration': pace + 1.5 + slow + extra.uniform(0, 0.1), 'is_pit_out_lap': lap == 7})
            stints.append({**keys, 'session_key': practice_key, 'driver_number': number, 'stint_number': 2,
                           'lap_start': 7, 'lap_end': 16})
            # Qualifying: an out-lap, then two flying laps; the best is the Jolpica best time.
            laps.append({**keys, 'session_key': quali_key, 'driver_number': number, 'lap_number': 1,
                         'lap_duration': quali_time[d] + 20.0, 'is_pit_out_lap': True})
            for lap in (2, 3):
                laps.append({**keys, 'session_key': quali_key, 'driver_number': number, 'lap_number': lap,
                             'lap_duration': quali_time[d] + (0.0 if lap == 3 else 0.2 + quali_laps.uniform(0, 0.1)),
                             'is_pit_out_lap': False})
        write_parquet(laps, parquet / 'openf1' / 'laps' / part, int_columns=INTS)
        write_parquet(pits, parquet / 'openf1' / 'pit' / part, int_columns=INTS)
        write_parquet(stints, parquet / 'openf1' / 'stints' / part, int_columns=INTS)
        messages = [{**keys, 'session_key': race_key, 'category': 'Flag', 'message': 'GREEN LIGHT'}]
        if index % 2 == 0:
            messages.append({**keys, 'session_key': race_key, 'category': 'SafetyCar',
                             'message': 'SAFETY CAR DEPLOYED'})
        messages.append({**keys, 'session_key': practice_key, 'category': 'SafetyCar',
                         'message': 'SAFETY CAR DEPLOYED'})  # practice: must not count
        write_parquet(messages, parquet / 'openf1' / 'race_control' / part, int_columns=INTS)
    return out
