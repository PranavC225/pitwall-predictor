import numpy as np
import pandas as pd
import pytest

from pitwall_model import race_pace

START = pd.Timestamp('2025-06-01T13:00:00+00:00')
LAP_S = 92.0
TRUTH = {'wear': {'MEDIUM': 0.08, 'HARD': 0.04}, 'offset_hard': 0.3, 'fuel': -0.06}


def race(drivers: int = 10, laps: int = 40, stops: bool = True, seed: int = 0, same_stops: bool = False):
    """A dry race: driver d is 0.2 s a lap slower than driver d-1 and stops on lap 14 + d, odd drivers going from
    mediums to hards, even ones the other way (stops False: one stint of mediums each). A safety car from lap 30
    to 32 makes those laps 20 s slower. same_stops: everyone goes mediums to hards, stopping on lap 20 or 21."""
    rng = np.random.default_rng(seed)
    lap_rows, stint_rows, pit_rows = [], [], []
    for d in range(1, drivers + 1):
        pit_lap = (20 + d % 2 if same_stops else 14 + d) if stops else None
        first, second = ('MEDIUM', 'HARD') if d % 2 or same_stops else ('HARD', 'MEDIUM')
        stints = [(1, 1, pit_lap, first), (2, pit_lap + 1, laps, second)] if pit_lap else [(1, 1, laps, 'MEDIUM')]
        for number, first, last, compound in stints:
            stint_rows.append({'driver_number': d, 'stint_number': number, 'lap_start': first, 'lap_end': last,
                               'compound': compound, 'tyre_age_at_start': 0})
            for n in range(first, last + 1):
                t = (90 + 0.2 * d + TRUTH['wear'][compound] * (n - first) + TRUTH['fuel'] * n
                     + (TRUTH['offset_hard'] if compound == 'HARD' else 0) + rng.normal(0, 0.05))
                if 30 <= n <= 32:
                    t += 20
                lap_rows.append({'driver_number': d, 'lap_number': n, 'lap_duration': t,
                                 'date_start': (START + pd.Timedelta(seconds=(n - 1) * LAP_S + d)).isoformat(),
                                 'is_pit_out_lap': bool(pit_lap) and n == pit_lap + 1})
        if pit_lap:
            pit_rows.append({'driver_number': d, 'lap_number': pit_lap})
    control = pd.DataFrame([
        {'date': (START + pd.Timedelta(seconds=29 * LAP_S + 20)).isoformat(), 'category': 'SafetyCar', 'flag': None,
         'message': 'SAFETY CAR DEPLOYED'},
        {'date': (START + pd.Timedelta(seconds=31 * LAP_S + 20)).isoformat(), 'category': 'SafetyCar', 'flag': None,
         'message': 'SAFETY CAR IN THIS LAP'}])
    pits = pd.DataFrame(pit_rows, columns=['driver_number', 'lap_number'])
    return pd.DataFrame(lap_rows), pd.DataFrame(stint_rows), pits, control


NO_RAIN = pd.Series([], dtype='datetime64[ns, UTC]')


def test_neutralised_windows_cover_safety_car_vsc_and_red_flag():
    at = [START + pd.Timedelta(minutes=m) for m in (0, 5, 10, 12, 20, 30)]
    control = pd.DataFrame({'date': [a.isoformat() for a in at], 'flag': [None, None, None, None, 'RED', None],
                            'message': ['SAFETY CAR DEPLOYED', 'SAFETY CAR IN THIS LAP', 'VSC DEPLOYED', 'VSC ENDING',
                                        'RED FLAG', 'VIRTUAL SAFETY CAR DEPLOYED']})
    windows = race_pace.neutralised(control, typical_lap_s=100.0)
    assert windows[0] == (at[0], at[1] + pd.Timedelta(seconds=200))
    assert windows[1] == (at[2], at[3] + pd.Timedelta(seconds=100))
    assert windows[2] == (at[4], at[4] + pd.Timedelta(seconds=200))
    assert windows[3][0] == at[5] and windows[3][1].year > 2100  # still open when the messages end


def test_laps_are_left_out_for_the_first_reason_that_applies():
    laps, stints, pits, control = race()
    laps.loc[(laps['driver_number'] == 3) & (laps['lap_number'] == 10), 'lap_duration'] += 9.0
    rain = pd.Series([START + pd.Timedelta(seconds=37 * LAP_S)])  # rain as lap 38 starts
    got = race_pace.label_laps(laps, stints, pits, control, rain).set_index(['driver_number', 'lap_number'])
    assert got.loc[(1, 1), 'reason'] == 'lap_1'
    assert got.loc[(1, 15), 'reason'] == 'pit' and got.loc[(1, 16), 'reason'] == 'pit'
    assert {got.loc[(1, n), 'reason'] for n in range(30, 34)} == {'neutralised'}
    assert got.loc[(1, 38), 'reason'] == 'wet' and got.loc[(1, 39), 'reason'] == 'wet'
    assert got.loc[(3, 10), 'reason'] == 'slow'
    assert pd.isna(got.loc[(1, 10), 'reason'])
    assert got.loc[(1, 25), 'age'] == 9 and got.loc[(1, 25), 'compound'] == 'HARD'


