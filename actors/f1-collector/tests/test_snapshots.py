import gzip
import hashlib
from datetime import UTC, datetime

import pyarrow.parquet as pq
import pytest

from pitwall_collect.http import Fetched
from pitwall_collect.snapshots import STAGE, SnapshotError, SnapshotWriter, latest_snapshot, load_snapshot


def fetched(body: bytes, status: int = 200) -> Fetched:
    return Fetched(url='https://x.test/laps?meeting_key=1', params={'meeting_key': 1}, status=status,
                   body=body, retrieved_at='2026-12-17T09:00:00.000000Z')


def write(root, when: datetime, body: bytes = b'[{"lap": 1}]'):
    with SnapshotWriter(root, source='openf1', season=2026, round=3, now=when) as writer:
        writer.save('laps', fetched(body))
        writer.save('pit', fetched(b'{"detail": "No results found."}', status=404))
        row = writer.finish('2026-03-suzuka')
    return writer.dir, row


def test_stores_exact_bytes_and_manifest(tmp_path):
    folder, row = write(tmp_path, datetime(2026, 12, 17, 9, 0, tzinfo=UTC))
    assert folder == tmp_path / 'snapshots' / 'openf1' / '2026' / '03' / '20261217T090000000000Z'
    assert gzip.decompress((folder / 'laps.json.gz').read_bytes()) == b'[{"lap": 1}]'

    manifest = pq.read_table(folder / 'manifest.parquet').to_pylist()
    laps = next(m for m in manifest if m['name'] == 'laps')
    assert laps['sha256'] == hashlib.sha256(b'[{"lap": 1}]').hexdigest()
    assert laps['storage_path'] == 'snapshots/openf1/2026/03/20261217T090000000000Z/laps.json.gz'
    assert laps['url'] == 'https://x.test/laps?meeting_key=1'
    assert laps['http_status'] == 200
    assert laps['race_id'] == '2026-03-suzuka'

    # One row in the shape of the spec's input_snapshots table.
    assert row == {
        'race_id': '2026-03-suzuka',
        'stage': STAGE,
        'source': 'openf1',
        'retrieved_at': '2026-12-17T09:00:00.000000Z',
        'storage_path': 'snapshots/openf1/2026/03/20261217T090000000000Z',
        'n_files': 2,
    }


def test_load_returns_parsed_json_and_none_for_not_found(tmp_path):
    folder, _ = write(tmp_path, datetime(2026, 12, 17, 9, 0, tzinfo=UTC))
    assert load_snapshot(folder) == {'laps': [{'lap': 1}], 'pit': None}


def test_load_refuses_a_changed_file(tmp_path):
    folder, _ = write(tmp_path, datetime(2026, 12, 17, 9, 0, tzinfo=UTC))
    (folder / 'laps.json.gz').write_bytes(gzip.compress(b'[{"lap": 2}]'))
    with pytest.raises(SnapshotError, match='laps'):
        load_snapshot(folder)


def test_latest_snapshot_ignores_unfinished_runs(tmp_path):
    assert latest_snapshot(tmp_path, 'openf1', 2026, 3) is None
    older, _ = write(tmp_path, datetime(2026, 12, 1, tzinfo=UTC))
    newer, _ = write(tmp_path, datetime(2026, 12, 2, tzinfo=UTC))
    (newer.parent / '20261203T000000000000Z').mkdir()  # a run that never finished
    assert latest_snapshot(tmp_path, 'openf1', 2026, 3) == newer
    assert older != newer


def test_failed_run_leaves_nothing_behind(tmp_path):
    with pytest.raises(RuntimeError):
        with SnapshotWriter(tmp_path, source='openf1', season=2026, round=3) as writer:
            writer.save('laps', fetched(b'[]'))
            raise RuntimeError('network gone')
    assert not writer.dir.exists()
    assert latest_snapshot(tmp_path, 'openf1', 2026, 3) is None
