from __future__ import annotations

import json
import math
from datetime import date

import numpy as np
import pandas as pd
import pytest
from pitwall_collect.tables import write_parquet

from pitwall_model import race_pace, sim_inputs
from pitwall_model import replay_export as rx
from pitwall_model.publish import NotOutYet

from . import synthetic

START = pd.Timestamp('2025-03-30T14:00:00Z')


def at(seconds: float) -> pd.Timestamp:
    return START + pd.Timedelta(seconds=seconds)


def control(*rows: tuple[float, str, str]) -> pd.DataFrame:
    """Race-control rows (seconds after the start, category or flag, message)."""
    return pd.DataFrame([{'date': at(s), 'category': 'Flag' if kind == 'RED' else kind,
                          'flag': 'RED' if kind == 'RED' else None, 'message': message} for s, kind, message in rows])


def test_the_clock_runs_from_the_start_and_leaves_out_a_stoppage():
    clock = rx.Clock(START, [(at(300), at(1300))])
    assert clock(at(-20)) == 0
    assert clock(at(250)) == 250
    assert clock(at(800)) == 300
    assert clock(at(1400)) == 400


def test_the_cut_starts_when_the_last_car_has_crossed_the_line_after_the_red_flag():
    messages = control((0, 'SessionStatus', 'SESSION STARTED'), (200, 'RED', 'RED FLAG'),
                       (1200, 'SessionStatus', 'SESSION STARTED'), (5000, 'SessionStatus', 'SESSION FINISHED'),
                       (5100, 'RED', 'RED FLAG'))
    crossings = pd.Series([at(s) for s in (90, 180, 270, 285, 900, 1203, 1300)])
    race = rx.race_time(messages, crossings)
    assert race.start == START
    assert race.finish == at(5000)
    # A car that crosses long after the flag was parked in the pit lane; the flag after the finish is ignored.
    assert race.stops == [(at(200), at(285), at(1200))]


def test_a_race_stopped_before_anyone_reaches_the_line_is_cut_at_the_flag():
    messages = control((0, 'SessionStatus', 'SESSION STARTED'), (57, 'RED', 'RED FLAG'),
                       (2400, 'SessionStatus', 'SESSION STARTED'), (8000, 'SessionStatus', 'SESSION FINISHED'))
    race = rx.race_time(messages, pd.Series([at(2400), at(2480)]))
    assert race.stops == [(at(57), at(57), at(2400))]


def test_a_race_whose_cars_park_before_the_line_is_cut_when_the_last_one_enters_the_pits():
    # Monaco 2026: the garages come before the line, so no car crossed it between the flag and the restart.
    messages = control((0, 'SessionStatus', 'SESSION STARTED'), (200, 'Other', 'RED FLAG - RACE SUSPENDED'),
                       (2400, 'SessionStatus', 'SESSION STARTED'), (8000, 'SessionStatus', 'SESSION FINISHED'))
    race = rx.race_time(messages, pd.Series([at(180), at(2400)]), pd.Series([at(150), at(262), at(271), at(2500)]))
    assert race.stops == [(at(200), at(271), at(2400))]


def test_a_car_that_crosses_the_line_early_does_not_stop_the_race_for_those_still_driving_in():
    messages = control((0, 'SessionStatus', 'SESSION STARTED'), (200, 'Other', 'RED FLAG - RACE SUSPENDED'),
                       (2400, 'SessionStatus', 'SESSION STARTED'), (8000, 'SessionStatus', 'SESSION FINISHED'))
    race = rx.race_time(messages, pd.Series([at(180), at(205), at(2400)]), pd.Series([at(262), at(271), at(2500)]))
    assert race.stops == [(at(200), at(271), at(2400))]


def test_a_race_that_is_not_restarted_is_cut_to_its_finish():
    messages = control((0, 'SessionStatus', 'SESSION STARTED'), (200, 'RED', 'RED FLAG'),
                       (900, 'SessionStatus', 'SESSION FINISHED'))
    race = rx.race_time(messages, pd.Series([at(90), at(180), at(270)]))
    assert race.stops == [(at(200), at(270), at(900))]


def test_a_red_flag_that_is_only_a_message_stops_the_race_too():
    # How race control records it from 2026 on: no flag value, and the rule breaches name the red flag as well.
    messages = control((0, 'SessionStatus', 'SESSION STARTED'), (200, 'Other', 'RED FLAG - RACE SUSPENDED'),
                       (1200, 'SessionStatus', 'SESSION STARTED'),
                       (1500, 'Other', 'INCIDENT INVOLVING CAR 6 (HAD) NOTED - RED FLAG INFRINGEMENT'),
                       (5000, 'Flag', 'CHEQUERED FLAG'), (5000, 'SessionStatus', 'SESSION FINISHED'))
    race = rx.race_time(messages, pd.Series([at(s) for s in (90, 180, 270, 1290, 1520)]))
    assert race.stops == [(at(200), at(270), at(1200))]


