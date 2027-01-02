"""publish-results: the results contract, local validation, building from the collector, dry run and sending."""

import copy
import json
import os
from pathlib import Path

import pandas as pd
import pytest

from pitwall_model import entries, publish, results

from .test_publish import TOKEN, FakeApp

DOCS = Path(os.environ.get('PITWALL_DOCS', '../../docs'))
LINEUP = publish.load_lineup(Path('lineup_2027.csv'))
CALENDAR = publish.load_calendar(Path('calendar_2027.csv'))
SPRINTS = {(int(s), int(r)): str(x).lower() == 'true'
           for s, r, x in zip(CALENDAR['season'], CALENDAR['round'], CALENDAR['is_sprint'], strict=True)}
CODES = entries.teams(LINEUP)


@pytest.fixture(scope='module')
def schema() -> dict:
    return results.load_schema(DOCS)


def session_rows(session: str, race_id: str = '2027-01-bahrain') -> list[dict]:
    """22 Jolpica-shaped rows: 20 classified, one retirement, one non-start; the last starter from the pit lane."""
    table = results.POINTS[session]
    rows = []
    for i, (driver_id, code, number, constructor) in enumerate(
            LINEUP[['driver_id', 'driver_code', 'driver_number', 'constructor_id']].itertuples(index=False)):
        text, status = (str(i + 1), 'Finished' if i < 15 else 'Lapped') if i < 20 else (
            ('R', 'Retired') if i == 20 else ('W', 'Did not start'))
        rows.append({'race_id': race_id, 'season': 2027, 'round': 1, 'driver_id': driver_id, 'driver_code': code,
                     'driver_number': number, 'constructor_id': constructor,
                     'grid': 0 if i == 19 else i + 1, 'position': i + 1, 'position_text': text,
                     'points': float(table[i]) if i < len(table) else 0.0, 'status': status})
    return rows


def write_weekend(out: Path, sprint: bool = True, race_id: str = '2027-01-bahrain') -> Path:
    for session in ('race', 'sprint') if sprint else ('race',):
        folder = out / 'parquet' / 'jolpica' / results.TABLES[session]
        folder.mkdir(parents=True, exist_ok=True)
        pd.DataFrame(session_rows(session, race_id)).to_parquet(folder / '2027-01.parquet', index=False)
    return out


def bahrain() -> dict:
    return CALENDAR[CALENDAR['round'] == 1].iloc[0].to_dict()


def full_request(tmp_path: Path) -> dict:
    return results.build(write_weekend(tmp_path), bahrain(), LINEUP)


def check(request: dict, schema: dict) -> list[str]:
    return results.validate(json.loads(json.dumps(request)), schema, CODES, SPRINTS)


def test_a_full_sprint_weekend_passes_the_schema_and_all_8_rules(tmp_path, schema):
    request = full_request(tmp_path)
    assert set(request) == {'season', 'round', 'race', 'sprint'}
    assert len(request['race']) == len(request['sprint']) == 22
    assert check(request, schema) == []
    winner = request['race'][0]
    assert winner == {'driver_code': 'COL', 'grid': 1, 'finish_position': 1, 'status': 'finished', 'points': 25}
    by_code = {e['driver_code']: e for e in request['race']}
    last = LINEUP['driver_code'].tolist()
    assert by_code[last[19]]['grid'] is None  # grid 0: pit-lane start
    assert by_code[last[20]] == {'driver_code': last[20], 'grid': 21, 'finish_position': None,
                                 'status': 'dnf', 'points': 0}
    assert by_code[last[21]]['status'] == 'dns'


def _break(request: dict, rule: int) -> dict:
    bad = copy.deepcopy(request)
    race = bad['race']
    if rule == 1:
        race[0]['status'] = 'Finished'
    elif rule == 2:
        bad['round'] = 25
    elif rule == 3:
        del bad['sprint']
    elif rule == 4:
        race[1]['driver_code'] = race[0]['driver_code']
    elif rule == 5:
        race[1]['finish_position'] = 1
    elif rule == 6:
        race[1]['grid'] = race[0]['grid']
    elif rule == 7:
        race[0]['points'] = 24.5
    elif rule == 8:
        race[0]['status'] = 'dsq'
    return bad


@pytest.mark.parametrize('rule', range(1, 9))
def test_each_rule_catches_its_violation(tmp_path, schema, rule):
    errors = check(_break(full_request(tmp_path), rule), schema)
    assert any(e.startswith(f'rule {rule}:') for e in errors), errors


def test_a_sprint_result_on_a_normal_weekend_is_refused(tmp_path, schema):
    request = full_request(tmp_path) | {'round': 2}  # Jeddah, not a sprint weekend
    assert any(e.startswith('rule 3:') for e in check(request, schema))


