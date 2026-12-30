"""Sends the frozen model's odds to the app: one request per race and stage, as docs/predictions-ingest.md
defines it. Every request is checked locally against the schema and the 8 rules first; nothing that fails is
written or sent.

    python -m pitwall_model publish --season 2027 --stage pre_season [--round N] [--dry-run]
"""

from __future__ import annotations

import argparse
import json
import math
import os
import time
import urllib.error
import urllib.request
import warnings
from collections.abc import Callable
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import numpy as np
import pandas as pd
from jsonschema import Draft202012Validator, FormatChecker

from . import backtest, entries, features
from .entries import NotOutYet

STAGES = features.STAGES
TOP_FACTORS = 5
SUM_TOLERANCE = 1e-6
COVER_TOLERANCE = 1e-9
RETRIES = 3
NOT_OUT_YET = 75  # exit code: the collector does not have the session yet, try again later (scripts/weekend/)
LOCAL_HOSTS = {'localhost', '127.0.0.1', '::1'}
# Names this sender honestly; Cloudflare in front of the app refuses Python's default (error 1010).
USER_AGENT = 'pitwall-model-publisher/1.0 (+https://github.com/PranavC225/pitwall-predictor)'


def load_schema(docs: Path) -> dict[str, Any]:
    return json.loads((docs / 'predictions-ingest.schema.json').read_text())


def load_lineup(path: Path) -> pd.DataFrame:
    return pd.read_csv(path)[['driver_id', 'driver_code', 'full_name', 'driver_number', 'constructor_id', 'team']]


def load_calendar(path: Path) -> pd.DataFrame:
    return pd.read_csv(path, dtype={'season': int, 'round': int})


def calendar_rounds(calendar: pd.DataFrame) -> set[tuple[int, int]]:
    return {(int(s), int(r)) for s, r in zip(calendar['season'], calendar['round'], strict=True)}


def load_config(env_path: Path, keys: tuple[str, ...] = ('INGEST_URL', 'INGEST_TOKEN')) -> dict[str, str]:
    """The keys from the .env file; a variable already in the environment wins."""
    values: dict[str, str] = {}
    if env_path.exists():
        for line in env_path.read_text().splitlines():
            line = line.strip()
            if not line or line.startswith('#') or '=' not in line:
                continue
            key, value = line.split('=', 1)
            values[key.strip()] = value.strip().strip('"').strip("'")
    return {key: os.environ.get(key, values.get(key, '')) for key in keys}


def check_url(url: str) -> None:
    """The token only travels over https, or plain http to this machine (tests)."""
    parsed = urlparse(url)
    if parsed.scheme == 'https' or (parsed.scheme == 'http' and parsed.hostname in LOCAL_HOSTS):
        return
    raise ValueError('INGEST_URL must be an https URL')


def factor(name: str, raw_value: float | None, value: float, weight: float, field_mean: float) -> dict[str, Any]:
    return {'factor': name, 'raw_value': raw_value, 'value': value, 'weight': weight,
            'contribution': value * weight, 'field_mean': field_mean}


