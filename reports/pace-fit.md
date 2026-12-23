# Car fit

Does a car's qualifying-telemetry profile predict where it gains or loses against its recent form? Method and the decision rule, fixed before the first run, in `pitwall_model/pace_fit.py`; built by `python -m pitwall_model pace-fit`. Development seasons only (2023, 2024, 2025).

**Verdict: FAIL.** No car-fit effect of correlation 0.4 or more; smaller ones are not ruled out. Car fit stays out of the win model, and the circuit enters through the race simulator instead.

## Coverage

| season | races | with telemetry | dry qualifying |
| --- | --- | --- | --- |
| 2023 | 22 | 22 | 19 |
| 2024 | 24 | 24 | 20 |
| 2025 | 24 | 23 | 22 |

## Results

Correlation of predicted and actual change, its 95% interval over races, the 95th percentile of 1000 runs with circuit mixes reassigned, the slope through 0 (1 if profiles are exactly right), and the walk-forward calibrated mean squared error against predicting no change.

| target | rows | races | correlation | interval | shuffled p95 | slope | MSE model | MSE no change | MSE difference interval | passes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| qualifying gap, demeaned (decides) | 543 | 55 | +0.068 | [-0.011, +0.153] | +0.084 | +0.53 | 0.4048 | 0.4050 | [-0.0049, +0.0052] | no |
| qualifying gap, not demeaned | 543 | 55 | +0.064 | [-0.013, +0.152] | +0.094 | +0.53 | 0.4776 | 0.4777 | [-0.0053, +0.0065] | no |
| race pace, demeaned | 551 | 56 | -0.017 | [-0.093, +0.090] | +0.065 | -1.94 | 78.7092 | 78.5381 | [-0.1475, +0.6740] | no |

Checks on the deciding target:

- correlation interval above 0: no
- beats shuffled circuits: no
- calibrated beats no change: no
