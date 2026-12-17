# Walk-forward backtest

Generated 2026-12-17 by `actors/f1-model` (`python -m pitwall_model`). Nothing was written to the app or its database.

## Protocol

- **Development set:** walk-forward over every race of 2023, 2024 and 2025, each trained on every earlier race. All feature work is judged here.
- **Test season:** 2026, scored once at the end of each feature round with `python -m pitwall_model test --round <round> --commit <sha>`. The command refuses a round that `reports/rounds.json` already holds, so a round cannot be rescored after a look at 2026.
- **Default model:** the L2 logistic regression. LightGBM runs as a comparison only.
- **Feature rounds:** `r0` is the first backtest's feature set; `r1` adds `track_grid_finish_corr`, `team_race_minus_quali_pct`, `team_dnf_rate_season`, `grid_x_overtake`, `team_fp_longrun_delta_pct`.
- **Competitors at every stage:** the logistic regression, LightGBM, uniform odds (1/N win, 3/N podium) and a baseline. After qualifying the baseline is the grid: each grid slot's historical win and podium rate. Before qualifying (`pre_season`, `race_week`) it is the championship order before the race, turned into odds the same way: each championship position's historical win and podium rate.
- **Scores** match `src/lib/model.ts`: Brier is the mean squared error over the drivers of one race, log-loss is binary and clamped to [1e-6, 1 − 1e-6]; tables show the mean over races. Odds are normalised per race: win odds sum to 1; podium odds sum to 3, are capped at 1 and never fall below the same driver's win odds.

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

- **r0**: r0 is the first backtest's feature set. Its 2026 score was first seen on 2026-12-17, before this protocol; this line re-scores it with the new baselines and metrics.
- **r1**: r1 adds overtaking difficulty, its grid interaction, race-minus-qualifying pace, practice long-run pace and current-season reliability. Tuned on dev only: three versions of the long-run pace were tried (uncapped, compound-matched, capped at 7%); the capped one scored best on dev and was kept.

## Development set: 2023–2025, round r1

70 races, each predicted by a model trained on every earlier race. "Calibration error" is the size-weighted gap between predicted and observed rates across the calibration bins (0 is perfect). "Favourite: given → won" is the favourite's average win odds against how often the favourite won.

### Dev · pre_season

| competitor | Brier win | Brier podium | log-loss win | log-loss podium | calib. error win | calib. error podium | favourite: given → won | races |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0324 | 0.0828 | 0.1134 | 0.2722 | 0.0072 | 0.0171 | 49% → 51% | 70 |
| Logistic regression, previous round | 0.0326 | 0.0834 | 0.1142 | 0.2735 | 0.0082 | 0.0158 | 48% → 53% | 70 |
| LightGBM (comparison) | 0.0343 | 0.0854 | 0.1236 | 0.2816 | 0.0142 | 0.0140 | 57% → 47% | 70 |
| Championship-order baseline | 0.0359 | 0.0865 | 0.1250 | 0.2806 | 0.0064 | 0.0153 | 50% → 47% | 70 |
| Uniform 1/N | 0.0476 | 0.1277 | 0.1987 | 0.4231 | 0.0000 | 0.0000 | 5% → 5% | 70 |

Race by race (negative means the first scored better):

| pair | metric | mean per race | 95% bootstrap interval | races first better |
| --- | --- | --- | --- | --- |
| Logistic regression − Championship-order baseline | Brier win | -0.0035 | [-0.0067, -0.0002] | 50 of 70 |
| Logistic regression − Championship-order baseline | Brier podium | -0.0037 | [-0.0089, 0.0015] | 35 of 70 |
| Logistic regression − Championship-order baseline | log-loss win | -0.0115 | [-0.0231, 0.0004] | 49 of 70 |
| Logistic regression − Logistic regression, previous round | Brier win | -0.0002 | [-0.0004, 0.0001] | 40 of 70 |
| Logistic regression − Logistic regression, previous round | Brier podium | -0.0006 | [-0.0014, 0.0002] | 41 of 70 |
| Logistic regression − Logistic regression, previous round | log-loss win | -0.0008 | [-0.0015, -0.0001] | 46 of 70 |
| LightGBM (comparison) − Logistic regression | Brier win | 0.0019 | [-0.0007, 0.0045] | 33 of 70 |
| LightGBM (comparison) − Logistic regression | Brier podium | 0.0027 | [-0.0011, 0.0065] | 29 of 70 |
| LightGBM (comparison) − Logistic regression | log-loss win | 0.0102 | [-0.0017, 0.0221] | 36 of 70 |

By season:

| season | races | Brier win: model | Brier win: base | Brier podium: model | Brier podium: base |
| --- | --- | --- | --- | --- | --- |
| 2023 | 22 | 0.0170 | 0.0205 | 0.0855 | 0.0896 |
| 2024 | 24 | 0.0393 | 0.0417 | 0.0876 | 0.0927 |
| 2025 | 24 | 0.0396 | 0.0442 | 0.0755 | 0.0773 |

### Dev · race_week

| competitor | Brier win | Brier podium | log-loss win | log-loss podium | calib. error win | calib. error podium | favourite: given → won | races |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0316 | 0.0819 | 0.1092 | 0.2754 | 0.0105 | 0.0164 | 49% → 47% | 70 |
| Logistic regression, previous round | 0.0317 | 0.0818 | 0.1094 | 0.2721 | 0.0114 | 0.0154 | 48% → 49% | 70 |
| LightGBM (comparison) | 0.0334 | 0.0851 | 0.1194 | 0.2741 | 0.0121 | 0.0282 | 57% → 47% | 70 |
| Championship-order baseline | 0.0359 | 0.0865 | 0.1250 | 0.2806 | 0.0064 | 0.0153 | 50% → 47% | 70 |
| Uniform 1/N | 0.0476 | 0.1277 | 0.1987 | 0.4231 | 0.0000 | 0.0000 | 5% → 5% | 70 |

Race by race (negative means the first scored better):

| pair | metric | mean per race | 95% bootstrap interval | races first better |
| --- | --- | --- | --- | --- |
| Logistic regression − Championship-order baseline | Brier win | -0.0043 | [-0.0074, -0.0012] | 48 of 70 |
| Logistic regression − Championship-order baseline | Brier podium | -0.0046 | [-0.0098, 0.0007] | 42 of 70 |
| Logistic regression − Championship-order baseline | log-loss win | -0.0158 | [-0.0272, -0.0045] | 47 of 70 |
| Logistic regression − Logistic regression, previous round | Brier win | -0.0001 | [-0.0002, 0.0001] | 39 of 70 |
| Logistic regression − Logistic regression, previous round | Brier podium | 0.0001 | [-0.0004, 0.0007] | 40 of 70 |
| Logistic regression − Logistic regression, previous round | log-loss win | -0.0002 | [-0.0008, 0.0003] | 44 of 70 |
| LightGBM (comparison) − Logistic regression | Brier win | 0.0018 | [-0.0006, 0.0042] | 35 of 70 |
| LightGBM (comparison) − Logistic regression | Brier podium | 0.0032 | [-0.0008, 0.0073] | 33 of 70 |
| LightGBM (comparison) − Logistic regression | log-loss win | 0.0102 | [-0.0011, 0.0220] | 35 of 70 |

By season:

| season | races | Brier win: model | Brier win: base | Brier podium: model | Brier podium: base |
| --- | --- | --- | --- | --- | --- |
| 2023 | 22 | 0.0163 | 0.0205 | 0.0867 | 0.0896 |
| 2024 | 24 | 0.0390 | 0.0417 | 0.0870 | 0.0927 |
| 2025 | 24 | 0.0382 | 0.0442 | 0.0723 | 0.0773 |

### Dev · post_quali

| competitor | Brier win | Brier podium | log-loss win | log-loss podium | calib. error win | calib. error podium | favourite: given → won | races |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0262 | 0.0661 | 0.0869 | 0.2608 | 0.0079 | 0.0243 | 58% → 60% | 70 |
| Logistic regression, previous round | 0.0264 | 0.0675 | 0.0881 | 0.2507 | 0.0129 | 0.0175 | 57% → 59% | 70 |
| LightGBM (comparison) | 0.0258 | 0.0677 | 0.0895 | 0.2511 | 0.0064 | 0.0159 | 66% → 66% | 70 |
| Grid baseline | 0.0310 | 0.0681 | 0.1105 | 0.2344 | 0.0090 | 0.0174 | 50% → 59% | 70 |
| Uniform 1/N | 0.0476 | 0.1277 | 0.1987 | 0.4231 | 0.0000 | 0.0000 | 5% → 5% | 70 |

Race by race (negative means the first scored better):

