# Qualifying telemetry

Each driver's fastest lap in Qualifying and Sprint Qualifying, from OpenF1 `car_data` and `location` (about 3.7 Hz). Built by `python -m pitwall_model telemetry`; method in `pitwall_model/telemetry.py`. The circuit mix uses every season; car profiles use the development seasons only.

## Coverage

Complete: the samples span the lap with no gap over 2 s and integrate to at least 1000 m. Dry session: at least 90% of its laps on slicks and no rain near the reference lap. Comparable: from a dry session, complete, not deleted, no rain within 10 minutes, on a slick and on the session's reference compound, distance within 3% of the circuit's.

| season | weekends | sessions | dry sessions | laps | complete | deleted | rain near | comparable | samples a second |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 2023 | 22 | 28 | 24 | 559 | 100% | 40 | 26 | 65% | 3.77 |
| 2024 | 24 | 30 | 25 | 598 | 99% | 13 | 85 | 73% | 3.79 |
| 2025 | 23 | 29 | 28 | 576 | 99% | 7 | 5 | 79% | 3.72 |
| 2026 | 23 | 29 | 28 | 631 | 100% | 9 | 34 | 80% | 3.73 |

Largest gap between samples per complete lap: median 1.00 s; 47% of laps have one over 1 s.

## Distance check

Integrated distance of the reference lap against the circuit length in `data/tracks/`: median -0.9%, middle half [-1.3%, -0.7%], over 104 sessions with a known length. Laps matched by position: 100%. Median distance between where integration and position put a sample: 5 m.

Every reference lap is within the tolerance.

## Circuit mix

Share of the reference lap's time in each class, median over dry sessions (105 of 116); corners are speed minima of the reference lap, with the slowest apex speed.

| circuit | sessions | full throttle | braking | slow | medium | fast | corners | slowest km/h |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| jeddah | 3 | 74% | 12% | 4% | 6% | 4% | 7 | 89 |
| monza | 4 | 73% | 14% | 4% | 4% | 5% | 6 | 72 |
| albert_park | 4 | 68% | 12% | 4% | 9% | 7% | 7 | 97 |
| red_bull_ring | 6 | 67% | 15% | 6% | 4% | 9% | 6 | 72 |
| imola | 2 | 67% | 15% | 4% | 10% | 4% | 8 | 105 |
| vegas | 3 | 66% | 17% | 11% | 4% | 3% | 6 | 89 |
| spa | 3 | 66% | 12% | 6% | 9% | 8% | 8 | 75 |
| silverstone | 5 | 66% | 13% | 6% | 9% | 6% | 8 | 90 |
| yas_marina | 4 | 64% | 14% | 7% | 13% | 2% | 7 | 68 |
| losail | 7 | 64% | 13% | 2% | 11% | 10% | 9 | 100 |
| suzuka | 4 | 63% | 14% | 6% | 8% | 9% | 7 | 75 |
| catalunya | 4 | 63% | 15% | 3% | 16% | 5% | 6 | 107 |
| bahrain | 3 | 59% | 18% | 7% | 11% | 4% | 8 | 66 |
| baku | 4 | 58% | 20% | 13% | 7% | 1% | 10 | 74 |
| villeneuve | 3 | 57% | 20% | 8% | 12% | 1% | 6 | 61 |
| interlagos | 5 | 56% | 17% | 10% | 11% | 5% | 7 | 88 |
| americas | 7 | 55% | 18% | 12% | 6% | 8% | 9 | 79 |
| miami | 7 | 55% | 17% | 15% | 7% | 7% | 8 | 70 |
| shanghai | 5 | 55% | 22% | 13% | 10% | 1% | 8 | 66 |
| sepang | 1 | 53% | 19% | 14% | 8% | 6% | 9 | 71 |
| zandvoort | 4 | 52% | 17% | 5% | 17% | 9% | 8 | 94 |
| hungaroring | 3 | 51% | 19% | 7% | 20% | 5% | 10 | 97 |
| madring | 1 | 51% | 17% | 8% | 11% | 13% | 9 | 81 |
| marina_bay | 5 | 50% | 24% | 11% | 15% | 3% | 12 | 65 |
| rodriguez | 4 | 45% | 24% | 17% | 11% | 3% | 8 | 66 |
| monaco | 4 | 40% | 27% | 21% | 11% | 2% | 10 | 46 |

## Car profiles

Per team and season, its faster driver's gap to the session's fastest lap (%), comparable laps only; then in each class its time against the field's median time there, minus the same for the whole lap, in percentage points: negative means the car is stronger there than over a lap. Mean over the season's sessions. A 3.7 Hz sample rate puts about 0.05 s of noise on each class time of a lap.

### 2023

