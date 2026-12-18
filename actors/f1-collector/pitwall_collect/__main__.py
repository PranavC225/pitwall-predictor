"""No arguments: run as the Apify Actor. With arguments: a local command line.

    python -m pitwall_collect collect --season 2026 --round 3 --out data
    python -m pitwall_collect collect --season 2027 --round 3 --before-race --out data   # after qualifying
    python -m pitwall_collect collect --season 2023 --to-season 2026 --out data
    python -m pitwall_collect rebuild --season 2026 --round 3 --out data
"""

import argparse
import asyncio
import sys
from pathlib import Path

from . import collect
from .collect import WeekendReport
from .main import main


def _print(report: WeekendReport) -> None:
    for source, s in report.sources.items():
        state = 'fetched' if s.fetched else 'reused'
        tables = ', '.join(f'{name} {"?" if n is None else n}' for name, n in s.tables.items())
        print(f'{report.race_id} {source:8} {state:7} {s.snapshot} | {tables}')


async def _collect(args: argparse.Namespace) -> None:
    for season in range(args.season, (args.to_season or args.season) + 1):
        if args.round is not None:
            _print(await collect.collect_weekend(args.out, season, args.round, refresh=args.refresh,
                                                 before_race=args.before_race))
        else:
            for report in await collect.collect_season(args.out, season, refresh=args.refresh):
                _print(report)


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
            command.add_argument('--before-race', action='store_true',
                                 help='the race has not been run yet: needs qualifying, not results (with --round)')
    args = parser.parse_args(argv)
    if args.command == 'collect' and args.before_race and args.round is None:
        parser.error('--before-race needs --round')
    if args.command == 'collect':
        asyncio.run(_collect(args))
    elif args.round is None:
        parser.error('rebuild needs --round')
    else:
        _print(collect.rebuild_weekend(args.out, args.season, args.round))


if __name__ == '__main__':
    if len(sys.argv) > 1:
        cli(sys.argv[1:])
    else:
        asyncio.run(main())
