import numpy as np
import pandas as pd
import pytest

from pitwall_model import telemetry

START = '2025-05-24T14:00:00+00:00'
LAP_M = 1500.0
RADIUS = LAP_M / (2 * np.pi)


def profile(s: np.ndarray) -> np.ndarray:
    """Speed (km/h) around a 1.5 km circle: 300 on the straights, a 60 km/h hairpin at 400 m, a 150 km/h bend at
    800 m, slowing and speeding up by 1.2 km/h a metre."""
    v = np.full_like(s, 300.0, dtype=float)
    for at, low in ((400.0, 60.0), (800.0, 150.0)):
        v = np.minimum(v, low + np.abs(s - at) * 1.2)
    return v


def one(s: np.ndarray) -> np.ndarray:
    return np.ones_like(s, dtype=float)


def drive(speed_factor=one, reads_high=one, gap=None, hz=3.7):
    """One lap with car_data and location rows like OpenF1's, from 2 s before the line to 2 s after it.
    speed_factor slows the car where it is below 1; reads_high skews only the reported speed.
    Returns car rows, location rows, the lap time, and each sample's time and true distance."""
    dt, t, s = 0.002, [0.0], [0.0]
    while s[-1] < LAP_M + 300:
        here = np.array([s[-1] % LAP_M])
        s.append(s[-1] + float(profile(here)[0] * speed_factor(here)[0]) / 3.6 * dt)
        t.append(t[-1] + dt)
    times, dist = np.array(t), np.array(s)
    duration = float(np.interp(LAP_M, dist, times))
    sample_t = np.arange(-2.0, duration + 2.0, 1 / hz)
    if gap:
        sample_t = sample_t[(sample_t < gap[0]) | (sample_t > gap[1])]
    # Before the line the car is finishing the previous, identical lap.
    at = np.where(sample_t < 0, np.interp(sample_t + duration, times, dist) - LAP_M, np.interp(sample_t, times, dist))
    lap_s = at % LAP_M
    true_v = profile(lap_s) * speed_factor(lap_s)
    stamp = [(pd.Timestamp(START) + pd.Timedelta(seconds=float(x))).isoformat() for x in sample_t]
    car = pd.DataFrame({'date': stamp, 'speed': true_v * reads_high(lap_s),
                        'throttle': np.where(true_v > 295, 100.0, 40.0),
                        'brake': np.where(np.gradient(true_v) < -1.0, 100.0, 0.0)})
    location = pd.DataFrame({'date': stamp, 'x': RADIUS * np.cos(at / RADIUS), 'y': RADIUS * np.sin(at / RADIUS)})
    return car, location, duration, (sample_t, at)


def reference():
    car, location, duration, _ = drive()
    return telemetry.reference_grid(telemetry.lap_trace(car, location, START, duration))


def test_lap_trace_spans_the_lap_and_integrates_distance():
    car, location, duration, _ = drive()
    trace = telemetry.lap_trace(car, location, START, duration)
    assert trace['t'].iloc[0] == 0.0 and trace['t'].iloc[-1] == pytest.approx(duration)
    assert trace['dist_m'].iloc[-1] == pytest.approx(LAP_M, rel=0.02)


def test_lap_trace_refuses_a_long_gap_or_a_lap_it_does_not_span():
    car, location, duration, _ = drive(gap=(5.0, 7.5))
    assert telemetry.lap_trace(car, location, START, duration) is None
    car, location, duration, _ = drive()
    assert telemetry.lap_trace(car, location, START, duration + 5.0) is None
    assert telemetry.lap_trace(car.assign(speed=0.0), location, START, duration) is None  # broken speed data


def test_classify_puts_braking_before_throttle_and_speed():
    cls = telemetry.classify(np.array([300.0, 300.0, 90.0, 150.0, 250.0]), np.array([100.0, 100, 40, 40, 40]),
                             np.array([0.0, 100, 0, 0, 0]))
    assert list(cls) == ['full_throttle', 'braking', 'slow', 'medium', 'fast']


def test_corners_are_speed_minima_classed_by_apex_speed():
    found = telemetry.corners(reference())
    assert list(found['cls']) == ['slow', 'medium']
    assert found['dist_m'].to_numpy() == pytest.approx([400, 800], abs=25)
    assert found['ref_min_kmh'].iloc[0] == pytest.approx(60, abs=15)


