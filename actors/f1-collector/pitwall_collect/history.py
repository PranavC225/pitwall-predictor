"""Point-in-time reads of collected history, for features and the walk-forward backtest.

The cutoff is a race date, not a stage or a round number: a row is returned only if its race (looked up in
parquet/jolpica/races) was run strictly before the cutoff. Rows of unknown races are never returned.
"""

from __future__ import annotations

from pathlib import Path

import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq


def _read_folder(folder: Path) -> pa.Table | None:
    files = sorted(folder.glob('*.parquet')) if folder.is_dir() else []
    if not files:
        return None
    return pa.concat_tables([pq.read_table(f) for f in files], promote_options='default')


def read_before(out: Path, source: str, table: str, before: str) -> pa.Table | None:
    """Rows of `table` from races run before the date `before` (YYYY-MM-DD).

    Returns None when the table was never collected: unknown, which callers must not treat as zero rows.
    """
    rows = _read_folder(out / 'parquet' / source / table)
    if rows is None:
        return None
    races = _read_folder(out / 'parquet' / 'jolpica' / 'races')
    if races is None:
        return rows.slice(0, 0)
    earlier = races.filter(pc.less(races.column('date'), pa.scalar(before)))
    return rows.filter(pc.is_in(rows.column('race_id'), value_set=earlier.column('race_id')))
