# PRA-50: Race replay

Linear: PRA-50 | Branch: feat/PRA-50-race-replay | Status: In review

## Intent

Show a past race moving on its real track outline, with safety cars, virtual safety cars, red flags and pit stops marked, and let the same view play a simulated race, so what the simulator produces can be compared with what happened. Car positions come from lap times, not GPS.

## Spec

- [x] AC-1: `/replay` plays every 2023–2025 race that has collected race laps: a race picker, play and pause, a scrub bar and a speed control. `?race=2024-05` opens that race. (Miami 2025 is the one race left out: its lap data is incomplete at the source, and the page says so.)
- [x] AC-2: Cars move along the circuit's outline from the start line, in the racing direction, and slow for corners. At each completed lap a car crosses the line at its recorded time.
- [x] AC-3: The running order follows the cars on the map, with the gap to the leader, the tyre, and pit and out states. A retired car leaves the map after its last completed lap. (A car without a completed lap has no time to place it by: it is listed as out from the start, and a note names it.)
- [x] AC-4: Safety car, virtual safety car and red flag periods and pit stops are marked on the timeline and named in text while they are active. The time a race was stopped is cut from the clock, and the page says so.
- [x] AC-5: An actual/simulated switch plays one simulated race in the same view. It is set up from that race's qualifying and from earlier races, with the two exceptions given in the notes, and a table shows grid, actual finish, simulated finish and average simulated finish.
- [x] AC-6: A race whose simulator setup is not possible (too little history) still plays, without the switch.
- [x] AC-7: The odds and the Python parity fixture do not change.
- [x] AC-8: OpenF1 is credited (CC BY-NC-SA 4.0) in the footer and README, and in each data file.

Out of scope:

- full-race GPS replay, live timing
- the qualifying trace comparison and corner numbers (later Phase 3 items)
- any change to the simulator's parameters, and any scoring of the simulator on these races
- 2026 and 2027 races

Constraints: no FastF1. No code from f1-race-replay (it has no licence file). The static build has no server, so the page reads static files and simulates in the browser's worker.

## Plan

1. `src/lib/sim-engine.ts`: the traced race also records each car's time at the line. No new random draws.
2. `data/tracks/past/`: outlines for Barcelona, Imola and Zandvoort from the source and commit the other outlines use.
3. `actors/f1-model/pitwall_model/replay_export.py` (`python -m pitwall_model replay-export`): one file per race in `data/replay/`, plus `index.json`.
4. `src/lib/replay.ts`: where each car is at a given time, the running order and the active periods. No React.
5. `src/lib/simulate-core.ts` and the worker: simulate a past race and return it in the replay's car format.
6. `/replay` page, navigation, credits, `docs/SPEC.md`, static check.

Files likely touched: the ones above, `scripts/tracks/build-tracks.ts`, `data/tracks/sources.json`, `actors/f1-model/docker-compose.yml`, `src/components/app-header.tsx`, `src/components/site-footer.tsx`, `scripts/static/check/check.mjs`, `README.md`.

Risks and open questions:

- Lap times say when a car crossed the line, not where it was in between. Each car follows one speed profile per circuit, taken from a qualifying lap, stretched to its lap time. Positions between lines are therefore approximate, and the page says so.
- Pit data is missing for 2023 rounds 1 to 6. Stops there come from the tyre stints, without a pit lane window.
- 2025 round 6 (Miami) has incomplete lap data at the source.
- The simulated race is dry: rain was not known after qualifying, and the simulator's rain is a what-if.

## Notes

- Alignment check: each weekend's fastest qualifying lap fits its own circuit's outline to 4–15 m RMS after a rotation, a shift and a scale of 0.996–1.005. The next best circuit is 140 m or more away. The fit gives the start line and the racing direction. Marina Bay's outline is drawn against the racing direction.
- Speed profile: taken from that weekend's fastest qualifying lap. Where a weekend has no location telemetry (Baku 2025), the nearest other year at the circuit stands in. `lap_from` in each file names the season used.
- Line times come from the start of the next lap and from the lap's own duration. Where they disagree, the reading that a second source backs wins. A crossing less than 30 s before the next one belongs to no lap (Tsunoda, Suzuka 2024, lap 2) and is replaced by the lap time. Seven cars at Monza 2023 have no record of the last lap, so their finish is estimated.
- Red flags: the clock is cut from the last crossing before the cars are parked to the restart. Laps beside a cut can therefore come out short (Melbourne 2023 lap 55, São Paulo 2024 lap 32). At the first Melbourne 2023 restart Hamilton rolled over the line to the front grid slot about 35 s before the others crossed it, so the replay shows that gap for one lap. It is in the timing record and is left as it is.
- Pit lane: a car keeps to the lane's speed beside a pit window, unless the rest of the lap would then be impossibly fast. A long window can be real: Perez rejoined at Suzuka 2023 about 40 minutes after retiring.
- Tyres: OpenF1 lists 2,547 tyre changes in these races and the replay shows 2,299 stops.
  - A trip through the pit lane on the same set is not a stop, and neither is a stint in which no lap was run.
  - Nine races list their stints one lap early: 2023 rounds 3, 6 and 8, 2024 rounds 3, 8 and 9, and 2025 rounds 1, 8 and 10. The export corrects them against the laps on which cars left the pits.
  - Tyres change only on a lap that starts in the pits. For Belgium 2025 the source lists slicks from lap 2 for every car, though they stopped on laps 11 to 13.
  - Where the source has no stint for a visit, or the wrong compound, the replay repeats that. In Melbourne 2025 Bearman and Bortoleto show Medium from their lap 4 visit, and their visits on laps 39 and 33 are not marked.
- The pace model and the simulator settings read the same stints without these corrections (`race_pace.label_laps`, `sim_inputs._facts`), so tyre ages there are one lap out in the nine races. Changing that would change scored results, so it is not part of this work.
- Simulated race: the simulator adds the pit loss to the lap of the stop, so the stop is drawn before the line. The simulated distance is the most laps run in an earlier race at the circuit since 2023, which differs from the real distance in four races. The page says so.
- What the simulator settings know from later: two things, both named on the page. Changing either would change scored results, so it is not part of this work.
  - Fuel: where a race's own fuel effect is held fixed, it is the median of the circuit's other races in the same era, later ones too (`race_pace.circuit_fuel`).
  - Distance: at a circuit's first race since 2023 there is no earlier race to take the number of laps from, so it is that race's own.
- Disqualified cars: Jolpica lists them with 0 laps, so their distance comes from the lap times. This gives five cars their race back: Leclerc, Hamilton and Gasly in China 2025 (56 laps), Hulkenberg in Bahrain 2025 (57) and Hulkenberg in São Paulo 2024 (30).
- Pit-lane starters (Magnussen at Zandvoort 2023, Ocon in Mexico City 2024) are listed as grid 0. They line up behind every grid slot.
- `?race=` with an unknown race, or with Miami 2025, shows a message and the race list. It does not fall back to another race.

## Review

Fresh-context review on 24 December 2026: changes requested, ten findings. Two were about describing the simulator settings as coming from earlier races only: the page, `docs/SPEC.md` and the exporter now name the exceptions. One, keyboard focus in the running order, was tested in a browser and found to hold. The other seven were fixed.
