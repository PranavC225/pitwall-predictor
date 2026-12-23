import dataclasses

import numpy as np
import pytest

from pitwall_model import simulator

ONE_STOP = ((0, 'MEDIUM'), (25, 'HARD'))


def field(gap: float = 0.1, drivers: int = 20, **kw) -> simulator.Race:
    """Driver i is gap s a lap slower than driver i-1 and starts from slot i+1; teams of two."""
    return simulator.Race(laps=50, pace=90 + gap * np.arange(drivers), team=np.arange(drivers) // 2,
                          grid=np.arange(1, drivers + 1), plan=(ONE_STOP,) * drivers, **kw)


def test_the_same_seed_gives_the_same_race():
    race = field()
    a, b, c = simulator.simulate(race, 200, 1), simulator.simulate(race, 200, 1), simulator.simulate(race, 200, 2)
    assert np.array_equal(a.position, b.position) and not np.array_equal(a.position, c.position)
    assert sorted(a.position[0]) == list(range(1, 21))


def test_a_bigger_pace_edge_wins_more():
    close, clear = field(gap=0.02), field(gap=0.3)
    assert simulator.simulate(clear, 1000, 0).p_win()[0] > simulator.simulate(close, 1000, 0).p_win()[0] + 0.2
    got = simulator.simulate(clear, 1000, 0)
    assert got.p_win().sum() == pytest.approx(1.0) and got.p_podium().sum() == pytest.approx(3.0)


def test_retirements_match_the_hazard():
    race = field(dnf_hazard=0.004, sc_hazard=0.0)
    got = simulator.simulate(race, 2000, 0)
    assert (~got.classified).mean() == pytest.approx(1 - (1 - 0.004) ** 50, abs=0.01)
    assert got.position[~got.classified].min() > got.position[got.classified].max() - 20


def test_hard_overtaking_keeps_the_grid_order():
    # The fastest car starts last; it gets through easily only where passing is easy.
    # No stops and a calm first lap, so only overtaking moves it.
    race = dataclasses.replace(field(gap=0.0), pace=np.r_[90.0 * np.ones(19), 89.0], plan=(((0, 'HARD'),),) * 20,
                               grid=np.r_[np.arange(1, 20), 20], lap1_sd=0.1, sc_hazard=0.0, dnf_hazard=0.0)
    easy = simulator.simulate(dataclasses.replace(race, pass_scale=0.05), 1000, 0)
    hard = simulator.simulate(dataclasses.replace(race, pass_scale=10.0), 1000, 0)
    assert easy.position[:, 19].mean() < 3 and hard.position[:, 19].mean() > easy.position[:, 19].mean() + 4


def test_stops_follow_the_plan_and_safety_cars_follow_their_chance():
    calm = simulator.simulate(field(sc_hazard=0.0, dnf_hazard=0.0), 500, 0)
    assert (calm.stops == 1).all() and (calm.neutral == 0).all()
    busy = simulator.simulate(field(sc_hazard=0.05, dnf_hazard=0.0), 500, 0)
    assert 1.0 < busy.neutral.mean() < 3.0


def test_rain_sends_every_car_to_intermediates_and_favours_the_better_wet_driver():
    # Equal pace; the car from slot 10 is the best in the wet. No planned stops, so every stop is for rain.
    wet_skill = np.full(20, 0.7)
    wet_skill[9] = 0.97
    race = dataclasses.replace(field(gap=0.0), plan=(((0, 'MEDIUM'),),) * 20, wet_skill=wet_skill,
                               sc_hazard=0.0, dnf_hazard=0.0)
    dry = simulator.simulate(race, 1000, 0)
    wet = simulator.simulate(dataclasses.replace(race, rain_prob=1.0), 1000, 0)
    assert (dry.stops == 0).all() and (wet.stops == 1).all()
    assert wet.p_win()[9] > dry.p_win()[9] + 0.2


def test_settings_share_their_random_draws():
    # Wet skill only counts in the rain, so with no rain it changes nothing, draw for draw.
    race = field(rain_prob=0.0)
    better = dataclasses.replace(race, wet_skill=np.linspace(0.7, 0.97, 20))
    assert np.array_equal(simulator.simulate(race, 300, 4).position, simulator.simulate(better, 300, 4).position)


def test_a_safety_car_closes_the_field_up_in_running_order():
    before = np.array([[0.0, 5.0, 12.0, np.inf]])
    tentative = before + 130.0
    pace = np.full((1, 4), 90.0)
    got = simulator._resolve(before, tentative, pace, np.array([True]), field(), np.random.default_rng(0))
    assert got[0, :3] == pytest.approx([130.0, 130.5, 131.0]) and np.isinf(got[0, 3])


def test_a_car_behind_one_in_the_pits_still_queues_behind_the_car_ahead_of_it():
    # Running order A, B, C. A stops (22 s), B and C go by it freely, but C, no faster than B, must queue behind B
    # even though its lap would have put it 0.3 s ahead.
    before = np.array([[100.0, 100.5, 101.0]])
    tentative = np.array([[100.0 + 90.0 + 22.0, 190.5, 190.2]])
    pace = np.full((1, 3), 90.0)
    got = simulator._resolve(before, tentative, pace, np.array([False]), field(), np.random.default_rng(0))
    assert got[0] == pytest.approx([212.0, 190.5, 190.5 + field().min_gap])
