from __future__ import annotations

import json

import numpy as np
import pandas as pd
import pyarrow as pa
import pyarrow.parquet as pq
import pytest
from pitwall_collect.tables import write_parquet

from pitwall_model import quali_export as qx
from pitwall_model.publish import NotOutYet

from . import synthetic
from .test_replay_export import DAY_AFTER, TWO_DAYS_AFTER, iso, lap_on, outline, rounds, store, stored

RACE = '2025-03-alpha'
KEYS = {'race_id': RACE, 'season': 2025, 'round': 3, 'session_key': 31}
START = 100.0  # the laps start this long after the test clock's zero, so there are samples before them


def test_a_stretch_of_stale_samples_becomes_a_range():
    assert qx.ranges(np.array([True, True, False, False, True, False, True])) == [[0, 1], [4, 4], [6, 6]]
    assert qx.ranges(np.array([False, False])) == []


def test_stale_values_are_held_from_the_last_good_sample():
    values = np.array([104.0, 80.0, 90.0, 104.0, 104.0, 20.0])
    assert qx.held(values, values > 100).tolist() == [80, 80, 90, 90, 90, 20]


def test_a_column_is_its_first_value_and_then_the_differences():
    assert qx.packed(np.array([310.2, 311.6, 305.0, 305.4])) == [310, 2, -7, 0]


@pytest.mark.parametrize(('text', 'seconds'), [('1:22.824', 82.824), ('59.5', 59.5), (None, None), ('', None)])
def test_official_times_are_read_as_seconds(text, seconds):
    assert qx.seconds(text) == (None if seconds is None else pytest.approx(seconds))


def test_the_sector_lines_are_where_the_largest_agreeing_group_of_laps_ends_its_sectors():
    ends = np.array([[1000, 2000], [1004, 2003], [998, 1996], [1070, 2070], [1071, 2068], [1002, 2090], [np.nan, 2000]])
    lines, agree = qx.sector_lines(ends)
    assert lines == [1000, 2000]
    assert agree.tolist() == [True, True, True, False, False, False, False]


def test_a_place_that_stands_still_or_jumps_is_wrong():
    t = np.arange(0, 20, 0.25)
    speed = np.full(len(t), 180.0)
    d = 50 * t
    assert not qx.misplaced(t, d, speed)
    frozen = np.where((t > 5) & (t < 6.5), 250, d)
    assert qx.misplaced(t, frozen, speed)
    assert not qx.misplaced(t, frozen, np.where((t > 5) & (t < 6.5), 0, speed))  # the car stopped
    assert qx.misplaced(t, d + np.where(t > 10, 90, 0), speed)
    assert not qx.misplaced(t, d + np.where(t > 10, 30, 0), speed)


def test_without_sector_times_there_are_no_sector_lines():
    lines, agree = qx.sector_lines(np.full((3, 2), np.nan))
    assert lines is None and not agree.any()


# number: (lap time, what is wrong with the feed)
LAPS = {1: (90.0, None), 2: (91.8, None), 3: (92.7, None), 4: (93.6, 'stale'), 5: (94.5, 'frozen'), 6: (95.4, 'early'),
        7: (96.3, 'gap'), 8: (97.2, None)}