def test_the_fit_recovers_pace_wear_offset_and_fuel():
    laps, stints, pits, control = race()
    labelled = race_pace.label_laps(laps, stints, pits, control, NO_RAIN)
    params, keep = race_pace.fit_race(labelled[labelled['reason'].isna()])
    assert params['wear']['MEDIUM'] == pytest.approx(0.08, abs=0.01)
    assert params['wear']['HARD'] == pytest.approx(0.04, abs=0.01)
    assert params['offset']['HARD'] - params['offset']['MEDIUM'] == pytest.approx(0.3, abs=0.05)
    assert params['fuel'] == pytest.approx(-0.06, abs=0.01)
    assert params['pace'][5.0] - params['pace'][1.0] == pytest.approx(0.8, abs=0.03)
    assert keep.mean() > 0.95


def test_one_stint_each_holds_fuel_at_the_prior():
    laps, stints, pits, control = race(stops=False)
    got = race_pace._race(laps, stints, pits, control, NO_RAIN)
    assert got is not None
    summary, drivers = got
    assert summary['fuel_fixed'] and summary['fuel_s_per_lap'] == race_pace.FUEL_PRIOR
    assert summary['fuel_from'] == 'prior'
    held, _ = race_pace._race(laps, stints, pits, control, NO_RAIN, fuel=-0.07)
    assert held['fuel_from'] == 'circuit' and held['fuel_s_per_lap'] == -0.07
    assert summary['wear_MEDIUM'] == pytest.approx(0.08, abs=0.01)  # the prior equals the true fuel slope here
    assert len(drivers) == 10 and min(d['pace_pct'] for d in drivers) == 0.0


def unlinked_race():
    """One stint each, drivers 8-10 on hards: no driver ran both compounds, as at Spa 2025."""
    laps, stints, pits, control = race(stops=False)
    stints.loc[stints['driver_number'] >= 8, 'compound'] = 'HARD'
    return laps, stints, pits, control


def test_a_compound_no_driver_links_to_the_reference_is_left_out():
    laps, stints, pits, control = unlinked_race()
    got = race_pace.label_laps(laps, stints, pits, control, NO_RAIN)
    assert (got['reason'] == 'unlinked_compound').sum() > race_pace.MIN_COMPOUND_LAPS
    assert not (got['reason'].isna() & (got['compound'] == 'HARD')).any()
    summary, drivers = race_pace._race(laps, stints, pits, control, NO_RAIN)
    assert summary['out_unlinked_compound'] > race_pace.MIN_COMPOUND_LAPS
    assert len(drivers) == 7 and max(d['pace_pct'] for d in drivers) < 2


def test_the_fit_refuses_laps_that_cannot_separate_driver_pace_from_compound_offset():
    laps, stints, pits, control = unlinked_race()
    got = race_pace.label_laps(laps, stints, pits, control, NO_RAIN)
    with pytest.raises(ValueError, match='rank'):
        race_pace.fit_race(got[got['reason'].isna() | (got['reason'] == 'unlinked_compound')])


def test_stops_on_the_same_laps_hold_fuel_and_keep_wear_close():
    laps, stints, pits, control = race(same_stops=True)
    clean = race_pace.label_laps(laps, stints, pits, control, NO_RAIN).query('reason.isna()')
    columns = [(clean['driver_number'] == d).to_numpy(float) for d in sorted(clean['driver_number'].unique())]
    columns += [(clean['compound'] == 'HARD').to_numpy(float)]
    columns += [((clean['compound'] == c) * clean['age']).to_numpy(float) for c in ('HARD', 'MEDIUM')]
    assert race_pace.lap_vif(columns, clean['lap_number'].to_numpy(float)) > race_pace.MAX_LAP_VIF
    params, _ = race_pace.fit_race(clean)
    assert params['fuel_fixed'] and params['fuel'] == race_pace.FUEL_PRIOR
    assert params['wear']['MEDIUM'] == pytest.approx(0.08, abs=0.01)
    assert params['wear']['HARD'] == pytest.approx(0.04, abs=0.01)


def test_circuit_fuel_takes_the_circuits_other_fitted_races_of_the_era():
    fitted = pd.DataFrame({'race_id': ['2023-01-x', '2024-01-x', '2025-01-x', '2026-01-x', '2024-02-y'],
                           'circuit_id': ['x', 'x', 'x', 'x', 'y'], 'season': [2023, 2024, 2025, 2026, 2024],
                           'fuel_s_per_lap': [-0.08, -0.09, -0.06, -0.01, -0.03],
                           'fuel_fitted': [True, True, False, True, True]})
    assert race_pace.circuit_fuel('2025-01-x', fitted) == pytest.approx(-0.085)  # not itself, not 2026's era
    assert race_pace.circuit_fuel('2024-02-y', fitted) is None
