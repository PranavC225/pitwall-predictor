"""Who drives this weekend. The season line-up (lineup_2027.csv) is the default; once OpenF1 publishes the weekend's
entry list, a reserve who stands in for a line-up driver replaces him and is sent with his name, team and number. So
is a line-up driver who drives for another team than the season line-up's (docs/predictions-ingest.md,
docs/results-ingest.md)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pandas as pd
from pitwall_collect.history import read_folder

from . import features

# The OpenF1 sessions whose drivers are the race's entry list, most telling first. Never Practice 1: teams lend
# their seats to rookies there (2026 round 19: Hirakawa in FP1, Ocon in FP2, Hirakawa from FP3 on).
ENTRY_SESSIONS = {
    'race_week': ('Qualifying', 'Sprint Qualifying', 'Sprint', 'Practice 3', 'Practice 2'),
    'post_quali': ('Qualifying',),
}
COLUMNS = ['driver_id', 'driver_code', 'driver_number', 'constructor_id']


class NotOutYet(ValueError):
    """The collector's data has no row of a session this needs yet."""


def teams(lineup: pd.DataFrame) -> dict[str, str]:
    """driver_code -> team, the season line-up as the validators need it."""
    return dict(zip(lineup['driver_code'], lineup['team'], strict=True))


def known_driver_ids(out: Path) -> dict[str, str]:
    """driver_code -> Jolpica driver_id, the most recent use of each code in the collected results."""
    folder = read_folder(out / 'parquet' / 'jolpica' / 'results')
    if folder is None:
        return {}
    df = folder.select(['season', 'round', 'driver_id', 'driver_code']).to_pandas().dropna(subset=['driver_code'])
    df = df.sort_values(['season', 'round'])
    return dict(zip(df['driver_code'], df['driver_id'], strict=True))


def openf1_drivers(out: Path, race_id: str, sessions: tuple[str, ...]) -> tuple[pd.DataFrame, str | None]:
    """The drivers of the first session in `sessions` that OpenF1 has for this race, and its name."""
    drivers = features._weekend(out, 'openf1', 'drivers', race_id,
                                ['session_key', 'driver_number', 'name_acronym', 'first_name', 'last_name',
                                 'full_name', 'team_name'])
    if drivers.empty:
        return drivers, None
    names = features._weekend(out, 'openf1', 'sessions', race_id, ['session_key', 'session_name'])
    drivers = drivers.merge(names, on='session_key')
    for session in sessions:
        rows = drivers[drivers['session_name'] == session]
        if not rows.empty:
            return rows.drop_duplicates('driver_number').reset_index(drop=True), session
    return drivers.iloc[0:0], None


def full_name(row: dict[str, Any]) -> str:
    first, last = row.get('first_name'), row.get('last_name')
    if isinstance(first, str) and isinstance(last, str) and first and last:
        return f'{first} {last}'
    return str(row.get('full_name') or row.get('name_acronym')).title()


def constructor_for(name: Any, entered: pd.DataFrame, lineup: pd.DataFrame) -> str | None:
    """The constructor_id of the line-up team that OpenF1 calls `name` this weekend, None when nothing tells. OpenF1
    uses the line-up's names; for a name it does not have (a team renamed), the drivers entered under it tell, and the
    teams already found by name are left out."""
    by_name = dict(zip(lineup['team'], lineup['constructor_id'], strict=True))
    if not isinstance(name, str) or name in by_name:
        return by_name.get(name)
    free = set(by_name.values()) - {by_name.get(n) for n in entered['team_name']}
    mates = lineup[lineup['driver_code'].isin(entered.loc[entered['team_name'] == name, 'name_acronym'])]
    own = set(mates['constructor_id'])
    fits = (free & own) or free or own
    if len(fits) == 1:
        return fits.pop()
    if own:
        raise ValueError(f"OpenF1's team {name!r} is not a line-up team, and its drivers "
                         f"{', '.join(mates['driver_code'])} do not tell which one it is")
    return None


def reserve(row: dict[str, Any], lineup: pd.DataFrame, entered: pd.DataFrame,
            driver_ids: dict[str, str]) -> dict[str, Any]:
    """A driver not on the season line-up, in the line-up team OpenF1 has him in."""
    code = row['name_acronym']
    constructor = constructor_for(row['team_name'], entered, lineup)
    if constructor is None:
        raise ValueError(f"reserve {code}: no line-up driver of {row['team_name']!r} is entered, so his team is unknown")
    return {'driver_id': driver_ids.get(code, f'reserve_{code.lower()}'), 'driver_code': code,
            'driver_number': int(row['driver_number']), 'constructor_id': constructor, 'full_name': full_name(row)}