| pair | metric | mean per race | 95% bootstrap interval | races first better |
| --- | --- | --- | --- | --- |
| Logistic regression − Grid baseline | Brier win | -0.0048 | [-0.0089, -0.0007] | 44 of 70 |
| Logistic regression − Grid baseline | Brier podium | -0.0019 | [-0.0073, 0.0036] | 40 of 70 |
| Logistic regression − Grid baseline | log-loss win | -0.0236 | [-0.0390, -0.0094] | 50 of 70 |
| Logistic regression − Logistic regression, previous round | Brier win | -0.0003 | [-0.0007, 0.0002] | 46 of 70 |
| Logistic regression − Logistic regression, previous round | Brier podium | -0.0014 | [-0.0028, -0.0000] | 44 of 70 |
| Logistic regression − Logistic regression, previous round | log-loss win | -0.0012 | [-0.0025, 0.0001] | 48 of 70 |
| LightGBM (comparison) − Logistic regression | Brier win | -0.0004 | [-0.0030, 0.0022] | 43 of 70 |
| LightGBM (comparison) − Logistic regression | Brier podium | 0.0016 | [-0.0026, 0.0056] | 31 of 70 |
| LightGBM (comparison) − Logistic regression | log-loss win | 0.0026 | [-0.0070, 0.0131] | 44 of 70 |

By season:

| season | races | Brier win: model | Brier win: base | Brier podium: model | Brier podium: base |
| --- | --- | --- | --- | --- | --- |
| 2023 | 22 | 0.0141 | 0.0303 | 0.0708 | 0.0772 |
| 2024 | 24 | 0.0360 | 0.0353 | 0.0727 | 0.0697 |
| 2025 | 24 | 0.0275 | 0.0274 | 0.0554 | 0.0582 |

## Test season 2026, round r1 (scored once on 2026-12-17)

### Test · pre_season

| competitor | Brier win | Brier podium | log-loss win | log-loss podium | calib. error win | calib. error podium | favourite: given → won | races |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0396 | 0.0850 | 0.1354 | 0.2487 | 0.0086 | 0.0240 | 26% → 13% | 23 |
| LightGBM (comparison) | 0.0366 | 0.0783 | 0.1258 | 0.2461 | 0.0187 | 0.0247 | 48% → 35% | 23 |
| Championship-order baseline | 0.0364 | 0.0876 | 0.1253 | 0.2677 | 0.0189 | 0.0555 | 45% → 35% | 23 |
| Uniform 1/N | 0.0434 | 0.1178 | 0.1849 | 0.3983 | 0.0000 | 0.0000 | 5% → 5% | 23 |

### Test · race_week

| competitor | Brier win | Brier podium | log-loss win | log-loss podium | calib. error win | calib. error podium | favourite: given → won | races |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0380 | 0.0842 | 0.1288 | 0.2477 | 0.0074 | 0.0260 | 31% → 30% | 23 |
| LightGBM (comparison) | 0.0360 | 0.0798 | 0.1212 | 0.2641 | 0.0224 | 0.0326 | 47% → 35% | 23 |
| Championship-order baseline | 0.0364 | 0.0876 | 0.1253 | 0.2677 | 0.0189 | 0.0555 | 45% → 35% | 23 |
| Uniform 1/N | 0.0434 | 0.1178 | 0.1849 | 0.3983 | 0.0000 | 0.0000 | 5% → 5% | 23 |

### Test · post_quali

| competitor | Brier win | Brier podium | log-loss win | log-loss podium | calib. error win | calib. error podium | favourite: given → won | races |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0250 | 0.0684 | 0.0840 | 0.2113 | 0.0098 | 0.0169 | 51% → 61% | 23 |
| LightGBM (comparison) | 0.0223 | 0.0640 | 0.0751 | 0.1966 | 0.0177 | 0.0194 | 59% → 65% | 23 |
| Grid baseline | 0.0256 | 0.0681 | 0.0980 | 0.2219 | 0.0129 | 0.0276 | 51% → 65% | 23 |
| Uniform 1/N | 0.0434 | 0.1178 | 0.1849 | 0.3983 | 0.0000 | 0.0000 | 5% → 5% | 23 |

## Calibration of the logistic regression

Predictions binned by probability: n is drivers in the bin, `observed` the share that won or made the podium. Bins with few drivers are noisy.

**Dev 2023–2025 · pre_season · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 949 | 0.003 | 0.002 |
| (0.02, 0.05] | 146 | 0.033 | 0.041 |
| (0.05, 0.1] | 126 | 0.072 | 0.079 |
| (0.1, 0.2] | 72 | 0.138 | 0.125 |
| (0.2, 0.35] | 54 | 0.276 | 0.241 |
| (0.35, 0.5] | 20 | 0.397 | 0.350 |
| (0.5, 0.7] | 20 | 0.603 | 0.750 |
| (0.7, 0.9] | 11 | 0.740 | 0.727 |

