# Walk-forward backtest

Generated 2026-12-17 by `actors/f1-model` (`python -m pitwall_model`). Nothing was written to the app or its database.

## Result

At `post_quali` over the 23 races of 2026, the logistic regression scored a win Brier of 0.0248 against the grid baseline's 0.0256, and a podium Brier of 0.0678 against 0.0681. It beats the grid on both, so LightGBM was tried as well.

LightGBM at the same stage: win Brier 0.0226, podium Brier 0.0639.

None of these edges is clear of zero: every 95% bootstrap interval over races includes no difference. Races where the model scored better than the grid: Logistic regression brier_win 12 of 23; Logistic regression brier_podium 12 of 23; LightGBM brier_win 13 of 23; LightGBM brier_podium 11 of 23. Treat the gate as passed on the agreed rule, not as proof that the model is better than the grid.

Second check, 2025 `post_quali` against the grid (win Brier 0.0274, podium 0.0582): Logistic regression would fail the same rule (win Brier 0.0279, podium 0.0571); LightGBM would pass the same rule (win Brier 0.0264, podium 0.0575).

The gate was fixed before the run: lower mean per-race Brier than the grid baseline for win and for podium, at `post_quali`, over 2026. 2025 is a second check, not part of the gate.

## Set-up

- Data: 196 races from 2018 to 2026, read only through `history.read_before` and `read_folder`. One row per driver per race: 3964 rows.
- Walk-forward: for each race of the test season, train on every race with an earlier date and predict that race. Each feature row is built only from races before its own date.
- Competitors: L2 logistic regression for win and for podium (alpha 10, median imputation with missing-value indicators fitted on training rows only, standardised). Grid baseline at `post_quali`: each grid slot's historical win and podium rate from earlier races, smoothed toward the overall rate. A uniform 1/n row is shown as a reference.
- Odds are normalised per race: win odds sum to 1; podium odds sum to 3, are capped at 1 and never fall below the same driver's win odds.
- Scores match `src/lib/model.ts`: Brier is the mean squared error over the drivers of one race, log-loss is binary and clamped to [1e-6, 1 − 1e-6], and the tables show the mean over races. The app's `log_loss` column is the win log-loss.
- Favourite won: the share of races in which the driver with the highest win odds won.

## 2026

### 2026 · pre_season

| competitor | brier_win | brier_podium | log_loss_win | log_loss_podium | favourite won | races |
| --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0394 | 0.0844 | 0.1352 | 0.2476 | 0.1304 | 23 |
| LightGBM | 0.0373 | 0.0807 | 0.1303 | 0.2672 | 0.2609 | 23 |
| Uniform (reference) | 0.0434 | 0.1178 | 0.1849 | 0.3983 | 0.0455 | 23 |

Race by race (negative means the first scored better):

| pair | metric | mean per race | 95% bootstrap interval | races first better |
| --- | --- | --- | --- | --- |
| LightGBM − Logistic regression | brier_win | -0.0020 | [-0.0098, 0.0050] | 10 of 23 |
| LightGBM − Logistic regression | brier_podium | -0.0037 | [-0.0116, 0.0046] | 14 of 23 |
| LightGBM − Logistic regression | log_loss_win | -0.0049 | [-0.0296, 0.0188] | 10 of 23 |
| LightGBM − Logistic regression | log_loss_podium | 0.0196 | [-0.0214, 0.0820] | 11 of 23 |

### 2026 · race_week

| competitor | brier_win | brier_podium | log_loss_win | log_loss_podium | favourite won | races |
| --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0379 | 0.0840 | 0.1287 | 0.2473 | 0.3043 | 23 |
| LightGBM | 0.0374 | 0.0814 | 0.1270 | 0.2485 | 0.3043 | 23 |
| Uniform (reference) | 0.0434 | 0.1178 | 0.1849 | 0.3983 | 0.0455 | 23 |

Race by race (negative means the first scored better):

