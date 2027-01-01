"""The 2027 races are shorter (290 km, not 305): their lap counts come from the calendar."""
import json

import pandas as pd
import pytest

from pitwall_model import sim_inputs

from .test_replay_export import SEASON, TARGET, season_data


def setup(season: int, race_laps: dict[tuple[int, str], int], race_id: str = 'new', circuit: str | None = None,
          run: dict[str, tuple[int, str, int]] | None = None):
    """The settings of a race after the test season. `run`: races to add to the facts (season, circuit, laps)."""
    race = SEASON.iloc[TARGET].to_dict() | {'race_id': race_id, 'season': season}
    race['circuit_id'] = circuit or race['circuit_id']
    rows = pd.DataFrame({**race, 'driver_id': list('abcdef'), 'constructor_id': list('RRBBGG'), 'grid': range(1, 7),
                         'quali_gap_pct': [0, 0.1, 0.4, 0.5, 0.9, 1.2],
                         'team_quali_gap_pct': [0, 0, 0.4, 0.4, 0.9, 0.9]})
    data = season_data(pd.Series(False, index=SEASON['race_id']))
    data.race_laps = race_laps
    for key, (year, where, laps) in (run or {}).items():
        date = race['date'] - pd.Timedelta(days=365 * (season - year))
        row = data.facts.iloc[[0]].assign(race_id=key, season=year, circuit_id=where, laps=laps, date=date)
        data.facts = pd.concat([data.facts, row], ignore_index=True)
    return sim_inputs.setup(data, rows, 'post_quali')


CIRCUIT = SEASON.iloc[TARGET]['circuit_id']


def test_a_race_runs_over_its_calendars_laps_at_the_usual_rates_per_lap():
    usual, short = setup(2025, {}), setup(2025, {(2025, CIRCUIT): 54})
    assert usual.race.laps == 57 and short.race.laps == 54
    # The rates were measured over full-length races, so a shorter race has fewer retirements and safety cars.
    assert short.race.sc_hazard == usual.race.sc_hazard
    assert short.race.dnf_hazard.tolist() == usual.race.dnf_hazard.tolist()
    # The stops move with the distance.
    last = [max(plan[-1][0] for plan in s.plans) for s in (usual, short)]
    assert last[1] == pytest.approx(last[0] * 54 / 57, abs=1)


def test_a_first_visits_own_short_race_does_not_become_the_usual_distance():
    calendar = {(2027, 'portimao'): 63}
    before = setup(2027, calendar, 'por27', 'portimao')
    after = setup(2027, calendar, 'por27', 'portimao', {'por27': (2027, 'portimao', 63)})
    next_year = setup(2028, calendar | {(2028, 'portimao'): 63}, 'por28', 'portimao', {'por27': (2027, 'portimao', 63)})
    assert before.race.laps == after.race.laps == next_year.race.laps == 63
    # The rates per lap stay those of the full 66 laps once the race has been run.
    assert after.race.sc_hazard == before.race.sc_hazard
    for later in (after, next_year):  # next year's safety car rate also counts this race's own, so it may move
        assert later.race.dnf_hazard.tolist() == before.race.dnf_hazard.tolist()


def test_another_season_or_circuit_keeps_the_laps_of_earlier_races():
    assert setup(2024, {(2027, CIRCUIT): 54, (2024, 'elsewhere'): 50}).race.laps == 57


def test_the_2027_calendar_gives_every_race_its_laps():
    laps = sim_inputs.calendar_laps()
    assert len([key for key in laps if key[0] == 2027]) == 24
    assert laps[2027, 'bahrain'] == 54 and laps[2027, 'monaco'] == 78
    assert json.dumps(list(laps.values()))  # plain integers, which the settings files need
