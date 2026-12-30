"""Runs the Actor locally against the fake servers and reads what it stored."""

import json
from datetime import date
from pathlib import Path

import pytest

from pitwall_collect import collect
from pitwall_collect import main as actor_main
from pitwall_collect.__main__ import cli
from pitwall_collect.main import read_input, store_key

from .fakes import FakeJolpica, FakeOpenF1, install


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
    install(monkeypatch, FakeJolpica(), FakeOpenF1())
    monkeypatch.setattr(collect, 'JOLPICA_INTERVAL', 0.0)
    monkeypatch.setattr(collect, 'OPENF1_INTERVAL', 0.0)
    return tmp_path


async def test_run_stores_files_and_one_item_per_source(actor_dir):
    write_input(actor_dir, {'season': 2026, 'round': 3})
    with pytest.raises(SystemExit) as finished:
        await actor_main.main()
    assert finished.value.code == 0

    items = read_items(actor_dir)
    assert [(i['race_id'], i['source']) for i in items] == [('2026-03-suzuka', 'jolpica'), ('2026-03-suzuka', 'openf1')]
    assert items[1]['tables']['laps'] == 3

    stored = {p.name for p in (actor_dir / 'storage' / 'key_value_stores' / 'default').iterdir()}
    assert any(name.startswith('parquet__openf1__laps__2026-03.parquet') for name in stored)
    assert any('manifest.parquet' in name and name.startswith('snapshots__openf1') for name in stored)


async def test_bad_input_fails_the_run(actor_dir):
    write_input(actor_dir, {'season': 2017})
    with pytest.raises(SystemExit) as finished:
        await actor_main.main()
    assert finished.value.code == 1


def test_read_input_checks():
    assert read_input({'season': 2026, 'round': 3}) == {'season': 2026, 'round': 3, 'refresh': False}
    assert read_input({'season': 2025}) == {'season': 2025, 'round': None, 'refresh': False}
    with pytest.raises(ValueError, match='season'):
        read_input({})
    with pytest.raises(ValueError, match='round'):
        read_input({'season': 2026, 'round': 0})


def test_store_key_is_a_valid_apify_key():
    key = store_key(Path('snapshots/openf1/2026/03/20261217T090000000000Z/laps.json.gz'))
    assert key == 'snapshots__openf1__2026__03__20261217T090000000000Z__laps.json.gz'


def test_today_decides_which_races_are_finished(tmp_path, monkeypatch):
    asked = []

    async def season(out, season, *, refresh=False, today=None):
        asked.append(today)
        return []

    monkeypatch.setattr(collect, 'collect_season', season)
    cli(['collect', '--season', '2027', '--out', str(tmp_path)])
    cli(['collect', '--season', '2027', '--out', str(tmp_path), '--today', '2027-03-20'])
    assert asked == [None, date(2027, 3, 20)]