| pair | metric | mean per race | 95% bootstrap interval | races first better |
| --- | --- | --- | --- | --- |
| LightGBM − Logistic regression | brier_win | -0.0005 | [-0.0063, 0.0048] | 8 of 23 |
| LightGBM − Logistic regression | brier_podium | -0.0026 | [-0.0094, 0.0043] | 14 of 23 |
| LightGBM − Logistic regression | log_loss_win | -0.0017 | [-0.0206, 0.0166] | 11 of 23 |
| LightGBM − Logistic regression | log_loss_podium | 0.0011 | [-0.0175, 0.0206] | 10 of 23 |

### 2026 · post_quali

| competitor | brier_win | brier_podium | log_loss_win | log_loss_podium | favourite won | races |
| --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0248 | 0.0678 | 0.0831 | 0.2103 | 0.6087 | 23 |
| LightGBM | 0.0226 | 0.0639 | 0.0746 | 0.1986 | 0.6522 | 23 |
| Grid baseline | 0.0256 | 0.0681 | 0.0980 | 0.2219 | 0.6522 | 23 |
| Uniform (reference) | 0.0434 | 0.1178 | 0.1849 | 0.3983 | 0.0455 | 23 |

Race by race (negative means the first scored better):

| pair | metric | mean per race | 95% bootstrap interval | races first better |
| --- | --- | --- | --- | --- |
| Logistic regression − Grid baseline | brier_win | -0.0007 | [-0.0046, 0.0032] | 12 of 23 |
| Logistic regression − Grid baseline | brier_podium | -0.0004 | [-0.0074, 0.0065] | 12 of 23 |
| Logistic regression − Grid baseline | log_loss_win | -0.0149 | [-0.0404, 0.0045] | 14 of 23 |
| Logistic regression − Grid baseline | log_loss_podium | -0.0116 | [-0.0332, 0.0088] | 13 of 23 |
| LightGBM − Grid baseline | brier_win | -0.0029 | [-0.0083, 0.0025] | 13 of 23 |
| LightGBM − Grid baseline | brier_podium | -0.0043 | [-0.0142, 0.0051] | 11 of 23 |
| LightGBM − Grid baseline | log_loss_win | -0.0234 | [-0.0526, 0.0018] | 14 of 23 |
| LightGBM − Grid baseline | log_loss_podium | -0.0234 | [-0.0575, 0.0097] | 13 of 23 |
| LightGBM − Logistic regression | brier_win | -0.0022 | [-0.0070, 0.0026] | 15 of 23 |
| LightGBM − Logistic regression | brier_podium | -0.0039 | [-0.0099, 0.0017] | 15 of 23 |
| LightGBM − Logistic regression | log_loss_win | -0.0085 | [-0.0231, 0.0056] | 15 of 23 |
| LightGBM − Logistic regression | log_loss_podium | -0.0117 | [-0.0331, 0.0088] | 16 of 23 |

## 2025

### 2025 · pre_season

| competitor | brier_win | brier_podium | log_loss_win | log_loss_podium | favourite won | races |
| --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0395 | 0.0766 | 0.1319 | 0.2499 | 0.3750 | 24 |
| LightGBM | 0.0429 | 0.0749 | 0.1418 | 0.2416 | 0.1667 | 24 |
| Uniform (reference) | 0.0476 | 0.1277 | 0.1988 | 0.4233 | 0.0501 | 24 |

Race by race (negative means the first scored better):

| pair | metric | mean per race | 95% bootstrap interval | races first better |
| --- | --- | --- | --- | --- |
| LightGBM − Logistic regression | brier_win | 0.0034 | [-0.0016, 0.0079] | 6 of 24 |
| LightGBM − Logistic regression | brier_podium | -0.0017 | [-0.0062, 0.0031] | 14 of 24 |
| LightGBM − Logistic regression | log_loss_win | 0.0099 | [-0.0070, 0.0271] | 10 of 24 |
| LightGBM − Logistic regression | log_loss_podium | -0.0083 | [-0.0226, 0.0075] | 15 of 24 |

### 2025 · race_week

