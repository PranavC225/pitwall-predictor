# PRA-55: 2026 replays, qualifying time gap, lab setups in the address, news filter

Linear: PRA-55 | Branch: feat/PRA-55-replays-gap-lab-news | Status: In review

## Intent

Four additions the stress test (PRA-53) left open: replays of the 2026 races, a time-gap line on the qualifying comparison, strategy lab setups that can be shared and survive a reload, and a filter for the news page.

## Spec

2026 replays:

- [x] AC-1: `/replay` lists and plays all 23 races of 2026, and opens the latest race by default. The 2023–2025 files change only where the red-flag fix makes them more accurate.
- [x] AC-2: A red flag stops the replay clock in 2026 as in earlier seasons, and never cuts out time the cars spent driving to the pits.

Time gap in qualifying:

- [x] AC-3: A chart under the brake rows shows the time gap over the distance of the lap. It has its own axis with a zero line, and it equals the official difference at both sector ends and at the finish.
- [x] AC-4: The gap has the sign of the table's Gap column: plus means the second driver is behind. The value under the pointer and a column of the 100 m table give it as a number.
- [x] AC-5: In a sector where either car's data has a hole, there is no gap line, and a note names the driver and the sector.
- [x] AC-6: The page says how accurate the line is.

Lab setups:

- [x] AC-7: Every setting of the strategy lab (strategies, custom plans, rain, safety car, number of races) is in the address. Opening that address opens the same setup. Settings at their default are left out, and Reset empties the address.
- [x] AC-8: Values in the address that the lab does not know are ignored. Another race or stage starts without the old setup, and Back returns to the race with its setup.

News filter:

- [x] AC-9: `/news` filters by team, by type and by real or sample items. The choice is in the address and Back undoes it.
- [x] AC-10: The page says how many of the stored items it shows. If none match, it says so and offers to clear the filter.

Out of scope: braking points, sprint qualifying, race-lap comparisons, a filter by race, saving setups under a name, starting a simulation from the address alone.

Constraints: 2026 replays score nothing. No change to `race_pace.py`, `sim_inputs.py`, the simulator or the odds.

## Plan

1. `replay_export.py`: 2026, red flags by message, the clock's start and cut. Export again, compare the old files.
2. `quali.ts`: time over distance from the car's speed, tied to the official sector times. Then the chart, the readout and the table column.
3. `lab-setup.ts`: setup to and from the address. `StrategyLab` starts from a setup and reports changes; the route writes them.
4. `news-filter.ts` and the news page.
5. SPEC, static check, browser check, review.

Files likely touched: `actors/f1-model/pitwall_model/replay_export.py`, `data/replay/`, `src/lib/quali.ts`, `src/components/quali-compare.tsx`, `src/components/strategy-lab.tsx`, `src/routes/{lab,news,replay}.tsx`, `docs/SPEC.md`.

Risks: a gap line that looks more exact than it is (AC-5, AC-6); address updates that cancel a click on a link or lose typed input (AC-8).

## Notes

**2026 race control.** From 2026 on, OpenF1 records a red flag only as a message (`RED FLAG - RACE SUSPENDED`), without a flag value. Four races have one: Monaco, Netherlands, Italy and Mexico. Mexico 2026 also has a session start from the day before. `race_pace.py` still finds red flags by the flag value, so the pace model does not see those of 2026. It is not changed here.

**Monaco.** Its garages come before the line, so after a red flag no car crosses the line until the restart. The clock used to stop at the flag, which cut out the drive to the pits. It now stops when the last car crosses the line or enters the pit lane, whichever is later. This also corrects Monaco 2024: the leader's first lap takes 149 s there, not 65 s. The other 68 files of 2023–2025 are unchanged.

**Laps that stay too short.** Nine laps of 2026, listed in `src/test/replay.test.ts`: five lapped cars that drove a lap during the stop in Monaco, two cars beside the cut in Mexico, and two laps of Lindblad at Zandvoort, where the start times at the source do not fit its lap times.

**Time gap: method.** The time over the distance comes from the car's speed (time = distance / speed), scaled in each sector to the official sector time. The speed samples run slightly early or late against the positions, by a different amount on each lap (mostly -0.05 to +0.10 s). `lapClock` picks the delay at which the speeds fit the positions best.

**Time gap: accuracy.** Measured on all 92 sessions (1,812 laps), in seconds:

| Check | Median | 95 % of cases below | Largest |
| --- | --- | --- | --- |
| Gap at a sector end, worked out without that sector time | 0.025 | 0.090 | 0.38 |
| Same, from the raw positions (not used) | 0.063 | 0.198 | 0.49 |
| Slowest point of a corner, against the lap's own lowest speed | 0.11 | 0.40 | |

The last check has about 0.1 s of noise of its own. Hence the wording "good to about 0.1 s, less exact in slow corners".

**Time gap: holes.** Laps with holes in the car data are clearly worse (95 % below 0.2 s with one missing sample, 0.5 to 0.7 s with long holes). 105 of 1,812 laps have one. So a sector with a hole has no line. The session the page opens with, Abu Dhabi 2026, has one in Hadjar's second sector.

**Lab setup in the address.** The page writes the setup 300 ms after the last change and replaces the current history entry, so Back leaves the lab instead of walking through every slider step. Whoever clicks the "Lab" menu link within those 300 ms can still see the setup written after it.

**News filter.** A team, type or kind in the address that no item has matches nothing, and the page says so. It is not ignored, because the page would then show news the address did not ask for.

## Review

Fresh-context review on 24 December 2026: approved with minor findings.

Fixed:

- After a red flag the clock stopped at the last line crossing even when cars were still driving to the pits. It now takes the later of the last crossing and the last pit entry. No replay file changes: in all 13 stoppages since 2023 both rules give the same moment.
- A number in the news address (`/news?team=2`) was ignored. It now matches nothing, like any other unknown value.
- The lab's 300 ms wait before it writes the address started again whenever the page rendered. It no longer does.
- A test comment named the wrong laps of Lindblad at Zandvoort.
- No test checked that the replay page opens with the latest race and that all 23 races of 2026 are there. One does now.

Left as it is: a safety car chance in the address that equals the default (`sc=`) disappears with the next change. The setup stays the same.
