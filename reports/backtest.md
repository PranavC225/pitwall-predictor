# Walk-forward backtest

Generated 2026-12-17 by `actors/f1-model` (`python -m pitwall_model`). Nothing was written to the app or its database.

## Protocol

- **Development set:** walk-forward over every race of 2023, 2024 and 2025, each trained on every earlier race. All feature work is judged here.
- **Test season:** 2026, scored once at the end of each feature round with `python -m pitwall_model test --round <round> --commit <sha>`. The command refuses a round that `reports/rounds.json` already holds, so a round cannot be rescored after a look at 2026.
- **Default model:** the L2 logistic regression. LightGBM runs as a comparison only, with the same features and settings.
- **Round r3 settings:** podium odds: podium model, log-odds shifted per race to sum to 3; recency weighting: earlier seasons × 0.97^(races so far this season); calibration: off. A round is its features plus these settings; "previous round" runs with its own settings.
- **Feature rounds:** `r0` is the first backtest's feature set; `r3` adds `track_grid_finish_corr`, `team_race_minus_quali_pct`, `team_dnf_rate_season`, `champ_position`, `champ_points_share`, `is_rookie`, `grid_x_overtake`, `team_fp_longrun_delta_pct`.
- **Competitors at every stage:** the logistic regression, LightGBM, uniform odds (1/N win, 3/N podium) and a baseline. After qualifying the baseline is the grid: each grid slot's historical win and podium rate. Before qualifying (`pre_season`, `race_week`) it is the championship order before the race, turned into odds the same way: each championship position's historical win and podium rate.
- **Scores** match `src/lib/model.ts`: Brier is the mean squared error over the drivers of one race, log-loss is binary and clamped to [1e-6, 1 − 1e-6]; tables show the mean over races. Odds are normalised per race: win odds sum to 1; podium odds sum to 3, lie inside (0, 1) and never fall below the same driver's win odds (see Podium odds for how).

## Rounds: development set against the test season

One line per feature round and stage: the logistic regression against the stage's baseline, mean Brier per race. Dev is 2023–2025, test is 2026, scored once when the round was frozen. If dev keeps improving while test does not, the features are overfitting the dev set.

| round | stage | baseline | dev win: model / base | dev podium: model / base | test win: model / base | test podium: model / base | scored |
| --- | --- | --- | --- | --- | --- | --- | --- |
| r0 | pre_season | Championship-order | 0.0326 / 0.0359 | 0.0834 / 0.0865 | 0.0394 / 0.0364 | 0.0844 / 0.0876 | 2026-12-17 (fff6221) |
| r0 | race_week | Championship-order | 0.0317 / 0.0359 | 0.0818 / 0.0865 | 0.0379 / 0.0364 | 0.0840 / 0.0876 | 2026-12-17 (fff6221) |
| r0 | post_quali | Grid | 0.0264 / 0.0310 | 0.0675 / 0.0681 | 0.0248 / 0.0256 | 0.0678 / 0.0681 | 2026-12-17 (fff6221) |
| r1 | pre_season | Championship-order | 0.0324 / 0.0359 | 0.0828 / 0.0865 | 0.0396 / 0.0364 | 0.0850 / 0.0876 | 2026-12-17 (2725f24) |
| r1 | race_week | Championship-order | 0.0316 / 0.0359 | 0.0819 / 0.0865 | 0.0380 / 0.0364 | 0.0842 / 0.0876 | 2026-12-17 (2725f24) |
| r1 | post_quali | Grid | 0.0262 / 0.0310 | 0.0661 / 0.0681 | 0.0250 / 0.0256 | 0.0684 / 0.0681 | 2026-12-17 (2725f24) |
| r2 | pre_season | Championship-order | 0.0320 / 0.0359 | 0.0809 / 0.0865 | 0.0370 / 0.0364 | 0.0824 / 0.0876 | 2026-12-17 (1ca6f82) |
| r2 | race_week | Championship-order | 0.0317 / 0.0359 | 0.0810 / 0.0865 | 0.0369 / 0.0364 | 0.0822 / 0.0876 | 2026-12-17 (1ca6f82) |
| r2 | post_quali | Grid | 0.0262 / 0.0310 | 0.0643 / 0.0681 | 0.0252 / 0.0256 | 0.0684 / 0.0681 | 2026-12-17 (1ca6f82) |
| r3 | pre_season | Championship-order | 0.0320 / 0.0359 | 0.0808 / 0.0865 | 0.0371 / 0.0364 | 0.0825 / 0.0876 | 2026-12-17 (7d38484) |
| r3 | race_week | Championship-order | 0.0316 / 0.0359 | 0.0809 / 0.0865 | 0.0369 / 0.0364 | 0.0823 / 0.0876 | 2026-12-17 (7d38484) |
| r3 | post_quali | Grid | 0.0261 / 0.0310 | 0.0643 / 0.0681 | 0.0252 / 0.0256 | 0.0684 / 0.0681 | 2026-12-17 (7d38484) |