| competitor | brier_win | brier_podium | log_loss_win | log_loss_podium | favourite won | races |
| --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0380 | 0.0724 | 0.1244 | 0.2401 | 0.2500 | 24 |
| LightGBM | 0.0429 | 0.0738 | 0.1388 | 0.2374 | 0.2083 | 24 |
| Uniform (reference) | 0.0476 | 0.1277 | 0.1988 | 0.4233 | 0.0501 | 24 |

Race by race (negative means the first scored better):

| pair | metric | mean per race | 95% bootstrap interval | races first better |
| --- | --- | --- | --- | --- |
| LightGBM − Logistic regression | brier_win | 0.0049 | [0.0006, 0.0089] | 5 of 24 |
| LightGBM − Logistic regression | brier_podium | 0.0014 | [-0.0030, 0.0060] | 11 of 24 |
| LightGBM − Logistic regression | log_loss_win | 0.0145 | [0.0001, 0.0296] | 7 of 24 |
| LightGBM − Logistic regression | log_loss_podium | -0.0027 | [-0.0199, 0.0132] | 14 of 24 |

### 2025 · post_quali

| competitor | brier_win | brier_podium | log_loss_win | log_loss_podium | favourite won | races |
| --- | --- | --- | --- | --- | --- | --- |
| Logistic regression | 0.0279 | 0.0571 | 0.0888 | 0.2064 | 0.5000 | 24 |
| LightGBM | 0.0264 | 0.0575 | 0.0828 | 0.2137 | 0.6250 | 24 |
| Grid baseline | 0.0274 | 0.0582 | 0.0915 | 0.2021 | 0.6667 | 24 |
| Uniform (reference) | 0.0476 | 0.1277 | 0.1988 | 0.4233 | 0.0501 | 24 |

Race by race (negative means the first scored better):

| pair | metric | mean per race | 95% bootstrap interval | races first better |
| --- | --- | --- | --- | --- |
| Logistic regression − Grid baseline | brier_win | 0.0005 | [-0.0039, 0.0053] | 15 of 24 |
| Logistic regression − Grid baseline | brier_podium | -0.0010 | [-0.0090, 0.0079] | 10 of 24 |
| Logistic regression − Grid baseline | log_loss_win | -0.0028 | [-0.0144, 0.0101] | 16 of 24 |
| Logistic regression − Grid baseline | log_loss_podium | 0.0043 | [-0.0258, 0.0416] | 13 of 24 |
| LightGBM − Grid baseline | brier_win | -0.0010 | [-0.0069, 0.0053] | 16 of 24 |
| LightGBM − Grid baseline | brier_podium | -0.0007 | [-0.0079, 0.0067] | 13 of 24 |
| LightGBM − Grid baseline | log_loss_win | -0.0087 | [-0.0244, 0.0079] | 16 of 24 |
| LightGBM − Grid baseline | log_loss_podium | 0.0116 | [-0.0306, 0.0743] | 13 of 24 |
| LightGBM − Logistic regression | brier_win | -0.0015 | [-0.0069, 0.0036] | 15 of 24 |
| LightGBM − Logistic regression | brier_podium | 0.0003 | [-0.0034, 0.0041] | 11 of 24 |
| LightGBM − Logistic regression | log_loss_win | -0.0059 | [-0.0197, 0.0073] | 15 of 24 |
| LightGBM − Logistic regression | log_loss_podium | 0.0073 | [-0.0138, 0.0374] | 13 of 24 |

## Calibration

Predictions binned by probability: n is drivers in the bin, `observed` the share that won or made the podium. Bins with few drivers are noisy.

**2026 · pre_season · Logistic regression · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 315 | 0.003 | 0.000 |
| (0.02, 0.05] | 43 | 0.040 | 0.047 |
| (0.05, 0.1] | 48 | 0.072 | 0.104 |
| (0.1, 0.2] | 78 | 0.144 | 0.141 |
| (0.2, 0.35] | 19 | 0.242 | 0.263 |
| (0.35, 0.5] | 3 | 0.405 | 0.000 |

