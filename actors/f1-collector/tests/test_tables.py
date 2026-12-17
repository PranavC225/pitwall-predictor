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


def test_numbers_are_float_unless_named_as_whole_numbers():
    table = to_table([{'lap_number': 2, 'speed': 300, 'rank': None}], int_columns={'lap_number', 'rank'})
    assert table.schema.field('lap_number').type == pa.int64()
    assert table.schema.field('speed').type == pa.float64()
    assert table.schema.field('rank').type == pa.int64()  # all empty, but its type is known


def test_schema_is_used_as_given():
    schema = pa.schema([('a', pa.int64()), ('b', pa.string())])
    assert to_table([{'a': 1}], schema=schema).schema == schema
    assert to_table([], schema=schema).schema == schema


def test_write_parquet_round_trip(tmp_path):
    path = tmp_path / 'a' / 'b.parquet'
    assert write_parquet([{'x': 1}, {'x': 2}], path, int_columns={'x'}) == 2
    assert pq.read_table(path).to_pylist() == [{'x': 1}, {'x': 2}]


def test_empty_rows_without_schema_write_no_file_and_clear_a_stale_one(tmp_path):
    path = tmp_path / 'empty.parquet'
    write_parquet([{'x': 1.0}], path)
    assert write_parquet([], path) == 0
    assert not path.exists()


def test_empty_rows_with_schema_write_a_typed_empty_file(tmp_path):
    path = tmp_path / 'empty.parquet'
    schema = pa.schema([('a', pa.int64())])
    assert write_parquet([], path, schema=schema) == 0
    assert pq.read_table(path).schema == schema


def test_weekends_with_different_shapes_read_back_as_one_dataset(tmp_path):
    # Weekend A's speeds happen to be whole numbers, weekend B's are not; B has an extra column.
    write_parquet([{'lap_number': 1, 'speed': 300}], tmp_path / 'laps' / '2026-01.parquet', int_columns={'lap_number'})
    write_parquet([{'lap_number': 1, 'speed': 301.5, 'extra': 'x'}], tmp_path / 'laps' / '2026-02.parquet',
                  int_columns={'lap_number'})
    write_parquet([], tmp_path / 'laps' / '2026-03.parquet')
    table = pa.concat_tables(
        [pq.read_table(f) for f in sorted((tmp_path / 'laps').glob('*.parquet'))], promote_options='default'
    )
    assert table.column('speed').to_pylist() == [300.0, 301.5]
    assert pq.read_table(tmp_path / 'laps').num_rows == 2


def test_whole_number_columns_never_turn_into_text():
    # OpenF1 sent position "RT" for one driver in 2026 round 17; the raw value stays in the snapshot.
    table = to_table([{'position': 1}, {'position': 'RT'}, {'position': '3'}, {'position': None}],
                     int_columns={'position'})
    assert table.schema.field('position').type == pa.int64()
    assert table.column('position').to_pylist() == [1, None, 3, None]
