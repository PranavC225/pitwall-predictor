# Prediction ingest: Python model to app

The Python model (`actors/f1-model`) sends its odds to the app as JSON, one POST per race and stage. The app checks the request, stores it in `predictions` and `prediction_factors`, and answers. This document is the contract; the schema is `docs/predictions-ingest.schema.json` (JSON Schema 2020-12). The app side was built on 18 December 2026 (`src/lib/ingest-core.ts`, `src/lib/ingest.server.ts`), and so was the sender (`python -m pitwall_model publish`; race weekends in `docs/RUNBOOK.md`).

## Request

- **One request per race and stage.** A race gets up to three: `pre_season`, `race_week`, `post_quali`. The static site also stores `race_week` requests made early, after an earlier race's result (`docs/RUNBOOK.md`); those are not sent to the app.
- **Endpoint:** `POST /api/admin/predictions` on the app.
- **Auth:** `Authorization: Bearer <token>`. The token is `INGEST_TOKEN`, separate from the app's `ADMIN_TOKEN`: a server-side secret on both sides (an `.env` value for Python, a Lovable secret for the app). It never goes in the repo or in browser code.
- **Content type:** `application/json`, UTF-8.

| Field | Type | Meaning |
| --- | --- | --- |
| `season` | integer | Championship season, e.g. 2027. |
| `round` | integer | Round number in the app's `races` table for that season. |
| `stage` | `pre_season`, `race_week` or `post_quali` | Which prediction this is. |
| `model_version` | string | `pitwall-model/<feature round>@<git commit>`, e.g. `pitwall-model/r3@7d38484`. |
| `generated_at` | string | When the odds were computed, RFC 3339 in UTC, e.g. `2027-03-09T06:00:00Z`. |
| `drivers` | array | One entry per driver entered for the race: the season line-up, with any reserve in place of the driver he replaces. |
| `reserves` | array, optional | The drivers in `drivers` who are not on the season line-up, or who drive for another team than their line-up team, with their name, team and number. See Reserves below. |

Each entry in `drivers`:

| Field | Type | Meaning |
| --- | --- | --- |
| `driver_code` | string, 3 capital letters | The driver's code, as in the app's `drivers.code`. |
| `p_win` | number in (0, 1) | Probability of winning the race. |
| `p_podium` | number in (0, 1) | Probability of finishing in the top 3. |
| `factors` | array of 1 to 5 | The inputs that move this driver's win odds most, largest first. |

Each entry in `factors` explains the **win** model, a logistic regression, in log-odds:

| Field | Type | Meaning |
| --- | --- | --- |
| `factor` | string | A feature name such as `team_quali_gap_pct`, or `missing:<feature>` for the flag the model adds when that feature is unknown. |
| `raw_value` | number or null | The feature in its own units (a percentage gap, a rate, a position). `null` when it was unknown and filled in. For a `missing:` flag, the flag's actual value: `1` when the input was unknown for this driver, `0` when it was known (a flag can rank in the top 5 either way, since the factor is ranked against the field). |
| `value` | number | The input as the model sees it: filled in if unknown, then standardised on the training rows. |
| `weight` | number | The win model's coefficient for this input. |
| `contribution` | number | `value × weight`, the input's share of the driver's log-odds of winning. |
| `field_mean` | number | The mean `contribution` of this input over all drivers of the race. |

The factors are ranked by `|contribution − field_mean|`: what sets this driver apart from the field, not what is large for everyone. `field_mean` is sent because the app only receives each driver's top factors, so it cannot compute the field average itself.

### Example

The numbers only show the format; they are not predictions. A real request lists all 22 drivers.

```json
{
  "season": 2027,
  "round": 1,
  "stage": "pre_season",
  "model_version": "pitwall-model/r3@7d38484",
  "generated_at": "2027-03-09T06:00:00Z",
  "drivers": [
    {
      "driver_code": "ANT",
      "p_win": 0.31,
      "p_podium": 0.62,
      "factors": [
        { "factor": "champ_points_share", "raw_value": 0.094, "value": 2.85, "weight": 0.41,
          "contribution": 1.1685, "field_mean": 0.05 },
        { "factor": "team_quali_gap_pct", "raw_value": 0.12, "value": -1.31, "weight": -0.52,
          "contribution": 0.6812, "field_mean": -0.02 }
      ]
    },
    {
      "driver_code": "CAM",
      "p_win": 0.0005,
      "p_podium": 0.0019,
      "factors": [
        { "factor": "driver_log_starts_since_2018", "raw_value": 1.61, "value": -1.92, "weight": 0.33,
          "contribution": -0.6336, "field_mean": 0.01 }
      ]
    }
  ]
}
```