def session(out, laps=LAPS, blank: tuple[int, ...] = (), no_sector_3: tuple[int, ...] = ()) -> None:
    """One qualifying lap per car round the test outline, all along the same line, each slower than the last."""
    folder, part = out / 'parquet', '2025-03.parquet'

    def write(table: str, rows: list[dict]) -> None:
        write_parquet([{**KEYS, **row} for row in rows], folder / table / part, int_columns=synthetic.INTS)

    base, xy = lap_on(outline(), 0.3, 1, 0.9)
    speed = np.hypot(*np.gradient(xy / 10, base, axis=0).T) * 3.6
    car, location, timing = [], [], []
    for number, (duration, fault) in laps.items():
        t = base * duration / 90
        own = {'session_name': 'Qualifying', 'driver_number': number, 'lap_number': 5, 'lap_duration': duration,
               'lap_date_start': iso(START)}
        at = np.r_[-0.2, t, duration + 0.2]
        # A lap whose start is stamped 2 s early in the feed: its sectors end elsewhere on the track.
        on_lap = (at - 2) % duration if fault == 'early' else at
        where = np.c_[np.interp(on_lap, t, xy[:, 0]), np.interp(on_lap, t, xy[:, 1])]
        if fault == 'frozen':
            where[200:230] = where[200]
        for i, s in enumerate(at):
            stale = fault == 'stale' and 100 <= i < 110
            if not (fault == 'gap' and 100 <= i < 130):
                car.append({**own, 'date': iso(START + s), 'speed': float(np.interp(s, t, speed)),
                            'throttle': 104.0 if stale else 60.0, 'brake': 104.0 if stale else 0.0})
            location.append({**own, 'date': iso(START + s), 'x': float(where[i, 0]), 'y': float(where[i, 1])})
        timing.append({'driver_number': number, 'lap_number': 5, 'date_start': iso(START), 'lap_duration': duration,
                       'duration_sector_1': duration * 0.3, 'duration_sector_2': duration * 0.4,
                       'duration_sector_3': None if number in no_sector_3 else duration * 0.3,
                       'is_pit_out_lap': False})
    write('openf1_telemetry/car_data', car)
    write('openf1_telemetry/location', location)
    write('openf1/laps', timing)
    numbers = [*laps, 9]
    write('openf1/drivers', [{'driver_number': n, 'name_acronym': f'D{n}', 'full_name': f'Driver {n}',
                              'team_name': 'Red', 'team_colour': '3671C6'} for n in numbers])
    write('openf1/stints', [{'driver_number': n, 'stint_number': 1, 'lap_start': 1, 'lap_end': 9, 'compound': 'SOFT',
                             'tyre_age_at_start': 0} for n in numbers])
    write('openf1/race_control', [{'date': iso(300), 'category': 'Other', 'flag': None,
                                   'message': 'CAR 2 (D2) TIME 1:31.800 DELETED - TRACK LIMITS AT TURN 4 LAP 5'}])
    write('openf1/weather', [{'date': iso(0), 'rainfall': 0}])

    def text(value: float) -> str:
        return f'{int(value // 60)}:{value % 60:06.3f}'
    best = {n: laps[n][0] if n in laps else 99.0 for n in numbers}
    best[2] = 92.0  # the deleted lap is not the official one
    write('jolpica/qualifying', [
        {'driver_id': f'd{n}', 'driver_code': f'D{n}', 'driver_number': str(n), 'constructor_id': 'red', 'position': i,
         'q1': text(best[n] + 1), 'q2': None if n in blank else text(best[n]), 'q3': None}
        for i, n in enumerate(numbers, 1) if n != 8])


@pytest.fixture
def places(tmp_path, monkeypatch):
    data = synthetic.write(tmp_path / 'data')
    tracks, quali = tmp_path / 'tracks', tmp_path / 'quali'
    (tracks / 'past').mkdir(parents=True)
    (tracks / 'past' / 'ring.json').write_text(json.dumps({'slug': 'ring', 'points': outline().tolist()}))
    monkeypatch.setattr(qx, 'circuit_slugs', lambda: {'alpha': 'ring', 'beta': 'ring'})
    return data, tracks, quali


@pytest.fixture
def doc(places):
    data, tracks, quali = places
    session(data)
    qx.export(data, tracks, quali, seasons=[2025])
    return json.loads((quali / '2025-03.json').read_text())


def unpacked(lap: dict, column: str) -> np.ndarray:
    return np.cumsum(lap[column])


def test_a_session_file_names_its_race_track_and_licence(doc):
    assert (doc['season'], doc['round'], doc['name'], doc['circuit']) == (2025, 3, 'alpha GP', 'ring')
    assert doc['licence'] == 'CC BY-NC-SA 4.0' and 'OpenF1' in doc['source']
    assert doc['track'] == {'start': pytest.approx(0.3, abs=0.004), 'direction': 1}
    length = np.hypot(*np.diff(outline(), axis=0).T).sum()
    assert doc['length'] == pytest.approx(length, rel=0.01)
    # Sector 1 ends 30% into the lap time, sector 2 at 70%; the test lap is at 22.5% and 55% of its distance there.
    assert np.array(doc['sectors']) / doc['length'] == pytest.approx([0.225, 0.55], abs=0.005)


