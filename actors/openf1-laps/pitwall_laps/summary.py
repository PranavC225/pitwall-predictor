"""Pure lap maths: turns OpenF1 lap rows into one summary row per driver."""

from __future__ import annotations

from statistics import median
from typing import Any


def _lap_time(lap: dict[str, Any]) -> float | None:
    value = lap.get('lap_duration')
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
        return None
    return float(value)


def summarize_laps(laps: list[dict[str, Any]], drivers: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """One row per driver who set at least one lap, fastest best lap first.

    - laps_recorded: every lap row OpenF1 has for the driver.
    - timed_laps: laps with a valid lap time.
    - best_lap_s: fastest valid lap, pit-out laps included (a pit-out lap is never the fastest in practice).
    - median_lap_s: typical race pace, from valid laps that are not pit-out laps.
    """
    info = {d.get('driver_number'): d for d in drivers if isinstance(d.get('driver_number'), int)}
    by_driver: dict[int, list[dict[str, Any]]] = {}
    for lap in laps:
        number = lap.get('driver_number')
        if isinstance(number, int):
            by_driver.setdefault(number, []).append(lap)

    rows: list[dict[str, Any]] = []
    for number, driver_laps in by_driver.items():
        times = [t for t in (_lap_time(lap) for lap in driver_laps) if t is not None]
        clean = [
            t
            for lap in driver_laps
            if not lap.get('is_pit_out_lap') and (t := _lap_time(lap)) is not None
        ]
        driver = info.get(number, {})
        rows.append(
            {
                'driver_number': number,
                'driver_code': driver.get('name_acronym'),
                'driver_name': driver.get('full_name'),
                'team_name': driver.get('team_name'),
                'laps_recorded': len(driver_laps),
                'timed_laps': len(times),
                'pit_out_laps': sum(1 for lap in driver_laps if lap.get('is_pit_out_lap')),
                'best_lap_s': round(min(times), 3) if times else None,
                'median_lap_s': round(median(clean), 3) if clean else None,
            }
        )
    rows.sort(key=lambda r: (r['best_lap_s'] is None, r['best_lap_s'] or 0.0, r['driver_number']))
    return rows
