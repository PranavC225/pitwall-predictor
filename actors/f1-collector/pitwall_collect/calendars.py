"""Our own round numbers, which a season keeps when Jolpica changes its own.

Jolpica numbers the races that are on its schedule now: when one is dropped, every later race moves up (in 2026
Bahrain and Jeddah went, and Miami became round 4). A season with a calendar file is asked for by circuit and
stored under the calendar's round. One without it uses Jolpica's numbers, and so does the Apify Actor, whose image
has no calendar files.
"""

from __future__ import annotations

import csv
from datetime import date
from pathlib import Path
from typing import NamedTuple

# In the container this is /f1-model, a mount in docker-compose.yml.
CALENDARS = Path(__file__).resolve().parents[2] / 'f1-model'


class OurRace(NamedTuple):
    circuit_id: str  # Jolpica's
    race_date: date


def load_calendar(season: int) -> dict[int, OurRace] | None:
    """Our rounds, or None when the season has no calendar file."""
    path = CALENDARS / f'calendar_{season}.csv'
    if not path.is_file():
        return None
    with path.open(newline='', encoding='utf-8') as handle:
        return {int(row['round']): OurRace(row['circuit_id'], date.fromisoformat(row['race_date']))
                for row in csv.DictReader(handle)}