**2026 · pre_season · Logistic regression · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 273 | 0.005 | 0.000 |
| (0.02, 0.05] | 33 | 0.029 | 0.000 |
| (0.05, 0.1] | 16 | 0.071 | 0.125 |
| (0.1, 0.2] | 33 | 0.154 | 0.152 |
| (0.2, 0.35] | 66 | 0.271 | 0.333 |
| (0.35, 0.5] | 46 | 0.420 | 0.391 |
| (0.5, 0.7] | 32 | 0.560 | 0.594 |
| (0.7, 0.9] | 7 | 0.776 | 0.429 |

**2026 · pre_season · LightGBM · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 354 | 0.003 | 0.006 |
| (0.02, 0.05] | 54 | 0.034 | 0.037 |
| (0.05, 0.1] | 38 | 0.074 | 0.132 |
| (0.1, 0.2] | 25 | 0.146 | 0.200 |
| (0.2, 0.35] | 19 | 0.257 | 0.211 |
| (0.35, 0.5] | 6 | 0.398 | 0.000 |
| (0.5, 0.7] | 6 | 0.586 | 0.333 |
| (0.7, 0.9] | 4 | 0.755 | 0.750 |

**2026 · pre_season · LightGBM · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 302 | 0.005 | 0.000 |
| (0.02, 0.05] | 20 | 0.032 | 0.100 |
| (0.05, 0.1] | 18 | 0.070 | 0.278 |
| (0.1, 0.2] | 34 | 0.148 | 0.235 |
| (0.2, 0.35] | 52 | 0.278 | 0.250 |
| (0.35, 0.5] | 29 | 0.434 | 0.379 |
| (0.5, 0.7] | 34 | 0.569 | 0.529 |
| (0.7, 0.9] | 14 | 0.808 | 0.714 |
| (0.9, 1.0] | 3 | 0.972 | 0.667 |

**2026 · race_week · Logistic regression · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 323 | 0.002 | 0.000 |
| (0.02, 0.05] | 39 | 0.033 | 0.026 |
| (0.05, 0.1] | 59 | 0.071 | 0.085 |
| (0.1, 0.2] | 52 | 0.142 | 0.154 |
| (0.2, 0.35] | 29 | 0.261 | 0.276 |
| (0.35, 0.5] | 3 | 0.408 | 0.333 |
| (0.5, 0.7] | 1 | 0.557 | 0.000 |

**2026 · race_week · Logistic regression · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 273 | 0.005 | 0.000 |
| (0.02, 0.05] | 37 | 0.027 | 0.000 |
| (0.05, 0.1] | 18 | 0.068 | 0.056 |
| (0.1, 0.2] | 29 | 0.152 | 0.241 |
| (0.2, 0.35] | 61 | 0.275 | 0.328 |
| (0.35, 0.5] | 51 | 0.426 | 0.431 |
| (0.5, 0.7] | 32 | 0.577 | 0.531 |
| (0.7, 0.9] | 4 | 0.792 | 0.500 |
| (0.9, 1.0] | 1 | 0.932 | 0.000 |

**2026 · race_week · LightGBM · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 363 | 0.003 | 0.003 |
| (0.02, 0.05] | 43 | 0.033 | 0.070 |
| (0.05, 0.1] | 35 | 0.071 | 0.057 |
| (0.1, 0.2] | 34 | 0.149 | 0.235 |
| (0.2, 0.35] | 15 | 0.270 | 0.200 |
| (0.35, 0.5] | 7 | 0.446 | 0.143 |
| (0.5, 0.7] | 6 | 0.579 | 0.500 |
| (0.7, 0.9] | 3 | 0.802 | 0.667 |

