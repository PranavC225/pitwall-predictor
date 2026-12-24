# PRA-51: Qualifying lap comparison

Linear: PRA-51 | Branch: feat/PRA-51-quali-compare | Status: In review

## Intent

Compare two drivers' fastest qualifying laps: speed, throttle and brake over the distance of the lap, with both cars driving the lap as ghosts on the circuit's outline. The data is the OpenF1 telemetry collected in Phase 0.

## Spec

- [x] AC-1: `/qualifying` opens any 2023–2026 qualifying session with collected telemetry and compares two of its drivers. `?race=2024-08&a=LEC&b=PIA` opens that comparison. Without parameters it opens the latest race and its first two drivers.
- [x] AC-2: Three charts share one distance axis: speed, throttle and brake, one line per driver. Pointing at the charts shows both drivers' values at that distance and marks the place on the map.
- [x] AC-3: Two ghost cars start the lap together on the map and move by each driver's own lap time, with play, pause, speed and a scrub bar. The charts mark where each car is.
- [x] AC-4: Lap and sector times from the timing data stand in a table with the difference. A lap time that matches no official qualifying time carries a star. The page gives no time gap worked out from the traces, because the telemetry is not accurate enough for one.
- [x] AC-5: Laps the telemetry cannot place are left out and named with the reason. Stretches where the car data stood still are shown as gaps, not as values.
- [x] AC-6: A lap that is not the driver's official best (its time was deleted, for example) is marked, with the official best next to it.
- [x] AC-7: Two drivers can always be told apart: teammates and teams with similar colours included, and not by colour alone. The values are also available as a table.
- [x] AC-8: An unknown race or driver in the address shows a message and the choices. It does not fall back to another one.
- [x] AC-9: OpenF1 is credited (CC BY-NC-SA 4.0) in each data file and on the page.

Out of scope:

- sprint qualifying, practice and race laps
- corner numbers (the next Phase 3 item, needs an official source)
- a time-gap line, braking points
- any change to the Phase 0 telemetry tables, the pace model or the odds

Constraints: no FastF1. Showing 2026 laps scores nothing: `reports/telemetry.md` already covers them.

## Plan

1. `data/tracks/past/sepang.json`: the one 2026 circuit without an outline, from the source and commit the others use.
2. `actors/f1-model/pitwall_model/quali_export.py` (`python -m pitwall_model quali-export`): one file per session in `public/data/quali/`, plus `index.json`.
3. `src/lib/quali.ts`: decoding, a car's place at a given time, values at a given distance, line colours. No React.
4. `src/lib/data/quali.ts`: the browser fetches the file of the open session.
5. `/qualifying` page, navigation, credits, docs, static check.

Files likely touched: the ones above, `actors/f1-model/pitwall_model/{telemetry,replay_export,__main__}.py`, `actors/f1-model/docker-compose.yml`, `data/tracks/sources.json`, `scripts/tracks/build-tracks.ts`, `src/components/app-header.tsx`, `scripts/static/check/check.mjs`, `README.md`, `docs/SPEC.md`, `docs/MIGRATION.md`.

Risks and open questions:

- The files are too large to bundle: `import.meta.glob`, which the race replay uses, would put them in the Lovable server's bundle. They are static files under `public/data/quali/` instead.
- Car samples are about 0.27 s apart, 22 m at 300 km/h, so braking points are not measured. The page says so.

## Notes

Measured on the 92 sessions with telemetry before the design was settled:

- Official sector ends land within 3–4 m of each other across a session's laps (median), about 50 ms. One lap in 40 is more than 25 m out. Hence the sector check (AC-5) and no time gap (AC-4). PRA-55 later added a time gap that does not use the positions: it comes from the cars' speeds and the official sector times.
- 96% of the telemetry laps are the driver's best official time. In 43 the telemetry lap is faster than any official time.
- The car feed sometimes repeats its last value and marks it with throttle and brake at 104. That touches 121 laps, 92 of them in 2026.
- Red Bull Ring 2026: OpenF1's lap start times are shifted between Q1, Q2 and Q3 by up to 100 m, so the laps fall in three groups. The largest group is kept.

Measured on the exported files (1,812 laps):

- A car's place: the matched place was compared with the car's speed added up over the lap, on the 1,707 laps without stale samples. The largest disagreement in a lap is 18 m in the median lap, under 30 m in 95% of laps and under 40 m in 99%; the worst is 66 m. The page says "about 30 m".
- 68 laps in the sessions' files are left out: 33 do not match the sector times, 14 have holes in the car data, 13 have positions that stand still or jump, 5 have no usable data and 3 have the wrong length. Red Bull Ring 2026 shows 9 of 22 drivers, Spa 2024 shows 13.
- 70 laps match no official qualifying time, including all 19 of Miami 2025, where the stored results have no official times. 41 laps were deleted.
- Baku 2025 has no qualifying telemetry in OpenF1. The page lists it with that reason.

Line colours: the second driver's line keeps its team colour only if it can be told apart from the first with normal sight and without red or green cones (OKLab distance 0.15 and 0.08). Otherwise it turns grey. It is always dashed.

## Review

Fresh-context review on 24 December 2026: changes requested, eleven findings.

Fixed:

- An address value that looks like a number (`?a=44`, `?race=2024`) showed the error page, here and on `/replay`. Both pages now show their message and choices, and the static check opens such addresses.
- The page called every lap time official. Times are now described as timing data, with a star on laps that match no official time.
- The wording on stale stretches and left-out laps was too mild. The page and `docs/SPEC.md` now give the longest stretch (25 s) and the real reasons.
- The 30 m figure had no source. The measurement is in the notes above.
- Jolpica was not credited for official times and places. Both pages now credit it.
- The reason for a session that cannot be shown did not fit every case. It was reworded.
- The exporter cited the wrong heading in `docs/SPEC.md`.

Checked, no change needed: no lap matched to an official time is slower than the driver's official best; the slider moves 1 s with Page Up and Page Down; no stretch between gaps is a single sample.

Left: missing session details or positions would break the exporter or the page, but no stored session has either.
