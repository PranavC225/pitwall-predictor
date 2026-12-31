"""The local command line's exit codes: a session whose data is not out yet is not a failure (exit 75)."""

import pytest

from pitwall_collect import __main__ as command
from pitwall_collect import collect
from pitwall_collect.jolpica import JolpicaError

from .fakes import FakeJolpica, FakeOpenF1, install

NOT_OUT_YET = 75


@pytest.fixture
def jolpica_server(monkeypatch):
    server = FakeJolpica()
    install(monkeypatch, server, FakeOpenF1())
    monkeypatch.setattr(collect, 'JOLPICA_INTERVAL', 0.0)
    monkeypatch.setattr(collect, 'OPENF1_INTERVAL', 0.0)
    return server


def run(tmp_path, *options: str) -> None:
    command.cli(['collect', '--season', '2026', '--out', str(tmp_path), *options])


@pytest.mark.parametrize(('options', 'message'), [
    (['--round', '3', '--before-race'], 'no qualifying yet for 2026-03-suzuka'),
    (['--round', '3'], 'no results yet for 2026-03-suzuka'),
    (['--round', '9'], 'no round 9 in 2026'),
])
def test_data_not_out_yet_has_its_own_exit_code(tmp_path, jolpica_server, capsys, options, message):
    jolpica_server.results, jolpica_server.qualifying = [], []
    with pytest.raises(SystemExit) as finished:
        run(tmp_path, *options)
    assert finished.value.code == NOT_OUT_YET
    assert message in capsys.readouterr().err
    assert not (tmp_path / 'parquet').exists()


def test_after_practice_needs_no_qualifying(tmp_path, jolpica_server, capsys):
    jolpica_server.results, jolpica_server.qualifying = [], []
    run(tmp_path, '--round', '3', '--after-practice')
    assert '2026-03-suzuka openf1' in capsys.readouterr().out


@pytest.mark.parametrize('options', [['--after-practice'], ['--round', '3', '--after-practice', '--before-race']])
def test_after_practice_is_for_one_round(tmp_path, options):
    with pytest.raises(SystemExit) as finished:
        run(tmp_path, *options)
    assert finished.value.code == 2


def test_a_server_error_stays_a_failure(tmp_path, jolpica_server, monkeypatch):
    async def broken(*_args, **_kwargs):
        raise JolpicaError('Jolpica answered HTTP 404 for /2026/3/results.json')

    monkeypatch.setattr(collect.jolpica, 'fetch_weekend', broken)
    with pytest.raises(JolpicaError):
        run(tmp_path, '--round', '3')