def build_request(season: int, round_number: int, stage: str, model_version: str, generated_at: str,
                  drivers: list[dict[str, Any]], reserves: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    request = {'season': season, 'round': round_number, 'stage': stage, 'model_version': model_version,
               'generated_at': generated_at, 'drivers': drivers}
    if reserves:  # only when a reserve drives: a request without one is unchanged
        request['reserves'] = reserves
    return request


def _number(x: Any) -> bool:
    return isinstance(x, (int, float)) and not isinstance(x, bool) and math.isfinite(x)


def validate(request: dict[str, Any], schema: dict[str, Any], lineup: dict[str, str],
             rounds: set[tuple[int, int]]) -> list[str]:
    """Every failed rule of docs/predictions-ingest.md, as 'rule N: ...'; empty when the request is valid.
    lineup: the season line-up, driver_code -> team (entries.teams)."""
    errors = [f"rule 1: {'/'.join(str(p) for p in e.absolute_path) or 'body'}: {e.message}"
              for e in Draft202012Validator(schema, format_checker=FormatChecker()).iter_errors(request)]
    if (request.get('season'), request.get('round')) not in rounds:
        errors.append(f"rule 2: season {request.get('season')} round {request.get('round')} is not on the calendar")
    drivers = [d for d in request.get('drivers', []) if isinstance(d, dict)]
    codes = [d.get('driver_code') for d in drivers]
    reserves = [r for r in request.get('reserves', []) if isinstance(r, dict)]
    errors += entries.lineup_errors(codes, reserves, lineup, 3)
    errors += entries.reserve_errors(reserves, set(codes), lineup, 3)
    for d in drivers:
        for key in ('p_win', 'p_podium'):
            if not (_number(d.get(key)) and 0 < d[key] < 1):
                errors.append(f"rule 4: {d.get('driver_code')} {key} {d.get(key)!r} is not in (0, 1)")
    odds = [d for d in drivers if _number(d.get('p_win')) and _number(d.get('p_podium'))]
    win, podium = sum(d['p_win'] for d in odds), sum(d['p_podium'] for d in odds)
    if abs(win - 1.0) > SUM_TOLERANCE:
        errors.append(f'rule 5: win odds sum to {win:.9f}, not 1')
    if abs(podium - 3.0) > SUM_TOLERANCE:
        errors.append(f'rule 6: podium odds sum to {podium:.9f}, not 3')
    for d in odds:
        if d['p_podium'] < d['p_win'] - COVER_TOLERANCE:
            errors.append(f"rule 7: {d['driver_code']} podium odds {d['p_podium']} are below win odds {d['p_win']}")
    for d in drivers:
        factors = [f for f in d.get('factors', []) if isinstance(f, dict)]
        names = [f.get('factor') for f in factors]
        if len(set(names)) < len(names):
            errors.append(f"rule 8: {d.get('driver_code')} repeats a factor")
        for f in factors:
            parts = [f.get(k) for k in ('value', 'weight', 'contribution')]
            if all(_number(x) for x in parts) and abs(parts[0] * parts[1] - parts[2]) > SUM_TOLERANCE:
                errors.append(f"rule 8: {d.get('driver_code')} {f.get('factor')}: contribution is not value × weight")
    return errors


def race_dict(row: pd.Series) -> dict[str, Any]:
    return {'race_id': f"{int(row['season'])}-{int(row['round']):02d}-{row['circuit_id']}",
            'season': int(row['season']), 'round': int(row['round']), 'date': str(row['race_date']),
            'circuit_id': row['circuit_id']}


OPENF1_GRID = 'the OpenF1 starting grid'


def live_grid(out: Path, race_id: str, lineup: pd.DataFrame) -> tuple[pd.DataFrame, str]:
    """The grid of a race not run yet (driver_id, grid) and where it came from. OpenF1's starting grid from the
    qualifying session matched 96.8% of the 2025-26 race grids exactly (the rest: race-day pit-lane starts);
    Jolpica's qualifying order, the fallback, 73.1% (it has no grid penalties). Training used the race grid."""
    starting = features._weekend(out, 'openf1', 'starting_grid', race_id, ['session_key', 'driver_number', 'position'])
    if not starting.empty:
        sessions = features._weekend(out, 'openf1', 'sessions', race_id, ['session_key', 'session_name'])
        drivers = features._weekend(out, 'openf1', 'drivers', race_id, ['driver_number', 'name_acronym'])
        grid = (starting.merge(sessions[sessions['session_name'] == 'Qualifying'], on='session_key')
                .merge(drivers.drop_duplicates('driver_number'), on='driver_number')
                .merge(lineup[['driver_id', 'driver_code']], left_on='name_acronym', right_on='driver_code'))
        if not grid.empty:
            return grid[['driver_id', 'position']].rename(columns={'position': 'grid'}), OPENF1_GRID
    quali = features._weekend(out, 'jolpica', 'qualifying', race_id, ['driver_id', 'position'])
    if quali.empty:
        raise NotOutYet(f'no qualifying for {race_id} in the collector data yet')
    return (quali.rename(columns={'position': 'grid'}),
            "Jolpica's qualifying order (no OpenF1 starting grid yet, so grid penalties are not applied)")


def fresh_tables(out: Path, cache: Path, labels: pd.DataFrame) -> dict[str, pd.DataFrame]:
    """The cached training features, rebuilt when the collector has a race result the cache does not."""
    from .__main__ import load_features
    tables = load_features(out, cache, False)
    new = set(labels['race_id']) - set(tables['pre_season']['race_id'])
    if new:
        print(f"features: {len(new)} race(s) newer than the cache ({', '.join(sorted(new)[:3])}); rebuilding")
        tables = load_features(out, cache, True)
    return tables


def predict_race(out: Path, tables: dict[str, pd.DataFrame], labels: pd.DataFrame, history: features.History,
                 race: dict[str, Any], entered: pd.DataFrame, stage: str,
                 round_name: str = features.CURRENT_ROUND) -> list[dict[str, Any]]:
    """One race's drivers for a request: odds from the frozen model (the backtest's own fit_predict) and the
    win model's top factors, in log-odds. entered: the weekend's entrants (entries.entry_list): driver_id,
    driver_code, driver_number, constructor_id."""
    entrants = entered[['driver_id', 'driver_number', 'constructor_id']]
    if stage == 'post_quali':
        grid, source = live_grid(out, race['race_id'], entered)
        entrants = entrants.merge(grid, on='driver_id', how='left')
        unknown = int(entrants['grid'].isna().sum())
        print(f"round {race['round']}: grid from {source}" + (f'; {unknown} drivers without a slot' if unknown else ''))
    table = features.race_features(out, race, stage, entrants=entrants, history=history)
    data = tables[stage].merge(labels[['race_id', 'driver_id', 'win', 'podium']], on=['race_id', 'driver_id'])
    train = data[data['date'] < race['date']].dropna(subset=['win'])
    weights = train['season'].map(lambda s: backtest.era_weight(int(s), race['season'])).to_numpy(dtype=float)
    settings = backtest.SETTINGS[round_name]
    spec = backtest.Spec(backtest.logistic, features.ROUNDS[round_name][stage], settings)
    p_win, p_podium, _ = backtest.fit_predict(train, table, spec, weights)

    # The same win model, refitted on the same inputs, to read its terms.
    train, test = backtest.prepare(train, settings), backtest.prepare(table, settings)
    columns = backtest.known_columns(train, spec.columns, settings.min_known_races)
    w = weights * backtest.season_weights(train, race['season'], settings.season_decay)
    model = backtest.logistic_model(train, columns, 'win', w)
    imputer, scaler = model.named_steps['simpleimputer'], model.named_steps['standardscaler']
    coef = model.named_steps['logisticregression'].coef_[0]
    with warnings.catch_warnings():
        warnings.filterwarnings('ignore', message='Skipping features without any observed values')
        filled = imputer.transform(test[columns])
        names = list(imputer.get_feature_names_out(columns))
        check = backtest.normalise_win(model.predict_proba(test[columns])[:, 1])
    if not np.allclose(check, p_win, rtol=0, atol=1e-9):
        raise RuntimeError(f"{race['race_id']}: the explained win model does not reproduce the odds")
    z = scaler.transform(filled)
    contributions = z * coef
    field_mean = contributions.mean(axis=0)

    codes = dict(zip(entered['driver_id'], entered['driver_code'], strict=True))
    drivers = []
    for i, driver_id in enumerate(test['driver_id']):
        top = np.argsort(-np.abs(contributions[i] - field_mean), kind='stable')[:TOP_FACTORS]
        factors = []
        for j in top:
            name = names[j]
            if name.startswith('missingindicator_'):
                label, raw = 'missing:' + name.removeprefix('missingindicator_'), float(filled[i, j])
            else:
                value = test[name].iloc[i]
                label, raw = name, None if pd.isna(value) else float(value)
            factors.append(factor(label, raw, float(z[i, j]), float(coef[j]), float(field_mean[j])))
        drivers.append({'driver_code': codes[driver_id], 'p_win': float(p_win[i]), 'p_podium': float(p_podium[i]),
                        'factors': factors})
    return sorted(drivers, key=lambda d: -d['p_win'])


def _redact(text: str, token: str | None) -> str:
    return text.replace(token, '***') if token else text


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect would carry the Authorization header to another address: treat it as an answer instead."""

    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


def _body(raw: bytes) -> dict[str, Any]:
    try:
        body = json.loads(raw or b'{}')
        return body if isinstance(body, dict) else {'errors': [str(body)[:300]]}
    except json.JSONDecodeError:
        return {'errors': [raw[:300].decode('utf-8', 'replace')]}


def _post(request: dict[str, Any], url: str, token: str, timeout: float, backoff: float,
          retries: int, label: str) -> tuple[int, dict[str, Any]]:
    """POSTs once, retrying 5xx answers and timeouts; returns the last status (0: no answer) and body."""
    data = json.dumps(request).encode()
    status, body = 0, {}
    for attempt in range(retries + 1):
        http = urllib.request.Request(url, data=data, method='POST', headers={
            'Content-Type': 'application/json', 'Authorization': f'Bearer {token}', 'User-Agent': USER_AGENT})
        try:
            with _OPENER.open(http, timeout=timeout) as response:
                return response.status, _body(response.read())
        except urllib.error.HTTPError as error:
            status, body = error.code, _body(error.read())
            if status < 500:
                return status, body
            reason = f'the app answered {status}'
        except (urllib.error.URLError, TimeoutError, ConnectionError) as error:
            status, body = 0, {}
            reason = f'no answer ({type(error).__name__})'
        if attempt < retries:
            wait = backoff * 2 ** attempt
            print(f'{label}: {reason}; retry {attempt + 1} of {retries} in {wait:g} s')
            time.sleep(wait)
    return status, body


def stored_predictions(body: dict[str, Any]) -> str:
    stored = body.get('stored', {})
    return f"stored {stored.get('predictions', '?')} predictions, {stored.get('factors', '?')} factors"


def send_all(requests: list[dict[str, Any]], url: str, token: str, timeout: float = 30.0, backoff: float = 2.0,
             retries: int = RETRIES, stored: Callable[[dict[str, Any]], str] = stored_predictions) -> int:
    """One POST per request, in order. Stops at the first answer that is not a success. stored: the line
    printed for the app's success body."""
    check_url(url)
    for request in requests:
        label = f"round {request['round']}"
        status, body = _post(request, url, token, timeout, backoff, retries, label)
        if 200 <= status < 300:
            print(f'{label}: {stored(body)}')
            continue
        what = f'the app answered {status}' if status else 'no answer'
        print(f'{label}: {what}; stopping, nothing after this round was sent.')
        if status == 401:
            print('  401: the app refused the token; check INGEST_TOKEN.')
        for error in body.get('errors', []) or ([json.dumps(body)[:300]] if body else []):
            print('  ' + _redact(str(error), token))
        return 1
    return 0


def _summary(request: dict[str, Any], name: str, path: Path | None) -> str:
    drivers = sorted(request['drivers'], key=lambda d: -d['p_win'])
    top = ', '.join(f"{d['driver_code']} {d['p_win']:.1%}" for d in drivers[:3])
    win, podium = sum(d['p_win'] for d in drivers), sum(d['p_podium'] for d in drivers)
    where = f' -> {path}' if path else ''
    return f"round {request['round']} {name}: {top} | sums win {win:.6f}, podium {podium:.6f}{where}"


def run(out: Path, calendar: pd.DataFrame, lineup: pd.DataFrame, schema: dict[str, Any], stage: str,
        rounds: list[int] | None, model_version: str, dry_run: bool, out_dir: Path, url: str | None = None,
        token: str | None = None, cache: Path | None = None) -> int:
    races = calendar.sort_values(['season', 'round'])
    if rounds:
        races = races[races['round'].isin(rounds)]
    if races.empty:
        print('no race on the calendar matches')
        return 1
    labels = features.labels(out)
    tables = fresh_tables(out, cache, labels) if cache is not None else features.feature_tables(out, (stage,))
    history = features.History(out, '9999-12-31')
    generated_at = datetime.now(UTC).replace(microsecond=0).isoformat().replace('+00:00', 'Z')
    known, codes = calendar_rounds(calendar), entries.teams(lineup)
    driver_ids = entries.known_driver_ids(out)

    built, failed = [], 0
    provisional: set[int] = set()  # rounds whose post_quali odds lack the official starting grid
    for row in races.to_dict('records'):
        race = race_dict(pd.Series(row))
        try:
            entered, reserves, note = entries.entry_list(out, race['race_id'], stage, lineup, driver_ids)
            if note:
                print(f"round {race['round']}: {note}")
            drivers = predict_race(out, tables, labels, history, race, entered, stage)
        except ValueError as error:
            print(f"round {race['round']} {row['name']}: {error}; nothing was written or sent.")
            return NOT_OUT_YET if isinstance(error, NotOutYet) else 1
        request = build_request(race['season'], race['round'], stage, model_version, generated_at, drivers,
                                reserves)
        errors = validate(json.loads(json.dumps(request)), schema, codes, known)
        if errors:
            failed += 1
            print(f"round {race['round']} {row['name']}: fails local validation")
            for error in errors[:20]:
                print('  ' + error)
        built.append((request, row['name']))
        if stage == 'post_quali' and live_grid(out, race['race_id'], entered)[1] != OPENF1_GRID:
            provisional.add(race['round'])
    if failed:
        print(f'{failed} of {len(built)} requests failed local validation: nothing was written or sent.')
        return 1

    if dry_run:
        out_dir.mkdir(parents=True, exist_ok=True)
        for request, name in built:
            path = out_dir / f"{request['season']}-{request['round']}-{request['stage']}.json"
            path.write_text(json.dumps(request, indent=1) + '\n')
            # An empty file beside it tells after-quali.sh that these odds should be made again.
            sign = path.with_suffix('.provisional')
            if request['round'] in provisional:
                sign.touch()
            else:
                sign.unlink(missing_ok=True)
            print(_summary(request, name, path))
        print(f'dry run: {len(built)} requests written, nothing sent ({model_version}, generated_at {generated_at}).')
        return 0
    if not url or not token:
        print('INGEST_URL and INGEST_TOKEN must be set (actors/f1-model/.env) to send.')
        return 1
    for request, name in built:
        print(_summary(request, name, None))
    return send_all([request for request, _ in built], url, token)


def model_version(reports: Path, round_name: str = features.CURRENT_ROUND) -> str:
    """The frozen round and the commit it was frozen at, from reports/rounds.json."""
    entry = next(e for e in backtest.read_rounds(reports / 'rounds.json') if e['round'] == round_name)
    return f"pitwall-model/{round_name}@{entry['commit']}"


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog='pitwall_model publish')
    parser.add_argument('--season', type=int, required=True)
    parser.add_argument('--stage', choices=STAGES, required=True)
    parser.add_argument('--round', type=int, action='append', dest='rounds', help='one race (repeatable)')
    parser.add_argument('--dry-run', action='store_true', help='write the requests to --out and send nothing')
    parser.add_argument('--lineup', type=Path)
    parser.add_argument('--calendar', type=Path)
    parser.add_argument('--out', type=Path, default=Path('out/requests'))
    parser.add_argument('--env', type=Path, default=Path('.env'))
    parser.add_argument('--data', type=Path, default=Path(os.environ.get('PITWALL_DATA', 'data')))
    parser.add_argument('--cache', type=Path, default=Path('data/features'))
    parser.add_argument('--docs', type=Path, default=Path(os.environ.get('PITWALL_DOCS', '../../docs')))
    parser.add_argument('--reports', type=Path, default=Path(os.environ.get('PITWALL_REPORTS', 'reports')))
    args = parser.parse_args(argv)

    calendar = load_calendar(args.calendar or Path(f'calendar_{args.season}.csv'))
    calendar = calendar[calendar['season'] == args.season]
    lineup = load_lineup(args.lineup or Path(f'lineup_{args.season}.csv'))
    config = {'INGEST_URL': '', 'INGEST_TOKEN': ''} if args.dry_run else load_config(args.env)
    if not args.dry_run:
        try:
            check_url(config['INGEST_URL'])
        except ValueError as error:
            print(error)
            return 1
    return run(args.data, calendar, lineup, load_schema(args.docs), args.stage, args.rounds,
               model_version(args.reports), args.dry_run, args.out, url=config['INGEST_URL'],
               token=config['INGEST_TOKEN'], cache=args.cache)