- **r0**: r0 is the first backtest's feature set. Its 2026 score was first seen on 2026-12-17, before this protocol; this line re-scores it with the new baselines and metrics.
- **r1**: r1 adds overtaking difficulty, its grid interaction, race-minus-qualifying pace, practice long-run pace and current-season reliability. Tuned on dev only: three versions of the long-run pace were tried (uncapped, compound-matched, capped at 7%); the capped one scored best on dev and was kept.
- **r2**: r2 changes three things at once, so its 2026 move mixes them: podium odds by a per-race log-odds shift of the podium model (replacing the capped rescale), championship position and points share as features before qualifying, and within-season recency (earlier seasons x 0.97^k). Tuned on dev only; every value tried is in reports/tuning_r2.json. Not in that file: a first tune run was stopped after Harville lambda 1 and 0.85 had scored, because Harville lost on podium Brier and the log-odds shift was then added as a candidate; the podium method rule became lowest pooled podium Brier because the rescale was retired by decision (the general rule would have kept it); and a calendar-age decay (half-life 1460 days, adopted at first) was replaced by the within-season weighting the round asked for, before any 2026 score. Calibration (per-stage temperature, prequential on dev) made win scores worse and is off.
- **r3**: r3 adds season-start handling: is_rookie with fixed rookie defaults, last season's DNF rate at an opener (is_season_start drives it and is not a model feature), and the OpenF1 qualifying gap when Jolpica has no times. It keeps r2's settings; no tuning. Tried on dev and not kept: is_season_start as a feature (opener checks failing 19 of 48 against 13) and a coverage guard against the 2023 OpenF1 cold start (pooled dev win Brier 0.02997 -> 0.03037). The Miami fix also changes r2's own dev rows at 2025-06-miami post_quali; everything else reproduces r2 exactly.

## Development set: 2023–2025, round r3

70 races, each predicted by a model trained on every earlier race. "Calibration error" is the size-weighted gap between predicted and observed rates across the calibration bins (0 is perfect). "Favourite: given → won" is the favourite's average win odds against how often the favourite won.

### Dev · pre_season

| competitor | Brier win | Brier podium | log-loss win | log-loss podium | calib. error win | calib. error podium | favourite: given → won | races |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0320 | 0.0808 | 0.1111 | 0.2605 | 0.0077 | 0.0107 | 52% → 47% | 70 |
| Logistic regression, previous round | 0.0320 | 0.0809 | 0.1115 | 0.2611 | 0.0082 | 0.0123 | 52% → 47% | 70 |
| LightGBM (comparison) | 0.0342 | 0.0853 | 0.1208 | 0.2716 | 0.0157 | 0.0241 | 60% → 47% | 70 |
| Championship-order baseline | 0.0359 | 0.0865 | 0.1250 | 0.2806 | 0.0064 | 0.0153 | 50% → 47% | 70 |
| Uniform 1/N | 0.0476 | 0.1277 | 0.1987 | 0.4231 | 0.0000 | 0.0000 | 5% → 5% | 70 |

Race by race (negative means the first scored better):

| pair | metric | mean per race | 95% bootstrap interval | races first better |
| --- | --- | --- | --- | --- |
| Logistic regression − Championship-order baseline | Brier win | -0.0039 | [-0.0064, -0.0014] | 52 of 70 |
| Logistic regression − Championship-order baseline | Brier podium | -0.0057 | [-0.0092, -0.0020] | 47 of 70 |
| Logistic regression − Championship-order baseline | log-loss win | -0.0139 | [-0.0223, -0.0052] | 51 of 70 |
| Logistic regression − Logistic regression, previous round | Brier win | -0.0001 | [-0.0002, 0.0000] | 42 of 70 |
| Logistic regression − Logistic regression, previous round | Brier podium | -0.0001 | [-0.0003, -0.0000] | 45 of 70 |
| Logistic regression − Logistic regression, previous round | log-loss win | -0.0004 | [-0.0007, -0.0001] | 43 of 70 |
| LightGBM (comparison) − Logistic regression | Brier win | 0.0022 | [-0.0002, 0.0046] | 35 of 70 |
| LightGBM (comparison) − Logistic regression | Brier podium | 0.0045 | [0.0004, 0.0084] | 30 of 70 |
| LightGBM (comparison) − Logistic regression | log-loss win | 0.0097 | [0.0004, 0.0193] | 35 of 70 |

By season:

| season | races | Brier win: model | Brier win: base | Brier podium: model | Brier podium: base |
| --- | --- | --- | --- | --- | --- |
| 2023 | 22 | 0.0141 | 0.0205 | 0.0823 | 0.0896 |
| 2024 | 24 | 0.0407 | 0.0417 | 0.0892 | 0.0927 |
| 2025 | 24 | 0.0396 | 0.0442 | 0.0710 | 0.0773 |

### Dev · race_week

| competitor | Brier win | Brier podium | log-loss win | log-loss podium | calib. error win | calib. error podium | favourite: given → won | races |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0316 | 0.0809 | 0.1095 | 0.2615 | 0.0074 | 0.0155 | 52% → 49% | 70 |
| Logistic regression, previous round | 0.0317 | 0.0810 | 0.1097 | 0.2621 | 0.0078 | 0.0170 | 52% → 46% | 70 |
| LightGBM (comparison) | 0.0347 | 0.0860 | 0.1225 | 0.2731 | 0.0173 | 0.0301 | 60% → 46% | 70 |
| Championship-order baseline | 0.0359 | 0.0865 | 0.1250 | 0.2806 | 0.0064 | 0.0153 | 50% → 47% | 70 |
| Uniform 1/N | 0.0476 | 0.1277 | 0.1987 | 0.4231 | 0.0000 | 0.0000 | 5% → 5% | 70 |

Race by race (negative means the first scored better):