def test_a_session_started_the_day_before_is_not_the_start_of_the_race():
    messages = control((-95_000, 'SessionStatus', 'SESSION STARTED'), (0, 'SessionStatus', 'SESSION STARTED'),
                       (57, 'RED', 'RED FLAG'), (2400, 'SessionStatus', 'SESSION STARTED'),
                       (8000, 'SessionStatus', 'SESSION FINISHED'))
    race = rx.race_time(messages, pd.Series([at(2400), at(2480)]))
    assert race.start == START
    assert race.stops == [(at(57), at(57), at(2400))]


def test_periods_run_from_the_call_to_the_line_the_restart_or_the_flag():
    messages = control((0, 'SessionStatus', 'SESSION STARTED'),
                       (100, 'SafetyCar', 'SAFETY CAR DEPLOYED'), (250, 'SafetyCar', 'SAFETY CAR IN THIS LAP'),
                       (400, 'SafetyCar', 'VIRTUAL SAFETY CAR DEPLOYED'),
                       (450, 'SafetyCar', 'VIRTUAL SAFETY CAR ENDING'),
                       (500, 'Other', 'CAR 1 (VER) INVESTIGATED AFTER THE RACE - SAFETY CAR INFRINGEMENT'),
                       (600, 'SafetyCar', 'SAFETY CAR DEPLOYED'), (620, 'RED', 'RED FLAG'),
                       (1620, 'SessionStatus', 'SESSION STARTED'),
                       (1900, 'SafetyCar', 'VIRTUAL SAFETY CAR DEPLOYED'), (1950, 'SafetyCar', 'SAFETY CAR DEPLOYED'),
                       (2100, 'SessionStatus', 'SESSION FINISHED'))
    race = rx.race_time(messages, pd.Series([at(s) for s in (90, 180, 270, 360, 640)]))
    assert rx.events(messages, race, leader=[90.0, 180.0, 270.0, 360.0]) == [
        {'type': 'sc', 'from': 100.0, 'to': 270.0},
        {'type': 'vsc', 'from': 400.0, 'to': 450.0},
        {'type': 'sc', 'from': 600.0, 'to': 620.0},
        {'type': 'red', 'from': 620.0, 'to': 640.0, 'stopped': 980},
        {'type': 'vsc', 'from': 920.0, 'to': 970.0},
        {'type': 'sc', 'from': 970.0, 'to': 1120.0},
    ]


def laps(*rows: tuple[int, float | None, float | None]) -> pd.DataFrame:
    return pd.DataFrame([{'lap_number': n, 'start': pd.NaT if s is None else at(s), 'lap_duration': d}
                         for n, s, d in rows])


def test_a_lap_ends_when_the_next_one_starts():
    clock = rx.Clock(START, [])
    # A pit-lane starter has no first start time; the last lap has only its duration.
    assert rx.line_times(laps((1, None, None), (2, 95, 90.4), (3, 185.5, 91.0)), 3, clock) == [95.0, 185.5, 276.5]


def test_line_times_never_go_backwards_through_a_cut():
    clock = rx.Clock(START, [(at(200), at(1200))])
    got = rx.line_times(laps((1, 0, 95), (2, 95, 200), (3, 290, 910), (4, 1200, 100)), 4, clock)
    assert got == [95.0, 200.0, 200.0, 300.0]


def test_the_last_lap_ends_after_its_own_lap_time():
    clock = rx.Clock(START, [])
    # After the flag the next lap's start can be anything: at Monza 2023 it is the same late moment for every car.
    assert rx.line_times(laps((1, 0, 95), (2, 95, 90), (3, 670, None)), 2, clock) == [95.0, 185.0]
    assert rx.line_times(laps((1, 0, 95), (2, 95, None), (3, 186, None)), 2, clock) == [95.0, 186.0]
    # Perez's only lap in Mexico in 2023 has a start 70 minutes late; the next row has the right moment.
    assert rx.line_times(laps((1, 3000, 104), (2, 104, None)), 1, clock) == [104.0]


def test_a_last_lap_without_a_row_is_as_long_as_the_lap_before():
    clock = rx.Clock(START, [])
    assert rx.line_times(laps((1, 0, 95), (2, 95, 90), (4, 670, None)), 3, clock) == [95.0, 185.0, 275.0]


def test_a_lap_start_that_both_laps_beside_it_contradict_is_not_used():
    clock = rx.Clock(START, [])
    late = laps((1, 0, 95), (2, 165, 90), (3, 185.5, 91), (4, 276.5, 90))
    assert rx.line_times(late, 4, clock) == [95.0, 185.5, 276.5, 366.5]
    # One lap time alone does not overrule it: a lap under a red flag is timed with or without the stop.
    stopped = laps((1, 0, 1800), (2, 100, 95), (3, 1900, 91), (4, 1991, 90))
    assert rx.line_times(stopped, 3, clock) == [100.0, 1900.0, 1991.0]


def test_a_crossing_seconds_before_the_next_one_is_replaced_by_the_lap_time():
    # Tsunoda at Suzuka in 2024: no crossing for the lap after the restart, then two 3 seconds apart.
    clock = rx.Clock(START, [(at(200), at(1650))])
    got = rx.line_times(laps((1, 0, 95), (2, 95, 203), (3, 1900, None), (4, 1903, 90)), 4, clock)
    assert got == [95.0, 298.0, 453.0, 543.0]


