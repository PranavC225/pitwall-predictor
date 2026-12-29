# PRA-57: Best strategy per driver in the strategy lab

Linear: PRA-57 | Branch: feat/PRA-57-best-strategy | Status: Done

## Intent

The lab answers "what if this driver ran that plan?" one run at a time. Show, for every driver at once, which preset strategy gains the most places in the race and under the conditions set in the lab.

## Spec

- [x] AC-1: A "Compare strategies" button in the results column lists every simulated driver with the places each preset (one-stop, two-stop, early undercut, long first stint) gains or loses against that driver's standard strategy, and names the best one.
- [x] AC-2: Each figure changes that driver alone. Rivals keep the strategies and plans set in the lab, and rain and safety car are as set. The driver's own strategy or custom plan in the lab does not count in their own row.
- [x] AC-3: All plans of a driver run on the same random draws. A plan that does not beat standard by more than chance is not named as best ("No clear gain"), and plans that also beat standard but that chance cannot separate from the best are named together.
- [x] AC-4: At the baseline a figure equals the change in average finish that a lab run of the same strategy, driver and number of races gives.
- [x] AC-5: The figures do not depend on how the drivers are split over Web Workers. No server call.
- [x] AC-6: The table is marked out of date when a setting that it uses changes (not the number of simulated races), and Reset drops it, also during a run.

Out of scope: applying the best strategy to the controls, keeping the table in the address, searching for the best stop laps, the public simulate endpoint.

## Plan

1. `strategyGains` in `src/lib/simulate-core.ts`, sharing the run settings with the lab's what-if.
2. A job with driver codes in `src/lib/sim.worker.ts`, split over up to 4 workers in `src/lib/use-simulate.ts`.
3. `src/components/strategy-comparison.tsx`, placed under the lap chart by `strategy-lab.tsx`.
4. Tests, the static build's browser check, `docs/SPEC.md`.

## Notes

- Measured before building, 1,000 races per plan on one thread (22 drivers, 89 runs): 16 to 21 s for Bahrain, Hungary, Monza and Monaco. The best plan beat standard by more than chance for 21 or 22 of the 22 drivers.
- At Monaco one-stop and two-stop are within chance of each other, also with 2,000 races, which is why more than one plan can be named.
- Only differences from standard are shown. The simulator ranks drivers in its own way, so its own win odds or average finishes would contradict the stored prediction.
- PRA-58, after the review: the limit for chance went from 1.96 to 2.24 standard errors, because the best of four is picked (at most about 5% per driver instead of 10%). Leaving the lab, Reset or a failed worker now stops all workers of a comparison.
- Measured after building, in the static build in headless Chromium with 4 workers: 5.9 to 6.4 s for 22 drivers.
