from pitwall_laps.summary import summarize_laps

from .fakes import DRIVERS, LAPS


def test_one_row_per_driver_fastest_first():
    rows = summarize_laps(LAPS, DRIVERS)
    assert [r['driver_code'] for r in rows] == ['AAA', 'BBB']


def test_counts_and_times():
    alpha = summarize_laps(LAPS, DRIVERS)[0]
    assert alpha['laps_recorded'] == 4
    assert alpha['timed_laps'] == 3  # the first lap has no time
    assert alpha['pit_out_laps'] == 1
    assert alpha['best_lap_s'] == 91.0
    # Median leaves out the untimed lap and the pit-out lap: median(92.5, 91.0)
    assert alpha['median_lap_s'] == 91.75


def test_driver_without_timed_laps_goes_last():
    laps = LAPS + [{'driver_number': 3, 'lap_number': 1, 'lap_duration': None}]
    rows = summarize_laps(laps, DRIVERS)
    assert rows[-1]['driver_number'] == 3
    assert rows[-1]['best_lap_s'] is None
    assert rows[-1]['median_lap_s'] is None
    assert rows[-1]['driver_code'] is None  # not in the driver list


def test_bad_values_are_ignored():
    laps = [
        {'driver_number': 1, 'lap_duration': 'fast'},
        {'driver_number': 1, 'lap_duration': -5},
        {'driver_number': 1, 'lap_duration': True},
        {'driver_number': None, 'lap_duration': 90.0},
        {'driver_number': 1, 'lap_duration': 95.0},
    ]
    rows = summarize_laps(laps, [])
    assert len(rows) == 1
    assert rows[0]['laps_recorded'] == 4
    assert rows[0]['timed_laps'] == 1
    assert rows[0]['best_lap_s'] == 95.0


def test_no_laps_no_rows():
    assert summarize_laps([], DRIVERS) == []