| pair | metric | mean per race | 95% bootstrap interval | races first better |
| --- | --- | --- | --- | --- |
| Logistic regression − Championship-order baseline | Brier win | -0.0042 | [-0.0068, -0.0016] | 49 of 70 |
| Logistic regression − Championship-order baseline | Brier podium | -0.0056 | [-0.0092, -0.0019] | 47 of 70 |
| Logistic regression − Championship-order baseline | log-loss win | -0.0155 | [-0.0244, -0.0063] | 51 of 70 |
| Logistic regression − Logistic regression, previous round | Brier win | -0.0001 | [-0.0001, 0.0000] | 39 of 70 |
| Logistic regression − Logistic regression, previous round | Brier podium | -0.0001 | [-0.0003, 0.0000] | 44 of 70 |
| Logistic regression − Logistic regression, previous round | log-loss win | -0.0003 | [-0.0006, 0.0000] | 38 of 70 |
| LightGBM (comparison) − Logistic regression | Brier win | 0.0031 | [0.0008, 0.0053] | 29 of 70 |
| LightGBM (comparison) − Logistic regression | Brier podium | 0.0051 | [0.0011, 0.0091] | 26 of 70 |
| LightGBM (comparison) − Logistic regression | log-loss win | 0.0131 | [0.0034, 0.0234] | 32 of 70 |

By season:

| season | races | Brier win: model | Brier win: base | Brier podium: model | Brier podium: base |
| --- | --- | --- | --- | --- | --- |
| 2023 | 22 | 0.0140 | 0.0205 | 0.0830 | 0.0896 |
| 2024 | 24 | 0.0406 | 0.0417 | 0.0889 | 0.0927 |
| 2025 | 24 | 0.0389 | 0.0442 | 0.0709 | 0.0773 |

### Dev · post_quali

| competitor | Brier win | Brier podium | log-loss win | log-loss podium | calib. error win | calib. error podium | favourite: given → won | races |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0261 | 0.0643 | 0.0866 | 0.2169 | 0.0101 | 0.0163 | 58% → 61% | 70 |
| Logistic regression, previous round | 0.0262 | 0.0643 | 0.0868 | 0.2171 | 0.0096 | 0.0159 | 58% → 61% | 70 |
| LightGBM (comparison) | 0.0266 | 0.0671 | 0.0910 | 0.2189 | 0.0115 | 0.0140 | 67% → 64% | 70 |
| Grid baseline | 0.0310 | 0.0681 | 0.1105 | 0.2344 | 0.0090 | 0.0174 | 50% → 59% | 70 |
| Uniform 1/N | 0.0476 | 0.1277 | 0.1987 | 0.4231 | 0.0000 | 0.0000 | 5% → 5% | 70 |

Race by race (negative means the first scored better):

| pair | metric | mean per race | 95% bootstrap interval | races first better |
| --- | --- | --- | --- | --- |
| Logistic regression − Grid baseline | Brier win | -0.0049 | [-0.0088, -0.0010] | 47 of 70 |
| Logistic regression − Grid baseline | Brier podium | -0.0038 | [-0.0089, 0.0015] | 43 of 70 |
| Logistic regression − Grid baseline | log-loss win | -0.0239 | [-0.0389, -0.0100] | 50 of 70 |
| Logistic regression − Logistic regression, previous round | Brier win | -0.0001 | [-0.0001, 0.0000] | 42 of 70 |
| Logistic regression − Logistic regression, previous round | Brier podium | -0.0000 | [-0.0001, 0.0001] | 45 of 70 |
| Logistic regression − Logistic regression, previous round | log-loss win | -0.0002 | [-0.0005, -0.0000] | 39 of 70 |
| LightGBM (comparison) − Logistic regression | Brier win | 0.0005 | [-0.0024, 0.0035] | 39 of 70 |
| LightGBM (comparison) − Logistic regression | Brier podium | 0.0029 | [-0.0017, 0.0073] | 30 of 70 |
| LightGBM (comparison) − Logistic regression | log-loss win | 0.0044 | [-0.0057, 0.0152] | 39 of 70 |

By season:

| season | races | Brier win: model | Brier win: base | Brier podium: model | Brier podium: base |
| --- | --- | --- | --- | --- | --- |
| 2023 | 22 | 0.0142 | 0.0303 | 0.0669 | 0.0772 |
| 2024 | 24 | 0.0356 | 0.0353 | 0.0707 | 0.0697 |
| 2025 | 24 | 0.0275 | 0.0274 | 0.0555 | 0.0582 |

## Test season 2026, round r3 (scored once on 2026-12-17)

### Test · pre_season

| competitor | Brier win | Brier podium | log-loss win | log-loss podium | calib. error win | calib. error podium | favourite: given → won | races |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0371 | 0.0825 | 0.1245 | 0.2444 | 0.0119 | 0.0419 | 37% → 35% | 23 |
| LightGBM (comparison) | 0.0359 | 0.0793 | 0.1207 | 0.2400 | 0.0179 | 0.0310 | 49% → 35% | 23 |
| Championship-order baseline | 0.0364 | 0.0876 | 0.1253 | 0.2677 | 0.0189 | 0.0555 | 45% → 35% | 23 |
| Uniform 1/N | 0.0434 | 0.1178 | 0.1849 | 0.3983 | 0.0000 | 0.0000 | 5% → 5% | 23 |

### Test · race_week

| competitor | Brier win | Brier podium | log-loss win | log-loss podium | calib. error win | calib. error podium | favourite: given → won | races |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0369 | 0.0823 | 0.1234 | 0.2439 | 0.0105 | 0.0360 | 38% → 30% | 23 |
| LightGBM (comparison) | 0.0349 | 0.0802 | 0.1170 | 0.2426 | 0.0151 | 0.0251 | 49% → 35% | 23 |
| Championship-order baseline | 0.0364 | 0.0876 | 0.1253 | 0.2677 | 0.0189 | 0.0555 | 45% → 35% | 23 |
| Uniform 1/N | 0.0434 | 0.1178 | 0.1849 | 0.3983 | 0.0000 | 0.0000 | 5% → 5% | 23 |