def test_the_laps_are_in_the_official_order_with_their_times_and_place_in_qualifying(doc):
    assert [lap['code'] for lap in doc['laps']] == ['D1', 'D2', 'D3', 'D4', 'D8']
    first = doc['laps'][0]
    assert first['time'] == 90.0 and first['sectors'] == [27.0, 36.0, 27.0]
    assert (first['position'], first['part'], first['official'], first['deleted']) == (1, 'Q2', None, False)
    assert (first['name'], first['team'], first['color'], first['number']) == ('Driver 1', 'Red', '#3671C6', 1)
    assert first['compound'] == 'SOFT'


def test_a_lap_that_is_not_the_official_best_says_so(doc):
    second = doc['laps'][1]
    assert (second['part'], second['official'], second['deleted']) == (None, 92.0, True)
    # Not in the official classification at all.
    last = doc['laps'][-1]
    assert (last['code'], last['position'], last['part'], last['official']) == ('D8', None, None, None)


def test_every_lap_runs_from_the_line_to_the_line_and_is_matched_by_position(doc):
    quarter = []
    for lap in doc['laps']:
        t, d = unpacked(lap, 't') / 100, unpacked(lap, 'd')
        assert (t[0], d[0]) == (0, 0)
        assert t[-1] == pytest.approx(lap['time'], abs=0.006) and d[-1] == doc['length']
        assert (np.diff(t) >= 0).all() and (np.diff(d) >= 0).all()
        assert len(t) == len(d) == len(lap['speed']) == len(lap['throttle']) == len(lap['brake'])
        quarter.append(np.interp(lap['time'] / 3, t, d))
    # Same line, same share of the lap time: the same place, whatever the lap time.
    assert quarter == pytest.approx([doc['length'] / 4] * len(quarter), abs=6)


def test_stale_samples_keep_their_place_and_are_listed(doc):
    lap = doc['laps'][3]
    (first, last), = lap['gaps']
    assert last - first == 9
    throttle = unpacked(lap, 'throttle')
    assert throttle.max() <= 100
    assert set(throttle[first:last + 1]) == {60}
    assert doc['laps'][0]['gaps'] == []


def test_a_lap_the_telemetry_cannot_place_is_left_out_with_the_reason(doc):
    assert doc['left_out'] == [
        {'code': 'D5', 'name': 'Driver 5', 'reason': 'position'}, {'code': 'D6', 'name': 'Driver 6', 'reason': 'sectors'},
        {'code': 'D7', 'name': 'Driver 7', 'reason': 'samples'}, {'code': 'D9', 'name': 'Driver 9', 'reason': 'none'}]


def test_a_lap_without_all_its_sector_times_is_left_out(places):
    data, tracks, quali = places
    session(data, no_sector_3=(1,))
    qx.export(data, tracks, quali, seasons=[2025])
    text = (quali / '2025-03.json').read_text()
    assert 'NaN' not in text  # not JSON: the page could not read the file
    doc = json.loads(text)
    assert [lap['code'] for lap in doc['laps']][:2] == ['D2', 'D3']
    assert {'code': 'D1', 'name': 'Driver 1', 'reason': 'sectors'} in doc['left_out']


def test_the_index_lists_the_sessions_and_those_without_telemetry(places):
    data, tracks, quali = places
    session(data)
    qx.export(data, tracks, quali, seasons=[2025])
    index = json.loads((quali / 'index.json').read_text())
    assert index['races'] == [{'season': 2025, 'round': 3, 'name': 'alpha GP', 'circuit': 'ring', 'date': '2025-03-30'}]
    assert [(r['round'], r['reason']) for r in index['left_out']] == [(1, 'telemetry'), (2, 'telemetry')]
    assert index['licence'] == 'CC BY-NC-SA 4.0'


def test_a_session_whose_laps_do_not_fit_the_outline_is_left_out(places):
    data, tracks, quali = places
    session(data)
    a = np.linspace(0, 2 * np.pi, 200)
    (tracks / 'past' / 'ring.json').write_text(json.dumps({'points': np.c_[900 * np.cos(a), 300 * np.sin(a)].tolist()}))
    qx.export(data, tracks, quali, seasons=[2025])
    index = json.loads((quali / 'index.json').read_text())
    assert index['races'] == [] and index['left_out'][-1]['reason'] == 'track'


