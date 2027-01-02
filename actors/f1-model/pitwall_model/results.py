"""Sends a race weekend's results to the app: one request per race, as docs/results-ingest.md defines it.
Every request is checked locally against the schema and the rules first; nothing that fails is written or sent.

    python -m pitwall_model publish-results --season 2027 --round N [--round M ...] [--dry-run]
"""

from __future__ import annotations

import argparse
import json
import os
import re
from pathlib import Path
from typing import Any

import pandas as pd
from jsonschema import Draft202012Validator
from pitwall_collect.history import read_folder

from . import entries, publish

RACE_POINTS = (25, 18, 15, 12, 10, 8, 6, 4, 2, 1)
SPRINT_POINTS = (8, 7, 6, 5, 4, 3, 2, 1)
POINTS = {'race': RACE_POINTS, 'sprint': SPRINT_POINTS}
# A race stopped early: the leader ran at least two laps but under 25 %, 25 to under 50 %, 50 to under 75 % of the
# distance (FIA 2027 Formula 1 Regulations, Section A, issue 1, Article A2.2.1). A sprint has no such scale: it gives
# full points, or none under 50 %.
REDUCED_RACE_POINTS = ((6, 4, 3, 2, 1), (13, 10, 8, 6, 5, 4, 3, 2, 1), (19, 14, 12, 10, 8, 6, 4, 3, 2, 1))
TABLES = {'race': 'results', 'sprint': 'sprint_results'}
FINISHED = re.compile(r'^(Finished|Lapped|\+\d+ Laps?)$')


def load_schema(docs: Path) -> dict[str, Any]:
    return json.loads((docs / 'results-ingest.schema.json').read_text())


def _points(table: tuple[int, ...], finish_position: int | None) -> int:
    return table[finish_position - 1] if finish_position is not None and 1 <= finish_position <= len(table) else 0


def points_for(session: str, finish_position: int | None) -> int:
    return _points(POINTS[session], finish_position)


def _has_points(entry: dict[str, Any], table: tuple[int, ...]) -> bool:
    points = entry.get('points')
    return isinstance(points, (int, float)) and abs(points - _points(table, _finish(entry))) <= 1e-9


def _finish(entry: dict[str, Any]) -> int | None:
    return entry['finish_position'] if isinstance(entry.get('finish_position'), int) else None


def status_for(position_text: str, status: str) -> str:
    """Jolpica's positionText and status as the app's status. positionText decides; status only separates a
    classified finish from a classified retirement, and a non-start from a retirement."""
    if position_text.isdigit():
        return 'finished' if FINISHED.match(status or '') else 'dnf'
    if position_text in ('D', 'E'):
        return 'dsq'
    if position_text in ('W', 'F') or status == 'Did not start':
        return 'dns'
    if position_text in ('R', 'N'):
        return 'dnf'
    raise ValueError(f'unknown Jolpica positionText {position_text!r} (status {status!r})')


def session_entries(rows: pd.DataFrame, session: str, codes: dict[str, str]) -> list[dict[str, Any]]:
    """Collector rows (driver_id, grid, position_text, status) as request entries, in finishing order."""
    out = []
    for row in rows.to_dict('records'):
        text = str(row['position_text'])
        finish = int(text) if text.isdigit() else None
        grid = None if pd.isna(row['grid']) or int(row['grid']) == 0 else int(row['grid'])  # 0: pit-lane start
        out.append({'driver_code': codes.get(row['driver_id'], f"?{row['driver_id']}"), 'grid': grid,
                    'finish_position': finish, 'status': status_for(text, row['status']),
                    'points': _number(row['points'])})
    return sorted(out, key=lambda e: (e['finish_position'] is None, e['finish_position'] or 0, e['driver_code']))


def _number(x: Any) -> int | float:
    x = float(x) if not pd.isna(x) else 0.0
    return int(x) if x.is_integer() else x