def test_a_gap_after_a_disqualification_is_accepted(tmp_path, schema):
    request = full_request(tmp_path)
    request['race'][0].update(finish_position=None, status='dsq', points=0)  # P1 disqualified after the race,
    for e in request['race'][1:20]:
        e['finish_position'] -= 1  # everyone behind moves up,
        e['points'] = results.points_for('race', e['finish_position'])
    last = request['race'][19]
    last['finish_position'] = 20  # and Jolpica leaves a gap at 19, as at 2024 Belgium
    assert check(request, schema) == []


def test_classified_positions_must_start_at_1(tmp_path, schema):
    request = full_request(tmp_path)
    request['race'][0].update(finish_position=None, status='dsq', points=0)
    for e in request['race'][1:20]:
        e['points'] = results.points_for('race', e['finish_position'])
    assert any('start at 2' in e for e in check(request, schema))


# FIA 2027 Formula 1 Regulations, Section A, Article A2.2.1: a race stopped early.
REDUCED = {'under 25 %': (6, 4, 3, 2, 1),
           '25 to under 50 %': (13, 10, 8, 6, 5, 4, 3, 2, 1),
           '50 to under 75 %': (19, 14, 12, 10, 8, 6, 4, 3, 2, 1)}


def scored(rows: list[dict], scale: tuple[float, ...]) -> None:
    for e in rows:
        finish = e['finish_position']
        e['points'] = scale[finish - 1] if finish is not None and finish <= len(scale) else 0


@pytest.mark.parametrize('scale', REDUCED.values(), ids=REDUCED)
def test_a_race_on_an_official_reduced_scale_is_accepted(tmp_path, schema, scale):
    request = full_request(tmp_path)
    scored(request['race'], scale)
    assert check(request, schema) == []
    request['race'][1]['points'] += 1  # one wrong value, and the race fits no scale
    assert any(e.startswith('rule 7: race: ') and request['race'][1]['driver_code'] in e for e in check(request, schema))


def test_an_unclassified_driver_scores_nothing_on_a_reduced_scale(tmp_path, schema):
    request = full_request(tmp_path)
    scored(request['race'], REDUCED['under 25 %'])
    request['race'][20]['points'] = 1
    assert any('for position None' in e for e in check(request, schema))


@pytest.mark.parametrize('position', [0, -5, 23])
def test_a_position_outside_the_order_is_an_error_and_not_a_crash(tmp_path, schema, position):
    request = full_request(tmp_path)
    request['race'][0]['finish_position'] = position
    code = request['race'][0]['driver_code']
    assert any(e.startswith(f'rule 7: race: {code} has ') for e in check(request, schema))


def test_a_race_in_which_nobody_is_classified_is_refused(tmp_path, schema):
    request = full_request(tmp_path)
    for e in request['race']:
        e.update(finish_position=None, status='dnf', points=0)
    assert check(request, schema) == ['rule 5: race: no driver is classified']


@pytest.mark.parametrize('scale', [
    (12.5, 9, 7.5, 6, 5, 4, 3, 2, 1, 0.5),  # half points, the rule of 2021 Belgium
    (19, 14, 12, 6, 5, 4, 3, 2, 1),  # two scales mixed
    (),  # nobody scored
], ids=['half', 'mixed', 'none'])
def test_a_race_on_no_official_scale_is_refused(tmp_path, schema, scale):
    request = full_request(tmp_path)
    scored(request['race'], scale)
    assert all(e.startswith('rule 7: race: ') for e in check(request, schema))
    assert check(request, schema)


def test_a_sprint_is_held_to_its_full_table(tmp_path, schema):
    request = full_request(tmp_path)
    scored(request['sprint'], REDUCED['under 25 %'])
    assert len([e for e in check(request, schema) if e.startswith('rule 7: sprint: ')]) == 8


def with_reserve(out: Path) -> Path:
    """Row 5 (HUL, Audi) replaced by a reserve, RES #45, in the race; the sprint keeps HUL."""
    path = out / 'parquet' / 'jolpica' / 'results' / '2027-01.parquet'
    df = pd.read_parquet(path)
    df.loc[5, ['driver_id', 'driver_code', 'driver_number']] = ['rae_serve', 'RES', 45]
    df.to_parquet(path, index=False)
    return out


def test_a_reserve_without_an_openf1_name_stops(tmp_path):
    out = with_reserve(write_weekend(tmp_path))
    with pytest.raises(ValueError, match='reserve RES .*OpenF1 has no entry list naming him'):
        results.build(out, bahrain(), LINEUP)


