"""The hand-checked map from the app's circuit slugs to Jolpica and OpenF1 circuit names.

Checked on 17 December 2026 against Jolpica's 2018-2026 schedules and OpenF1's 2023-2026 meetings.
An empty OpenF1 name means OpenF1 has no race there (Portimao and Istanbul last raced in 2021).
"""

from __future__ import annotations

import csv
from pathlib import Path

CIRCUIT_MAP = Path(__file__).resolve().parent.parent / 'circuits_map.csv'


def load_circuit_map(path: Path = CIRCUIT_MAP) -> list[dict[str, str]]:
    with path.open(newline='', encoding='utf-8') as handle:
        return list(csv.DictReader(handle))