def test_a_car_with_an_unknown_lap_has_no_line_times():
    clock = rx.Clock(START, [])
    assert rx.line_times(laps((25, 2300, 90)), 26, clock) is None
    assert rx.line_times(laps((1, 0, None)), 0, clock) == []


def test_pit_windows_use_the_exit_time_and_the_lane_time():
    pits = pd.DataFrame({'date': [at(200), at(1310), at(1500)], 'lane_duration': [23.0, 1060.0, np.nan]})
    # A stop under a red flag spans the cut; a row without a lane time says nothing about the entry.
    assert rx.pit_windows(pits, rx.Clock(START, [(at(300), at(1300))])) == [[177.0, 200.0], [250.0, 310.0]]


def test_stops_are_the_changes_between_stints():
    stints = pd.DataFrame({'stint_number': [1, 2, 3], 'lap_start': [1, 15, 40], 'lap_end': [14, 39, 57],
                           'compound': ['SOFT', 'HARD', None], 'tyre_age_at_start': [0, 0, 0]})
    stops = [{'lap': 14, 'compound': 'HARD'}, {'lap': 39, 'compound': 'UNKNOWN'}]
    assert rx.tyres(stints, 57, {15, 40}) == ('SOFT', stops)
    # A stint that starts after the car's last completed lap never ran.
    assert rx.tyres(stints, 39, {15, 40}) == ('SOFT', [{'lap': 14, 'compound': 'HARD'}])


# For the cases that are not about where the car left the pits.
EVERY_LAP = set(range(1, 100))


def _stints(*rows):
    return pd.DataFrame([{'stint_number': n, 'lap_start': a, 'lap_end': b, 'compound': c, 'tyre_age_at_start': age}
                         for n, (a, b, c, age) in enumerate(rows, 1)])


def test_a_trip_through_the_pit_lane_on_the_same_tyres_is_not_a_stop():
    # Qatar 2024: the safety car led the field through the pit lane on laps 36 and 37.
    led = _stints((1, 35, 'MEDIUM', 0), (36, 36, 'HARD', 0), (37, 37, 'HARD', 1), (38, 57, 'HARD', 2))
    assert rx.tyres(led, 57, EVERY_LAP) == ('MEDIUM', [{'lap': 35, 'compound': 'HARD'}])
    # A fresh set of the same compound is a stop.
    fresh = _stints((1, 25, 'MEDIUM', 2), (26, 50, 'MEDIUM', 0))
    assert rx.tyres(fresh, 50, EVERY_LAP) == ('MEDIUM', [{'lap': 25, 'compound': 'MEDIUM'}])


def test_a_stint_that_ran_no_lap_is_not_a_stop():
    # Australia 2023, car 77, on corrected laps.
    red_flag = _stints((1, 1, 'SOFT', 0), (2, 53, 'HARD', 0), (54, 55, 'SOFT', 0), (56, 55, 'SOFT', 1),
                       (56, 57, 'SOFT', 2), (58, 59, 'SOFT', 4))
    stops = [{'lap': 1, 'compound': 'HARD'}, {'lap': 53, 'compound': 'SOFT'}]
    assert rx.tyres(red_flag, 58, EVERY_LAP) == ('SOFT', stops)
    # Australia 2025, car 30, on corrected laps: stint 4 goes back to lap 3 and replaces stint 2.
    repeated = _stints((1, 2, 'INTERMEDIATE', 0), (3, 3, 'INTERMEDIATE', 0), (4, 2, 'INTERMEDIATE', 0),
                       (3, 3, 'INTERMEDIATE', 2), (4, 33, 'INTERMEDIATE', 3), (34, 47, 'MEDIUM', 0))
    assert rx.tyres(repeated, 46, EVERY_LAP) == ('INTERMEDIATE', [{'lap': 33, 'compound': 'MEDIUM'}])


def test_tyres_change_only_where_the_car_leaves_the_pits():
    # Belgium 2025, car 55: the slicks listed from lap 2 went on at the end of lap 12, for the rest of the race.
    listed = _stints((1, 1, 'INTERMEDIATE', 0), (2, 12, 'MEDIUM', 0), (13, 44, 'HARD', 0))
    assert rx.tyres(listed, 44, {13, 27}) == ('INTERMEDIATE', [{'lap': 12, 'compound': 'HARD'}])
    # Canada 2023, car 22, on corrected laps: the last set went on at the next visit, not on lap 4.
    late = _stints((1, 1, 'MEDIUM', 0), (2, 3, 'HARD', 0), (4, 71, 'HARD', 0))
    assert rx.tyres(late, 66, {2, 35}) == ('MEDIUM', [{'lap': 1, 'compound': 'HARD'}, {'lap': 34, 'compound': 'HARD'}])
    # A visit after the car's last completed lap is not one it raced on.
    assert rx.tyres(late, 30, {2, 35}) == ('MEDIUM', [{'lap': 1, 'compound': 'HARD'}])


def _out_laps(cars):
    return pd.DataFrame([{'driver_number': car, 'lap_number': lap, 'is_pit_out_lap': lap in out}
                         for car, out in cars.items() for lap in range(1, 61)])