def test_a_reserve_is_sent_with_his_name_team_and_number(tmp_path, schema):
    out = with_reserve(write_weekend(tmp_path))
    for table, rows in (('sessions', [{'race_id': '2027-01-bahrain', 'session_key': 9, 'session_name': 'Race'}]),
                        ('drivers', [{'race_id': '2027-01-bahrain', 'session_key': 9, 'driver_number': 45,
                                      'name_acronym': 'RES', 'first_name': 'Rae', 'last_name': 'Serve',
                                      'full_name': 'Rae SERVE', 'team_name': 'Audi F1'}])):
        folder = out / 'parquet' / 'openf1' / table
        folder.mkdir(parents=True)
        pd.DataFrame(rows).to_parquet(folder / '2027-01.parquet', index=False)
    request = results.build(out, bahrain(), LINEUP)
    assert request['reserves'] == [{'driver_code': 'RES', 'full_name': 'Rae Serve', 'team': 'Audi',
                                    'driver_number': 45}]
    assert 'RES' in {e['driver_code'] for e in request['race']} and 'HUL' not in {e['driver_code'] for e in request['race']}
    assert 'HUL' in {e['driver_code'] for e in request['sprint']}
    assert check(request, schema) == []
    assert any('neither on the line-up nor in reserves: RES' in e
               for e in check({k: v for k, v in request.items() if k != 'reserves'}, schema))


def swapped(out: Path, sessions: tuple[str, ...] = ('race', 'sprint')) -> Path:
    """Rows 1 and 2 of the line-up's first two teams drive each other's cars in these sessions."""
    for session in sessions:
        path = out / 'parquet' / 'jolpica' / results.TABLES[session] / '2027-01.parquet'
        df = pd.read_parquet(path)
        df.loc[[1, 2], 'constructor_id'] = df.loc[[2, 1], 'constructor_id'].to_list()
        df.to_parquet(path, index=False)
    return out


def test_line_up_drivers_in_each_others_cars_are_sent_with_the_team_they_drove_for(tmp_path, schema):
    request = results.build(swapped(write_weekend(tmp_path)), bahrain(), LINEUP)  # no OpenF1 data is needed
    one, two = (LINEUP.iloc[i] for i in (1, 2))
    assert one['team'] != two['team']
    assert request['reserves'] == [
        {'driver_code': d['driver_code'], 'full_name': d['full_name'], 'team': other['team'],
         'driver_number': d['driver_number']} for d, other in ((one, two), (two, one))]
    assert check(request, schema) == []
    assert any('has 3 drivers' in e for e in check({**request, 'reserves': request['reserves'][:1]}, schema))


@pytest.mark.parametrize('session', ['race', 'sprint'])
def test_a_driver_with_two_teams_in_one_weekend_stops(tmp_path, session):
    # A swap in one session only keeps two drivers per team, so the request's rules cannot see it.
    out = swapped(write_weekend(tmp_path), (session,))
    with pytest.raises(ValueError, match=f"{LINEUP.iloc[1]['driver_code']} .* in the race and .* in the sprint"):
        results.build(out, bahrain(), LINEUP)


def test_a_line_up_driver_who_moves_keeps_the_line_ups_code(tmp_path, schema):
    out = swapped(write_weekend(tmp_path))
    for table in results.TABLES.values():
        path = out / 'parquet' / 'jolpica' / table / '2027-01.parquet'
        df = pd.read_parquet(path)
        df.loc[1, 'driver_code'] = 'ZZZ'
        df.to_parquet(path, index=False)
    request = results.build(out, bahrain(), LINEUP)
    assert [r['driver_code'] for r in request['reserves']] == [LINEUP.iloc[i]['driver_code'] for i in (1, 2)]
    assert check(request, schema) == []


def test_a_line_up_driver_with_another_driver_id_is_not_taken_for_a_move(tmp_path, schema):
    # The line-up file has a wrong id for a rookie: Jolpica's row matches nobody, but his code is on the line-up.
    out = write_weekend(tmp_path)
    for table in results.TABLES.values():
        path = out / 'parquet' / 'jolpica' / table / '2027-01.parquet'
        df = pd.read_parquet(path)
        df.loc[5, 'driver_id'] = 'another_id'
        df.to_parquet(path, index=False)
    code = LINEUP.iloc[5]['driver_code']
    for table, rows in (('sessions', [{'race_id': '2027-01-bahrain', 'session_key': 9, 'session_name': 'Race'}]),
                        ('drivers', [{'race_id': '2027-01-bahrain', 'session_key': 9, 'name_acronym': code,
                                      'driver_number': int(LINEUP.iloc[5]['driver_number']), 'first_name': 'A',
                                      'last_name': 'B', 'full_name': 'A B', 'team_name': 'T'}])):
        folder = out / 'parquet' / 'openf1' / table
        folder.mkdir(parents=True)
        pd.DataFrame(rows).to_parquet(folder / '2027-01.parquet', index=False)
    errors = check(results.build(out, bahrain(), LINEUP), schema)
    assert errors == [f'rule 4: reserve {code} is on the season line-up']


