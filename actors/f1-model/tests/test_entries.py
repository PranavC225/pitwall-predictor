"""Per-race line-ups: the weekend's entry list from OpenF1, reserves, and the line-up rule both contracts share.
The real-data test replays 2026 round 19 (Mexico City), where Ryo Hirakawa drove for Haas in place of Ocon."""

import copy
import io
import json
import os
from pathlib import Path

import pandas as pd
import pytest

from pitwall_model import entries, features, publish, results

DOCS = Path(os.environ.get('PITWALL_DOCS', '../../docs'))
DATA = Path(os.environ.get('PITWALL_DATA', 'data'))
LINEUP = pd.DataFrame({'driver_id': ['d1', 'd2', 'd3', 'd4'], 'driver_code': ['DAA', 'DBB', 'DCC', 'DDD'],
                       'driver_number': [1, 2, 3, 4], 'constructor_id': ['red', 'red', 'blue', 'blue'],
                       'team': ['Red', 'Red', 'Blue', 'Blue'],
                       'full_name': ['Ada Aa', 'Bo Bb', 'Cy Cc', 'Di Dd']})
TEAMS = entries.teams(LINEUP)
RACE_ID = '2027-05-alpha'
RES = {'driver_code': 'RES', 'full_name': 'Rae Serve', 'team': 'Blue', 'driver_number': 45}


def write_openf1(out: Path, sessions: dict[str, list[tuple[int, str, str]]]) -> Path:
    """OpenF1 sessions and drivers for RACE_ID: session name -> [(number, acronym, team_name)]."""
    session_rows, driver_rows = [], []
    for key, (name, drivers) in enumerate(sessions.items(), start=100):
        session_rows.append({'race_id': RACE_ID, 'session_key': key, 'session_name': name})
        for number, code, team in drivers:
            first, last = ('Rae', 'Serve') if code == 'RES' else (code.title(), 'Driver')
            driver_rows.append({'race_id': RACE_ID, 'session_key': key, 'driver_number': number, 'name_acronym': code,
                                'first_name': first, 'last_name': last, 'full_name': f'{first} {last.upper()}',
                                'team_name': team})
    for table, rows in (('sessions', session_rows), ('drivers', driver_rows)):
        folder = out / 'parquet' / 'openf1' / table
        folder.mkdir(parents=True, exist_ok=True)
        pd.DataFrame(rows).to_parquet(folder / '2027-05.parquet', index=False)
    return out


REGULAR = [(11, 'DAA', 'Red Racing'), (12, 'DBB', 'Red Racing'), (13, 'DCC', 'Blue Team'), (14, 'DDD', 'Blue Team')]
WITH_RESERVE = REGULAR[:3] + [(45, 'RES', 'Blue Team')]


def test_the_season_line_up_passes():
    assert entries.lineup_errors(['DAA', 'DBB', 'DCC', 'DDD'], [], TEAMS, 3) == []


def test_a_reserve_may_take_a_seat_of_his_team():
    assert entries.lineup_errors(['DAA', 'DBB', 'DCC', 'RES'], [RES], TEAMS, 3) == []
    assert entries.reserve_errors([RES], {'DAA', 'DBB', 'DCC', 'RES'}, TEAMS, 3) == []


@pytest.mark.parametrize('codes,reserves,expected', [
    (['DAA', 'DBB', 'DCC'], [], 'Blue has 1 drivers (DCC), not 2; missing: DDD'),
    (['DAA', 'DBB', 'DCC', 'XYZ'], [], 'neither on the line-up nor in reserves: XYZ'),
    (['DAA', 'DBB', 'DCC', 'DDD', 'RES'], [RES], 'Blue has 3 drivers'),
    (['DAA', 'DAA', 'DCC', 'DDD'], [], 'drivers repeated: DAA'),
    (['DAA', 'RES', 'DCC', 'DDD'], [RES], 'Red has 1 drivers'),  # a reserve counts for the team he is given
])
def test_the_line_up_rule_catches(codes, reserves, expected):
    errors = entries.lineup_errors(codes, reserves, TEAMS, 3)
    assert any(expected in e for e in errors), errors