**2026 · race_week · LightGBM · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 305 | 0.005 | 0.000 |
| (0.02, 0.05] | 18 | 0.031 | 0.167 |
| (0.05, 0.1] | 19 | 0.071 | 0.105 |
| (0.1, 0.2] | 31 | 0.152 | 0.323 |
| (0.2, 0.35] | 45 | 0.269 | 0.200 |
| (0.35, 0.5] | 37 | 0.420 | 0.405 |
| (0.5, 0.7] | 36 | 0.579 | 0.556 |
| (0.7, 0.9] | 12 | 0.797 | 0.750 |
| (0.9, 1.0] | 3 | 0.948 | 0.333 |

**2026 · post_quali · Logistic regression · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 357 | 0.003 | 0.000 |
| (0.02, 0.05] | 60 | 0.032 | 0.017 |
| (0.05, 0.1] | 38 | 0.070 | 0.053 |
| (0.1, 0.2] | 16 | 0.141 | 0.125 |
| (0.2, 0.35] | 12 | 0.285 | 0.333 |
| (0.35, 0.5] | 12 | 0.445 | 0.500 |
| (0.5, 0.7] | 10 | 0.569 | 0.700 |
| (0.7, 0.9] | 1 | 0.728 | 1.000 |

**2026 · post_quali · Logistic regression · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 292 | 0.004 | 0.000 |
| (0.02, 0.05] | 36 | 0.031 | 0.056 |
| (0.05, 0.1] | 13 | 0.072 | 0.154 |
| (0.1, 0.2] | 40 | 0.149 | 0.100 |
| (0.2, 0.35] | 47 | 0.272 | 0.319 |
| (0.35, 0.5] | 31 | 0.408 | 0.452 |
| (0.5, 0.7] | 19 | 0.624 | 0.474 |
| (0.7, 0.9] | 25 | 0.789 | 0.840 |
| (0.9, 1.0] | 3 | 0.915 | 0.667 |

**2026 · post_quali · LightGBM · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 409 | 0.003 | 0.000 |
| (0.02, 0.05] | 26 | 0.033 | 0.038 |
| (0.05, 0.1] | 12 | 0.069 | 0.083 |
| (0.1, 0.2] | 18 | 0.140 | 0.111 |
| (0.2, 0.35] | 20 | 0.258 | 0.250 |
| (0.35, 0.5] | 8 | 0.441 | 0.500 |
| (0.5, 0.7] | 8 | 0.625 | 0.750 |
| (0.7, 0.9] | 5 | 0.814 | 0.800 |

**2026 · post_quali · LightGBM · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 324 | 0.004 | 0.000 |
| (0.02, 0.05] | 20 | 0.035 | 0.100 |
| (0.05, 0.1] | 24 | 0.073 | 0.042 |
| (0.1, 0.2] | 25 | 0.155 | 0.120 |
| (0.2, 0.35] | 24 | 0.283 | 0.375 |
| (0.35, 0.5] | 30 | 0.421 | 0.467 |
| (0.5, 0.7] | 34 | 0.618 | 0.647 |
| (0.7, 0.9] | 19 | 0.792 | 0.737 |
| (0.9, 1.0] | 6 | 0.987 | 0.667 |

**2026 · post_quali · Grid baseline · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 385 | 0.005 | 0.005 |
| (0.02, 0.05] | 52 | 0.032 | 0.019 |
| (0.1, 0.2] | 23 | 0.106 | 0.000 |
| (0.2, 0.35] | 23 | 0.224 | 0.217 |
| (0.35, 0.5] | 3 | 0.483 | 1.000 |
| (0.5, 0.7] | 20 | 0.519 | 0.600 |

**2026 · post_quali · Grid baseline · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 224 | 0.013 | 0.009 |
| (0.02, 0.05] | 110 | 0.027 | 0.018 |
| (0.05, 0.1] | 32 | 0.071 | 0.062 |
| (0.1, 0.2] | 48 | 0.147 | 0.167 |
| (0.2, 0.35] | 10 | 0.333 | 0.700 |
| (0.35, 0.5] | 13 | 0.356 | 0.538 |
| (0.5, 0.7] | 41 | 0.599 | 0.488 |
| (0.7, 0.9] | 28 | 0.760 | 0.750 |