@pytest.mark.parametrize('text,status,expected', [
    ('1', 'Finished', 'finished'), ('14', 'Lapped', 'finished'), ('12', '+1 Lap', 'finished'),
    ('17', 'Retired', 'dnf'), ('R', 'Retired', 'dnf'), ('R', 'Did not start', 'dns'), ('W', 'Did not start', 'dns'),
    ('D', 'Disqualified', 'dsq'), ('N', 'Retired', 'dnf'), ('E', 'Excluded', 'dsq')])
def test_jolpica_status_maps_to_the_apps(text, status, expected):
    assert results.status_for(text, status) == expected


def test_an_unknown_position_text_stops_the_build():
    with pytest.raises(ValueError):
        results.status_for('Q', 'Something new')


def test_no_result_yet_stops_and_writes_nothing(tmp_path, schema, capsys):
    out = write_weekend(tmp_path / 'collector')
    code = results.run(out, CALENDAR, LINEUP, schema, [1, 2], dry_run=True, out_dir=tmp_path / 'requests')
    assert code == publish.NOT_OUT_YET == 75  # the weekend scripts try again later; 1 is a failure
    assert not (tmp_path / 'requests').exists()
    assert 'no race result in the collector data for 2027 round 2 yet' in capsys.readouterr().out


def test_a_sprint_weekend_without_its_sprint_result_stops(tmp_path, schema, capsys):
    out = write_weekend(tmp_path / 'collector', sprint=False)
    assert results.run(out, CALENDAR, LINEUP, schema, [1], dry_run=True, out_dir=tmp_path / 'requests') == publish.NOT_OUT_YET
    assert 'no sprint result' in capsys.readouterr().out


def test_a_round_at_another_circuit_stops(tmp_path, schema, capsys):
    out = write_weekend(tmp_path / 'collector', race_id='2027-01-jeddah')
    assert results.run(out, CALENDAR, LINEUP, schema, [1], dry_run=True, out_dir=tmp_path / 'requests') == 1
    assert 'the calendar says 2027-01-bahrain' in capsys.readouterr().out


def test_dry_run_writes_the_request_and_sends_nothing(tmp_path, schema, capsys):
    out = write_weekend(tmp_path / 'collector')
    assert results.run(out, CALENDAR, LINEUP, schema, [1], dry_run=True, out_dir=tmp_path / 'requests') == 0
    request = json.loads((tmp_path / 'requests' / '2027-1.json').read_text())
    assert check(request, schema) == []
    output = capsys.readouterr().out
    assert 'race: 22 drivers, P1 COL, 20 classified, 101 points' in output
    assert 'sprint: 22 drivers, P1 COL, 20 classified, 36 points' in output


def test_results_url_comes_from_the_predictions_url():
    assert results.results_url({'INGEST_URL': 'https://app.example.com/api/admin/predictions'}) == \
        'https://app.example.com/api/admin/results'
    assert results.results_url({'INGEST_URL': 'https://x.example.com/api/admin/predictions',
                                'INGEST_RESULTS_URL': 'https://y.example.com/r'}) == 'https://y.example.com/r'
    with pytest.raises(ValueError):
        results.results_url({'INGEST_URL': 'https://app.example.com/other'})


def _send(tmp_path, schema, script, capsys):
    out = write_weekend(tmp_path / 'collector')
    app = FakeApp(script)
    try:
        code = results.run(out, CALENDAR, LINEUP, schema, [1], dry_run=False, out_dir=tmp_path / 'requests',
                           url=app.url, token=TOKEN)
    finally:
        app.close()
    output = capsys.readouterr().out
    assert TOKEN not in output
    return code, app.received, output


def test_sending_posts_one_request_and_prints_stored_counts(tmp_path, schema, capsys):
    code, received, output = _send(tmp_path, schema, [(200, {'stored': {'race': 22, 'sprint': 22}}, 0.0)], capsys)
    assert code == 0 and [r['round'] for r in received] == [1]
    assert received[0]['auth'] == f'Bearer {TOKEN}'
    assert 'round 1: stored 22 race results, 22 sprint results' in output


def test_a_422_stops_and_prints_the_apps_errors(tmp_path, schema, capsys):
    code, received, output = _send(tmp_path, schema, [(422, {'errors': ['rule 4: race: drivers missing: OCO']},
                                                       0.0)], capsys)
    assert code == 1 and len(received) == 1
    assert 'rule 4: race: drivers missing: OCO' in output