def test_stints_counted_a_lap_early_are_put_right():
    # Monaco 2025: OpenF1 has cars leaving the pits on the second lap of the stints it lists.
    early = pd.concat([_stints((1, 0, 'MEDIUM', 0), (1, 25, 'HARD', 0), (26, 60, 'SOFT', 0)).assign(driver_number=5),
                       _stints((1, 19, 'HARD', 0), (20, 60, 'MEDIUM', 0)).assign(driver_number=4)])
    fixed = rx.stint_laps(early, _out_laps({5: {2, 27}, 4: {21}}))
    assert [*zip(fixed['lap_start'], fixed['lap_end'], strict=True)] == [(1, 1), (2, 26), (27, 61), (1, 20), (21, 61)]
    assert rx.tyres(fixed[fixed['driver_number'] == 5], 60, {2, 27}) == (
        'MEDIUM', [{'lap': 1, 'compound': 'HARD'}, {'lap': 26, 'compound': 'SOFT'}])


def test_a_car_with_the_right_laps_in_an_early_race_keeps_them():
    # Canada 2024: only car 63's second stop was listed on the lap it left the pits.
    russell = _stints((1, 25, 'MEDIUM', 0), (26, 45, 'MEDIUM', 0), (46, 60, 'HARD', 0))
    early = pd.concat([russell.assign(driver_number=63),
                       _stints((1, 24, 'MEDIUM', 0), (25, 60, 'HARD', 0)).assign(driver_number=1)])
    fixed = rx.stint_laps(early, _out_laps({63: {27, 46}, 1: {26}}))
    assert [*fixed['lap_start']] == [1, 27, 46, 1, 26]


def test_stints_that_start_on_the_out_lap_are_left_alone():
    right = pd.concat([_stints((1, 14, 'SOFT', 0), (15, 60, 'HARD', 0)).assign(driver_number=1),
                       # A stop on two laps running does not make the race an early one.
                       _stints((1, 14, 'SOFT', 0), (15, 15, 'HARD', 0), (16, 60, 'SOFT', 0)).assign(driver_number=2)])
    fixed = rx.stint_laps(right, _out_laps({1: {15}, 2: {15, 16}}))
    pd.testing.assert_frame_equal(fixed, right)


def outline() -> np.ndarray:
    """A closed loop with no symmetry, so only one start and one direction fit it."""
    a = np.linspace(0, 2 * math.pi, 241)
    r = 800 + 220 * np.cos(2 * a + 0.4) + 120 * np.sin(3 * a)
    return np.c_[r * np.cos(a), r * np.sin(a)]


def lap_on(points: np.ndarray, start: float, direction: int, turn: float) -> tuple[np.ndarray, np.ndarray]:
    """A 90 s lap from `start` along the outline, slower in its first half, in a turned 1/10 m frame like OpenF1's."""
    t = np.linspace(0, 90, 400)
    done = np.interp(t, [0, 60, 90], [0, 0.5, 1])
    s = np.r_[0, np.cumsum(np.hypot(*np.diff(points, axis=0).T))]
    where = ((start + direction * done) % 1) * s[-1]
    xy = np.c_[np.interp(where, s, points[:, 0]), np.interp(where, s, points[:, 1])]
    c, w = math.cos(turn), math.sin(turn)
    return t, 10 * xy @ np.array([[c, w], [-w, c]]) + np.array([1234.0, -987.0])


@pytest.mark.parametrize('direction', [1, -1])
def test_the_start_line_direction_and_speed_come_from_a_lap_in_another_frame(direction):
    points = outline()
    t, xy = lap_on(points, 0.3, direction, 0.9)
    fit = rx.fit_track(t, xy, 90.0, points)
    assert fit['direction'] == direction
    assert fit['start'] == pytest.approx(0.3, abs=0.004)
    profile = fit['profile']
    assert len(profile) == rx.PROFILE_STEPS + 1
    assert profile[0] == 0 and profile[-1] == 1 and profile == sorted(profile)
    assert np.interp(1 / 3, np.linspace(0, 1, len(profile)), profile) == pytest.approx(0.25, abs=0.01)


def test_a_lap_of_another_circuit_does_not_fit():
    t, xy = lap_on(outline(), 0.3, 1, 0.9)
    assert rx.fit_track(t, xy, 90.0, outline() * np.array([1.0, 0.4])) is None


CARS = {'d1': 1, 'd2': 2, 'd3': 3, 'd4': 4}


def iso(seconds: float) -> str:
    return at(seconds).isoformat()