@pytest.mark.parametrize('reserve,used,expected', [
    (RES, {'DAA'}, 'listed but drives in no list'),
    (RES | {'driver_code': 'DDD'}, {'DDD'}, 'is on the season line-up'),
    (RES | {'team': 'Green'}, {'RES'}, "team 'Green' is not on the line-up"),
])
def test_a_bad_reserve_entry_is_caught(reserve, used, expected):
    assert any(expected in e for e in entries.reserve_errors([reserve], used, TEAMS, 3))


def moved(code: str, team: str, number: int) -> dict:
    name = LINEUP.set_index('driver_code').loc[code, 'full_name']
    return {'driver_code': code, 'full_name': name, 'team': team, 'driver_number': number}


SWAP = [moved('DBB', 'Blue', 12), moved('DCC', 'Red', 13)]


def test_a_line_up_driver_may_drive_for_another_team():
    codes = ['DAA', 'DBB', 'DCC', 'DDD']
    assert entries.lineup_errors(codes, SWAP, TEAMS, 3) == []
    assert entries.reserve_errors(SWAP, set(codes), TEAMS, 3) == []
    # One of the two alone leaves three drivers in one team and one in the other; the one who moved is not missing.
    assert entries.lineup_errors(codes, SWAP[:1], TEAMS, 3) == [
        'rule 3: Blue has 3 drivers (DBB, DCC, DDD), not 2', 'rule 3: Red has 1 drivers (DAA), not 2']


# OpenF1's name for a team is the line-up's, or one only OpenF1 uses ('Blue Team').
@pytest.mark.parametrize('red,blue', [('Red', 'Blue'), ('Red', 'Blue Team'), ('Red Racing', 'Blue')])
def test_two_drivers_who_swap_teams_are_entered_for_the_new_ones(tmp_path, red, blue):
    drivers = [(11, 'DAA', red), (12, 'DBB', blue), (13, 'DCC', red), (14, 'DDD', blue)]
    out = write_openf1(tmp_path, {'Qualifying': drivers})
    entered, reserves, note = entries.entry_list(out, RACE_ID, 'post_quali', LINEUP, {})
    assert reserves == SWAP
    assert entered['driver_id'].tolist() == ['d1', 'd2', 'd3', 'd4']
    assert entered['constructor_id'].tolist() == ['red', 'blue', 'red', 'blue']
    assert note == ('entry list from OpenF1 (Qualifying); not in the season team: DBB (Bo Bb, Blue), '
                    'DCC (Cy Cc, Red)')


def test_a_reserve_takes_the_seat_of_a_driver_who_moved(tmp_path):
    # DCC moves to Red in place of DBB, who is out; RES drives DCC's car.
    drivers = [(11, 'DAA', 'Red'), (13, 'DCC', 'Red'), (45, 'RES', 'Blue'), (14, 'DDD', 'Blue')]
    out = write_openf1(tmp_path, {'Qualifying': drivers})
    entered, reserves, note = entries.entry_list(out, RACE_ID, 'post_quali', LINEUP, {})
    assert reserves == [SWAP[1], RES]
    assert entered['constructor_id'].tolist() == ['red', 'red', 'blue', 'blue']
    assert note.endswith('(Qualifying); reserves: RES (Rae Serve, Blue); not in the season team: DCC (Cy Cc, Red)')
    codes = entered['driver_code'].tolist()
    assert entries.lineup_errors(codes, reserves, TEAMS, 3) + entries.reserve_errors(reserves, set(codes), TEAMS, 3) == []


def test_a_line_up_driver_without_an_openf1_team_keeps_his_own(tmp_path):
    drivers = [(11, 'DAA', 'Red'), (12, 'DBB', 'Red'), (13, 'DCC', 'Blue'), (14, 'DDD', None)]
    out = write_openf1(tmp_path, {'Qualifying': drivers})
    entered, reserves, _ = entries.entry_list(out, RACE_ID, 'post_quali', LINEUP, {})
    assert reserves == [] and entered['constructor_id'].tolist() == ['red', 'red', 'blue', 'blue']


