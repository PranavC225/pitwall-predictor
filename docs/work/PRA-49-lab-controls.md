# PRA-49: Strategy lab controls

Linear: PRA-49 | Branch: `feat/PRA-49-lab-controls` (on `feat/sim-lab`, PR #31) | Status: In review

## Intent

The strategy lab runs the race simulator but only offers five fixed strategies and two chance sliders. This adds concrete changes (this driver stops on lap 18 for hards, rain from lap 30, a safety car on lap 40) and shows a simulated race lap by lap beside the odds. It is the first remaining item of Phase 3.

## Spec

- [x] AC-1: A driver's plan can be set as a starting compound plus stops, each a lap and a compound. In a dry race the car stops on exactly those laps.
- [x] AC-2: Rain can start on a chosen lap, with an intensity of light, steady or heavy. Steady is the model used until now.
- [x] AC-3: A safety car can be put on a chosen lap, on top of the random ones.
- [x] AC-4: The lab draws a lap chart of a typical simulated race, with stops, safety cars and rain marked, and lists each driver's change in average finish against the baseline.
- [x] AC-5: With none of these set, odds are the same as before.
- [x] AC-6: An invalid plan shows why and cannot be run.

Out of scope:

- Race replay on track, the qualifying comparison and corner numbers.
- Any change to the simulator's fitted parameters or to the Python engine.

Constraints: the `simulate` contract and `POST /api/public/simulate` do not change. Every random draw is made whatever the settings, in the same order, so the two runs of a what-if still share their draws.

## Plan

1. Engine: options for exact plans, rain start and intensity, a chosen safety-car lap; a per-lap trace of one race.
2. `simulate-core`: a lab run returning odds, the typical race and the change in average finish; plan validation.
3. Lab: plan editor, condition controls, lap chart.
4. `docs/SPEC.md`, then the full CI commands and the static check.

Files likely touched: `src/lib/sim-engine.ts`, `src/lib/simulate-core.ts`, `src/lib/use-simulate.ts`, `src/lib/sim.worker.ts`, `src/routes/lab.tsx`, `src/components/lap-chart.tsx`, `src/components/plan-editor.tsx`

Risks and open questions:

- Rain intensity is an assumption, not fitted: it scales every wet effect (pace loss, wet skill, extra safety cars) by 0.5, 1 or 1.5.
- One simulated race is easy to read as a forecast, so the chart says what it is.

## Notes

- Stop laps set by the user are exact: the usual jitter and the early stop under a safety car do not apply to them. Rain still overrides them.
- The typical race is the one whose finishing order is closest to the average finish over all simulated races.
- Review (24 December 2026): approved with minor findings. Fixed: choosing a rain lap overwrote a rain chance the user had set. Left as is: "Set all to" replaces custom plans, results stay on screen until the next run, and the chart highlight needs a pointer (the table has the same data).
- The chart component has no unit test. The static check runs it in a browser and it was checked by screenshot.