def weekend(out, laps_run: dict[str, int], drop_first_laps: int = 0) -> None:
    """OpenF1 rows with times for the synthetic race 2025-03-alpha, over the simpler ones synthetic.py wrote."""
    folder, part = out / 'parquet' / 'openf1', '2025-03.parquet'
    keys = {'race_id': '2025-03-alpha', 'season': 2025, 'round': 3, 'session_key': 32}

    def write(table: str, rows: list[dict]) -> None:
        write_parquet([{**keys, **row} for row in rows], folder / table / part, int_columns=synthetic.INTS)

    # Car i starts lap k at (k - 1) * (90 + i / 10) + i seconds, so car 1 leads and crosses every 90 s.
    write('laps', [{'driver_number': number, 'lap_number': lap, 'is_pit_out_lap': lap == 11,
                    'date_start': iso(0 if lap == 1 else (lap - 1) * (90 + i / 10) + i),
                    'lap_duration': 90 + i / 10 + (i if lap == 1 else 0)}
                   for i, (driver, number) in enumerate(CARS.items())
                   for lap in range(1 + drop_first_laps, laps_run[driver] + 1)])
    write('drivers', [{'driver_number': number, 'name_acronym': driver.upper(), 'full_name': f'Driver {number}',
                       'team_name': 'Red', 'team_colour': '3671C6'} for driver, number in CARS.items()])
    write('race_control', [{'date': iso(s), 'category': 'SessionStatus', 'flag': None, 'message': m}
                           for s, m in ((0, 'SESSION STARTED'), (4600, 'SESSION FINISHED'))])
    write('pit', [{'date': iso(910), 'driver_number': 1, 'lap_number': 10, 'lane_duration': 23.0}])
    write('stints', [{'driver_number': n, 'stint_number': k, 'lap_start': a, 'lap_end': b, 'compound': c,
                      'tyre_age_at_start': 0} for n in CARS.values()
                     for k, a, b, c in ((1, 1, 10, 'MEDIUM'), (2, 11, 50, 'HARD'))])
    t, xy = lap_on(outline(), 0.3, 1, 0.9)
    write_parquet([{**keys, 'session_name': 'Qualifying', 'driver_number': 1, 'lap_number': 2, 'lap_duration': 90.0,
                    'lap_date_start': iso(0), 'date': iso(s), 'x': float(x), 'y': float(y)}
                   for s, (x, y) in zip(t, xy, strict=True)],
                  out / 'parquet' / 'openf1_telemetry' / 'location' / part, int_columns=synthetic.INTS)


@pytest.fixture
def places(tmp_path, monkeypatch):
    data = synthetic.write(tmp_path / 'data')
    results = pd.read_parquet(data / 'parquet' / 'jolpica' / 'results' / '2025-03.parquet')
    tracks, replay = tmp_path / 'tracks', tmp_path / 'replay'
    (tracks / 'past').mkdir(parents=True)
    (tracks / 'past' / 'ring.json').write_text(json.dumps({'slug': 'ring', 'points': outline().tolist()}))
    monkeypatch.setattr(rx, 'circuit_slugs', lambda: {'alpha': 'ring', 'beta': 'ring'})
    # The synthetic races are too few and too even to fit race pace, which the simulator's settings need.
    monkeypatch.setattr(rx, 'simulator_settings', lambda out: lambda race, codes: {'drivers': sorted(codes.values())})
    return data, tracks, replay, dict(zip(results['driver_id'], results['laps'].astype(int), strict=True))


def test_a_race_file_holds_the_cars_the_track_and_the_settings_known_after_qualifying(places):
    data, tracks, replay, completed = places
    weekend(data, completed)
    rx.export(data, tracks, replay, seasons=[2025])
    doc = json.loads((replay / '2025-03.json').read_text())
    assert (doc['season'], doc['round'], doc['circuit'], doc['laps']) == (2025, 3, 'ring', 50)
    assert doc['licence'] == 'CC BY-NC-SA 4.0'
    assert doc['track']['start'] == pytest.approx(0.3, abs=0.004)
    assert [c['finish'] for c in doc['cars']] == [1, 2, 3, 4]
    first = next(c for c in doc['cars'] if c['code'] == 'D1')
    assert first['times'][:2] == [90.0, 180.0] and len(first['times']) == completed['d1']
    assert first['pits'] == [[887.0, 910.0]]
    assert first['start'] == 'MEDIUM' and first['stops'] == [{'lap': 10, 'compound': 'HARD'}]
    assert first['color'] == '#3671C6'
    index = json.loads((replay / 'index.json').read_text())
    assert [(r['season'], r['round'], r['sim']) for r in index['races']] == [(2025, 3, True)]
    assert doc['sim'] == {'drivers': ['D1', 'D2', 'D3', 'D4']}


def test_a_race_the_simulator_cannot_be_set_up_for_still_has_a_file(places, monkeypatch):
    data, tracks, replay, completed = places
    weekend(data, completed)
    monkeypatch.setattr(rx, 'simulator_settings', lambda out: lambda race, codes: None)
    rx.export(data, tracks, replay, seasons=[2025])
    assert 'sim' not in json.loads((replay / '2025-03.json').read_text())
    assert [r['sim'] for r in json.loads((replay / 'index.json').read_text())['races']] == [False]


def test_a_race_without_its_own_telemetry_uses_the_nearest_year_at_the_circuit(places):
    data, tracks, replay, completed = places
    weekend(data, completed)
    location = data / 'parquet' / 'openf1_telemetry' / 'location'
    table = pd.read_parquet(location / '2025-03.parquet')
    table.assign(race_id='2025-01-alpha', round=1).to_parquet(location / '2025-01.parquet')
    (location / '2025-03.parquet').unlink()
    rx.export(data, tracks, replay, seasons=[2025])
    doc = json.loads((replay / '2025-03.json').read_text())
    assert doc['track']['start'] == pytest.approx(0.3, abs=0.004)
    assert doc['track']['lap_from'] == 2025


