# PRA-52: Corner numbers on the track maps

Linear: PRA-52 | Branch: feat/PRA-52-corner-numbers | Status: In review

## Intent

Show where the numbered corners are on the maps of the race replay and the qualifying comparison, and on the distance axis of the qualifying charts. No official source allows reuse, so the corners are placed by hand on the project's own outlines and the pages say that the numbers are not official.

## Spec

- [x] AC-1: Every circuit with a race on `/replay` or a session on `/qualifying` has corner numbers: 26 circuits.
- [x] AC-2: On each circuit the numbers run from 1 to the turn count of that layout in f1db, in driving order from the start line, without a gap or a repeat.
- [x] AC-3: Where the exact places inside a bend are not settled, the corners share one label, such as "6-8".
- [x] AC-4: Both maps show the numbers beside the track, in neutral grey and under the cars. Labels cover neither the track, the start arrow nor each other, on a phone and on a wide screen. Neighbouring corners without room for their own labels share one, and a label is always nearer to its own corner than to any other.
- [x] AC-5: The distance axis of the qualifying charts marks the same corners.
- [x] AC-6: Both pages say that the numbers are placed by this project and are not official. f1db is credited (CC BY 4.0) on the site and in the README.

Out of scope:

- Istanbul and Portimão: no race or session of theirs can be opened
- corner names, corner lists on the race pages, corner speeds
- numbers from the FIA, MultiViewer or FastF1: the FIA forbids reuse without written consent, no licence was found for MultiViewer, and FastF1 takes its corners from MultiViewer

Constraints: only f1db's turn counts are used, as a check. It has no corner positions.

## Plan

1. `data/corners.json`: per circuit the turn count, the length of the outline in `data/tracks/` that the corners were placed on, and the corners in driving order. Each corner is a label and a place in metres along the outline, counted in the order of its points. The file stands outside that folder because several scripts read every file in it.
2. `src/lib/corners.ts`: a corner's share of the lap for a given start line and direction, label placing on the map and on the axis. No React.
3. `src/components/track-drawing.tsx` draws the numbers, the qualifying charts mark them, both loaders hand them over.
4. Notes on both pages, footer, `README.md`, `docs/SPEC.md`.

Files likely touched: the ones above, `src/lib/data/{tracks,replay,quali}.ts`, `src/components/{race-replay,quali-compare,site-footer}.tsx`, `src/routes/{replay,qualifying}.tsx`, tests.

Risks and open questions:

- A number can be wrong at a chicane or a slight kink. The doubtful ones are listed in the notes.
- A place is good to about 20 m along the lap, and a car's place to about 30 m.

## Notes

How the corners were placed: the bends come from the curvature of the outline, and the speeds of the qualifying laps show which slight bends the cars slow down for. Published track guides settled which bends count where the count did not match f1db at first. Only facts were taken from them.

Corners that share a label in the data:

- Miami 6-8: one long left-hander. The guides disagree about where each number belongs.
- Jeddah 18-21: three flat-out sweeps for four numbers.

Placed with less certainty:

- Imola 1, 8 and 16: slight kinks, placed from the wording of track guides.
- Baku 9: a small right-hand peak inside the castle section.
- Las Vegas 13: the middle of four slight bends on the Strip.
- Miami 10: the middle of three slight left-hand bends.
- Madring 4 and 12: the middle of long bends. The bends that the circuit calls 5A and 20A have no label.
- Montréal 12 and Red Bull Ring 2: kinks that the cars take without slowing down much.

Bends that f1db's count leaves out, such as the flat-out sweeps between turns 8 and 9 at Albert Park, have no label either.

What the tests catch: `src/test/corners.test.ts` compares the turn counts with a copy of f1db's, the outline lengths to 1 m, and expects the track to change direction by more than 5° around every corner (Las Vegas 13 excepted). When all corners of a circuit move by 100 m, as after a rebuild with another start point, the test fails on every circuit. It is weak for a single corner: one that is moved by 100 m fails in about half of the cases (412 of 866), one that is moved by 25 m almost never. The places themselves therefore rest on the check by hand.

## Review

Fresh-context review on 24 December 2026: approved with minor findings. It found no wrong corner number.

Fixed:

- The data test could not notice a wrong count or a rebuilt outline. It now checks f1db's counts, the outline length and the bend at each corner, within the limits given in the notes.
- No test drew the numbers. `src/test/track-drawing.test.tsx` checks their colour, their order and the note, and the static check looks for them on both pages and on the chart axis.
- No test showed that both loaders hand the corners over. Two do now.
- The page, the data file and `docs/SPEC.md` described the sources differently. All three now name the track guides.

Checked, no change needed: the corners that the review called doubtful (Spa 16, Imola 10, 13 and 19, Jeddah 11 and 12, Miami 9 and 10) stand on the bends that fit best.

Left:

- The lines between the sectors run through the row of corner numbers on the chart axis.
- `mapLabels` would drop a label that has no room even in a shared group, and a corner exactly on the start line could be placed at the end of the lap. Neither happens on the 26 circuits, and the tests would show it.