def _weekend(out: Path, table: str, season: int, round_number: int) -> pd.DataFrame:
    folder = read_folder(out / 'parquet' / 'jolpica' / table)
    if folder is None:
        return pd.DataFrame()
    df = folder.to_pandas()
    return df[(df['season'] == season) & (df['round'] == round_number)]


def build(out: Path, race: dict[str, Any], lineup: pd.DataFrame) -> dict[str, Any]:
    """One race's request from the collector output. race: a calendar row (season, round, circuit_id,
    is_sprint). Raises ValueError when the collector has no usable result for it."""
    season, round_number = int(race['season']), int(race['round'])
    race_id = f"{season}-{round_number:02d}-{race['circuit_id']}"
    codes = dict(zip(lineup['driver_id'], lineup['driver_code'], strict=True))
    names = dict(zip(lineup['driver_id'], lineup['full_name'], strict=True))
    home = dict(zip(lineup['driver_id'], lineup['constructor_id'], strict=True))
    team_of = dict(zip(lineup['constructor_id'], lineup['team'], strict=True))
    reserves: dict[str, dict[str, Any]] = {}
    drove_for: dict[str, str] = {}
    request: dict[str, Any] = {'season': season, 'round': round_number}
    sessions = ('race', 'sprint') if _bool(race['is_sprint']) else ('race',)
    for session in sessions:
        rows = _weekend(out, TABLES[session], season, round_number)
        if rows.empty:
            raise publish.NotOutYet(f'no {session} result in the collector data for {season} round {round_number} yet')
        found = set(rows['race_id'])
        if found != {race_id}:
            raise ValueError(f"the collector's {season} round {round_number} is {sorted(found)}, "
                             f'the calendar says {race_id}')
        for row in rows.to_dict('records'):
            driver_id, constructor = row['driver_id'], row['constructor_id']
            if drove_for.setdefault(driver_id, constructor) != constructor:
                raise ValueError(f"{row['driver_code']} ({driver_id}) drove for {drove_for[driver_id]} in the race and "
                                 f'{constructor} in the sprint; the request has one team per driver')
            if driver_id not in reserves and home.get(driver_id) != constructor:
                reserves[driver_id] = reserve(out, race_id, row | {'driver_code': codes.get(driver_id, row['driver_code'])},
                                              team_of, names.get(driver_id))
        request[session] = session_entries(rows, session, codes | {k: r['driver_code'] for k, r in reserves.items()})
    if reserves:
        request['reserves'] = list(reserves.values())
    return request


def reserve(out: Path, race_id: str, row: dict[str, Any], team_of: dict[str, str], name: str | None) -> dict[str, Any]:
    """A Jolpica entrant who is not on the season line-up, or on it for another team: his team from his constructor,
    his name from the line-up (`name`) or else from the weekend's OpenF1 entry list."""
    code, number = row['driver_code'], int(row['driver_number'])
    if row['constructor_id'] not in team_of:
        raise ValueError(f"reserve {code} ({row['driver_id']}): constructor {row['constructor_id']!r} is not on the line-up")
    if name is not None:
        return {'driver_code': code, 'full_name': name, 'team': team_of[row['constructor_id']], 'driver_number': number}
    entered, _ = entries.openf1_drivers(out, race_id, ('Race', 'Sprint', 'Qualifying', 'Sprint Qualifying'))
    match = entered[(entered['name_acronym'] == code) | (entered['driver_number'] == number)]
    if match.empty:
        raise ValueError(f"reserve {code} ({row['driver_id']}): OpenF1 has no entry list naming him for {race_id}")
    return {'driver_code': code, 'full_name': entries.full_name(match.iloc[0].to_dict()),
            'team': team_of[row['constructor_id']], 'driver_number': number}


def _bool(x: Any) -> bool:
    return x if isinstance(x, bool) else str(x).strip().lower() == 'true'