def test_a_grid_step_of_one_metre_places_the_same_lap_as_the_default():
    from pitwall_model import telemetry
    t, xy = lap_on(outline(), 0.3, 1, 0.9)
    speed = np.hypot(*np.gradient(xy / 10, t, axis=0).T) * 3.6
    car = pd.DataFrame({'date': [iso(s) for s in t], 'speed': speed, 'throttle': 50.0, 'brake': 0.0})
    trace = telemetry.lap_trace(car, pd.DataFrame({'date': car['date'], 'x': xy[:, 0], 'y': xy[:, 1]}), iso(0), 90.0)
    fine, _ = telemetry.project(trace, telemetry.reference_grid(trace, 1.0))
    coarse, _ = telemetry.project(trace, telemetry.reference_grid(trace))
    assert np.abs(fine - trace['dist_m']).max() <= 1.0
    assert np.abs(fine - coarse).max() <= 5.0


def no_lap_for_driver_9(data) -> None:
    """Driver 9 has an official time but no lap in the timing data; this takes the official time away too."""
    path = data / 'parquet' / 'jolpica' / 'qualifying' / '2025-03.parquet'
    table, schema = pd.read_parquet(path), pq.read_schema(path)
    table.loc[table['driver_number'].astype(int) == 9, ['q1', 'q2', 'q3']] = None
    pq.write_table(pa.Table.from_pandas(table, schema=schema, preserve_index=False), path)


def test_one_session_is_written_and_every_other_line_stays(places):
    data, tracks, quali = places
    session(data)
    store(quali, races=[(2024, 5, 'x'), (2026, 1, 'x')], left_out=[(2025, 1, 'track')])
    before = stored(quali)
    qx.export(data, tracks, quali, [2025], only=(2025, 3), today=TWO_DAYS_AFTER)
    after = stored(quali)
    assert rounds(after['races']) == [(2024, 5), (2025, 3), (2026, 1)]
    assert [after['races'][0], after['races'][2]] == before['races'] and after['left_out'] == before['left_out']


def test_a_session_without_telemetry_is_not_out_yet_until_two_days_after_the_race(places):
    data, tracks, quali = places
    assert not (data / 'parquet' / 'openf1_telemetry').exists()
    with pytest.raises(NotOutYet):
        qx.export(data, tracks, quali, [2025], only=(2025, 3), today=DAY_AFTER)
    assert not list(quali.glob('*'))
    qx.export(data, tracks, quali, [2025], only=(2025, 3), today=TWO_DAYS_AFTER)
    assert stored(quali)['left_out'] == [{'season': 2025, 'round': 3, 'name': 'alpha GP', 'reason': 'telemetry'}]


def test_a_session_still_short_of_a_timed_drivers_lap_is_not_out_yet(places):
    data, tracks, quali = places
    session(data)
    with pytest.raises(NotOutYet, match='D9'):
        qx.export(data, tracks, quali, [2025], only=(2025, 3), today=DAY_AFTER)
    qx.export(data, tracks, quali, [2025], only=(2025, 3), today=TWO_DAYS_AFTER)
    assert {'code': 'D9', 'name': 'Driver 9', 'reason': 'none'} in json.loads(
        (quali / '2025-03.json').read_text())['left_out']


def test_a_driver_who_set_no_time_does_not_hold_the_session_up(places):
    data, tracks, quali = places
    session(data)
    no_lap_for_driver_9(data)
    qx.export(data, tracks, quali, [2025], only=(2025, 3), today=DAY_AFTER)
    assert rounds(stored(quali)['races']) == [(2025, 3)]


def test_main_ends_with_75_when_the_session_is_not_out_yet(places):
    data, tracks, quali = places
    args = ['--data', str(data), '--tracks', str(tracks), '--out', str(quali), '--season', '2025', '--round', '3']
    assert qx.main([*args, '--today', '2025-03-31']) == 75
    assert qx.main([*args, '--today', '2025-04-01']) == 0
