import json
import os
from pathlib import Path

import numpy as np

from pitwall_model import sim_export, sim_inputs

PARITY = Path(os.environ.get('PITWALL_SIM', '../../data/sim')) / 'fixtures' / 'parity.json'


def test_a_settings_file_gives_back_the_setup_it_was_made_from():
    for case in sim_export.parity_cases():
        doc = json.loads(json.dumps(case['setup']))
        setup = sim_export.from_json(doc)
        codes = [d['driver_code'] for d in doc['drivers']]
        again = sim_export.from_json(json.loads(json.dumps(sim_export.to_json(setup, codes))))
        a, b = sim_inputs.run(setup, 200, 3), sim_inputs.run(again, 200, 3)
        assert np.array_equal(a.position, b.position) and sorted(setup.plans) == sorted(again.plans)


def test_the_parity_fixture_was_made_by_this_engine():
    # The TypeScript port is checked against this fixture; rebuild it with `sim-export --parity` after an engine change.
    fixture = json.loads(PARITY.read_text())
    assert fixture['engine'] == sim_export.engine_hash()
    assert [c['name'] for c in fixture['cases']] == [c['name'] for c in sim_export.parity_cases()]
