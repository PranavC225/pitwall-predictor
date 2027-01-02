# Results ingest: Python job to app

After each race, the Python job (`actors/f1-model`, `python -m pitwall_model publish-results`) sends that weekend's results to the app as JSON: the race and, on a sprint weekend, the sprint. The app checks the request, stores it, and answers. This document is the contract; the schema is `docs/results-ingest.schema.json` (JSON Schema 2020-12). The sender and the app side (`src/lib/results-core.ts`, `src/lib/results.server.ts`) were built on 18 December 2026.

The data comes from Jolpica through the collector (`actors/f1-collector`, tables `results` and `sprint_results`).

## Request

- **One request per race weekend.** It carries the race result and, on a sprint weekend, the sprint result.
- **Endpoint:** `POST /api/admin/results` on the app.
- **Auth:** `Authorization: Bearer <token>`, the same `INGEST_TOKEN` as `POST /api/admin/predictions` (`docs/predictions-ingest.md`). A server-side secret on both sides; it never goes in the repo or in browser code.
- **Content type:** `application/json`, UTF-8.
- **All or nothing:** the app stores the whole request in one transaction, or nothing.

| Field | Type | Meaning |
| --- | --- | --- |
| `season` | integer | Championship season, e.g. 2027. |
| `round` | integer | Round number in the app's `races` table for that season. |
| `race` | array | The race result: one entry per driver who took part: the season line-up, with any reserve in place of the driver he replaced. |
| `sprint` | array | The sprint result, in the same shape. Present on a sprint weekend, absent otherwise. |
| `reserves` | array, optional | The drivers in `race` or `sprint` who are not on the season line-up, or who drove for another team than their line-up team: `driver_code`, `full_name`, `team` and `driver_number`, exactly as in `docs/predictions-ingest.md` (Reserves). Left out when there is neither. |

Each entry in `race` and `sprint`:

| Field | Type | Meaning |
| --- | --- | --- |
| `driver_code` | string, 3 capital letters | The driver's code, as in the app's `drivers.code`. |
| `grid` | integer 1–26 or null | Starting slot. `null` for a pit-lane start (Jolpica's grid 0) or no slot. |
| `finish_position` | integer 1–26 or null | Classified position. `null` if not classified (retired before the end and not classified, did not start, disqualified). |
| `status` | `finished`, `dnf`, `dns` or `dsq` | The app's `results.status` values. See the mapping below. |
| `points` | number 0–25 | Championship points scored in this session. |

The entries are sent in finishing order, classified drivers first; the order carries no meaning.

**Where the drivers come from.** Jolpica's result lists say who drove. A driver not on the season line-up is a reserve: his team is the line-up team of his constructor, and his name comes from the weekend's OpenF1 entry list (Race, Sprint, Qualifying or Sprint Qualifying). If OpenF1 has no entry naming him, the sender stops and sends nothing. A line-up driver whose constructor in the result is not his line-up team is named in `reserves` too, with the team he drove for. One weekend has one team per driver: if a driver changes team between the sprint and the race, the sender stops and sends nothing. For example, 2026 round 19 (Mexico City) is sent with Hirakawa for Haas in place of Ocon:

```json
"reserves": [
  { "driver_code": "HIR", "full_name": "Ryo Hirakawa", "team": "Haas F1 Team", "driver_number": 50 }
]
```

### Status mapping

Jolpica's `positionText` decides; its `status` text only separates two cases.

| Jolpica | `status` |
| --- | --- |
| A number, with status `Finished`, `Lapped` or `+N Lap(s)` | `finished` |
| A number, with any other status (a classified retirement) | `dnf` |
| `R` or `N` (retired, not classified) | `dnf`, or `dns` if the status is `Did not start` |
| `W` (withdrawn) or `F` (failed to qualify) | `dns` |
| `D` (disqualified) or `E` (excluded) | `dsq` |

Any other `positionText` stops the sender before anything is sent. Every race and sprint from 2018 to 2026 maps without one.

### Example

Truncated to two drivers; a real request has every driver who took part in both lists.

```json
{
  "season": 2027,
  "round": 1,
  "race": [
    { "driver_code": "VER", "grid": 2, "finish_position": 1, "status": "finished", "points": 25 },
    { "driver_code": "BEA", "grid": null, "finish_position": null, "status": "dnf", "points": 0 }
  ],
  "sprint": [
    { "driver_code": "NOR", "grid": 1, "finish_position": 1, "status": "finished", "points": 8 },
    { "driver_code": "VER", "grid": 3, "finish_position": 2, "status": "finished", "points": 7 }
  ]
}
```

## Validation rules

The app accepts a request only if every rule holds. On any failure it stores nothing and returns every failed rule. The sender checks the same rules first and sends nothing that fails.

1. The body is valid against `docs/results-ingest.schema.json`.
2. `season` and `round` name an existing race in `races`.
3. **Sprint:** a `sprint` list is present if and only if the race is a sprint weekend (`races.is_sprint`).
4. **Line-up:** in `race`, and in `sprint` if present, every driver appears once and is either on the season's line-up or named in `reserves`. Each team has exactly two drivers per list, a driver counting for the team `reserves` gives him, else for his line-up team; so a line-up driver may be missing only when another driver has his seat. Every driver in `reserves` drives in `race` or `sprint`, names a team on the season line-up, is not on the line-up for that same team, and is listed once. For 2027 the line-up is `actors/f1-model/lineup_2027.csv`, which the app's `drivers` table matches.
5. **Classified positions:** in each list, the non-null `finish_position` values are unique and the smallest is 1, so at least one driver is classified. They need not run 1 to k without a gap: after a post-race disqualification Jolpica can leave one (2023 United States: 1–15, 19, 20; 2024 Belgium: 1–18, 20).
6. **Grid:** in each list, the non-null `grid` values are unique. Several pit-lane starters all have `null`.
7. **Points:** each entry's `points` equals the 2025+ table for its `finish_position`, within 1e-9. Race: 25, 18, 15, 12, 10, 8, 6, 4, 2, 1 for positions 1–10; sprint: 8, 7, 6, 5, 4, 3, 2, 1 for positions 1–8; 0 otherwise, and 0 when not classified. There is no fastest-lap point. A race stopped early may instead follow one of the official reduced scales (FIA 2027 Formula 1 Regulations, Section A, Article A2.2.1) for every driver: 6, 4, 3, 2, 1 (under 25 % of the distance); 13, 10, 8, 6, 5, 4, 3, 2, 1 (25 to under 50 %); 19, 14, 12, 10, 8, 6, 4, 3, 2, 1 (50 to under 75 %). One value off that scale and every driver is checked against the full table. A sprint has no reduced scale.
8. **Status agrees with position:** `finished` needs a `finish_position`; `dns` and `dsq` have none. `dnf` may have one (a classified retirement).

Rules 2 to 8 are beyond what JSON Schema can express, so the app checks them in code. Rule 8 was added on top of the requested rules.

**Checked on real data.** The sender's builder was run over every race and sprint from 2018 to 2026, with each race's own entrants as the line-up. For 2025 and 2026 every request passes all eight rules. Earlier seasons fail rule 7 only where their own points rules differed: the fastest-lap point (2019–2024), the 2021 sprint and the half points at 2021 Belgium (no scale of today's rules).

## What the app stores

- **Replacement:** a valid request replaces the stored results of that race (race and sprint), in one transaction. Sending the same weekend again is safe; that is how a result changed by the stewards after the race is corrected.
- **Race results:** one `results` row per driver: `grid_position` ← `grid`, `finish_position`, `status`, and `points` (a new column), with `driver_id` looked up by `driver_code` and `is_sample` false.
- **Reserves:** stored before the results, as in `docs/predictions-ingest.md`: a driver in `reserves` whom the app does not know is added to `drivers` as a reserve of the team named; a known one is reused; a line-up driver who drove for another team keeps his line-up team.
- **Sprint results:** the same shape in `sprint_results`.
- **After storing:** the app rescores the race (its scoreboard of base and news odds against the result), and the season's later rounds that already have a result, since their championship-order baseline counts this weekend's race and sprint points.
- **Responses:**
  - `200` with `{"stored": {"race": n, "sprint": m}}`; `m` is 0 on a weekend without a sprint.
  - `422` with `{"errors": ["…", …]}` when a rule fails.
  - `401` without a valid token.
  - `500` with `{"error": "…"}` if the database cannot be reached; nothing is stored.
  - `500` with `{"error": "The results were stored, but re-scoring the race failed: <reason>"}` if the re-score after storing fails. The results are stored and each race's scores are either fully refreshed or unchanged; sending the same request again repeats both steps.

The sender prints the stored counts, stops at the first `401` or `422` and prints the app's errors, and retries `5xx` answers and timeouts up to 3 times.

## Manual entry in the app

An admin can enter or correct a result by hand on the race page (unlock admin by adding `#admin` to the end of any page's address, then "Enter result"), for a race stopped early or changed by the stewards. The form saves one session at a time, race or sprint, through the same code as this endpoint: rules 4 to 8 for that session, the same single transaction (the other session stays as stored) and the same re-score. Two differences:

- **Rule 3** only refuses a sprint result on a weekend without a sprint; a race can be saved before or after its sprint.
- **Reduced points:** when the admin ticks "reduced points", rule 7 accepts any points from 0 up to the full table value for the position (still 0 when not classified). Without the tick, rule 7 holds as above.

A reserve can be chosen in a seat only if the app already knows him (stored from an earlier request's `reserves`). The form cannot enter a line-up driver in another team's car.

## Open points for the app

All closed on 18 December 2026.

- **Table changes:** `results` has a `points` column, sprints are stored in `sprint_results` (same columns), and no sample rows exist any more (the database refuses them).
- **Reserves:** the endpoint accepts `reserves` and stores them as above, in the same transaction as the results (the same handling as the predictions endpoint). A reserve is a `drivers` row marked `is_reserve`; the line-up is every driver without that mark.
- **Shortened races:** a race with the official reduced points is accepted by rule 7 (since January 2027; before that it was refused and entered by hand). Any other points, such as a race that gives none because fewer than two laps were run, still fail locally and nothing is sent; that result is entered in the app by hand, with "reduced points" ticked (see Manual entry).
