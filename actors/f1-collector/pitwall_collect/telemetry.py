"""Telemetry of each driver's fastest qualifying lap: OpenF1 car_data (speed, throttle, brake, gear, DRS, rpm)
and location (x, y, z), both at about 3.7 Hz.

The laps come from the weekend's collected OpenF1 tables, so a weekend is collected (collect.py) first. One
request per lap and endpoint, for the lap's own time window only. Layout, as for the other sources:

    snapshots/openf1_telemetry/{season}/{round:02d}/{started_at}/{endpoint}_{session_key}_{driver}.json.gz
    parquet/openf1_telemetry/{car_data|location}/{season}-{round:02d}.parquet
    parquet/coverage/openf1_telemetry/{season}-{round:02d}.parquet
    parquet/input_snapshots/openf1_telemetry/{season}-{round:02d}.parquet   written last: the weekend is done

A weekend with an input_snapshots row is skipped on the next run, so an interrupted run resumes where it stopped.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pyarrow.parquet as pq
from httpx2 import AsyncClient

from . import openf1
from .collect import _write
from .http import Fetcher
from .snapshots import SnapshotWriter

SOURCE = 'openf1_telemetry'
SESSIONS = ('Qualifying', 'Sprint Qualifying')
ENDPOINTS = ('car_data', 'location')
# OpenF1's free tier allows 3 requests a second and 30 a minute. One request every 2.5 seconds is 24 a minute,
# which leaves room for the server counting its minute differently from us.
INTERVAL = 2.5
# A 429 without Retry-After waits out a whole minute window, plus a margin, before the next attempt.
RATE_LIMITED_WAIT = 65.0
# Samples come every 0.27 s or so; the margin keeps the samples either side of the lap's start and end lines.
PAD_SECONDS = 2.0


@dataclass(frozen=True)
class Lap:
    session_key: int
    session_name: str
    driver_number: int
    lap_number: int
    date_start: str
    lap_duration: float

    def params(self) -> dict[str, Any]:
        """The lap's request: its driver in its session, from just before the lap starts to just after it ends.
        httpx sends 'date>' as date%3E=..., the form OpenF1 reads as a lower bound."""
        start = datetime.fromisoformat(self.date_start)
        pad = timedelta(seconds=PAD_SECONDS)
        return {
            'session_key': self.session_key,
            'driver_number': self.driver_number,
            'date>': (start - pad).isoformat(),
            'date<': (start + timedelta(seconds=self.lap_duration) + pad).isoformat(),
        }


def fastest_laps(sessions: list[dict[str, Any]], laps: list[dict[str, Any]]) -> list[Lap]:
    """Each driver's fastest timed lap in each qualifying session (Qualifying, Sprint Qualifying) of a weekend.
    Out-laps and laps without a time or start are not candidates."""
    names = {s['session_key']: s['session_name'] for s in sessions if s.get('session_name') in SESSIONS}
    best: dict[tuple[int, int], dict[str, Any]] = {}
    for lap in laps:
        if lap.get('session_key') not in names or lap.get('lap_duration') is None or not lap.get('date_start'):
            continue
        if lap.get('is_pit_out_lap'):
            continue
        key = (lap['session_key'], lap['driver_number'])
        if key not in best or lap['lap_duration'] < best[key]['lap_duration']:
            best[key] = lap
    order = {s['session_key']: s.get('date_start') or '' for s in sessions}
    return [
        Lap(int(k[0]), names[k[0]], int(k[1]), int(lap['lap_number']), lap['date_start'], float(lap['lap_duration']))
        for k, lap in sorted(best.items(), key=lambda item: (order[item[0][0]], item[0][1]))
    ]


@dataclass
class TelemetryReport:
    race_id: str
    state: str  # fetched, reused, planned, or no_laps
    laps: int
    requests: int
    rows: dict[str, int | None]


def _weekend(out: Path, part: str) -> tuple[dict[str, Any], list[Lap]]:
    sessions = pq.read_table(out / 'parquet' / 'openf1' / 'sessions' / part).to_pylist()
    laps_path = out / 'parquet' / 'openf1' / 'laps' / part
    laps = pq.read_table(laps_path).to_pylist() if laps_path.is_file() else []
    first = sessions[0]
    race = {'race_id': first['race_id'], 'season': int(first['season']), 'round': int(first['round'])}
    return race, fastest_laps(sessions, laps)


def weekends(out: Path, seasons: range, round: int | None = None) -> list[str]:
    """The collected OpenF1 weekends (file names like 2023-01.parquet), in order."""
    folder = out / 'parquet' / 'openf1' / 'sessions'
    parts = sorted(p.name for p in folder.glob('*.parquet')) if folder.is_dir() else []
    wanted = [p for p in parts if int(p[:4]) in seasons]
    return [p for p in wanted if round is None or int(p[5:7]) == round]


def make_fetcher(client: AsyncClient) -> Fetcher:
    return Fetcher(client, min_interval=INTERVAL, rate_limited_wait=RATE_LIMITED_WAIT)


async def collect_telemetry(
    out: Path,
    seasons: range,
    *,
    round: int | None = None,
    refresh: bool = False,
    dry_run: bool = False,
    on_weekend: Callable[[TelemetryReport], None] = lambda _r: None,
) -> list[TelemetryReport]:
    """Fetches the telemetry of every collected weekend in seasons that has none yet (all of them with
    refresh). dry_run counts the requests a run would make and sends none."""
    reports = []
    async with openf1.make_client() as client:
        fetcher = make_fetcher(client)
        for part in weekends(out, seasons, round):
            race, laps = _weekend(out, part)
            done = (out / 'parquet' / 'input_snapshots' / SOURCE / part).is_file()
            if not laps:
                report = TelemetryReport(race['race_id'], 'no_laps', 0, 0, {})
            elif done and not refresh:
                report = TelemetryReport(race['race_id'], 'reused', len(laps), 0, {})
            elif dry_run:
                report = TelemetryReport(race['race_id'], 'planned', len(laps), len(laps) * len(ENDPOINTS), {})
            else:
                report = await _fetch(out, race, laps, fetcher)
            on_weekend(report)
            reports.append(report)
    return reports


async def _fetch(out: Path, race: dict[str, Any], laps: list[Lap], fetcher: Fetcher) -> TelemetryReport:
    tables: dict[str, list[dict[str, Any]]] = {endpoint: [] for endpoint in ENDPOINTS}
    with SnapshotWriter(out, source=SOURCE, season=race['season'], round=race['round']) as writer:
        for lap in laps:
            tags = {**race, 'session_name': lap.session_name, 'lap_number': lap.lap_number,
                    'lap_date_start': lap.date_start, 'lap_duration': lap.lap_duration}
            for endpoint in ENDPOINTS:
                fetched = await fetcher.get(f'/{endpoint}', lap.params())
                writer.save(f'{endpoint}_{lap.session_key}_{lap.driver_number}', fetched)
                payload = fetched.json() if fetched.status == 200 else []
                tables[endpoint] += [{**tags, **row} for row in payload if isinstance(row, dict)]
        writer.finish(race['race_id'])
    rows = _write(out, SOURCE, race, tables, writer.dir)
    return TelemetryReport(race['race_id'], 'fetched', len(laps), len(laps) * len(ENDPOINTS), rows)
