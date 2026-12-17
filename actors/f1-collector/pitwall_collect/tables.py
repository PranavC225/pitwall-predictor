"""Rows to Parquet with column types that stay the same from one weekend's file to the next.

Each table folder holds one file per weekend and is read as one dataset, so types must not depend on the
values a weekend happens to have:
- a table with a known shape is written with its explicit schema, even when empty;
- otherwise numbers are float64 unless the column is named in int_columns, and a field whose kind
  changes between rows (a list in one row, a number in another) is stored as JSON text;
- an empty table with no known shape writes no file, since a file without columns would hide the
  other weekends' columns.
"""

from __future__ import annotations

import json
from collections.abc import Collection
from pathlib import Path
from typing import Any

import pyarrow as pa
import pyarrow.parquet as pq


def _kind(value: Any) -> str:
    if isinstance(value, bool):
        return 'bool'
    if isinstance(value, int | float):
        return 'number'
    if isinstance(value, str):
        return 'str'
    if isinstance(value, list):
        return 'list'
    return 'other'


def _column(values: list[Any], whole: bool) -> pa.Array:
    present = [v for v in values if v is not None]
    kinds = {_kind(v) for v in present}
    if not present:
        return pa.nulls(len(values), type=pa.int64() if whole else pa.null())
    if kinds == {'number'}:
        if whole and all(isinstance(v, int) or float(v).is_integer() for v in present):
            return pa.array([None if v is None else int(v) for v in values], type=pa.int64())
        return pa.array([None if v is None else float(v) for v in values], type=pa.float64())
    if len(kinds) == 1 and kinds != {'other'}:
        try:
            return pa.array(values)
        except (pa.ArrowInvalid, pa.ArrowTypeError):
            pass  # e.g. lists whose items change type
    return pa.array([None if v is None else json.dumps(v) for v in values], type=pa.string())


def to_table(
    rows: list[dict[str, Any]], *, schema: pa.Schema | None = None, int_columns: Collection[str] = ()
) -> pa.Table:
    if schema is not None:
        return pa.Table.from_pylist(rows, schema=schema)
    names: dict[str, None] = {}
    for row in rows:
        names.update(dict.fromkeys(row))
    return pa.table({name: _column([row.get(name) for row in rows], name in int_columns) for name in names})


def write_parquet(
    rows: list[dict[str, Any]],
    path: Path,
    *,
    schema: pa.Schema | None = None,
    int_columns: Collection[str] = (),
) -> int:
    if not rows and schema is None:
        path.unlink(missing_ok=True)
        return 0
    path.parent.mkdir(parents=True, exist_ok=True)
    pq.write_table(to_table(rows, schema=schema, int_columns=int_columns), path)
    return len(rows)