### Reserves

`reserves` names every driver in the request who is not on the season line-up: a reserve standing in for a line-up driver of his team that weekend. It also names a line-up driver who drives for another team than his line-up team that weekend, for example after two teams swap drivers during the season. It is left out when there is neither.

| Field | Type | Meaning |
| --- | --- | --- |
| `driver_code` | string, 3 capital letters | His code, as used in the request's driver lists. |
| `full_name` | string | First and last name, e.g. `Ryo Hirakawa`. |
| `team` | string | The team he drives for, by its name on the season line-up (the app's `teams.name`), e.g. `Haas F1 Team`. |
| `driver_number` | integer 1–99 | His car number that weekend. |

```json
"reserves": [
  { "driver_code": "HIR", "full_name": "Ryo Hirakawa", "team": "Haas F1 Team", "driver_number": 50 }
]
```

**Where the drivers come from.** `pre_season` always sends the season line-up (`actors/f1-model/lineup_2027.csv`). From race week on, the sender uses the weekend's entry list from OpenF1 once it exists: the drivers of Qualifying for `post_quali`; for `race_week`, the latest of Qualifying, Sprint Qualifying, Sprint, Practice 3 and Practice 2, and the season line-up, with a printed warning, until OpenF1 has one (usually the case on a Monday). Practice 1 is never used, since teams lend seats to rookies there. A driver's team is the line-up team of the same name as his OpenF1 team; if no line-up team has that name, it is the team of the line-up drivers entered under it. If those drivers belong to more than one team, the sender stops and sends nothing. A line-up driver without an OpenF1 team keeps his line-up team.

## Factor names and labels

Every `factor` the model can send (feature round r3), with a short label for the race page. The model also sends `missing:<feature>` for the flag it adds when a feature is unknown; label it as the feature's label followed by "unknown", e.g. `missing:quali_gap_pct` is "Qualifying gap to pole unknown". A name not in this table means the model changed; the app should show the raw name and log it.

| Factor | Label | Unit | Stages |
| --- | --- | --- | --- |
| `team_quali_gap_pct` | Team qualifying gap | % behind the fastest team, last 5 races | all |
| `team_race_pace_delta_pct` | Team race pace gap | % behind the fastest team, last 5 races | all |
| `team_pit_lane_s` | Team pit-lane time | seconds per stop, last 5 races | all |
| `team_dnf_rate` | Team retirement rate | share of starts, this regulation era | all |
| `team_dnf_rate_season` | Team retirement rate this season | share of starts; last season's at an opener | all |
| `team_race_minus_quali_pct` | Race pace against qualifying pace | percentage points; positive = slower in races | all |
| `driver_h2h_quali` | Qualifying record against teammate | share of sessions ahead | all |
| `driver_h2h_race` | Race record against teammate | share of races ahead | all |
| `driver_positions_gained` | Places gained in races | places, grid to finish | all |
| `driver_log_starts_since_2018` | Race experience | log(1 + starts since 2018) | all |
| `driver_starts_here_since_2018` | Starts at this circuit | starts since 2018 | all |
| `driver_has_raced_here` | Has raced here before | 1 or 0 | all |
| `driver_seasons_since_2018` | Seasons in F1 | seasons since 2018 | all |
| `is_rookie` | Rookie | 1 or 0 | all |
| `track_pole_win_rate` | Pole wins often here | share of races won from pole | all |
| `track_positions_changed` | Places change a lot here | mean places changed per driver | all |
| `track_grid_finish_corr` | Hard to overtake here | grid-to-finish rank correlation | all |
| `track_dnf_rate` | Retirements common here | share of starters | all |
| `track_sc_rate` | Safety cars common here | share of races | all |
| `champ_position` | Championship position | position before the race | pre_season, race_week |
| `champ_points_share` | Share of championship points | share of all points so far | pre_season, race_week |
| `driver_last3_finish` | Recent finishes | mean finish, last 3 races | race_week, post_quali |
| `team_gap_trend` | Team qualifying trend | change in gap per race; negative = closing in | race_week, post_quali |
| `grid` | Grid position | position; pit-lane start = back | post_quali |
| `quali_gap_pct` | Qualifying gap to pole | % behind pole | post_quali |
| `front_row` | Starts on the front row | 1 or 0 | post_quali |
| `pole_x_track_pole_win` | On pole where pole often wins | pole × pole win rate here | post_quali |
| `grid_x_overtake` | Grid position where overtaking is hard | log(grid) × overtaking difficulty | post_quali |
| `team_fp_longrun_delta_pct` | Practice long-run pace | % behind the fastest team this weekend | post_quali |

## Validation rules

The app accepts a request only if every rule holds. On any failure it stores nothing and returns every failed rule.

1. The body is valid against `docs/predictions-ingest.schema.json`.
2. `season` and `round` name an existing race in `races`.
3. **Line-up:** every driver in `drivers` appears once and is either on the season's line-up or named in `reserves`. Each team has exactly two drivers, a driver counting for the team `reserves` gives him, else for his line-up team; so a line-up driver may be missing only when another driver has his seat. Every driver in `reserves` is in `drivers`, names a team on the season line-up, is not on the line-up for that same team, and is listed once. For 2027 the line-up is `actors/f1-model/lineup_2027.csv`, which the app's `drivers` table matches.
4. **Probabilities:** each `p_win` and `p_podium` is strictly between 0 and 1.
5. **Win sums to 1:** the sum of `p_win` over the drivers is 1, within 1e-6.
6. **Podium sums to 3:** the sum of `p_podium` over the drivers is 3, within 1e-6.
7. **Podium covers win:** each driver's `p_podium` is at least their `p_win`, within 1e-9. The model guarantees this; finishing first is a podium.
8. **Factors:** each factor's `contribution` equals `value × weight`, within 1e-6. A driver's factor names are unique.

Rules 3 to 8 are beyond what JSON Schema can express, so the app checks them in code. Rule 7 was added on top of the requested rules. Rule 3 took its reserve form on 18 December 2026, and has let a line-up driver drive for another team since 30 December 2026.

## What the app stores

- **Replacement:** a valid request replaces the stored predictions for its race and stage, with `variant` = `base`, in one transaction. The `news` variant stays the app's own: the app clears it in the same transaction, then refreshes the whole race in a second all-or-nothing step: a news variant for every stage the model has sent (the capped news adjustment added in log-odds, then renormalised so win sums to 1 and podium to 3) and the race's scores. Once a race has model odds at any stage, the app removes its built-in placeholder odds and creates no more for it; stages the model has not sent show when their odds are due.
- **Reserves:** before the predictions, each driver in `reserves` whose `driver_code` the app does not know is added to `drivers` as a reserve of the team named (`full_name`, `driver_number`, the team's id, marked as a reserve). A known reserve is reused, with his number updated. A reserve never joins the season line-up. A line-up driver named in `reserves` is not stored again: he keeps his line-up team in `drivers`, so the site goes on showing him under it.
- **Predictions:** one `predictions` row per driver, with `driver_id` looked up by `driver_code`, and `model_version` and `generated_at` from the request.
- **Factors:** one `prediction_factors` row per factor, with `factor`, `value`, `weight`, `contribution`, `raw_value` and `field_mean`.
- **Responses:**
  - `200` with `{"stored": {"predictions": n, "factors": m}}`.
  - `422` with `{"errors": ["…", …]}` when a rule fails.
  - `401` without a valid token.
  - `500` with `{"error": "…"}` if the database cannot be reached; nothing is stored.
  - `500` with `{"error": "The base odds were stored, but refreshing … failed: <reason>"}` if the refresh after storing fails. The base odds of that race and stage are stored, its news variant is missing and the rest of the race is unchanged. The sender should stop and report it; sending the same request again repeats both steps.

## Open points for the app

- **Reserves (opened and closed 18 December 2026):** the endpoint accepts `reserves` and stores reserves as described above, in the same transaction as the predictions. A reserve is a `drivers` row marked `is_reserve`; the line-up is every driver without that mark.

The four earlier points were closed on 18 December 2026.

- **Line-up:** `teams` and `drivers` match `actors/f1-model/lineup_2027.csv` (Camara in Ocon's seat, the file's names, numbers and colours). The app keeps a three-letter short team name of its own.
- **The heuristic predictor no longer overwrites the model.** "predict" never deletes or rewrites base predictions whose `model_version` starts with `pitwall-model/`; it only fills races the model has sent nothing for (for the strategy lab mock), and those placeholder odds are not shown on the race pages, the Season page or the scoreboard.
- **`field_mean`** and `raw_value` are columns on `prediction_factors`, and the race-page chips use `field_mean`.
- **Factor labels** live in `FACTOR_LABEL` in `src/lib/format.ts`. A name without a label is shown raw and logged, at ingest and on the page.