**2025 · pre_season · Logistic regression · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 306 | 0.004 | 0.000 |
| (0.02, 0.05] | 47 | 0.032 | 0.064 |
| (0.05, 0.1] | 54 | 0.073 | 0.056 |
| (0.1, 0.2] | 30 | 0.140 | 0.200 |
| (0.2, 0.35] | 33 | 0.286 | 0.273 |
| (0.35, 0.5] | 9 | 0.405 | 0.333 |

**2025 · pre_season · Logistic regression · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 177 | 0.008 | 0.006 |
| (0.02, 0.05] | 77 | 0.034 | 0.039 |
| (0.05, 0.1] | 53 | 0.069 | 0.019 |
| (0.1, 0.2] | 35 | 0.153 | 0.057 |
| (0.2, 0.35] | 57 | 0.295 | 0.281 |
| (0.35, 0.5] | 37 | 0.417 | 0.486 |
| (0.5, 0.7] | 35 | 0.582 | 0.686 |
| (0.7, 0.9] | 8 | 0.797 | 0.875 |

**2025 · pre_season · LightGBM · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 343 | 0.003 | 0.006 |
| (0.02, 0.05] | 34 | 0.034 | 0.029 |
| (0.05, 0.1] | 30 | 0.070 | 0.100 |
| (0.1, 0.2] | 30 | 0.137 | 0.167 |
| (0.2, 0.35] | 22 | 0.274 | 0.364 |
| (0.35, 0.5] | 15 | 0.422 | 0.267 |
| (0.5, 0.7] | 4 | 0.598 | 0.250 |
| (0.7, 0.9] | 1 | 0.747 | 0.000 |

**2025 · pre_season · LightGBM · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 220 | 0.008 | 0.005 |
| (0.02, 0.05] | 60 | 0.034 | 0.033 |
| (0.05, 0.1] | 35 | 0.070 | 0.029 |
| (0.1, 0.2] | 31 | 0.143 | 0.161 |
| (0.2, 0.35] | 39 | 0.264 | 0.256 |
| (0.35, 0.5] | 46 | 0.421 | 0.413 |
| (0.5, 0.7] | 34 | 0.585 | 0.676 |
| (0.7, 0.9] | 10 | 0.793 | 0.800 |
| (0.9, 1.0] | 4 | 0.955 | 0.750 |

**2025 · race_week · Logistic regression · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 319 | 0.003 | 0.000 |
| (0.02, 0.05] | 53 | 0.031 | 0.038 |
| (0.05, 0.1] | 30 | 0.072 | 0.033 |
| (0.1, 0.2] | 29 | 0.140 | 0.207 |
| (0.2, 0.35] | 35 | 0.274 | 0.257 |
| (0.35, 0.5] | 13 | 0.418 | 0.462 |

**2025 · race_week · Logistic regression · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 185 | 0.008 | 0.011 |
| (0.02, 0.05] | 81 | 0.033 | 0.025 |
| (0.05, 0.1] | 44 | 0.068 | 0.023 |
| (0.1, 0.2] | 40 | 0.154 | 0.050 |
| (0.2, 0.35] | 46 | 0.278 | 0.261 |
| (0.35, 0.5] | 30 | 0.418 | 0.467 |
| (0.5, 0.7] | 40 | 0.587 | 0.700 |
| (0.7, 0.9] | 12 | 0.752 | 0.917 |
| (0.9, 1.0] | 1 | 0.909 | 0.000 |

**2025 · race_week · LightGBM · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 355 | 0.003 | 0.006 |
| (0.02, 0.05] | 25 | 0.032 | 0.000 |
| (0.05, 0.1] | 29 | 0.071 | 0.138 |
| (0.1, 0.2] | 23 | 0.148 | 0.304 |
| (0.2, 0.35] | 24 | 0.260 | 0.250 |
| (0.35, 0.5] | 19 | 0.419 | 0.211 |
| (0.5, 0.7] | 3 | 0.558 | 0.333 |
| (0.7, 0.9] | 1 | 0.706 | 0.000 |