**Dev 2023–2025 · pre_season · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 589 | 0.006 | 0.007 |
| (0.02, 0.05] | 184 | 0.033 | 0.027 |
| (0.05, 0.1] | 94 | 0.072 | 0.096 |
| (0.1, 0.2] | 108 | 0.147 | 0.093 |
| (0.2, 0.35] | 199 | 0.273 | 0.266 |
| (0.35, 0.5] | 105 | 0.409 | 0.467 |
| (0.5, 0.7] | 78 | 0.585 | 0.628 |
| (0.7, 0.9] | 28 | 0.799 | 0.750 |
| (0.9, 1.0] | 13 | 0.960 | 0.769 |

**Dev 2023–2025 · race_week · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 977 | 0.003 | 0.004 |
| (0.02, 0.05] | 137 | 0.032 | 0.015 |
| (0.05, 0.1] | 94 | 0.069 | 0.053 |
| (0.1, 0.2] | 74 | 0.139 | 0.176 |
| (0.2, 0.35] | 63 | 0.269 | 0.238 |
| (0.35, 0.5] | 21 | 0.406 | 0.333 |
| (0.5, 0.7] | 24 | 0.603 | 0.708 |
| (0.7, 0.9] | 8 | 0.758 | 0.875 |

**Dev 2023–2025 · race_week · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 624 | 0.007 | 0.008 |
| (0.02, 0.05] | 156 | 0.031 | 0.038 |
| (0.05, 0.1] | 103 | 0.071 | 0.039 |
| (0.1, 0.2] | 122 | 0.147 | 0.131 |
| (0.2, 0.35] | 151 | 0.269 | 0.291 |
| (0.35, 0.5] | 104 | 0.417 | 0.385 |
| (0.5, 0.7] | 90 | 0.579 | 0.633 |
| (0.7, 0.9] | 38 | 0.784 | 0.816 |
| (0.9, 1.0] | 10 | 0.978 | 0.700 |

**Dev 2023–2025 · post_quali · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 1070 | 0.002 | 0.001 |
| (0.02, 0.05] | 110 | 0.032 | 0.027 |
| (0.05, 0.1] | 54 | 0.068 | 0.074 |
| (0.1, 0.2] | 56 | 0.145 | 0.143 |
| (0.2, 0.35] | 29 | 0.263 | 0.345 |
| (0.35, 0.5] | 37 | 0.418 | 0.324 |
| (0.5, 0.7] | 24 | 0.596 | 0.667 |
| (0.7, 0.9] | 15 | 0.811 | 0.867 |
| (0.9, 1.0] | 3 | 0.906 | 1.000 |

**Dev 2023–2025 · post_quali · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 756 | 0.004 | 0.005 |
| (0.02, 0.05] | 127 | 0.033 | 0.055 |
| (0.05, 0.1] | 92 | 0.073 | 0.087 |
| (0.1, 0.2] | 80 | 0.143 | 0.087 |
| (0.2, 0.35] | 98 | 0.268 | 0.214 |
| (0.35, 0.5] | 80 | 0.422 | 0.475 |
| (0.5, 0.7] | 62 | 0.598 | 0.661 |
| (0.7, 0.9] | 70 | 0.788 | 0.843 |
| (0.9, 1.0] | 33 | 0.976 | 0.758 |

**Test 2026, round r1 · pre_season · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 315 | 0.003 | 0.000 |
| (0.02, 0.05] | 42 | 0.038 | 0.048 |
| (0.05, 0.1] | 50 | 0.071 | 0.100 |
| (0.1, 0.2] | 77 | 0.145 | 0.143 |
| (0.2, 0.35] | 19 | 0.245 | 0.263 |
| (0.35, 0.5] | 3 | 0.418 | 0.000 |

**Test 2026, round r1 · pre_season · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 274 | 0.005 | 0.000 |
| (0.02, 0.05] | 32 | 0.029 | 0.000 |
| (0.05, 0.1] | 18 | 0.069 | 0.111 |
| (0.1, 0.2] | 33 | 0.154 | 0.152 |
| (0.2, 0.35] | 62 | 0.271 | 0.355 |
| (0.35, 0.5] | 46 | 0.415 | 0.413 |
| (0.5, 0.7] | 34 | 0.562 | 0.529 |
| (0.7, 0.9] | 6 | 0.760 | 0.333 |
| (0.9, 1.0] | 1 | 0.902 | 1.000 |

**Test 2026, round r1 · race_week · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 325 | 0.002 | 0.000 |
| (0.02, 0.05] | 38 | 0.034 | 0.026 |
| (0.05, 0.1] | 56 | 0.071 | 0.089 |
| (0.1, 0.2] | 55 | 0.142 | 0.145 |
| (0.2, 0.35] | 28 | 0.263 | 0.286 |
| (0.35, 0.5] | 3 | 0.413 | 0.333 |
| (0.5, 0.7] | 1 | 0.556 | 0.000 |

