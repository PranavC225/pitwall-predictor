"""Point-in-time reads: features for round k never see data from round k or later."""

from pitwall_collect.history import read_before, read_folder
from pitwall_collect.tables import write_parquet

RACES = [
    {'race_id': '2026-01-albert_park', 'season': 2026, 'round': 1, 'date': '2026-03-08'},
    {'race_id': '2026-02-shanghai', 'season': 2026, 'round': 2, 'date': '2026-03-15'},
    {'race_id': '2026-03-suzuka', 'season': 2026, 'round': 3, 'date': '2026-03-29'},
]


def collected(tmp_path):
    parquet = tmp_path / 'parquet'
    for race in RACES:
        part = f'{race["season"]}-{race["round"]:02d}.parquet'
        write_parquet([race], parquet / 'jolpica' / 'races' / part, int_columns={'season', 'round'})
        laps = [{'race_id': race['race_id'], 'lap_number': n, 'lap_duration': 90.0 + n} for n in (1, 2)]
        write_parquet(laps, parquet / 'openf1' / 'laps' / part, int_columns={'lap_number'})
    # A row whose race is unknown to the races table: its date cannot be checked, so it must never be read.
    write_parquet([{'race_id': '2026-99-nowhere', 'lap_number': 1, 'lap_duration': 1.0}],
                  parquet / 'openf1' / 'laps' / '2026-99.parquet', int_columns={'lap_number'})
    return tmp_path


def race_ids(table) -> set[str]:
    return set(table.column('race_id').to_pylist())


def test_features_for_round_k_never_read_round_k_or_later(tmp_path):
    out = collected(tmp_path)
    for k, race in enumerate(RACES):
        earlier = {r['race_id'] for r in RACES[:k]}
        for source, table in (('openf1', 'laps'), ('jolpica', 'races')):
            got = read_before(out, source, table, race['date'])
            assert race_ids(got) == earlier, (k, table)


def test_cutoff_is_the_race_date_not_the_round_number(tmp_path):
    out = collected(tmp_path)
    # The day after round 2's race: rounds 1 and 2 are history, round 3 is not.
    assert race_ids(read_before(out, 'openf1', 'laps', '2026-03-16')) == {'2026-01-albert_park', '2026-02-shanghai'}


def test_a_table_never_collected_is_unknown_not_empty(tmp_path):
    out = collected(tmp_path)
    assert read_before(out, 'openf1', 'pit', '2026-03-29') is None


def test_read_folder_unifies_a_column_that_is_empty_in_some_weekends(tmp_path):
    folder = tmp_path / 'pit'
    # 2023 weekends have no stop_duration at all (a column with no type); later weekends have numbers.
    write_parquet([{'race_id': 'a', 'stop_duration': None}], folder / '2023-07.parquet')
    write_parquet([{'race_id': 'b', 'stop_duration': 2.4}], folder / '2026-01.parquet')
    table = read_folder(folder)
    assert str(table.schema.field('stop_duration').type) == 'double'
    assert table.column('stop_duration').to_pylist() == [None, 2.4]
    assert read_folder(tmp_path / 'never') is None