def validate(request: dict[str, Any], schema: dict[str, Any], lineup: dict[str, str],
             calendar: dict[tuple[int, int], bool]) -> list[str]:
    """Every failed rule of docs/results-ingest.md, as 'rule N: ...'; empty when the request is valid.
    lineup: the season line-up, driver_code -> team (entries.teams). calendar: (season, round) -> is_sprint."""
    errors = [f"rule 1: {'/'.join(str(p) for p in e.absolute_path) or 'body'}: {e.message}"
              for e in Draft202012Validator(schema).iter_errors(request)]
    key = (request.get('season'), request.get('round'))
    if key not in calendar:
        errors.append(f'rule 2: season {key[0]} round {key[1]} is not on the calendar')
    elif calendar[key] != ('sprint' in request):
        errors.append('rule 3: a sprint weekend needs a sprint result' if calendar[key]
                      else 'rule 3: not a sprint weekend, but the request has a sprint result')
    reserves = [r for r in request.get('reserves', []) if isinstance(r, dict)]
    used: set[Any] = set()
    for session in ('race', 'sprint'):
        rows = [e for e in request.get(session, []) if isinstance(e, dict)] if session in request else None
        if rows is None:
            continue
        codes = [e.get('driver_code') for e in rows]
        used |= set(codes)
        errors += entries.lineup_errors(codes, reserves, lineup, 4, f'{session}: ')
        # Unique and starting at 1, not necessarily 1..k: after a post-race disqualification Jolpica can leave a
        # gap (2023 United States: 1-15, 19, 20; 2024 Belgium: 1-18, 20).
        classified = [e['finish_position'] for e in rows if isinstance(e.get('finish_position'), int)]
        if len(set(classified)) < len(classified):
            errors.append(f'rule 5: {session}: classified positions repeated: '
                          f'{sorted({p for p in classified if classified.count(p) > 1})}')
        if not classified:
            errors.append(f'rule 5: {session}: no driver is classified')
        elif min(classified) != 1:
            errors.append(f'rule 5: {session}: classified positions start at {min(classified)}, not 1')
        grid = [e['grid'] for e in rows if isinstance(e.get('grid'), int)]
        if len(set(grid)) < len(grid):
            errors.append(f'rule 6: {session}: grid slots repeated: {sorted({g for g in grid if grid.count(g) > 1})}')
        # One scale for the whole race: one different value and the full table counts.
        stopped_early = session == 'race' and any(all(_has_points(e, t) for e in rows) for t in REDUCED_RACE_POINTS)
        for e in rows:
            finish = _finish(e)
            if not stopped_early and not _has_points(e, POINTS[session]):
                errors.append(f"rule 7: {session}: {e.get('driver_code')} has {e.get('points')} points, "
                              f'the table gives {points_for(session, finish)} for position {finish}')
            status = e.get('status')
            if (status == 'finished' and finish is None) or (status in ('dns', 'dsq') and finish is not None):
                errors.append(f"rule 8: {session}: {e.get('driver_code')} is {status} with finish_position {finish}")
    errors += entries.reserve_errors(reserves, used, lineup, 4)
    return errors


def describe(request: dict[str, Any]) -> str:
    parts = []
    for session in ('race', 'sprint'):
        if session in request:
            rows = request[session]
            winner = next((e['driver_code'] for e in rows if e['finish_position'] == 1), '?')
            classified = sum(e['finish_position'] is not None for e in rows)
            parts.append(f'{session}: {len(rows)} drivers, P1 {winner}, {classified} classified, '
                         f"{sum(e['points'] for e in rows):g} points")
    return '; '.join(parts)


def stored(body: dict[str, Any]) -> str:
    s = body.get('stored', {})
    return f"stored {s.get('race', '?')} race results, {s.get('sprint', 0)} sprint results"


