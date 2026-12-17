from pitwall_collect.circuits import load_circuit_map

# The 2027 calendar's circuit slugs, as in drizzle/migrations/0005_races_2027_official_calendar.sql.
CALENDAR_2027 = [
    'bahrain', 'jeddah', 'albert-park', 'suzuka', 'shanghai', 'miami', 'montreal', 'monaco', 'portimao',
    'silverstone', 'red-bull-ring', 'spa', 'hungaroring', 'monza', 'madring', 'baku', 'istanbul', 'marina-bay',
    'cota', 'mexico-city', 'interlagos', 'las-vegas', 'lusail', 'yas-marina',
]
# Raced only in 2020-2021 within Pitwall's history, before OpenF1's data starts in 2023.
NO_OPENF1 = {'portimao', 'istanbul'}


def test_every_2027_circuit_maps_to_jolpica_and_openf1():
    by_slug = {row['app_slug']: row for row in load_circuit_map()}
    assert sorted(by_slug) == sorted(CALENDAR_2027)
    for slug in CALENDAR_2027:
        assert by_slug[slug]['jolpica_circuit_id'], slug
        assert bool(by_slug[slug]['openf1_circuit_short_name']) == (slug not in NO_OPENF1), slug


def test_ids_are_unique():
    rows = load_circuit_map()
    for column in ('app_slug', 'jolpica_circuit_id'):
        assert len({r[column] for r in rows}) == len(rows), column
    openf1 = [r['openf1_circuit_short_name'] for r in rows if r['openf1_circuit_short_name']]
    assert len(set(openf1)) == len(openf1)


def test_names_that_differ_between_sources():
    by_slug = {row['app_slug']: row for row in load_circuit_map()}
    assert by_slug['cota']['jolpica_circuit_id'] == 'americas'
    assert by_slug['lusail']['jolpica_circuit_id'] == 'losail'
    assert by_slug['montreal']['jolpica_circuit_id'] == 'villeneuve'
    assert by_slug['marina-bay']['openf1_circuit_short_name'] == 'Singapore'