def entry_list(out: Path, race_id: str, stage: str, lineup: pd.DataFrame,
               driver_ids: dict[str, str]) -> tuple[pd.DataFrame, list[dict[str, Any]], str | None]:
    """The weekend's entrants (driver_id, driver_code, driver_number, constructor_id), those among them the request
    names in `reserves` (reserves, and line-up drivers in another team's car), and a note to print. pre_season always
    uses the season line-up; race_week does until OpenF1 has the weekend's drivers; post_quali needs OpenF1's
    qualifying drivers."""
    if stage == 'pre_season':
        return lineup[COLUMNS].copy(), [], None
    entered, session = openf1_drivers(out, race_id, ENTRY_SESSIONS[stage])
    if session is None:
        if stage == 'race_week':
            return (lineup[COLUMNS].copy(), [],
                    f'warning: OpenF1 has no entry list for {race_id} yet; using the season line-up')
        raise NotOutYet(f'OpenF1 has no {ENTRY_SESSIONS[stage][0]} entry list for {race_id} yet')
    team_of = dict(zip(lineup['constructor_id'], lineup['team'], strict=True))
    rows, reserves = [], []
    for row in entered.to_dict('records'):
        mine = lineup[lineup['driver_code'] == row['name_acronym']]
        if mine.empty:
            r, home = reserve(row, lineup, entered, driver_ids), None
        else:
            home = mine.iloc[0]['constructor_id']
            # The weekend's own car number: OpenF1's laps are keyed by it, and the line-up's are provisional.
            r = {**mine.iloc[0].to_dict(), 'driver_number': int(row['driver_number']),
                 'constructor_id': constructor_for(row['team_name'], entered, lineup) or home}
        rows.append({k: r[k] for k in COLUMNS})
        if r['constructor_id'] != home:
            reserves.append(public({**r, 'team': team_of[r['constructor_id']]}))
    note = f'entry list from OpenF1 ({session})'
    on_lineup = set(lineup['driver_code'])
    for label, named in (('reserves', [r for r in reserves if r['driver_code'] not in on_lineup]),
                         ('not in the season team', [r for r in reserves if r['driver_code'] in on_lineup])):
        if named:
            note += f'; {label}: ' + ', '.join(f"{r['driver_code']} ({r['full_name']}, {r['team']})" for r in named)
    return pd.DataFrame(rows, columns=COLUMNS), reserves, note


def public(r: dict[str, Any]) -> dict[str, Any]:
    """A driver as `reserves` in the request carries him."""
    return {'driver_code': r['driver_code'], 'full_name': r['full_name'], 'team': r['team'],
            'driver_number': r['driver_number']}


def lineup_errors(codes: list[Any], reserves: list[dict[str, Any]], lineup: dict[str, str], rule: int,
                  label: str = '') -> list[str]:
    """The line-up rule both contracts share. Every driver appears once and is on the season line-up or named in
    `reserves`; each team has exactly two drivers, everyone in `reserves` counting for the team named there, so a
    line-up driver may be absent only when another driver has his seat."""
    prefix = f'rule {rule}: {label}' if label else f'rule {rule}: '
    errors = []
    reserve_team = {r.get('driver_code'): r.get('team') for r in reserves if isinstance(r, dict)}
    repeated = sorted({str(c) for c in codes if codes.count(c) > 1})
    unknown = sorted({str(c) for c in codes if c not in lineup and c not in reserve_team})
    if repeated:
        errors.append(f"{prefix}drivers repeated: {', '.join(repeated)}")
    if unknown:
        errors.append(f"{prefix}drivers neither on the line-up nor in reserves: {', '.join(unknown)}")
    seats: dict[str, list[str]] = {team: [] for team in set(lineup.values())}
    for c in set(codes):
        team = reserve_team.get(c) or lineup.get(c)
        if team in seats:
            seats[team].append(str(c))
    for team, drivers in sorted(seats.items()):
        if len(drivers) != 2:
            missing = sorted(c for c, t in lineup.items() if t == team and c not in codes)
            errors.append(f"{prefix}{team} has {len(drivers)} drivers ({', '.join(sorted(drivers)) or 'none'}), not 2"
                          + (f"; missing: {', '.join(missing)}" if missing else ''))
    return errors


def reserve_errors(reserves: list[dict[str, Any]], used: set[Any], lineup: dict[str, str], rule: int) -> list[str]:
    """Every driver in `reserves` is off the line-up or on it for another team, names a line-up team, is listed once
    and is used."""
    errors = []
    codes = [r.get('driver_code') for r in reserves if isinstance(r, dict)]
    for r in reserves:
        if not isinstance(r, dict):
            continue
        code = r.get('driver_code')
        if code in lineup and r.get('team') == lineup[code]:
            errors.append(f'rule {rule}: reserve {code} is on the season line-up')
        if r.get('team') not in set(lineup.values()):
            errors.append(f"rule {rule}: reserve {code}: team {r.get('team')!r} is not on the line-up")
        if code not in used:
            errors.append(f'rule {rule}: reserve {code} is listed but drives in no list')
    if len(set(codes)) < len(codes):
        errors.append(f'rule {rule}: a reserve is listed twice')
    return errors
