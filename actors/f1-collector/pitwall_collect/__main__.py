"""No arguments: run as the Apify Actor. With arguments: a local command line.

    python -m pitwall_collect collect --season 2026 --round 3 --out data
    python -m pitwall_collect collect --season 2027 --round 3 --before-race --out data   # after qualifying
    python -m pitwall_collect collect --season 2027 --round 3 --after-practice --out data   # before qualifying
    python -m pitwall_collect collect --season 2023 --to-season 2026 --out data
    python -m pitwall_collect rebuild --season 2026 --round 3 --out data
    python -m pitwall_collect telemetry --season 2023 --to-season 2026 --out data [--dry-run]   # collected weekends

collect exits 75 when the round or its session is not out yet (try again later). For a whole season it collects the
other finished rounds first. Any other failure is a traceback and exit 1.
"""

import argparse
import asyncio
import sys
from datetime import date
from pathlib import Path

from . import collect, telemetry
from .collect import WeekendReport
from .jolpica import NotOutYet
from .main import main

NOT_OUT_YET = 75  # EX_TEMPFAIL in sysexits.h; scripts/weekend/ relies on it


def _print(report: WeekendReport) -> None:
    for source, s in report.sources.items():
        state = 'fetched' if s.fetched else 'reused'
        tables = ', '.join(f'{name} {"?" if n is None else n}' for name, n in s.tables.items())
        print(f'{report.race_id} {source:8} {state:7} {s.snapshot} | {tables}')


async def _collect(args: argparse.Namespace) -> None:
    for season in range(args.season, (args.to_season or args.season) + 1):
        if args.round is not None:
            _print(await collect.collect_weekend(args.out, season, args.round, refresh=args.refresh,
                                                 before_race=args.before_race, after_practice=args.after_practice))
        else:
            for report in await collect.collect_season(args.out, season, refresh=args.refresh, today=args.today):
                _print(report)


def _print_telemetry(report: telemetry.TelemetryReport) -> None:
    rows = ', '.join(f'{name} {"?" if n is None else n}' for name, n in report.rows.items())
    print(f'{report.race_id} {telemetry.SOURCE} {report.state:8} {report.laps} laps, {report.requests} requests'
          + (f' | {rows}' if rows else ''), flush=True)


async def _telemetry(args: argparse.Namespace) -> None:
    seasons = range(args.season, (args.to_season or args.season) + 1)
    reports = await telemetry.collect_telemetry(args.out, seasons, round=args.round, refresh=args.refresh,
                                                dry_run=args.dry_run, on_weekend=_print_telemetry)
    requests = sum(r.requests for r in reports)
    verb = 'would send' if args.dry_run else 'sent'
    print(f'{verb} {requests} requests, one every {telemetry.INTERVAL:g} s: about '
          f'{requests * telemetry.INTERVAL / 3600:.1f} h', flush=True)


def cli(argv: list[str]) -> None:
    parser = argparse.ArgumentParser(prog='python -m pitwall_collect')
    commands = parser.add_subparsers(dest='command', required=True)
    for name in ('collect', 'rebuild'):
        command = commands.add_parser(name)
        command.add_argument('--season', type=int, required=True)
        command.add_argument('--round', type=int)
        command.add_argument('--out', type=Path, default=Path('data'))
        if name == 'collect':
            command.add_argument('--to-season', type=int, help='last season, for several seasons in one go')
            command.add_argument('--refresh', action='store_true', help='fetch again even if a snapshot exists')
            command.add_argument('--today', type=date.fromisoformat,
                                 help='for a rehearsal: the day that decides which races are finished '
                                      '(no effect with --round)')
            stage = command.add_mutually_exclusive_group()
            stage.add_argument('--before-race', action='store_true',
                               help='the race has not been run yet: needs qualifying, not results (with --round)')
            stage.add_argument('--after-practice', action='store_true',
                               help='before qualifying: needs only the drivers of a practice session (with --round)')
    command = commands.add_parser('telemetry', help="each driver's fastest qualifying lap, collected weekends only")
    command.add_argument('--season', type=int, required=True)
    command.add_argument('--to-season', type=int, help='last season, for several seasons in one go')
    command.add_argument('--round', type=int)
    command.add_argument('--out', type=Path, default=Path('data'))
    command.add_argument('--refresh', action='store_true', help='fetch again even if the weekend is done')
    command.add_argument('--dry-run', action='store_true', help='count the requests, send none')
    args = parser.parse_args(argv)
    if args.command == 'telemetry':
        asyncio.run(_telemetry(args))
        return
    if args.command == 'collect' and (args.before_race or args.after_practice) and args.round is None:
        parser.error('--before-race and --after-practice need --round')
    if args.command == 'collect':
        try:
            asyncio.run(_collect(args))
        except NotOutYet as error:
            print(error, file=sys.stderr)
            sys.exit(NOT_OUT_YET)
    elif args.round is None:
        parser.error('rebuild needs --round')
    else:
        _print(collect.rebuild_weekend(args.out, args.season, args.round))


if __name__ == '__main__':
    if len(sys.argv) > 1:
        cli(sys.argv[1:])
    else:
        asyncio.run(main())