| team | sessions | gap | full throttle | braking | slow | medium | fast |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Red Bull Racing | 23 | 0.12% | +0.28 | -1.60 | +1.88 | +0.35 | +0.04 |
| Ferrari | 24 | 0.33% | +0.03 | +0.02 | -1.76 | -0.04 | +1.04 |
| Mercedes | 23 | 0.50% | +0.24 | -0.46 | -0.14 | -0.97 | -0.12 |
| McLaren | 21 | 0.74% | +0.07 | -0.34 | -0.77 | -0.42 | +0.43 |
| Aston Martin | 21 | 0.94% | -0.20 | +0.29 | -0.30 | -0.14 | +0.29 |
| Alpine | 17 | 1.00% | -0.08 | +0.15 | -1.72 | +0.47 | -0.87 |
| AlphaTauri | 17 | 1.38% | -0.09 | -1.27 | +0.80 | +1.02 | +1.36 |
| Williams | 20 | 1.54% | -0.67 | +1.01 | +0.83 | +1.15 | -0.09 |
| Haas F1 Team | 20 | 1.71% | -0.20 | -0.34 | -0.54 | +0.65 | +1.87 |
| Alfa Romeo | 18 | 1.74% | -0.47 | +1.24 | +0.04 | -0.53 | +0.17 |

### 2024

| team | sessions | gap | full throttle | braking | slow | medium | fast |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Red Bull Racing | 25 | 0.20% | +0.48 | -1.56 | +0.86 | +0.33 | -0.79 |
| McLaren | 25 | 0.26% | +0.34 | +0.17 | -0.76 | -0.77 | -1.79 |
| Ferrari | 24 | 0.38% | +0.05 | -0.25 | -0.19 | -0.50 | -0.10 |
| Mercedes | 25 | 0.51% | +0.13 | +0.04 | -0.18 | -0.99 | -0.75 |
| Aston Martin | 21 | 1.10% | -0.11 | +0.05 | +1.52 | +0.29 | +0.21 |
| Haas F1 Team | 23 | 1.18% | -0.28 | +0.26 | -0.04 | +1.27 | +1.16 |
| RB | 22 | 1.29% | -0.07 | +0.08 | +1.20 | -0.51 | +2.21 |
| Williams | 21 | 1.59% | -0.11 | +0.91 | +0.14 | +0.30 | -0.15 |
| Alpine | 22 | 1.73% | -0.37 | +1.68 | -1.74 | +2.50 | -0.77 |
| Kick Sauber | 21 | 1.94% | -0.60 | +0.74 | +0.32 | +1.66 | +2.86 |

### 2025

| team | sessions | gap | full throttle | braking | slow | medium | fast |
| --- | --- | --- | --- | --- | --- | --- | --- |
| McLaren | 27 | 0.06% | +0.30 | +0.21 | -0.85 | -0.52 | -0.13 |
| Red Bull Racing | 28 | 0.41% | +0.30 | -1.00 | -0.37 | -0.27 | +0.55 |
| Mercedes | 27 | 0.48% | -0.00 | -0.04 | +0.95 | -0.16 | -0.85 |
| Ferrari | 27 | 0.57% | -0.04 | -0.08 | -0.07 | +0.99 | +0.00 |
| Williams | 26 | 0.99% | -0.29 | +1.17 | -0.43 | -0.63 | +0.71 |
| Racing Bulls | 24 | 1.01% | +0.25 | -0.10 | +0.24 | -1.81 | +0.22 |
| Aston Martin | 23 | 1.13% | -0.01 | -0.58 | +2.02 | -0.19 | -0.08 |
| Haas F1 Team | 22 | 1.28% | -0.14 | +0.39 | +0.48 | +0.08 | -0.16 |
| Alpine | 22 | 1.34% | -0.11 | +0.07 | -0.69 | +0.84 | -0.71 |
| Kick Sauber | 22 | 1.36% | -0.22 | -0.26 | +0.81 | +0.67 | +1.57 |

## Corners

Corner rows (lap × corner) with samples no more than 30 m apart around the corner: 90%; the rest may miss the apex and should not be used for minimum speeds.

Slowest corner per circuit on a dry reference lap:

| circuit | corner (speed minimum, in lap order) | km/h |
| --- | --- | --- |
| monaco | 4 at 1235 m | 45 |
| villeneuve | 5 at 2655 m | 61 |
| rodriguez | 7 at 3785 m | 64 |
| shanghai | 7 at 4740 m | 64 |
| bahrain | 1 at 725 m | 64 |
| marina_bay | 9 at 3025 m | 64 |
| yas_marina | 3 at 2625 m | 67 |
| red_bull_ring | 2 at 1370 m | 67 |
| miami | 7 at 4845 m | 68 |
| monza | 1 at 950 m | 71 |
| sepang | 1 at 645 m | 71 |
| baku | 6 at 2510 m | 71 |
| suzuka | 4 at 2915 m | 72 |
| spa | 8 at 6755 m | 74 |
| americas | 3 at 2545 m | 76 |
| madring | 7 at 4720 m | 81 |
| interlagos | 6 at 2720 m | 86 |
| silverstone | 2 at 1035 m | 87 |
| jeddah | 1 at 555 m | 88 |
| vegas | 4 at 2210 m | 89 |
| zandvoort | 7 at 3150 m | 92 |
| hungaroring | 1 at 635 m | 92 |
| losail | 5 at 2195 m | 93 |
| albert_park | 7 at 4625 m | 94 |
| catalunya | 3 at 2110 m | 103 |
| imola | 6 at 3580 m | 104 |