### Test · post_quali

| competitor | Brier win | Brier podium | log-loss win | log-loss podium | calib. error win | calib. error podium | favourite: given → won | races |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0252 | 0.0684 | 0.0854 | 0.2118 | 0.0113 | 0.0166 | 52% → 61% | 23 |
| LightGBM (comparison) | 0.0232 | 0.0636 | 0.0768 | 0.1947 | 0.0122 | 0.0214 | 58% → 61% | 23 |
| Grid baseline | 0.0256 | 0.0681 | 0.0980 | 0.2219 | 0.0129 | 0.0276 | 51% → 65% | 23 |
| Uniform 1/N | 0.0434 | 0.1178 | 0.1849 | 0.3983 | 0.0000 | 0.0000 | 5% → 5% | 23 |

## Season openers

The first real prediction will be the 2027 opener, so round r3 makes round 1 of a season explicit.

**The three off-scale races of r2's raw podium model** (diagnosed on 2026-12-18 from each feature's share of the podium log-odds):

- **Albert Park 2023 (sum 0.03) and Jeddah 2023 (5.23): an OpenF1 cold start, not a season start.** Race pace, race-minus-qualifying pace and practice long runs are known for every driver of the test race but for 1–2% of training rows, all from one or two 2023 races. Median imputation fills the rest, so the scaler learns a near-zero spread and a real value lands at z ≈ 45–53: −12 log-odds per driver at Albert Park. A guard that admits a feature only once it is known in 5 training races fixed both races but cost dev Brier at every stage (pooled win 0.02997 → 0.03037), since early-2023 race pace was informative. It is not in r3: OpenF1 now covers four seasons, so this cannot recur.
- **Miami 2025 (4.92): an upstream gap.** Jolpica has the qualifying order but blank Q1–Q3 times, so `quali_gap_pct` was missing for all 20 drivers and its missing-value flag added +1.5 log-odds to each. From r3, a race with no Jolpica times takes the gap from OpenF1's Qualifying-session laps (fastest lap per driver). At Miami 2025 that gives all 20 gaps, rank correlation 0.997 with Jolpica's order; at Suzuka 2025 the two sources agree exactly.
- **The season-start case:** at Bahrain 2023 the current-season DNF rate was missing for every driver, as at every opener. Its missing-value flag worked as a season-start flag and added +0.28.

**Features undefined at round 1**, share of rows known (2019–2026, before the fallbacks):

| feature | normal opener | era-start opener (2022, 2026) | rookie debut | other races | handling |
| --- | --- | --- | --- | --- | --- |
| team_quali_gap_pct | 0.88 | 0.00 | 0.88 | 1.00 | era start, new or renamed team: imputer (not filled across the era reset) |
| team_race_pace_delta_pct | 0.30 | 0.00 | 0.35 | 0.54 | era start, new or renamed team: imputer (not filled across the era reset) |
| team_pit_lane_s | 0.30 | 0.00 | 0.35 | 0.50 | era start, new or renamed team: imputer (not filled across the era reset) |
| team_dnf_rate | 0.88 | 0.00 | 0.88 | 1.00 | era start, new or renamed team: imputer (not filled across the era reset) |
| driver_h2h_quali | 0.88 | 0.95 | 0.00 | 1.00 | rookie: 0.5 |
| driver_h2h_race | 0.88 | 0.95 | 0.00 | 1.00 | rookie: 0.5 |
| driver_positions_gained | 0.88 | 0.95 | 0.00 | 1.00 | rookie: 0 |
| track_sc_rate | 0.33 | 0.52 | 0.35 | 0.39 | imputer |
| team_race_minus_quali_pct | 0.30 | 0.00 | 0.35 | 0.54 | era start, new or renamed team: imputer (not filled across the era reset) |
| team_dnf_rate_season | 0.00 | 0.00 | 0.35 | 1.00 | at an opener: last season's rate (`team_dnf_rate_last_season`); a team new this season: imputer |
| champ_points_share | 0.86 | 0.83 | 0.00 | 1.00 | at an opener: last season's share; rookie: 0 |
| driver_last3_finish | 0.88 | 0.95 | 0.00 | 1.00 | rookie: 10th |
| team_gap_trend | 0.88 | 0.00 | 0.88 | 0.97 | era start, new or renamed team: imputer (not filled across the era reset) |
| quali_gap_pct | 0.99 | 0.93 | 1.00 | 0.99 | imputer |
| team_fp_longrun_delta_pct | 0.50 | 0.48 | 0.46 | 0.52 | imputer |