**2025 · race_week · LightGBM · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 222 | 0.008 | 0.009 |
| (0.02, 0.05] | 64 | 0.034 | 0.016 |
| (0.05, 0.1] | 34 | 0.070 | 0.059 |
| (0.1, 0.2] | 34 | 0.149 | 0.118 |
| (0.2, 0.35] | 30 | 0.269 | 0.267 |
| (0.35, 0.5] | 43 | 0.420 | 0.419 |
| (0.5, 0.7] | 35 | 0.591 | 0.686 |
| (0.7, 0.9] | 13 | 0.776 | 0.692 |
| (0.9, 1.0] | 4 | 0.946 | 1.000 |

**2025 · post_quali · Logistic regression · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 358 | 0.003 | 0.000 |
| (0.02, 0.05] | 38 | 0.031 | 0.000 |
| (0.05, 0.1] | 20 | 0.072 | 0.050 |
| (0.1, 0.2] | 19 | 0.149 | 0.105 |
| (0.2, 0.35] | 17 | 0.267 | 0.412 |
| (0.35, 0.5] | 17 | 0.423 | 0.353 |
| (0.5, 0.7] | 9 | 0.569 | 0.778 |
| (0.7, 0.9] | 1 | 0.732 | 1.000 |

**2025 · post_quali · Logistic regression · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 243 | 0.006 | 0.008 |
| (0.02, 0.05] | 60 | 0.033 | 0.033 |
| (0.05, 0.1] | 32 | 0.067 | 0.062 |
| (0.1, 0.2] | 27 | 0.141 | 0.000 |
| (0.2, 0.35] | 33 | 0.274 | 0.212 |
| (0.35, 0.5] | 23 | 0.417 | 0.435 |
| (0.5, 0.7] | 26 | 0.586 | 0.654 |
| (0.7, 0.9] | 27 | 0.788 | 0.963 |
| (0.9, 1.0] | 8 | 0.942 | 0.750 |

**2025 · post_quali · LightGBM · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 384 | 0.003 | 0.000 |
| (0.02, 0.05] | 15 | 0.032 | 0.000 |
| (0.05, 0.1] | 19 | 0.070 | 0.000 |
| (0.1, 0.2] | 22 | 0.145 | 0.273 |
| (0.2, 0.35] | 14 | 0.273 | 0.214 |
| (0.35, 0.5] | 9 | 0.422 | 0.444 |
| (0.5, 0.7] | 13 | 0.614 | 0.692 |
| (0.7, 0.9] | 3 | 0.796 | 0.667 |

**2025 · post_quali · LightGBM · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 274 | 0.006 | 0.004 |
| (0.02, 0.05] | 54 | 0.031 | 0.037 |
| (0.05, 0.1] | 24 | 0.073 | 0.042 |
| (0.1, 0.2] | 17 | 0.145 | 0.118 |
| (0.2, 0.35] | 23 | 0.269 | 0.304 |
| (0.35, 0.5] | 15 | 0.430 | 0.400 |
| (0.5, 0.7] | 34 | 0.598 | 0.647 |
| (0.7, 0.9] | 28 | 0.779 | 0.821 |
| (0.9, 1.0] | 10 | 0.965 | 0.800 |

**2025 · post_quali · Grid baseline · win**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 354 | 0.005 | 0.000 |
| (0.02, 0.05] | 53 | 0.035 | 0.019 |
| (0.1, 0.2] | 24 | 0.111 | 0.125 |
| (0.2, 0.35] | 24 | 0.235 | 0.167 |
| (0.35, 0.5] | 7 | 0.495 | 0.857 |
| (0.5, 0.7] | 17 | 0.507 | 0.588 |

**2025 · post_quali · Grid baseline · podium**