def test_positions_correct_a_speed_reading_that_drifts():
    grid = reference()
    # The speed reads 10% high over the first 500 m: integration alone misplaces samples by up to 32 m.
    car, location, duration, (sample_t, at) = drive(reads_high=lambda s: np.where(s < 500, 1.1, 1.0))
    trace = telemetry.lap_trace(car, location, START, duration)
    d, projected = telemetry.project(trace, grid)
    truth = np.interp(trace['t'], sample_t, at) * grid['d'].iloc[-1] / LAP_M
    scaled = trace['dist_m'] / trace['dist_m'].iloc[-1] * grid['d'].iloc[-1]
    assert projected
    assert np.median(np.abs(d - truth)) < 6 < np.median(np.abs(scaled - truth))


def test_time_lost_in_the_hairpin_exit_shows_in_slow_corners_only():
    grid = reference()
    ref = telemetry.class_times(grid, grid['d'].to_numpy(), grid['t'].to_numpy())
    # 405 to 445 m: past the apex, off the brakes and below 120 km/h on the reference lap.
    car, location, duration, _ = drive(speed_factor=lambda s: np.where((s > 405) & (s < 445), 0.9, 1.0))
    trace = telemetry.lap_trace(car, location, START, duration)
    d, _ = telemetry.project(trace, grid)
    times = telemetry.class_times(grid, d, trace['t'].to_numpy())
    assert sum(times.values()) == pytest.approx(duration, abs=0.05)
    lost = {c: times[c] - ref[c] for c in telemetry.CLASSES}
    # At 3.7 Hz, samples sit about 20 m apart: interpolating between them puts about 0.05 s of noise on each class.
    assert lost['slow'] > 0.15
    assert all(abs(lost[c]) < 0.08 for c in telemetry.CLASSES if c != 'slow')


def test_deleted_lap_times_are_read_from_race_control_and_reinstated_ones_dropped():
    messages = pd.DataFrame({'session_key': [9, 9, 9, 9], 'message': [
        'CAR 55 (SAI) TIME 1:32.408 DELETED - TRACK LIMITS AT TURN 8 LAP 3 18:03:06',
        'CAR 31 (OCO) TIME 1:45.294 DELETED - DOUBLE YELLOW AT TURN 23',
        'CAR 31 (OCO) TIME 1:45.294 WILL BE REINSTATED',
        'GREEN LIGHT - PIT EXIT OPEN']})
    assert telemetry.deleted_times(messages) == {(9, 55, 92408)}


def test_team_profiles_are_against_the_field_and_the_whole_lap():
    teams = {'ref': (1.0, 0.0), 'even': (1.01, 0.0), 'slow_corners': (1.0, 0.5)}
    teams |= {f'field_{i}': (1.005, 0.0) for i in range(5)}
    rows = []
    for session in (1, 2):
        for team, (scale, slow_extra) in teams.items():
            times = {c: 10.0 * scale for c in telemetry.CLASSES}
            times['slow'] += slow_extra
            rows.append({'session_key': session, 'race_id': f'2025-{session:02d}-x', 'session_name': 'Qualifying',
                         'season': 2025, 'team_name': team, 'constructor_id': team,
                         'complete': True, 'deleted': False, 'rain_near': False, 'compound': 'SOFT',
                         'dist_ratio': 0.99, 'is_reference': team == 'ref', 'session_dry': True,
                         'lap_duration': sum(times.values()), **{f'time_{c}': v for c, v in times.items()},
                         **{f'ref_time_{c}': 10.0 for c in telemetry.CLASSES}})
    rows.append({**rows[0], 'team_name': 'on_mediums', 'constructor_id': 'on_mediums', 'compound': 'MEDIUM',
                 'is_reference': False, 'lap_duration': 1.0})  # fastest of all, but not comparable
    got = telemetry.team_profiles(pd.DataFrame(rows)).set_index('team_name')
    assert 'on_mediums' not in got.index
    assert got.loc['ref', 'gap_pct'] == 0.0
    assert got.loc['even', 'gap_pct'] == pytest.approx(1.0)
    assert all(abs(got.loc['even', c]) < 1e-9 for c in telemetry.CLASSES)  # slower everywhere alike: no profile
    assert got.loc['slow_corners', 'slow'] > 3 and got.loc['slow_corners', 'fast'] < 0