def test_two_team_names_nobody_can_tell_apart_stop(tmp_path):
    # Both teams have a new name and two drivers swapped: nothing says which name is which team.
    drivers = [(11, 'DAA', 'X'), (12, 'DBB', 'Y'), (13, 'DCC', 'X'), (14, 'DDD', 'Y')]
    out = write_openf1(tmp_path, {'Qualifying': drivers})
    with pytest.raises(ValueError, match="OpenF1's team 'X' is not a line-up team, and its drivers DAA, DCC"):
        entries.entry_list(out, RACE_ID, 'post_quali', LINEUP, {})


def test_race_week_falls_back_to_the_season_line_up_with_a_warning(tmp_path):
    entered, reserves, note = entries.entry_list(tmp_path, RACE_ID, 'race_week', LINEUP, {})
    assert entered['driver_code'].tolist() == ['DAA', 'DBB', 'DCC', 'DDD'] and reserves == []
    assert note.startswith('warning: OpenF1 has no entry list')


def test_practice_1_is_never_the_entry_list(tmp_path):
    out = write_openf1(tmp_path, {'Practice 1': WITH_RESERVE})
    entered, reserves, note = entries.entry_list(out, RACE_ID, 'race_week', LINEUP, {})
    assert entered['driver_code'].tolist() == ['DAA', 'DBB', 'DCC', 'DDD']
    assert reserves == [] and note.startswith('warning:')


def test_post_quali_needs_the_qualifying_entry_list(tmp_path):
    out = write_openf1(tmp_path, {'Practice 2': REGULAR})
    with pytest.raises(entries.NotOutYet, match='OpenF1 has no Qualifying entry list'):  # try again, no failure
        entries.entry_list(out, RACE_ID, 'post_quali', LINEUP, {})


@pytest.mark.parametrize('stage', ['race_week', 'post_quali'])
def test_a_reserve_in_qualifying_replaces_the_line_up_driver(tmp_path, stage):
    out = write_openf1(tmp_path, {'Practice 1': REGULAR, 'Qualifying': WITH_RESERVE})
    entered, reserves, note = entries.entry_list(out, RACE_ID, stage, LINEUP, {'RES': 'rae_serve'})
    assert reserves == [RES]
    assert entered['driver_code'].tolist() == ['DAA', 'DBB', 'DCC', 'RES']
    assert entered['driver_id'].tolist() == ['d1', 'd2', 'd3', 'rae_serve']
    assert entered['constructor_id'].tolist() == ['red', 'red', 'blue', 'blue']
    assert entered['driver_number'].tolist() == [11, 12, 13, 45]  # the weekend's numbers, not the line-up's
    assert note == 'entry list from OpenF1 (Qualifying); reserves: RES (Rae Serve, Blue)'


def test_a_new_reserve_gets_a_placeholder_id(tmp_path):
    out = write_openf1(tmp_path, {'Qualifying': WITH_RESERVE})
    entered, _, _ = entries.entry_list(out, RACE_ID, 'post_quali', LINEUP, {})
    assert entered['driver_id'].iloc[-1] == 'reserve_res'


def test_a_reserve_whose_team_has_no_line_up_driver_stops(tmp_path):
    out = write_openf1(tmp_path, {'Qualifying': REGULAR[:2] + [(45, 'RES', 'Blue Team'), (46, 'RRR', 'Blue Team')]})
    with pytest.raises(ValueError, match="reserve RES: no line-up driver of 'Blue Team'"):
        entries.entry_list(out, RACE_ID, 'post_quali', LINEUP, {})


# 2026 round 19: Hirakawa (HIR, 50) drove FP1, Ocon FP2, then Hirakawa FP3, qualifying and the race (P10, 1 point).
R19 = '2026-19-rodriguez'
HIRAKAWA = {'driver_code': 'HIR', 'full_name': 'Ryo Hirakawa', 'team': 'Haas F1 Team', 'driver_number': 50}
real_data = pytest.mark.skipif(not (DATA / 'parquet' / 'jolpica' / 'results').exists(),
                               reason='needs the real collector output')


