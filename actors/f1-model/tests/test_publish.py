"""The prediction sender: the request contract, local validation, the dry run and sending to a fake endpoint."""

import copy
import json
import os
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from pitwall_model import backtest, entries, publish

from . import synthetic

DOCS = Path(os.environ.get('PITWALL_DOCS', '../../docs'))
DATA = Path(os.environ.get('PITWALL_DATA', 'data'))
TOKEN = 'tok-SECRET-do-not-print-4242'
LINEUP = publish.load_lineup(Path('lineup_2027.csv'))
CALENDAR = publish.load_calendar(Path('calendar_2027.csv'))


@pytest.fixture(scope='module')
def schema() -> dict:
    return publish.load_schema(DOCS)


def full_request(seed: int = 0) -> dict:
    """A 22-driver request built the way the sender builds one, from made-up odds and factors."""
    rng = np.random.default_rng(seed)
    p_win = backtest.normalise_win(rng.dirichlet(np.ones(len(LINEUP))))
    p_podium = backtest.logit_shift(rng.uniform(0.01, 0.9, len(LINEUP)), p_win)
    contributions = rng.normal(size=(len(LINEUP), 6))
    names = ['grid', 'quali_gap_pct', 'missing:quali_gap_pct', 'is_rookie', 'team_dnf_rate', 'champ_position']
    drivers = []
    for i, code in enumerate(LINEUP['driver_code']):
        factors = [publish.factor(name, raw_value=None if name.startswith('missing') else 1.5, value=float(v),
                                  weight=0.5, field_mean=float(contributions[:, j].mean() * 0.5))
                   for j, (name, v) in enumerate(zip(names, contributions[i], strict=True))]
        drivers.append({'driver_code': code, 'p_win': float(p_win[i]), 'p_podium': float(p_podium[i]),
                        'factors': factors[:5]})
    return publish.build_request(2027, 1, 'pre_season', 'pitwall-model/r3@7d38484', '2027-03-01T06:00:00Z',
                                 drivers)


def check(request: dict, schema: dict) -> list[str]:
    return publish.validate(request, schema, entries.teams(LINEUP), publish.calendar_rounds(CALENDAR))


def test_a_full_22_driver_request_passes_the_schema_and_all_8_rules(schema):
    request = full_request()
    assert len(request['drivers']) == 22
    assert check(request, schema) == []
    assert check(json.loads(json.dumps(request)), schema) == []  # still valid after the JSON round trip


def _break(request: dict, rule: int) -> dict:
    bad = copy.deepcopy(request)
    first = bad['drivers'][0]
    if rule == 1:
        bad['stage'] = 'qualifying'
    elif rule == 2:
        bad['round'] = 25
    elif rule == 3:
        bad['drivers'][1]['driver_code'] = first['driver_code']
    elif rule == 4:
        first['p_win'] = 0.0
    elif rule == 5:
        first['p_win'] *= 1.01
    elif rule == 6:
        first['p_podium'] = min(0.999, first['p_podium'] + 0.01)
    elif rule == 7:
        first['p_podium'], first['p_win'] = first['p_win'], first['p_podium']
    elif rule == 8:
        first['factors'][0]['contribution'] += 0.1
    return bad


@pytest.mark.parametrize('rule', range(1, 9))
def test_each_rule_catches_its_violation(schema, rule):
    errors = check(_break(full_request(), rule), schema)
    assert any(e.startswith(f'rule {rule}:') for e in errors), errors


def test_a_driver_missing_from_the_line_up_is_caught(schema):
    request = full_request()
    request['drivers'] = request['drivers'][:-1]
    assert any(e.startswith('rule 3:') for e in check(request, schema))


def test_repeated_factor_names_are_caught(schema):
    request = full_request()
    request['drivers'][0]['factors'][1] = dict(request['drivers'][0]['factors'][0])
    assert any(e.startswith('rule 8:') for e in check(request, schema))


def test_env_file_is_read_and_the_environment_wins(tmp_path, monkeypatch):
    env = tmp_path / '.env'
    env.write_text('# comment\nINGEST_URL=https://app.example.com/api/admin/predictions\nINGEST_TOKEN="abc"\n')
    monkeypatch.delenv('INGEST_URL', raising=False)
    monkeypatch.setenv('INGEST_TOKEN', 'from-env')
    config = publish.load_config(env)
    assert config == {'INGEST_URL': 'https://app.example.com/api/admin/predictions', 'INGEST_TOKEN': 'from-env'}


def test_the_token_is_only_sent_over_https_except_to_localhost():
    publish.check_url('https://app.example.com/api/admin/predictions')
    publish.check_url('http://127.0.0.1:8000/api/admin/predictions')
    with pytest.raises(ValueError):
        publish.check_url('http://app.example.com/api/admin/predictions')