| bin | n | mean_predicted | observed |
| --- | --- | --- | --- |
| (-0.001, 0.02] | 173 | 0.012 | 0.017 |
| (0.02, 0.05] | 138 | 0.026 | 0.000 |
| (0.05, 0.1] | 24 | 0.068 | 0.083 |
| (0.1, 0.2] | 48 | 0.154 | 0.104 |
| (0.2, 0.35] | 22 | 0.344 | 0.364 |
| (0.35, 0.5] | 2 | 0.351 | 0.000 |
| (0.5, 0.7] | 32 | 0.587 | 0.625 |
| (0.7, 0.9] | 40 | 0.757 | 0.850 |

## Feature coverage

Share of driver rows with a known value, per season (NaN is kept as unknown, never 0):

| feature | 2018 | 2019 | 2020 | 2021 | 2022 | 2023 | 2024 | 2025 | 2026 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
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
| driver_last3_finish | 95% | 99% | 99% | 99% | 100% | 99% | 99% | 99% | 99% |
| team_gap_trend | 86% | 97% | 98% | 97% | 86% | 100% | 97% | 100% | 87% |
| grid | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| quali_gap_pct | 99% | 97% | 100% | 98% | 99% | 99% | 99% | 94% | 98% |
| front_row | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% | 100% |
| pole_x_track_pole_win | 0% | 100% | 71% | 86% | 95% | 95% | 100% | 100% | 91% |

## Choices and caveats

- **Grid source.** The grid comes from Jolpica `results.grid`, which already holds penalties and the sprint-set grids of 2021–2022. In 143 of 196 races at least one driver's grid slot differs from their qualifying position, and in 11 races the driver starting first did not top qualifying. Grid 0 means a pit-lane start: those drivers (44 in all) are placed at the back. The qualifying gap is from the weekend's qualifying times, capped at 7% (the 107% rule).
- **Era weights.** 1.0 / 0.3 / 0.1, relative to the test season: for 2026, 2026 rows weigh 1.0, 2022–2025 0.3 and 2018–2021 0.1, as in the spec. For the 2025 check the same rule gives 2022–2025 1.0 and 2018–2021 0.3. The weights were not tuned.
- **Team pace and reliability** use only the team's races in the current regulation era (2018–21, 2022–25, 2026). So 2026 round 1 has no team pace: that is correct, not a gap. Constructor ids also change with renames, which resets a team's history.
- **Experience** counts starts since 2018 only, because the history starts there. Veterans are undercounted, which biases the experience effect the spec wants to measure.
- **Reliability** treats any status other than Finished, Lapped or “+n Laps” as a DNF. Jolpica's status detail shrinks from 2023 (distinct statuses per season: 2018: 28, 2019: 25, 2020: 25, 2021: 26, 2022: 29, 2023: 8, 2024: 5, 2025: 5, 2026: 4), so mechanical failures cannot be told apart from crashes.
- **`pre_season` against `race_week`.** There is no archived forecast or news, so `race_week` adds only recent form (last-3 finishes and the team-gap trend). Weather from the race itself is never used as a stand-in forecast.
- **Pit stops** use race-session rows only, and lane times of 60 s or more (red flags, repairs) are dropped. OpenF1 has no pit data for 2023 rounds 1–6, so those are unknown. Race pace uses race laps within 107% of the fastest lap, without lap 1, in-laps and out-laps.
- **Small samples.** One season is 23–24 races, so a difference in mean Brier needs the race-by-race count and the bootstrap interval next to it.

## Leakage checks

`tests/test_features.py` runs on a synthetic collector output:

- For every race k, the collector output from k onward is deleted, except k's calendar row and entry list (and its qualifying and grid for `post_quali`). Every feature of k must be unchanged, at every stage.
- k's finishing positions, statuses, points and laps are scrambled; no feature of k may change.
- The full feature table, built with one read and then cut per race, must equal the rows built from the truncated data.

The same truncation was also run once by hand on the real data, on 2026-12-17, for 2026-02-shanghai, 2026-12-zandvoort and 2023-08-villeneuve. Every feature at every stage matched the full table.