# The line-up that entries.py matches 2026 round 19 with: the 2027 seats, with Ocon still at Haas. Written out here,
# so that a correction of lineup_2027.csv does not change what these two replays test.
LINEUP_2026 = """driver_id,driver_code,full_name,driver_number,constructor_id,team
colapinto,COL,Franco Colapinto,43,alpine,Alpine
gasly,GAS,Pierre Gasly,10,alpine,Alpine
alonso,ALO,Fernando Alonso,14,aston_martin,Aston Martin
stroll,STR,Lance Stroll,18,aston_martin,Aston Martin
bortoleto,BOR,Gabriel Bortoleto,5,audi,Audi
hulkenberg,HUL,Nico Hulkenberg,27,audi,Audi
bottas,BOT,Valtteri Bottas,77,cadillac,Cadillac
perez,PER,Sergio Perez,11,cadillac,Cadillac
hamilton,HAM,Lewis Hamilton,44,ferrari,Ferrari
leclerc,LEC,Charles Leclerc,16,ferrari,Ferrari
bearman,BEA,Oliver Bearman,87,haas,Haas F1 Team
ocon,OCO,Esteban Ocon,31,haas,Haas F1 Team
norris,NOR,Lando Norris,1,mclaren,McLaren
piastri,PIA,Oscar Piastri,81,mclaren,McLaren
antonelli,ANT,Kimi Antonelli,12,mercedes,Mercedes
russell,RUS,George Russell,63,mercedes,Mercedes
lawson,LAW,Liam Lawson,30,rb,Racing Bulls
arvid_lindblad,LIN,Arvid Lindblad,41,rb,Racing Bulls
hadjar,HAD,Isack Hadjar,6,red_bull,Red Bull Racing
max_verstappen,VER,Max Verstappen,3,red_bull,Red Bull Racing
albon,ALB,Alexander Albon,23,williams,Williams
sainz,SAI,Carlos Sainz,55,williams,Williams
"""


def lineup_2026() -> pd.DataFrame:
    return pd.read_csv(io.StringIO(LINEUP_2026))


def relaxed(schema: dict) -> dict:
    schema = copy.deepcopy(schema)
    schema['properties']['season']['minimum'] = 2026  # a 2026 replay: the contracts start at 2027
    return schema


@real_data
def test_2026_round_19_results_send_hirakawa_as_a_haas_reserve():
    lineup = lineup_2026()
    race = {'season': 2026, 'round': 19, 'circuit_id': 'rodriguez', 'is_sprint': False, 'name': 'Mexico City GP'}
    request = results.build(DATA, race, lineup)
    assert request['reserves'] == [HIRAKAWA]
    codes = [e['driver_code'] for e in request['race']]
    assert 'HIR' in codes and 'OCO' not in codes and len(codes) == 22
    hir = next(e for e in request['race'] if e['driver_code'] == 'HIR')
    assert (hir['finish_position'], hir['points'], hir['status']) == (10, 1, 'finished')
    schema = relaxed(results.load_schema(DOCS))
    assert results.validate(json.loads(json.dumps(request)), schema, entries.teams(lineup), {(2026, 19): False}) == []
    without = {k: v for k, v in request.items() if k != 'reserves'}
    errors = results.validate(without, schema, entries.teams(lineup), {(2026, 19): False})
    assert any('neither on the line-up nor in reserves: HIR' in e for e in errors)


@real_data
def test_2026_round_19_post_quali_odds_include_hirakawa():
    lineup = lineup_2026()
    entered, reserves, _ = entries.entry_list(DATA, R19, 'post_quali', lineup, entries.known_driver_ids(DATA))
    assert reserves == [HIRAKAWA]
    assert 'ryo_hirakawa' in set(entered['driver_id']) and 'OCO' not in set(entered['driver_code'])
    labels = features.labels(DATA)
    tables = publish.fresh_tables(DATA, Path('data/features'), labels)
    row = features.list_races(DATA).set_index('race_id').loc[R19]
    race = {'race_id': R19, 'season': 2026, 'round': 19, 'date': row['date'], 'circuit_id': 'rodriguez'}
    drivers = publish.predict_race(DATA, tables, labels, features.History(DATA, '9999-12-31'), race, entered,
                                   'post_quali')
    assert 'HIR' in {d['driver_code'] for d in drivers}
    request = publish.build_request(2026, 19, 'post_quali', 'pitwall-model/r3@7d38484', '2026-10-24T22:00:00Z',
                                    drivers, reserves)
    schema = relaxed(publish.load_schema(DOCS))
    assert publish.validate(json.loads(json.dumps(request)), schema, entries.teams(lineup), {(2026, 19)}) == []
