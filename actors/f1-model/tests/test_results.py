"""publish-results: the results contract, local validation, building from the collector, dry run and sending."""

import copy
import json
import os
from pathlib import Path

import pandas as pd
import pytest

from pitwall_model import publish, results

from .test_publish import TOKEN, FakeApp

DOCS = Path(os.environ.get('PITWALL_DOCS', '../../docs'))
LINEUP = publish.load_lineup(Path('lineup_2027.csv'))
CALENDAR = publish.load_calendar(Path('calendar_2027.csv'))
SPRINTS = {(int(s), int(r)): str(x).lower() == 'true'
           for s, r, x in zip(CALENDAR['season'], CALENDAR['round'], CALENDAR['is_sprint'], strict=True)}
CODES = set(LINEUP['driver_code'])


@pytest.fixture(scope='module')
def schema() -> dict:
    return results.load_schema(DOCS)


def session_rows(session: str, race_id: str = '2027-01-bahrain') -> list[dict]:
    """22 Jolpica-shaped rows: 20 classified, one retirement, one non-start; the last starter from the pit lane."""
    table = results.POINTS[session]
    rows = []
    for i, driver_id in enumerate(LINEUP['driver_id']):
        text, status = (str(i + 1), 'Finished' if i < 15 else 'Lapped') if i < 20 else (
            ('R', 'Retired') if i == 20 else ('W', 'Did not start'))
        rows.append({'race_id': race_id, 'season': 2027, 'round': 1, 'driver_id': driver_id,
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


def test_a_driver_off_the_line_up_is_caught(tmp_path, schema):
    out = write_weekend(tmp_path)
    path = out / 'parquet' / 'jolpica' / 'results' / '2027-01.parquet'
    df = pd.read_parquet(path)
    df.loc[5, 'driver_id'] = 'reserve_driver'
    df.to_parquet(path, index=False)
    errors = check(results.build(out, bahrain(), LINEUP), schema)
    assert any(e.startswith('rule 4:') and 'not on the line-up' in e for e in errors)
    assert any(e.startswith('rule 4:') and 'missing' in e for e in errors)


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
    assert code == 1
    assert not (tmp_path / 'requests').exists()
    assert 'no race result in the collector data for 2027 round 2 yet' in capsys.readouterr().out


def test_a_sprint_weekend_without_its_sprint_result_stops(tmp_path, schema, capsys):
    out = write_weekend(tmp_path / 'collector', sprint=False)
    assert results.run(out, CALENDAR, LINEUP, schema, [1], dry_run=True, out_dir=tmp_path / 'requests') == 1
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