def results_url(config: dict[str, str]) -> str:
    """INGEST_RESULTS_URL if set, else INGEST_URL with its last path segment /predictions swapped for /results."""
    if config.get('INGEST_RESULTS_URL'):
        return config['INGEST_RESULTS_URL']
    url = config.get('INGEST_URL', '')
    if not url.rstrip('/').endswith('/predictions'):
        raise ValueError('set INGEST_RESULTS_URL, or INGEST_URL ending in /api/admin/predictions')
    return url.rstrip('/').removesuffix('/predictions') + '/results'


def run(out: Path, calendar: pd.DataFrame, lineup: pd.DataFrame, schema: dict[str, Any], rounds: list[int],
        dry_run: bool, out_dir: Path, url: str | None = None, token: str | None = None) -> int:
    races = calendar[calendar['round'].isin(rounds)].sort_values('round')
    if races.empty or len(races) != len(set(rounds)):
        print(f'rounds {sorted(set(rounds) - set(races["round"]))} are not on the calendar')
        return 1
    sprint = {(int(s), int(r)): _bool(x) for s, r, x in zip(calendar['season'], calendar['round'],
                                                           calendar['is_sprint'], strict=True)}
    codes = entries.teams(lineup)
    built = []
    for race in races.to_dict('records'):
        label = f"round {race['round']} {race['name']}"
        try:
            request = build(out, race, lineup)
        except ValueError as error:
            print(f'{label}: {error}; nothing was written or sent.')
            return publish.NOT_OUT_YET if isinstance(error, publish.NotOutYet) else 1
        errors = validate(json.loads(json.dumps(request)), schema, codes, sprint)
        if errors:
            print(f'{label}: fails local validation; nothing was written or sent.')
            for error in errors[:20]:
                print('  ' + error)
            return 1
        built.append((request, label))

    if dry_run:
        out_dir.mkdir(parents=True, exist_ok=True)
        for request, label in built:
            path = out_dir / f"{request['season']}-{request['round']}.json"
            path.write_text(json.dumps(request, indent=1) + '\n')
            print(f'{label}: {describe(request)} -> {path}')
        print(f'dry run: {len(built)} requests written, nothing sent.')
        return 0
    if not url or not token:
        print('INGEST_URL and INGEST_TOKEN must be set (actors/f1-model/.env) to send.')
        return 1
    for request, label in built:
        print(f'{label}: {describe(request)}')
    return publish.send_all([r for r, _ in built], url, token, stored=stored)


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog='pitwall_model publish-results')
    parser.add_argument('--season', type=int, required=True)
    parser.add_argument('--round', type=int, action='append', dest='rounds', required=True,
                        help='one race (repeatable)')
    parser.add_argument('--dry-run', action='store_true', help='write the requests to --out and send nothing')
    parser.add_argument('--lineup', type=Path)
    parser.add_argument('--calendar', type=Path)
    parser.add_argument('--out', type=Path, default=Path('out/results'))
    parser.add_argument('--env', type=Path, default=Path('.env'))
    parser.add_argument('--data', type=Path, default=Path(os.environ.get('PITWALL_DATA', 'data')))
    parser.add_argument('--docs', type=Path, default=Path(os.environ.get('PITWALL_DOCS', '../../docs')))
    args = parser.parse_args(argv)

    calendar = publish.load_calendar(args.calendar or Path(f'calendar_{args.season}.csv'))
    calendar = calendar[calendar['season'] == args.season]
    lineup = publish.load_lineup(args.lineup or Path(f'lineup_{args.season}.csv'))
    url = token = None
    if not args.dry_run:
        config = publish.load_config(args.env, ('INGEST_URL', 'INGEST_TOKEN', 'INGEST_RESULTS_URL'))
        try:
            url = results_url(config)
            publish.check_url(url)
        except ValueError as error:
            print(error)
            return 1
        token = config['INGEST_TOKEN']
    return run(args.data, calendar, lineup, load_schema(args.docs), args.rounds, args.dry_run, args.out,
               url=url, token=token)