class FakeApp:
    """A local endpoint that answers from a script of (status, body, delay) and records what it got."""

    def __init__(self, script: list[tuple[int, dict, float]]) -> None:
        self.script, self.received = list(script), []
        app = self

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self) -> None:  # noqa: N802
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                app.received.append({'auth': self.headers.get('Authorization'), 'round': body['round']})
                status, reply, delay = app.script.pop(0) if app.script else (200, {}, 0.0)
                time.sleep(delay)
                data = json.dumps(reply).encode()
                try:
                    self.send_response(status)
                    self.send_header('Content-Type', 'application/json')
                    self.send_header('Content-Length', str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                except (BrokenPipeError, ConnectionResetError):
                    pass  # the client timed out and left

            def log_message(self, *args: object) -> None:
                pass

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.url = f'http://127.0.0.1:{self.server.server_address[1]}/api/admin/predictions'
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()


def stored(n: int = 22, m: int = 110) -> tuple[int, dict, float]:
    return 200, {'stored': {'predictions': n, 'factors': m}}, 0.0


def run_send(script: list[tuple[int, dict, float]], capsys, requests: int = 2, timeout: float = 5.0):
    app = FakeApp(script)
    try:
        batch = [dict(full_request(), round=r) for r in range(1, requests + 1)]
        code = publish.send_all(batch, app.url, TOKEN, timeout=timeout, backoff=0.0)
    finally:
        app.close()
    output = capsys.readouterr()
    assert TOKEN not in output.out + output.err
    return code, app.received, output.out + output.err


def test_success_sends_one_post_per_race_with_the_token_and_prints_stored_counts(capsys):
    code, received, output = run_send([stored(), stored()], capsys)
    assert code == 0
    assert [r['round'] for r in received] == [1, 2]
    assert all(r['auth'] == f'Bearer {TOKEN}' for r in received)
    assert 'round 1: stored 22 predictions, 110 factors' in output
    assert 'round 2: stored 22 predictions, 110 factors' in output


def test_a_422_stops_the_run_and_prints_the_apps_errors(capsys):
    errors = {'errors': ['rule 3: driver OCO is not on the line-up', 'rule 5: win sums to 1.2']}
    code, received, output = run_send([(422, errors, 0.0), stored()], capsys)
    assert code != 0
    assert len(received) == 1  # round 2 was never sent
    assert 'rule 3: driver OCO is not on the line-up' in output and 'rule 5: win sums to 1.2' in output


def test_a_401_stops_the_run(capsys):
    code, received, output = run_send([(401, {'errors': ['unauthorized']}, 0.0), stored()], capsys)
    assert code != 0 and len(received) == 1
    assert '401' in output


def test_5xx_is_retried_with_backoff(capsys):
    code, received, output = run_send([(503, {}, 0.0), (502, {}, 0.0), stored(), stored()], capsys)
    assert code == 0
    assert [r['round'] for r in received] == [1, 1, 1, 2]


def test_retries_give_up_after_three(capsys):
    code, received, output = run_send([(500, {}, 0.0)] * 4 + [stored()], capsys)
    assert code != 0
    assert len(received) == 4  # the first try and three retries, then the run stops


def test_a_timeout_is_retried(capsys):
    code, received, output = run_send([(200, {}, 1.0), stored(), stored()], capsys, timeout=0.3)
    assert code == 0
    assert [r['round'] for r in received] == [1, 1, 2]


def test_a_request_that_fails_locally_is_never_sent_or_written(tmp_path, schema, capsys):
    out = synthetic.write(tmp_path / 'collector')
    lineup = pd.DataFrame({'driver_id': ['d1', 'd2', 'd3', 'd4'], 'driver_code': ['DAA', 'DBB', 'DCC', 'DDD'],
                           'driver_number': [1, 2, 3, 4], 'constructor_id': ['red', 'red', 'blue', 'blue'],
                           'team': ['Red', 'Red', 'Blue', 'Blue']})
    calendar = pd.DataFrame({'season': [2027], 'round': [1], 'name': ['Alpha GP'], 'app_slug': ['alpha'],
                             'start_date': ['2027-03-12'], 'race_date': ['2027-03-14'], 'is_sprint': [False],
                             'circuit_id': ['alpha']})
    app = FakeApp([stored()])
    try:
        code = publish.run(out, calendar, lineup, schema, stage='pre_season', rounds=None,
                           model_version='pitwall-model/r3@7d38484', dry_run=False, out_dir=tmp_path / 'requests',
                           url=app.url, token=TOKEN)
    finally:
        app.close()
    output = capsys.readouterr().out
    assert code != 0
    assert app.received == []  # four drivers fail the schema's 20-driver minimum: nothing is sent
    assert not (tmp_path / 'requests').exists()
    assert 'rule 1:' in output and TOKEN not in output


@pytest.mark.skipif(not (DATA / 'parquet' / 'jolpica' / 'results').exists(), reason='needs the real collector output')
def test_dry_run_on_the_real_data_writes_a_valid_request(tmp_path, schema, capsys):
    code = publish.run(DATA, CALENDAR, LINEUP, schema, stage='pre_season', rounds=[1],
                       model_version='pitwall-model/r3@7d38484', dry_run=True, out_dir=tmp_path,
                       cache=Path('data/features'))
    assert code == 0
    request = json.loads((tmp_path / '2027-1-pre_season.json').read_text())
    assert check(request, schema) == []
    assert {d['driver_code'] for d in request['drivers']} == set(LINEUP['driver_code'])
    assert all(1 <= len(d['factors']) <= 5 for d in request['drivers'])
    assert 'round 1' in capsys.readouterr().out
