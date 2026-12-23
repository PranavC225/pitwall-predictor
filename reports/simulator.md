# Race simulator

A lap-by-lap Monte Carlo race simulator (`pitwall_model/simulator.py`, inputs in `sim_inputs.py`) against r3 on the development seasons (2023, 2024, 2025), walk-forward. Decision rule, fixed before the first score: `pitwall_model/sim_backtest.py`. Built by `python -m pitwall_model simulate`.

- **post_quali:** the simulator does not replace r3: what-ifs only.
- **race_week:** the simulator does not replace r3: what-ifs only.
- **season_start:** the simulator does not replace r3: what-ifs only.

## Scores

Win Brier score, mean per race (lower is better); the simulator calibrated with a temperature fitted on earlier races. Difference simulator - r3 with a 95% bootstrap interval over races.

| stage | races | simulator | r3 | baseline | simulator - r3 | interval |
| --- | --- | --- | --- | --- | --- | --- |
| post_quali | 70 | 0.0321 | 0.0261 | grid 0.0310 | +0.0060 | [+0.0018, +0.0103] |
| race_week | 70 | 0.0352 | 0.0316 | champ 0.0359 | +0.0035 | [+0.0007, +0.0065] |
| season_start | 70 | 0.0403 | 0.0377 | champ 0.0371 | +0.0027 | [-0.0005, +0.0057] |

## Realism

Mean per race after qualifying, simulated against actual.

| check | simulated | actual | tolerance | passes |
| --- | --- | --- | --- | --- |
| stops per classified finisher | 1.81 | 1.82 | 0.3 | yes |
| safety-car and VSC periods | 1.10 | 1.24 | 0.3 | yes |
| retirements | 2.81 | 2.43 | 0.5 | yes |
| grid-to-finish change, classified | 4.15 | 2.86 | 1.0 | no |

## Every version scored

All versions scored on the development races, in order (`reports/simulator-runs.json`).

| version | commit | post_quali sim - r3 | race_week | season_start | realistic |
| --- | --- | --- | --- | --- | --- |
| v1 | 687612f | +0.0060 | +0.0035 | +0.0027 | no |
