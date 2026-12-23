# Race pace

Race pace corrected for tyres and fuel, one fit per race; method in `pitwall_model/race_pace.py`, built by `python -m pitwall_model race-pace`. Development seasons only (2023, 2024, 2025).

## Coverage

| season | races fitted | median clean laps | median laps | residual sd (s) | R² |
| --- | --- | --- | --- | --- | --- |
| 2023 | 20 | 859 | 1069 | 0.42 | 0.85 |
| 2024 | 23 | 857 | 1057 | 0.42 | 0.87 |
| 2025 | 22 | 919 | 1126 | 0.40 | 0.85 |

Laps left out, by first reason, as a share of all timed laps: lap 1 1.7%, pit 5.8%, neutralised 7.3%, no tyre 0.0%, wet 3.5%, rare compound 1.0%, slow 0.7%, few driver laps 0.2%, unlinked compound 0.1%, residual 2.9%.

## Parameters

Median and middle half over the 61 races that were not mixed; mixed (over 25% of laps wet): 2023-06-monaco, 2023-13-zandvoort, 2024-09-villeneuve, 2024-12-silverstone. Wear is seconds lost per lap of tyre age; fuel is seconds per lap of race distance (fuel burn and track evolution together, negative when laps get faster), over races where it was fitted (56; held at the circuit's median in 2023-04-baku, 2023-19-rodriguez, 2024-02-jeddah, 2024-23-losail, 2025-13-spa, at -0.06 in none); offsets are against the medium in races where both compounds were fitted.

| parameter | value |
| --- | --- |
| fuel and track (s per lap) | -0.058 [-0.075, -0.047] |
| wear soft (s per lap of age) | +0.075 [+0.044, +0.112] |
| wear medium (s per lap of age) | +0.056 [+0.034, +0.073] |
| wear hard (s per lap of age) | +0.044 [+0.029, +0.059] |
| soft against medium (s) | -0.21 [-0.45, +0.04] |
| hard against medium (s) | +0.13 [-0.08, +0.33] |

## Wear by circuit

Median over seasons, mixed races left out; empty: compound not fitted.

| circuit | races | soft | medium | hard | fuel and track | residual sd |
| --- | --- | --- | --- | --- | --- | --- |
| shanghai | 2.0 |  | +0.118 | +0.108 | -0.090 | 0.38 |
| bahrain | 3.0 | +0.133 | +0.109 | +0.122 | -0.071 | 0.40 |
| suzuka | 3.0 | +0.120 | +0.107 | +0.112 | -0.076 | 0.42 |
| spa | 3.0 | +0.109 | +0.101 | +0.054 | -0.092 | 0.41 |
| yas_marina | 3.0 |  | +0.092 | +0.054 | -0.059 | 0.34 |
| vegas | 3.0 |  | +0.073 | +0.035 | -0.085 | 0.64 |
| red_bull_ring | 3.0 |  | +0.064 | +0.059 | -0.033 | 0.31 |
| catalunya | 3.0 | +0.095 | +0.063 | +0.062 | -0.058 | 0.43 |
| albert_park | 1.0 |  | +0.062 | +0.043 | -0.054 | 0.36 |
| marina_bay | 3.0 | +0.032 | +0.061 | +0.059 | -0.051 | 0.65 |
| imola | 2.0 |  | +0.061 | +0.051 | -0.044 | 0.46 |
| villeneuve | 2.0 |  | +0.059 | +0.021 | -0.041 | 0.39 |
| rodriguez | 3.0 | +0.063 | +0.059 | +0.034 | -0.044 | 0.34 |
| interlagos | 1.0 | +0.081 | +0.055 |  | -0.033 | 0.37 |
| hungaroring | 3.0 |  | +0.051 | +0.063 | -0.049 | 0.56 |
| americas | 3.0 | +0.044 | +0.045 | +0.055 | -0.069 | 0.43 |
| zandvoort | 2.0 | +0.065 | +0.042 | +0.038 | -0.041 | 0.38 |
| monza | 3.0 |  | +0.039 | +0.049 | -0.062 | 0.34 |
| silverstone | 1.0 | +0.034 | +0.038 | +0.030 | -0.079 | 0.28 |
| monaco | 2.0 |  | +0.032 | +0.037 | -0.069 | 0.99 |
| miami | 3.0 |  | +0.026 | +0.029 | -0.050 | 0.35 |
| losail | 3.0 |  | +0.019 | +0.024 | -0.086 | 0.34 |
| baku | 3.0 |  | +0.016 | +0.022 | -0.072 | 0.39 |
| jeddah | 3.0 | +0.047 | +0.005 | +0.005 | -0.058 | 0.44 |

## Against the uncorrected pace

Rank correlation of team pace with `features.History.pace` (median clean lap, uncorrected), median over races: 0.89. The fastest team by corrected pace won the race in 77% of races, by uncorrected pace in 71%.
