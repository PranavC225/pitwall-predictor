"""Frozen copies of every API response a collection saw (the spec's input_snapshots).

Layout under the output root:
    snapshots/{source}/{season}/{round:02d}/{started_at}/{name}.json.gz   raw response bytes, gzipped
    snapshots/{source}/{season}/{round:02d}/{started_at}/manifest.parquet one row per file, with sha256

manifest.parquet is written last, so a folder without one is an unfinished run and is never read.
"""

from __future__ import annotations

import gzip
import hashlib
import json
import shutil
from datetime import UTC, datetime
from pathlib import Path
from types import TracebackType
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq

from .http import Fetched
from .tables import write_parquet

# Historical collection is not tied to a prediction stage (pre_season, race_week, post_quali).
STAGE = 'history'
MANIFEST = 'manifest.parquet'

_ID = [('race_id', pa.string()), ('stage', pa.string()), ('source', pa.string())]
MANIFEST_SCHEMA = pa.schema(_ID + [
    ('name', pa.string()), ('url', pa.string()), ('params', pa.string()), ('http_status', pa.int64()),
    ('retrieved_at', pa.string()), ('storage_path', pa.string()), ('sha256', pa.string()), ('bytes', pa.int64()),
])
# The spec's input_snapshots columns, plus n_files.
SNAPSHOT_ROW_SCHEMA = pa.schema(_ID + [
    ('retrieved_at', pa.string()), ('storage_path', pa.string()), ('n_files', pa.int64()),
])


class SnapshotError(Exception):
    """A snapshot that is missing or no longer matches its manifest."""


def snapshot_root(root: Path, source: str, season: int, round: int) -> Path:
    return root / 'snapshots' / source / str(season) / f'{round:02d}'


def latest_snapshot(root: Path, source: str, season: int, round: int) -> Path | None:
    folder = snapshot_root(root, source, season, round)
    if not folder.is_dir():
        return None
    finished = sorted(p for p in folder.iterdir() if (p / MANIFEST).is_file())
    return finished[-1] if finished else None


class SnapshotWriter:
    def __init__(
        self, root: Path, *, source: str, season: int, round: int, now: datetime | None = None
    ) -> None:
        started = now or datetime.now(UTC)
        self.root = root
        self.source = source
        self.retrieved_at = started.strftime('%Y-%m-%dT%H:%M:%S.%fZ')
        self.dir = snapshot_root(root, source, season, round) / started.strftime('%Y%m%dT%H%M%S%fZ')
        self._files: list[dict[str, Any]] = []

    def __enter__(self) -> SnapshotWriter:
        self.dir.mkdir(parents=True, exist_ok=False)
        return self

    def __exit__(
        self, exc_type: type[BaseException] | None, exc: BaseException | None, tb: TracebackType | None
    ) -> None:
        if exc_type is not None:
            shutil.rmtree(self.dir, ignore_errors=True)

    def _relative(self, path: Path) -> str:
        return path.relative_to(self.root).as_posix()

    def save(self, name: str, fetched: Fetched) -> None:
        path = self.dir / f'{name}.json.gz'
        # mtime=0 keeps the gzip bytes identical for identical responses.
        path.write_bytes(gzip.compress(fetched.body, mtime=0))
        self._files.append({
            'name': name,
            'url': fetched.url,
            'params': json.dumps(fetched.params, sort_keys=True),
            'http_status': fetched.status,
            'retrieved_at': fetched.retrieved_at,
            'storage_path': self._relative(path),
            'sha256': hashlib.sha256(fetched.body).hexdigest(),
            'bytes': len(fetched.body),
        })

    def finish(self, race_id: str) -> dict[str, Any]:
        """Writes the manifest and returns the run's input_snapshots row."""
        rows = [{'race_id': race_id, 'stage': STAGE, 'source': self.source, **f} for f in self._files]
        write_parquet(rows, self.dir / MANIFEST, schema=MANIFEST_SCHEMA)
        return snapshot_row(self.root, self.dir)


def read_manifest(folder: Path) -> list[dict[str, Any]]:
    return pq.read_table(folder / MANIFEST).to_pylist()


def snapshot_row(root: Path, folder: Path) -> dict[str, Any]:
    """The input_snapshots row for a finished snapshot, rebuilt from the folder alone."""
    first = read_manifest(folder)[0]
    started = datetime.strptime(folder.name, '%Y%m%dT%H%M%S%fZ')
    return {
        'race_id': first['race_id'],
        'stage': first['stage'],
        'source': first['source'],
        'retrieved_at': started.strftime('%Y-%m-%dT%H:%M:%S.%fZ'),
        'storage_path': folder.relative_to(root).as_posix(),
        'n_files': len(read_manifest(folder)),
    }


def load_snapshot(folder: Path) -> dict[str, Any]:
    """Returns {name: parsed JSON}, with None for 404 answers. Checks every file against its sha256."""
    data: dict[str, Any] = {}
    for entry in read_manifest(folder):
        body = gzip.decompress((folder / f'{entry["name"]}.json.gz').read_bytes())
        if hashlib.sha256(body).hexdigest() != entry['sha256']:
            raise SnapshotError(f'{entry["name"]} in {folder} no longer matches its manifest')
        data[entry['name']] = json.loads(body) if entry['http_status'] == 200 else None
    return data