**Test 2026, round r1 · race_week · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 275 | 0.005 | 0.000 |
| (0.02, 0.05] | 37 | 0.029 | 0.000 |
| (0.05, 0.1] | 16 | 0.068 | 0.062 |
| (0.1, 0.2] | 30 | 0.152 | 0.267 |
| (0.2, 0.35] | 61 | 0.277 | 0.311 |
| (0.35, 0.5] | 51 | 0.431 | 0.451 |
| (0.5, 0.7] | 31 | 0.581 | 0.516 |
| (0.7, 0.9] | 4 | 0.794 | 0.500 |
| (0.9, 1.0] | 1 | 0.929 | 0.000 |

**Test 2026, round r1 · post_quali · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 368 | 0.003 | 0.000 |
| (0.02, 0.05] | 50 | 0.033 | 0.020 |
| (0.05, 0.1] | 38 | 0.072 | 0.053 |
| (0.1, 0.2] | 14 | 0.144 | 0.143 |
| (0.2, 0.35] | 11 | 0.271 | 0.364 |
| (0.35, 0.5] | 13 | 0.427 | 0.462 |
| (0.5, 0.7] | 11 | 0.567 | 0.636 |
| (0.7, 0.9] | 1 | 0.742 | 1.000 |

**Test 2026, round r1 · post_quali · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 294 | 0.004 | 0.000 |
| (0.02, 0.05] | 36 | 0.030 | 0.056 |
| (0.05, 0.1] | 15 | 0.071 | 0.133 |
| (0.1, 0.2] | 35 | 0.141 | 0.114 |
| (0.2, 0.35] | 45 | 0.263 | 0.289 |
| (0.35, 0.5] | 35 | 0.421 | 0.457 |
| (0.5, 0.7] | 20 | 0.639 | 0.600 |
| (0.7, 0.9] | 21 | 0.797 | 0.762 |
| (0.9, 1.0] | 5 | 0.926 | 0.800 |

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
| quali_gap_pct | 99% | 97% | 100% | 98% | 99% | 99% | 99% | 94% | 98% |
| front_row | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| pole_x_track_pole_win | 0% | 100% | 71% | 86% | 95% | 95% | 100% | 100% | 91% |
| grid_x_overtake | 0% | 100% | 71% | 86% | 95% | 95% | 100% | 100% | 91% |
| team_fp_longrun_delta_pct | 0% | 0% | 0% | 0% | 0% | 90% | 100% | 99% | 97% |

## Features of round r1

- `track_grid_finish_corr`: overtaking difficulty. For each earlier race at the circuit, the Spearman correlation between grid slot and finishing position among classified starters (near 1: the race finished in grid order). Averaged over those races and shrunk toward the all-circuit mean as if from 3 average races. Unknown at a circuit with no earlier race. `track_positions_changed` (r0) stays.
- `grid_x_overtake` (`post_quali`): log(grid slot) × `track_grid_finish_corr`, so a slot further back costs more where overtaking is hard. Unknown when the track value is unknown.
- `team_race_minus_quali_pct`: per earlier race, the team's race-pace gap minus its qualifying gap (both in % of the fastest team), averaged over its last 5 races in the era with both. Positive: slower in the race than in qualifying. OpenF1 only, so from 2023.
- `team_fp_longrun_delta_pct` (`post_quali`): this weekend's practice long-run pace. Tyre stints in Practice 1–3 with at least 5 laps after dropping out-laps, in-laps and laps more than 4% over the stint median; a driver's fastest long run, the faster driver per team, as % slower than the fastest team, averaged over sessions. Practice stand-ins not on the race entry list are left out. Only practice sessions of the weekend are read, never its qualifying, sprint or race laps.
- `team_dnf_rate_season`: the team's DNF rate in earlier races of this season, shrunk toward its era rate as if from 4 starts. Unknown before its first start of the season.

## Choices and caveats

- **Grid source.** The grid comes from Jolpica `results.grid`, which holds penalties and the sprint-set grids of 2021–2022. In 143 of 196 races at least one driver's grid slot differs from their qualifying position, and in 11 races the driver starting first did not top qualifying. Grid 0 means a pit-lane start: those drivers (44 in all) are placed at the back. The qualifying gap is capped at 7%.
- **Championship order** counts race and sprint points from earlier races of the season. Ties go to more wins, then more second places, and so on, then to last season's order. Before a season's first race the order is last season's final order; drivers with no points and no last season go to the back. It is a baseline input only, not a model feature.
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