Rookies get `is_rookie` (a model feature) and the defaults above; a rookie is a driver with no start in the data before the race, from 2019 (the data starts in 2018, so 2019's "rookies" include drivers returning after a gap). The defaults are fixed constants, never learned from other rows. `is_season_start` is set at every opener and drives the fallbacks, but is not a model feature: it is the same for every driver in a race, so it can move a race's odds total but never the order. As a feature it took a positive coefficient from a handful of training openers and lifted every opener's raw podium log-odds by 0.15–0.34, failing 19 of 48 opener checks against 13 without it. Imputation and scaling are fitted on training rows only (`tests/test_backtest.py`).

**Raw odds summed over each opener, before rescaling** (r2 / r3; `*` is more than 20% from 1 for win or 3 for podium):

| opener | pre_season win | pre_season podium | race_week win | race_week podium | post_quali win | post_quali podium |
| --- | --- | --- | --- | --- | --- | --- |
| 2019-01-albert_park | 1.32* / 1.10 | 3.37 / 2.94 | 1.33* / 1.06 | 3.53 / 3.11 | 1.18 / 1.05 | 3.44 / 3.11 |
| 2020-01-red_bull_ring | 1.21* / 1.03 | 3.88* / 3.37 | 1.08 / 0.92 | 3.72* / 3.28 | 0.85 / 0.84 | 3.03 / 2.88 |
| 2021-01-bahrain | 1.13 / 1.05 | 3.22 / 3.02 | 1.05 / 0.95 | 3.66* / 3.44 | 1.20* / 1.12 | 3.40 / 3.29 |
| 2022-01-bahrain | 0.97 / 0.78* | 2.17* / 1.67* | 1.01 / 0.74* | 2.27* / 1.67* | 1.00 / 0.84 | 2.79 / 2.31* |
| 2023-01-bahrain | 1.26* / 1.11 | 4.16* / 3.54 | 1.33* / 1.15 | 4.23* / 3.65* | 1.27* / 1.18 | 4.07* / 3.76* |
| 2024-01-bahrain | 1.13 / 1.08 | 3.77* / 3.70* | 1.12 / 1.07 | 3.69* / 3.64* | 1.29* / 1.24* | 3.90* / 3.92* |
| 2025-01-albert_park | 0.88 / 0.83 | 2.55 / 2.56 | 0.86 / 0.80 | 2.65 / 2.66 | 0.83 / 0.83 | 2.78 / 2.91 |
| 2026-01-albert_park | 0.92 / 0.86 | 2.64 / 2.51 | 0.89 / 0.82 | 2.66 / 2.49 | 0.65* / 0.62* | 2.37* / 2.28* |

Cells off by more than 20%: r2: 21 of 48, r3: 13 of 48. `tests/test_openers.py` checks every cell on the real data. The cells still off under r3 are marked as expected failures with their cause: the era starts (2022, and 2026 after qualifying), where team pace and reliability are undefined by the era reset and are not filled across it; and the Bahrain openers of 2023 and 2024, a race-level shift from features near-constant within the race (team qualifying-gap level, starts at a circuit raced every year) rather than a season-start gap. The 2027 opener is not an era start but is at Bahrain, so its raw totals may run high; the per-race rescaling to 1 and 3 fixes the total, not the order.

## Podium odds

Rounds r0 and r1 fitted a separate podium logistic regression and rescaled its odds per race to sum to 3, capped at 1 and floored at the driver's win odds. The raw podium odds do not sum to 3, and in a race where the model is off scale they are scaled by up to ~100×. The cap then gives some drivers a certain podium. A capped driver who misses the podium costs −log(1e-6) ≈ 13.8 in log-loss. At `post_quali` five such rows held 19% of r1's podium log-loss: without their cost it falls from 0.261 to 0.211, under the grid's 0.234. So the cap, not the podium signal, caused the gap. Few podium finishers sat in the low tail: 4 of 248 rows with raw odds under 0.001 (5% of the log-loss).

Two replacements were tried on dev (see the tuning table). **Log-odds shift (chosen):** the podium model is kept, and per race one constant is added to every driver's log-odds so the odds sum to 3, each at least the driver's win odds. Nothing is capped, the model's order survives and every value stays strictly inside (0, 1). **Harville (Plackett–Luce)** from the win odds, with a discount λ for second and third place: better podium log-loss than the rescale, worse podium Brier, since it throws away the podium model's own signal. `tests/test_backtest.py` checks that every podium probability of every competitor at every stage lies in (0, 1) and that each race sums to 3. The baselines keep their own podium rates.

At `post_quali` three races are off scale in the raw podium model (raw sum < 1 or > 4.5); two are in the first weeks of 2023. A likely cause, not yet checked: OpenF1 features first appear in a test race while almost no training row has them, so the missing-value indicators rest on a handful of rows. A candidate for r3; not changed in r2.

Raw odds of the podium model (dev):

| stage | round | method | raw max | raw sum per race (min / median / max) | raw < 0.001 | max of raw × 3 / race sum (before any cap) | set to 1 by the method | races with raw sum < 1 or > 4.5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pre_season | r2 | logit | 0.9966 | 2.06 / 3.02 / 4.16 | 2% | 1.3382 | 0 rows, 0 missed | none |
| pre_season | r3 | logit | 0.9965 | 2.06 / 3.03 / 3.70 | 2% | 1.3358 | 0 rows, 0 missed | none |
| race_week | r2 | logit | 0.9971 | 2.09 / 2.99 / 4.23 | 2% | 1.3491 | 0 rows, 0 missed | none |
| race_week | r3 | logit | 0.9970 | 2.09 / 3.00 / 3.65 | 2% | 1.3472 | 0 rows, 0 missed | none |
| post_quali | r2 | logit | 0.9923 | 0.03 / 3.02 / 5.23 | 17% | 1.8939 | 0 rows, 0 missed | 2023-02-jeddah (5.23), 2023-03-albert_park (0.03) |
| post_quali | r3 | logit | 0.9924 | 0.03 / 3.01 / 5.32 | 17% | 1.8749 | 0 rows, 0 missed | 2023-02-jeddah (5.32), 2023-03-albert_park (0.03) |

Final podium odds of the logistic regression (dev):

| stage | round | method | max | median | 99th pct | rows ≥ 0.999 | rows ≤ 1e-6 (of them on the podium) | podiums given < 1% | sum per race | Brier podium | log-loss podium |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| pre_season | r2 | logit | 0.9994 | 0.0298 | 0.8769 | 1 | 0 (0) | 2 | 3.000–3.000 | 0.0809 | 0.2611 |
| pre_season | r3 | logit | 0.9993 | 0.0303 | 0.8786 | 1 | 0 (0) | 2 | 3.000–3.000 | 0.0808 | 0.2605 |
| race_week | r2 | logit | 0.9995 | 0.0298 | 0.8769 | 2 | 0 (0) | 3 | 3.000–3.000 | 0.0810 | 0.2621 |
| race_week | r3 | logit | 0.9995 | 0.0296 | 0.8768 | 1 | 0 (0) | 3 | 3.000–3.000 | 0.0809 | 0.2615 |
| post_quali | r2 | logit | 0.9944 | 0.0140 | 0.9436 | 0 | 6 (0) | 4 | 3.000–3.000 | 0.0643 | 0.2171 |
| post_quali | r3 | logit | 0.9944 | 0.0137 | 0.9441 | 0 | 5 (0) | 4 | 3.000–3.000 | 0.0643 | 0.2169 |

## Calibration of the logistic regression

Predictions binned by probability: n is drivers in the bin, `observed` the share that won or made the podium. Bins with few drivers are noisy.

**Dev 2023–2025 · pre_season · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 1020 | 0.004 | 0.004 |
| (0.02, 0.05] | 111 | 0.035 | 0.036 |
| (0.05, 0.1] | 101 | 0.067 | 0.079 |
| (0.1, 0.2] | 53 | 0.145 | 0.170 |
| (0.2, 0.35] | 59 | 0.276 | 0.288 |
| (0.35, 0.5] | 18 | 0.385 | 0.167 |
| (0.5, 0.7] | 20 | 0.621 | 0.550 |
| (0.7, 0.9] | 16 | 0.763 | 0.875 |

**Dev 2023–2025 · pre_season · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 621 | 0.008 | 0.008 |
| (0.02, 0.05] | 165 | 0.032 | 0.036 |
| (0.05, 0.1] | 118 | 0.072 | 0.042 |
| (0.1, 0.2] | 119 | 0.148 | 0.160 |
| (0.2, 0.35] | 155 | 0.273 | 0.297 |
| (0.35, 0.5] | 77 | 0.420 | 0.442 |
| (0.5, 0.7] | 81 | 0.592 | 0.593 |
| (0.7, 0.9] | 53 | 0.801 | 0.755 |
| (0.9, 1.0] | 9 | 0.930 | 0.778 |

**Dev 2023–2025 · race_week · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 1023 | 0.003 | 0.004 |
| (0.02, 0.05] | 110 | 0.035 | 0.036 |
| (0.05, 0.1] | 95 | 0.071 | 0.063 |
| (0.1, 0.2] | 58 | 0.144 | 0.190 |
| (0.2, 0.35] | 55 | 0.274 | 0.255 |
| (0.35, 0.5] | 21 | 0.385 | 0.286 |
| (0.5, 0.7] | 20 | 0.614 | 0.550 |
| (0.7, 0.9] | 16 | 0.764 | 0.875 |

**Dev 2023–2025 · race_week · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 621 | 0.008 | 0.008 |
| (0.02, 0.05] | 180 | 0.032 | 0.039 |
| (0.05, 0.1] | 107 | 0.073 | 0.019 |
| (0.1, 0.2] | 120 | 0.151 | 0.183 |
| (0.2, 0.35] | 140 | 0.273 | 0.307 |
| (0.35, 0.5] | 84 | 0.418 | 0.429 |
| (0.5, 0.7] | 86 | 0.589 | 0.570 |
| (0.7, 0.9] | 52 | 0.804 | 0.769 |
| (0.9, 1.0] | 8 | 0.933 | 0.750 |

**Dev 2023–2025 · post_quali · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 1066 | 0.002 | 0.001 |
| (0.02, 0.05] | 117 | 0.033 | 0.026 |
| (0.05, 0.1] | 50 | 0.070 | 0.080 |
| (0.1, 0.2] | 56 | 0.142 | 0.125 |
| (0.2, 0.35] | 32 | 0.262 | 0.375 |
| (0.35, 0.5] | 35 | 0.418 | 0.314 |
| (0.5, 0.7] | 23 | 0.590 | 0.652 |
| (0.7, 0.9] | 17 | 0.805 | 0.882 |
| (0.9, 1.0] | 2 | 0.903 | 1.000 |

**Dev 2023–2025 · post_quali · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 750 | 0.004 | 0.007 |
| (0.02, 0.05] | 134 | 0.033 | 0.045 |
| (0.05, 0.1] | 86 | 0.071 | 0.070 |
| (0.1, 0.2] | 88 | 0.144 | 0.114 |
| (0.2, 0.35] | 100 | 0.270 | 0.220 |
| (0.35, 0.5] | 72 | 0.419 | 0.486 |
| (0.5, 0.7] | 62 | 0.600 | 0.645 |
| (0.7, 0.9] | 80 | 0.807 | 0.812 |
| (0.9, 1.0] | 26 | 0.948 | 0.808 |

**Test 2026, round r3 · pre_season · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 329 | 0.003 | 0.000 |
| (0.02, 0.05] | 49 | 0.038 | 0.020 |
| (0.05, 0.1] | 54 | 0.071 | 0.111 |
| (0.1, 0.2] | 44 | 0.140 | 0.159 |
| (0.2, 0.35] | 19 | 0.285 | 0.263 |
| (0.35, 0.5] | 8 | 0.400 | 0.375 |
| (0.5, 0.7] | 3 | 0.546 | 0.333 |

**Test 2026, round r3 · pre_season · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 264 | 0.006 | 0.000 |
| (0.02, 0.05] | 57 | 0.030 | 0.000 |
| (0.05, 0.1] | 11 | 0.072 | 0.273 |
| (0.1, 0.2] | 29 | 0.153 | 0.207 |
| (0.2, 0.35] | 61 | 0.260 | 0.361 |
| (0.35, 0.5] | 36 | 0.402 | 0.250 |
| (0.5, 0.7] | 38 | 0.587 | 0.605 |
| (0.7, 0.9] | 10 | 0.781 | 0.600 |

**Test 2026, round r3 · race_week · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 333 | 0.003 | 0.000 |
| (0.02, 0.05] | 43 | 0.037 | 0.047 |
| (0.05, 0.1] | 55 | 0.067 | 0.091 |
| (0.1, 0.2] | 42 | 0.137 | 0.119 |
| (0.2, 0.35] | 22 | 0.275 | 0.318 |
| (0.35, 0.5] | 8 | 0.413 | 0.375 |
| (0.5, 0.7] | 3 | 0.584 | 0.333 |

**Test 2026, round r3 · race_week · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 270 | 0.006 | 0.000 |
| (0.02, 0.05] | 51 | 0.030 | 0.000 |
| (0.05, 0.1] | 11 | 0.070 | 0.273 |
| (0.1, 0.2] | 28 | 0.158 | 0.286 |
| (0.2, 0.35] | 63 | 0.261 | 0.302 |
| (0.35, 0.5] | 38 | 0.418 | 0.289 |
| (0.5, 0.7] | 36 | 0.590 | 0.611 |
| (0.7, 0.9] | 9 | 0.789 | 0.667 |

**Test 2026, round r3 · post_quali · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 367 | 0.003 | 0.000 |
| (0.02, 0.05] | 56 | 0.033 | 0.036 |
| (0.05, 0.1] | 33 | 0.070 | 0.030 |
| (0.1, 0.2] | 14 | 0.146 | 0.143 |
| (0.2, 0.35] | 12 | 0.275 | 0.333 |
| (0.35, 0.5] | 10 | 0.429 | 0.600 |
| (0.5, 0.7] | 13 | 0.564 | 0.538 |
| (0.7, 0.9] | 1 | 0.743 | 1.000 |

**Test 2026, round r3 · post_quali · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 288 | 0.004 | 0.000 |
| (0.02, 0.05] | 41 | 0.031 | 0.049 |
| (0.05, 0.1] | 13 | 0.068 | 0.154 |
| (0.1, 0.2] | 40 | 0.146 | 0.125 |
| (0.2, 0.35] | 44 | 0.267 | 0.318 |
| (0.35, 0.5] | 34 | 0.417 | 0.412 |
| (0.5, 0.7] | 18 | 0.631 | 0.556 |
| (0.7, 0.9] | 27 | 0.799 | 0.778 |
| (0.9, 1.0] | 1 | 0.913 | 1.000 |

## Feature coverage

Share of driver rows with a known value, per season (NaN is kept as unknown, never 0):

| feature | 2018 | 2019 | 2020 | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| champ_position | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| team_quali_gap_pct | 95% | 99% | 99% | 99% | 95% | 100% | 99% | 100% | 96% |
| team_race_pace_delta_pct | 0% | 0% | 0% | 0% | 0% | 95% | 99% | 100% | 96% |
| team_pit_lane_s | 0% | 0% | 0% | 0% | 0% | 68% | 99% | 100% | 96% |
| team_dnf_rate | 95% | 99% | 99% | 99% | 95% | 100% | 99% | 100% | 96% |
| driver_h2h_quali | 95% | 99% | 99% | 99% | 100% | 99% | 99% | 99% | 99% |
| driver_h2h_race | 95% | 99% | 99% | 99% | 100% | 99% | 99% | 99% | 99% |
| driver_positions_gained | 95% | 99% | 99% | 99% | 100% | 99% | 99% | 99% | 99% |
| driver_log_starts_since_2018 | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| driver_starts_here_since_2018 | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| driver_has_raced_here | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| driver_seasons_since_2018 | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| track_pole_win_rate | 0% | 100% | 71% | 86% | 95% | 95% | 100% | 100% | 91% |
| track_positions_changed | 0% | 100% | 71% | 86% | 95% | 95% | 100% | 100% | 91% |
| track_dnf_rate | 0% | 100% | 71% | 86% | 95% | 95% | 100% | 100% | 91% |
| track_sc_rate | 0% | 0% | 0% | 0% | 0% | 0% | 92% | 100% | 91% |
| track_grid_finish_corr | 0% | 100% | 71% | 86% | 95% | 95% | 100% | 100% | 91% |
| team_race_minus_quali_pct | 0% | 0% | 0% | 0% | 0% | 95% | 99% | 100% | 96% |
| team_dnf_rate_season | 95% | 95% | 94% | 95% | 95% | 95% | 96% | 96% | 96% |
| driver_last3_finish | 95% | 99% | 99% | 99% | 100% | 99% | 99% | 99% | 99% |
| team_gap_trend | 86% | 97% | 98% | 97% | 86% | 100% | 97% | 100% | 87% |
| grid | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| quali_gap_pct | 99% | 97% | 100% | 98% | 99% | 99% | 99% | 98% | 98% |
| front_row | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| pole_x_track_pole_win | 0% | 100% | 71% | 86% | 95% | 95% | 100% | 100% | 91% |
| grid_x_overtake | 0% | 100% | 71% | 86% | 95% | 95% | 100% | 100% | 91% |
| team_fp_longrun_delta_pct | 0% | 0% | 0% | 0% | 0% | 90% | 100% | 99% | 97% |
| is_rookie | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |

## Features of round r1

- `track_grid_finish_corr`: overtaking difficulty. For each earlier race at the circuit, the Spearman correlation between grid slot and finishing position among classified starters (near 1: the race finished in grid order). Averaged over those races and shrunk toward the all-circuit mean as if from 3 average races. Unknown at a circuit with no earlier race. `track_positions_changed` (r0) stays.
- `grid_x_overtake` (`post_quali`): log(grid slot) × `track_grid_finish_corr`, so a slot further back costs more where overtaking is hard. Unknown when the track value is unknown.
- `team_race_minus_quali_pct`: per earlier race, the team's race-pace gap minus its qualifying gap (both in % of the fastest team), averaged over its last 5 races in the era with both. Positive: slower in the race than in qualifying. OpenF1 only, so from 2023.
- `team_fp_longrun_delta_pct` (`post_quali`): this weekend's practice long-run pace. Tyre stints in Practice 1–3 with at least 5 laps after dropping out-laps, in-laps and laps more than 4% over the stint median; a driver's fastest long run, the faster driver per team, as % slower than the fastest team, averaged over sessions. Practice stand-ins not on the race entry list are left out. Only practice sessions of the weekend are read, never its qualifying, sprint or race laps.
- `team_dnf_rate_season`: the team's DNF rate in earlier races of this season, shrunk toward its era rate as if from 4 starts. Unknown before its first start of the season.

## Round r2

- `champ_points_share` (`pre_season`, `race_week`): the driver's share of all race and sprint points scored so far this season; before the first race, last season's share. Unknown for a driver with no race in that season. `champ_position`, the baseline's input, is a feature at the same stages. After qualifying the grid takes their place, so `post_quali` keeps r1's features.
- **Podium odds** by a per-race log-odds shift of the podium model (see Podium odds).
- **Within-season recency:** once k races of the predicted season are in training, rows of earlier seasons are weighted era weight × d^k and this season's rows keep their era weight, so this season counts more as it goes on. At the first race of a season nothing changes.
- **Calibration** (tried, not adopted): one temperature a per stage, p_win ∝ p_win^a, fitted by win log-loss, scored prequentially on dev. It made win Brier and log-loss worse, so r2 runs without it. Had it been adopted, the test season would use one temperature fitted on all dev predictions.

## Round r3

- `is_rookie`: no start in the data before this race (from 2019). A rookie's undefined driver features take fixed defaults (see Season openers) instead of the imputer's median and missing flag.
- **Season-opener fallbacks:** the current-season DNF rate takes last season's; the championship features already used last season's order and share. `is_season_start` drives them and is not a model feature.
- **Qualifying gap from OpenF1** when Jolpica has no qualifying times (Miami 2025).
- **No new tuning:** r3 keeps r2's settings. A coverage guard was tried and not kept (see Season openers). On dev the fallbacks and `is_rookie` move pooled Brier from 0.02997 / 0.07542 (win / podium) to 0.02990 / 0.07532.
- **2027 opener dry run:** `python -m pitwall_model dryrun` builds `pre_season` features for 2027 round 1 at Bahrain (placeholder date 2027-03-07) from all history, with the last 2026 race's line-up and the lowest scorer's seat given to a rookie, and prints the top 5. It writes nothing.

## Choices and caveats

- **Grid source.** The grid comes from Jolpica `results.grid`, which holds penalties and the sprint-set grids of 2021–2022. In 143 of 196 races at least one driver's grid slot differs from their qualifying position, and in 11 races the driver starting first did not top qualifying. Grid 0 means a pit-lane start: those drivers (44 in all) are placed at the back. The qualifying gap is capped at 7%.
- **Championship order** counts race and sprint points from earlier races of the season. Ties go to more wins, then more second places, and so on, then to last season's order. Before a season's first race the order is last season's final order; drivers with no points and no last season go to the back. From r2 it is also a model feature before qualifying.
- **Era weights** 1.0 / 0.3 / 0.1, relative to the season of the race being predicted.
- **Team pace and reliability** use only the team's races in the current regulation era (2018–21, 2022–25, 2026). Renamed constructors start a new history.
- **Experience** counts starts since 2018 only.
- **Reliability** treats any status other than Finished, Lapped or “+n Laps” as a DNF. Jolpica's status detail shrinks from 2023 (distinct statuses per season: 2018: 28, 2019: 25, 2020: 25, 2021: 26, 2022: 29, 2023: 8, 2024: 5, 2025: 5, 2026: 4).
- **`pre_season` against `race_week`.** Both are cut at the race date; `race_week` adds only recent form.
- **OpenF1 features** (race pace, pit stops, practice long runs, safety cars) start in 2023. For the 2023 dev races no earlier race has them, so the model cannot use them there.
- **Small samples.** A season is 22–24 races; read differences in means with the race-by-race counts and bootstrap intervals next to them.

## Leakage checks

`tests/test_features.py` runs on a synthetic collector output:

- For every race k, the collector output from k onward is deleted, except k's calendar row and entry list. For `post_quali` it also keeps k's qualifying, grid and practice-session rows. Every feature of k must be unchanged, at every stage.
- k's finishing positions, statuses, points and laps are scrambled, and so are its race-session laps and stints; no feature of k may change.
- The full feature table, built with one read and then cut per race, must equal the rows built from the truncated data.

The truncation was also run by hand on the real data for three races on 2026-12-17 (r0 features); every feature matched.
