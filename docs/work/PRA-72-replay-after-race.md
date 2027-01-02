# PRA-72: Replay and qualifying pages get each 2027 race after its weekend

Linear: PRA-72 | Branch: `feat/PRA-72-replay-after-race` | Status: Done

## Intent

The replay page and the qualifying page stop at the last race of 2026. Their files are made by hand, with `replay-export` and `quali-export`, on a computer that holds the collected data of every season. No script makes them after a 2027 race, so both pages would stay a season behind.

The hourly job should make them: the qualifying file some hours after qualifying, the replay file after the race result. They are extras. The odds and the results must never wait for them or fail because of them.

## Spec

- [x] AC-1: Two hours after qualifying, `quali_laps` is due until the round is in `public/data/quali/index.json`.
- [x] AC-2: Once the race result is stored, `replay` is due until the round is in `data/replay/index.json`, and again after each later run of the results job, so that a change by the stewards reaches the replay.
- [x] AC-3: Neither job is due later than 84 hours after the race start.
- [x] AC-4: `auto.sh` does both after all other jobs, and only after the other jobs' files are pushed. A failure in them leaves those files on the site, and nothing of the failed job is published. On GitHub the site is deployed after each of the two pushes. Page files that cannot be pushed are dropped, so that their commit does not keep the next odds back, and a later run makes them again.
- [x] AC-5: `replay-export` and `quali-export` take `--season` and `--round`. They then write that round's file and its line in the index, and leave every other round as it is. A full run also keeps the rounds it has no data for.
- [x] AC-6: Until two days after the race date, a round that cannot be shown writes nothing and exits 75, so it is tried again. From then on it is listed as left out, with the reason.
- [x] AC-7: Until then the same goes for a qualifying session where a driver with an official time has no timed lap in the OpenF1 data.
- [x] AC-8: A replay made without the weekend's telemetry takes the track's start line, direction and lap profile from the round's qualifying file, or else from another year's replay of the same circuit.
- [x] AC-9: Run for a 2026 race with only the data a GitHub run has, the files equal the stored ones, but for `track` when it comes from a stored file.

Out of scope: sprint races and sprint qualifying on these pages; replays from car positions.

## Plan

1. `replay_export.py`, `quali_export.py`: one-race mode, one way to write the index, the stand-in track.
2. `src/lib/data/due.ts`, `scripts/weekend/due.ts`: the two jobs.
3. `scripts/weekend/quali-laps.sh` and `replay.sh`; `auto.sh` in two parts with a push after each.
4. The tests that look at every stored file: rules about the years 2023 to 2026 stay with those years.
5. The text on the replay page; `docs/RUNBOOK.md`.
6. Proof: a 2026 race again in a copy of the folders, and a made-up 2027 race through the tests, the build and the site check.
