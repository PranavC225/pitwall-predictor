import numpy as np
import pandas as pd
import pytest

from pitwall_model import sim_inputs, simulator

from .test_race_pace import race

EMPTY = pd.DataFrame()


def data_with(facts: pd.DataFrame | None = None, driver_rows: pd.DataFrame | None = None) -> sim_inputs.Data:
    return sim_inputs.Data(facts=facts if facts is not None else EMPTY, fits=EMPTY, teams=EMPTY, driver_gaps=EMPTY,
                           quali=EMPTY, results=EMPTY, track_corr=EMPTY, team_rows=EMPTY,
                           driver_rows=driver_rows if driver_rows is not None else EMPTY)


def test_race_facts_count_stops_strategies_pit_loss_and_safety_cars():
    laps, stints, pits, control = race()
    # In-lap 12 s and out-lap 10 s slower: a 22 s stop. Stops fall on laps 15 to 24, the safety car on 30 to 32.
    stop = laps.set_index(['driver_number', 'lap_number']).index
    in_lap = stop.isin(list(pits[['driver_number', 'lap_number']].itertuples(index=False, name=None)))
    laps.loc[in_lap, 'lap_duration'] += 12.0
    laps.loc[laps['is_pit_out_lap'], 'lap_duration'] += 10.0
    drivers = np.arange(1, 11)
    position = drivers.copy()
    position[[0, 1]] = [2, 1]  # drivers 1 and 2 swap
    results = pd.DataFrame({'driver_number': drivers, 'started': True, 'classified': drivers != 10, 'grid': drivers,
                            'position': position})
    facts = sim_inputs._facts(laps, stints, pits, control, results)
    assert facts['laps'] == 40 and facts['neutral'] == 1
    assert facts['pit_loss'] == pytest.approx(22.0, abs=1.0)
    assert facts['stops'] == 1.0 and facts['dnf'] == 1 and facts['starters'] == 10
    assert facts['position_change'] == pytest.approx(2 / 9)
    plans = facts['plans'].split(';')
    assert len(plans) == 9  # classified finishers only
    assert plans[:2] == ['MEDIUM-HARD@0.375', 'HARD-MEDIUM@0.400']  # driver d stops on lap 14 + d of 40


def test_strategies_parse_finishers_plans_and_fall_back_to_all_circuits():
    facts = pd.DataFrame({'circuit_id': ['monza', 'spa'],
                          'date': pd.to_datetime(['2024-09-01', '2024-07-28']),
                          'plans': ['MEDIUM-HARD@0.400;SOFT-HARD-HARD@0.200,0.560', 'MEDIUM@']})
    data = data_with(facts)
    monza = sim_inputs.strategies(data, 'monza', pd.Timestamp('2025-09-01'), 50)
    assert monza == (((0, 'MEDIUM'), (20, 'HARD')), ((0, 'SOFT'), (10, 'HARD'), (28, 'HARD')))
    assert len(sim_inputs.strategies(data, 'vegas', pd.Timestamp('2025-11-20'), 50)) == 3
    # Monza's own race is not before its date, so only Spa's (no stop) is left.
    assert sim_inputs.strategies(data, 'monza', pd.Timestamp('2024-09-01'), 50) == (((0, 'MEDIUM'),),)
    assert sim_inputs.strategies(data, 'monza', pd.Timestamp('2024-01-01'), 60) == (((0, 'MEDIUM'), (27, 'HARD')),)


def test_the_driver_map_recovers_the_weights_and_a_drivers_own_sd():
    rng = np.random.default_rng(0)
    rows = []
    for r in range(60):
        for team in range(5):
            rolled, quali = rng.normal(0, 0.3, 2), rng.normal(0, 0.3, 2)
            gap = 1.0 * rolled + 0.5 * quali + rng.normal(0, 0.1, 2)
            for k in range(2):
                rows.append({'race_id': f'r{r}', 'date': pd.Timestamp('2024-01-01') + pd.Timedelta(days=r),
                             'driver_id': f'd{team}{k}', 'constructor_id': f't{team}', 'gap': gap[k] - gap.min(),
                             'rolled': rolled[k], 'quali': quali[k]})
    data = data_with(driver_rows=pd.DataFrame(rows))
    beta, sd = sim_inputs.driver_map(data, pd.Timestamp('2025-01-01'), with_quali=True)
    assert beta == pytest.approx([1.0, 0.5], abs=0.05)
    assert sd == pytest.approx(0.1, abs=0.015)
    beta, _ = sim_inputs.driver_map(data, pd.Timestamp('2024-01-04'), with_quali=True)
    assert list(beta) == [1.0, 0.0]  # 30 rows before the date, under MIN_FIT_ROWS: the default


def test_each_batch_draws_strategies_from_the_pool_and_a_grid_before_qualifying():
    d = 6
    race_ = simulator.Race(laps=30, pace=90 + 0.1 * np.arange(d), team=np.arange(d) // 2, grid=np.arange(1, d + 1),
                           plan=(((0, 'MEDIUM'), (15, 'HARD')),) * d, sc_hazard=0.0, dnf_hazard=0.0)
    plans = (((0, 'MEDIUM'), (15, 'HARD')), ((0, 'SOFT'), (10, 'MEDIUM'), (20, 'HARD')))
    known = sim_inputs.run(sim_inputs.Setup(race_, None, plans), 200, seed=1)
    assert known.position.shape == (200, d) and set(np.unique(known.stops)) == {1, 2}
    assert (known.grid == np.arange(1, d + 1)).all()
    drawn = sim_inputs.run(sim_inputs.Setup(race_, np.zeros(d), plans), 200, seed=1)
    assert len({tuple(g) for g in drawn.grid}) > 1
