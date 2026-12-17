import json

import pyarrow as pa
import pyarrow.parquet as pq

from pitwall_collect.tables import to_table, write_parquet


def test_int_and_float_mix_becomes_float():
    table = to_table([{'lap_duration': 93}, {'lap_duration': 92.4}, {'lap_duration': None}])
    assert table.schema.field('lap_duration').type == pa.float64()
    assert table.column('lap_duration').to_pylist() == [93.0, 92.4, None]


def test_mixed_kinds_become_json_text():
    rows = [{'gap': [0, 0, 0]}, {'gap': 0}, {'gap': '+1 LAP'}, {'gap': None}]
    table = to_table(rows)
    assert table.schema.field('gap').type == pa.string()
    assert table.column('gap').to_pylist() == ['[0, 0, 0]', '0', '"+1 LAP"', None]
    assert json.loads(table.column('gap')[0].as_py()) == [0, 0, 0]


def test_dicts_become_json_text_and_lists_stay_lists():
    table = to_table([{'meta': {'a': 1}, 'seg': [1, None, 3]}, {'meta': None, 'seg': None}])
    assert table.column('meta').to_pylist() == ['{"a": 1}', None]
    assert table.column('seg').to_pylist() == [[1, None, 3], None]


def test_columns_keep_first_seen_order_and_missing_keys_are_null():
    table = to_table([{'b': 1, 'a': 'x'}, {'a': 'y', 'c': True}])
    assert table.column_names == ['b', 'a', 'c']
    assert table.column('c').to_pylist() == [None, True]


def test_all_null_column_is_kept():
    assert to_table([{'x': None}]).column('x').to_pylist() == [None]


def test_write_parquet_round_trip(tmp_path):
    path = tmp_path / 'a' / 'b.parquet'
    assert write_parquet([{'x': 1}, {'x': 2}], path) == 2
    assert pq.read_table(path).to_pylist() == [{'x': 1}, {'x': 2}]


def test_write_parquet_empty_rows(tmp_path):
    path = tmp_path / 'empty.parquet'
    assert write_parquet([], path) == 0
    assert pq.read_table(path).num_rows == 0