def test_a_race_at_a_circuit_without_telemetry_is_left_out(places):
    data, tracks, replay, completed = places
    weekend(data, completed)
    (data / 'parquet' / 'openf1_telemetry' / 'location' / '2025-03.parquet').unlink()
    rx.export(data, tracks, replay, seasons=[2025])
    left_out = json.loads((replay / 'index.json').read_text())['left_out']
    assert {'season': 2025, 'round': 3, 'name': 'alpha GP', 'reason': 'track'} in left_out


def test_a_race_with_missing_laps_is_left_out_and_named(places):
    data, tracks, replay, completed = places
    weekend(data, completed, drop_first_laps=20)
    rx.export(data, tracks, replay, seasons=[2025])
    assert not (replay / '2025-03.json').exists()
    index = json.loads((replay / 'index.json').read_text())
    assert index['races'] == []
    assert {'season': 2025, 'round': 3, 'name': 'alpha GP', 'reason': 'laps'} in index['left_out']


def change_rows(path, where: dict, values: dict) -> None:
    rows = pd.read_parquet(path).to_dict('records')
    write_parquet([{**row, **values} if where.items() <= row.items() else row for row in rows], path,
                  int_columns=synthetic.INTS)


def listed_as(data, driver: str, laps: int, status: str) -> None:
    change_rows(data / 'parquet' / 'jolpica' / 'results' / '2025-03.parquet', {'driver_id': driver},
                {'laps': laps, 'status': status})


def test_a_disqualified_car_listed_with_no_laps_keeps_the_laps_it_drove(places):
    data, tracks, replay, completed = places
    weekend(data, {**completed, 'd1': 31, 'd2': 0})
    # Black-flagged on lap 31, which has a row but no time.
    change_rows(data / 'parquet' / 'openf1' / 'laps' / '2025-03.parquet', {'driver_number': 1, 'lap_number': 31},
                {'lap_duration': None})
    listed_as(data, 'd1', 0, 'Disqualified')
    listed_as(data, 'd2', 0, 'Disqualified')  # and one with no laps on record either
    rx.export(data, tracks, replay, seasons=[2025])
    cars = {c['code']: c for c in json.loads((replay / '2025-03.json').read_text())['cars']}
    assert len(cars['D1']['times']) == 30 and cars['D1']['times'][:2] == [90.0, 180.0]
    assert cars['D1']['stops'] == [{'lap': 10, 'compound': 'HARD'}]
    assert cars['D2']['times'] == [] and cars['D2']['status'] == 'Disqualified'


@pytest.mark.parametrize('status', ['Retired', 'Did not start'])
def test_other_cars_listed_with_no_laps_have_none(places, status):
    data, tracks, replay, completed = places
    weekend(data, {**completed, 'd1': 1})
    listed_as(data, 'd1', 0, status)
    rx.export(data, tracks, replay, seasons=[2025])
    cars = {c['code']: c for c in json.loads((replay / '2025-03.json').read_text())['cars']}
    assert cars['D1']['times'] == []


SEASON = pd.DataFrame([{'race_id': f'r{i:02d}', 'date': pd.Timestamp('2024-03-01') + pd.Timedelta(days=7 * i),
                        'season': 2024, 'circuit_id': 'xyz'[i % 3]} for i in range(20)])
TARGET = 16  # 48 earlier team rows and 96 driver rows: enough for the fitted maps, not their defaults


def season_data(changed: pd.Series) -> sim_inputs.Data:
    """Every table the simulator's settings read, for SEASON. The races marked in `changed` hold other numbers."""
    rng, other = np.random.default_rng(3), np.random.default_rng(4)
    entrants = SEASON.merge(pd.DataFrame({'driver_id': list('abcdef'), 'constructor_id': list('RRBBGG')}), how='cross')
    teams = SEASON.drop(columns='circuit_id').merge(
        pd.DataFrame({'constructor_id': list('RBG'), 'behind': [0.0, 0.4, 0.9]}), how='cross')

    def draw(frame: pd.DataFrame, low: float, high: float) -> np.ndarray:
        usual, else_ = rng.uniform(low, high, len(frame)), other.uniform(low, high, len(frame))
        return np.where(changed[frame['race_id']], 3 * else_, usual)

    slicks = race_pace.SLICKS
    stop = np.round(draw(SEASON, 0.2, 0.3), 3)
    facts = SEASON.assign(laps=np.where(changed[SEASON['race_id']], 71, 57), neutral=draw(SEASON, 0, 3),
                          neutral_laps=draw(SEASON, 2, 6), pit_loss=draw(SEASON, 18, 26),
                          plans=[f'MEDIUM-HARD@{s:.3f}' for s in stop])
    fits = SEASON.assign(mixed=False, fuel_s_per_lap=-draw(SEASON, 0.04, 0.07), resid_sd=draw(SEASON, 0.3, 0.5),
                         **{f'wear_{c}': draw(SEASON, 0.02, 0.1) for c in slicks},
                         **{f'offset_{c}': draw(SEASON, -0.5, 0.5) for c in slicks})
    pace = teams.assign(value=teams['behind'] * draw(teams, 0.8, 1.2), pace_s=draw(teams, 88, 92))
    gaps = entrants.assign(gap=np.where(entrants['driver_id'].isin(list('bdf')), draw(entrants, 0.1, 0.4), 0.0))
    data = sim_inputs.Data(
        facts=facts, fits=fits, teams=pace, driver_gaps=gaps,
        quali=teams.assign(value=teams['behind'] * draw(teams, 0.7, 1.3)),
        results=entrants.assign(started=True, classified=draw(entrants, 0, 1) > 0.15,
                                quali_gap_pct=draw(entrants, 0, 1.5)),
        track_corr=SEASON.assign(value=draw(SEASON, 0.2, 0.9)), team_rows=pd.DataFrame(), driver_rows=pd.DataFrame())
    data.team_rows, data.driver_rows = sim_inputs._team_rows(data), sim_inputs._driver_rows(data)
    return data


