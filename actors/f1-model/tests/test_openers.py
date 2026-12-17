"""Season-start robustness on the real collector output (skipped without it): at the first race of each season,
the logistic regression's raw odds, before any rescaling, must already be close to a valid race."""

import os
import warnings
from pathlib import Path

import pandas as pd
import pytest

from pitwall_model import features
from pitwall_model.__main__ import load_features, opener_sums

DATA = Path(os.environ.get('PITWALL_DATA', 'data'))
pytestmark = pytest.mark.skipif(not (DATA / 'parquet' / 'jolpica' / 'results').exists(),
                                reason='needs the real collector output')


@pytest.fixture(scope='module')
def raw_sums() -> pd.DataFrame:
    tables = load_features(DATA, Path('data/features'), False)
    with warnings.catch_warnings():
        warnings.simplefilter('ignore')
        return opener_sums(tables, features.labels(DATA), [features.CURRENT_ROUND])


ERA_START = ('Era start: team pace and reliability features are undefined by the regulation-era reset, '
             'and are not filled across it.')
SHIFT = ('Bahrain opener: a race-level shift from features near-constant within the race (team qualifying-gap '
         'level, starts at a circuit raced every year), not a season-start gap.')
# Cells that still fail under round r3, with their cause (reports/backtest.md, "Season openers"). strict=True:
# a cell that starts passing must be moved out of this list.
KNOWN = {(2022, stage, target): ERA_START for stage in ('pre_season', 'race_week') for target in ('win', 'podium')}
KNOWN |= {(2022, 'post_quali', 'podium'): ERA_START, (2026, 'post_quali', 'win'): ERA_START,
          (2026, 'post_quali', 'podium'): ERA_START}
KNOWN |= {(season, stage, 'podium'): SHIFT for season in (2023, 2024) for stage in features.STAGES
          if (season, stage) != (2023, 'pre_season')}
KNOWN |= {(2024, 'post_quali', 'win'): SHIFT}
CELLS = [pytest.param(season, stage, target, id=f'{season}-{stage}-{target}',
                      marks=[pytest.mark.xfail(strict=True, reason=KNOWN[(season, stage, target)])]
                      if (season, stage, target) in KNOWN else [])
         for season in range(2019, 2027) for stage in features.STAGES for target in ('win', 'podium')]


@pytest.mark.parametrize(('season', 'stage', 'target'), CELLS)
def test_raw_odds_at_each_season_opener_sum_to_within_20_percent(raw_sums, season, stage, target):
    cell = raw_sums[raw_sums['race_id'].str.startswith(f'{season}-') & (raw_sums['stage'] == stage)
                    & (raw_sums['target'] == target)]
    assert len(cell) == 1
    centre = {'win': 1.0, 'podium': 3.0}[target]
    assert abs(cell['sum'].iloc[0] - centre) <= 0.2 * centre, round(cell['sum'].iloc[0], 2)
