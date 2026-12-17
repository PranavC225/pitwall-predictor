"""Runs the whole Actor locally against the fake OpenF1 server and reads what it stored."""

import json
from pathlib import Path

import pytest

from pitwall_laps import main as actor_main
from pitwall_laps import openf1
from pitwall_laps.main import read_input

from .fakes import client_factory, default_handler


def write_input(root: Path, data: dict) -> None:
    store = root / 'storage' / 'key_value_stores' / 'default'
    store.mkdir(parents=True, exist_ok=True)
    (store / 'INPUT.json').write_text(json.dumps(data))


def read_items(root: Path) -> list[dict]:
    folder = root / 'storage' / 'datasets' / 'default'
    files = sorted(p for p in folder.glob('*.json') if not p.name.startswith('__'))
    return [json.loads(p.read_text()) for p in files]


@pytest.fixture
def actor_dir(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    for var in ('APIFY_TOKEN', 'APIFY_IS_AT_HOME', 'APIFY_LOCAL_STORAGE_DIR', 'CRAWLEE_STORAGE_DIR'):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setattr(openf1, 'make_client', client_factory(default_handler()))
    return tmp_path


async def test_run_stores_one_item_per_driver(actor_dir):
    write_input(actor_dir, {'year': 2026, 'country_name': 'Japan', 'session_name': 'Race'})
    # The Actor ends the process when it finishes, exactly as on Apify; 0 means success.
    with pytest.raises(SystemExit) as finished:
        await actor_main.main()
    assert finished.value.code == 0
    items = read_items(actor_dir)
    assert [i['driver_code'] for i in items] == ['AAA', 'BBB']
    assert items[0]['session_key'] == 9999
    assert items[0]['circuit_short_name'] == 'Suzuka'
    assert items[0]['laps_recorded'] == 4


async def test_missing_session_fails_the_run(actor_dir, monkeypatch):
    monkeypatch.setattr(openf1, 'make_client', client_factory(default_handler([])))
    write_input(actor_dir, {'year': 2026, 'country_name': 'Atlantis'})
    with pytest.raises(SystemExit) as finished:
        await actor_main.main()
    assert finished.value.code == 1
    assert read_items(actor_dir) == []


async def test_bad_input_fails_the_run(actor_dir):
    write_input(actor_dir, {'year': 2019, 'country_name': 'Japan'})
    with pytest.raises(SystemExit) as finished:
        await actor_main.main()
    assert finished.value.code == 1


def test_read_input_defaults_and_checks():
    assert read_input({'country_name': ' Japan '}) == {
        'year': 2026,
        'country_name': 'Japan',
        'session_name': 'Race',
        'circuit_short_name': None,
    }
    with pytest.raises(ValueError, match='country_name'):
        read_input({})
    with pytest.raises(ValueError, match='year'):
        read_input({'country_name': 'Japan', 'year': 2019})
    with pytest.raises(ValueError, match='session_name'):
        read_input({'country_name': 'Japan', 'session_name': 'FP1'})