def test_a_races_simulator_settings_do_not_depend_on_that_race_or_later_ones(monkeypatch):
    race = SEASON.iloc[TARGET].to_dict()
    grid = pd.DataFrame({**race, 'driver_id': list('abcdef'), 'constructor_id': list('RRBBGG'), 'grid': range(1, 7),
                         'quali_gap_pct': [0, 0.1, 0.4, 0.5, 0.9, 1.2],
                         'team_quali_gap_pct': [0, 0, 0.4, 0.4, 0.9, 0.9]})
    monkeypatch.setattr(rx.features, 'History', lambda out, before: None)
    monkeypatch.setattr(rx.features, 'race_features', lambda out, race, stage, history: grid)

    def settings(changed: pd.Series) -> dict:
        data = season_data(changed.set_axis(SEASON['race_id']))
        monkeypatch.setattr(rx.sim_inputs, 'load', lambda out: data)
        return rx.simulator_settings(None)(race, {d: d.upper() for d in 'abcdef'})

    index = pd.Series(range(len(SEASON)))
    usual = settings(index < 0)
    assert usual['laps'] == 57 and len(usual['drivers']) == 6
    assert settings(index >= TARGET) == usual
    # The check can fail: other numbers in the race just before do change the settings.
    assert settings(index == TARGET - 1) != usual


def stored(folder) -> dict:
    return json.loads((folder / 'index.json').read_text())


def store(folder, races=(), left_out=()) -> None:
    """An index.json from an earlier run, and a file for each of its races."""
    folder.mkdir(parents=True, exist_ok=True)
    lines = [{'season': s, 'round': r, 'name': f'{s} race {r}', 'circuit': c, 'date': f'{s}-01-01', 'laps': 9,
              'sim': True} for s, r, c in races]
    gone = [{'season': s, 'round': r, 'name': f'{s} race {r}', 'reason': why} for s, r, why in left_out]
    (folder / 'index.json').write_text(json.dumps({'source': 's', 'licence': 'l', 'races': lines, 'left_out': gone}))
    for s, r, _ in races:
        (folder / f'{s}-{r:02d}.json').write_text(json.dumps({'track': {'start': 0.5, 'from': [s, r]}}))


def rounds(rows: list[dict]) -> list[tuple[int, int]]:
    return [(r['season'], r['round']) for r in rows]


DAY_AFTER, TWO_DAYS_AFTER = date(2025, 3, 31), date(2025, 4, 1)


def test_one_race_is_written_and_every_other_line_stays(places):
    data, tracks, replay, completed = places
    weekend(data, completed)
    store(replay, races=[(2024, 5, 'x'), (2026, 1, 'x')], left_out=[(2024, 6, 'clock'), (2025, 1, 'laps')])
    before = stored(replay)
    rx.export(data, tracks, replay, [2025], only=(2025, 3), today=DAY_AFTER)
    after = stored(replay)
    assert rounds(after['races']) == [(2024, 5), (2025, 3), (2026, 1)]
    assert [after['races'][0], after['races'][2]] == before['races']
    assert after['left_out'] == before['left_out']
    rx.export(data, tracks, replay, [2025], only=(2025, 3), today=DAY_AFTER)
    assert stored(replay) == after


def test_a_full_run_keeps_the_races_it_has_no_data_for(places):
    data, tracks, replay, completed = places
    weekend(data, completed)
    store(replay, races=[(2026, 1, 'x')], left_out=[(2024, 6, 'clock'), (2025, 3, 'laps')])
    rx.export(data, tracks, replay, [2025])
    after = stored(replay)
    assert rounds(after['races']) == [(2025, 3), (2026, 1)]
    assert rounds(after['left_out']) == [(2024, 6), (2025, 1), (2025, 2)]


