"""The 2027 races are shorter (290 km, not 305): their lap counts come from the calendar."""
import json

import pandas as pd
import pytest

from pitwall_model import sim_inputs

from .test_replay_export import SEASON, TARGET, season_data


def setup(season: int, race_laps: dict[tuple[int, str], int]):
    race = SEASON.iloc[TARGET].to_dict() | {'race_id': 'new', 'season': season}
    rows = pd.DataFrame({**race, 'driver_id': list('abcdef'), 'constructor_id': list('RRBBGG'), 'grid': range(1, 7),
                         'quali_gap_pct': [0, 0.1, 0.4, 0.5, 0.9, 1.2],
                         'team_quali_gap_pct': [0, 0, 0.4, 0.4, 0.9, 0.9]})
    data = season_data(pd.Series(False, index=SEASON['race_id']))
    data.race_laps = race_laps
    return sim_inputs.setup(data, rows, 'post_quali')


CIRCUIT = SEASON.iloc[TARGET]['circuit_id']


def test_a_race_runs_over_its_calendars_laps_at_the_usual_rates_per_lap():
    usual, short = setup(2024, {}), setup(2024, {(2024, CIRCUIT): 54})
    assert usual.race.laps == 57 and short.race.laps == 54
    # The rates were measured over full-length races, so a shorter race has fewer retirements and safety cars.
    assert short.race.sc_hazard == usual.race.sc_hazard
    assert short.race.dnf_hazard.tolist() == usual.race.dnf_hazard.tolist()
    # The stops move with the distance.
    last = [max(plan[-1][0] for plan in s.plans) for s in (usual, short)]
    assert last[1] == pytest.approx(last[0] * 54 / 57, abs=1)


def test_another_season_or_circuit_keeps_the_laps_of_earlier_races():
    assert setup(2024, {(2027, CIRCUIT): 54, (2024, 'elsewhere'): 50}).race.laps == 57


def test_the_2027_calendar_gives_every_race_its_laps():
    laps = sim_inputs.calendar_laps()
    assert len([key for key in laps if key[0] == 2027]) == 24
    assert laps[2027, 'bahrain'] == 54 and laps[2027, 'monaco'] == 78
    assert json.dumps(list(laps.values()))  # plain integers, which the settings files need