def test_a_race_on_the_site_is_not_taken_off_by_a_computer_without_its_data(places):
    data, tracks, replay, completed = places
    store(replay, races=[(2025, 3, 'ring')])
    before, file = stored(replay), (replay / '2025-03.json').read_text()
    rx.export(data, tracks, replay, [2025])
    assert stored(replay)['races'] == before['races'] and (replay / '2025-03.json').read_text() == file
    assert (2025, 3) not in rounds(stored(replay)['left_out'])


def test_until_two_days_after_the_race_one_that_cannot_be_shown_is_not_out_yet(places):
    data, tracks, replay, completed = places
    weekend(data, completed, drop_first_laps=20)
    with pytest.raises(NotOutYet):
        rx.export(data, tracks, replay, [2025], only=(2025, 3), today=DAY_AFTER)
    assert not list(replay.glob('*'))
    rx.export(data, tracks, replay, [2025], today=DAY_AFTER)  # a full run goes on without it
    assert (2025, 3) not in rounds(stored(replay)['left_out'])
    rx.export(data, tracks, replay, [2025], only=(2025, 3), today=TWO_DAYS_AFTER)
    assert stored(replay)['left_out'][-1] == {'season': 2025, 'round': 3, 'name': 'alpha GP', 'reason': 'laps'}


@pytest.mark.parametrize('table', ['jolpica/results', 'openf1/drivers', 'openf1/laps', 'openf1/race_control'])
def test_a_race_with_a_table_still_missing_is_not_out_yet(places, table):
    data, tracks, replay, completed = places
    weekend(data, completed)
    (data / 'parquet' / table / '2025-03.parquet').unlink()
    with pytest.raises(NotOutYet):
        rx.export(data, tracks, replay, [2025], only=(2025, 3), today=DAY_AFTER)


def test_a_round_that_was_never_collected_is_not_out_yet(places):
    data, tracks, replay, _ = places
    with pytest.raises(NotOutYet):
        rx.export(data, tracks, replay, [2025], only=(2025, 9), today=date(2026, 1, 1))


def test_main_ends_with_75_when_the_race_is_not_out_yet(places, capsys):
    data, tracks, replay, completed = places
    weekend(data, completed, drop_first_laps=20)
    args = ['--data', str(data), '--tracks', str(tracks), '--out', str(replay), '--season', '2025', '--round', '3']
    assert rx.main([*args, '--today', '2025-03-31']) == 75
    assert '2025-03' in capsys.readouterr().out
    assert rx.main([*args, '--today', '2025-04-01']) == 0


def test_one_race_needs_a_season_and_a_round(places):
    with pytest.raises(SystemExit):
        rx.main(['--round', '3'])
    with pytest.raises(SystemExit):
        rx.main(['--season', '2025'])


def quali_file(folder) -> None:
    """The stored qualifying file of 2025-03: two laps, the second the fastest, at an even speed for its first half
    and at half that speed for the rest."""
    folder.mkdir()
    laps = [{'time': 95.0, 't': [0, 9500], 'd': [0, 5000]}, {'time': 90.0, 't': [0, 4500, 4500], 'd': [0, 2000, 1000]}]
    (folder / '2025-03.json').write_text(json.dumps({'track': {'start': 0.25, 'direction': -1}, 'laps': laps}))


def without_telemetry(data) -> None:
    (data / 'parquet' / 'openf1_telemetry' / 'location' / '2025-03.parquet').unlink()


def test_without_telemetry_the_track_comes_from_the_rounds_qualifying_file(places, tmp_path):
    data, tracks, replay, completed = places
    weekend(data, completed)
    without_telemetry(data)
    store(replay, races=[(2024, 5, 'ring')])
    quali_file(tmp_path / 'quali')
    rx.export(data, tracks, replay, [2025], quali=tmp_path / 'quali', only=(2025, 3), today=DAY_AFTER)
    track = json.loads((replay / '2025-03.json').read_text())['track']
    assert (track['start'], track['direction'], track['lap_from']) == (0.25, -1, 2025)
    profile = track['profile']
    assert len(profile) == rx.PROFILE_STEPS + 1 and profile[0] == 0 and profile[-1] == 1
    assert profile[30] == pytest.approx(2 / 3, abs=1e-4) and profile[45] == pytest.approx(5 / 6, abs=1e-4)


def test_the_weekends_own_telemetry_comes_before_its_qualifying_file(places, tmp_path):
    data, tracks, replay, completed = places
    weekend(data, completed)
    quali_file(tmp_path / 'quali')
    rx.export(data, tracks, replay, [2025], quali=tmp_path / 'quali', only=(2025, 3), today=DAY_AFTER)
    assert json.loads((replay / '2025-03.json').read_text())['track']['start'] == pytest.approx(0.3, abs=0.004)


def test_without_either_the_track_is_the_nearest_years_stored_one(places, tmp_path):
    data, tracks, replay, completed = places
    weekend(data, completed)
    without_telemetry(data)
    store(replay, races=[(2023, 2, 'ring'), (2024, 5, 'ring'), (2024, 6, 'x')])
    rx.export(data, tracks, replay, [2025], quali=tmp_path / 'none', only=(2025, 3), today=DAY_AFTER)
    assert json.loads((replay / '2025-03.json').read_text())['track'] == {'start': 0.5, 'from': [2024, 5]}
