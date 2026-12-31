# PRA-61: Forecast rain moves the odds

Linear: PRA-61 | Branch: feat/PRA-61-rain-in-odds | Status: In Progress

## Intent

The race week forecast is fetched and shown, but the published odds ignore it: the model has no rain input. Rain should
move each driver's odds by the forecast chance of it and by how good the driver is in the wet, if that makes past
predictions better. Separately, four tracks got no forecast at all until six days ahead, because the ground's
temperature comes late; they should get a forecast without it.

## Spec

- [x] AC-1: A forecast that lacks only the ground's temperature is stored and shown without it, and a later fetch fills
      it in.
- [ ] AC-2: The effect of rain on the odds is measured on past races, wet and dry, by the rule below. The rule was
      written down before the first score.
- [ ] AC-3: Only if the rule passes: a higher rain chance for Sunday changes the "With news" odds, and win and podium
      chances still add up to one and three.
- [ ] AC-4: Only if the rule passes: at the rain chance the model's odds already assume, nothing changes.

Out of scope: a rain input in the Python model, fitting the simulator's rain numbers, races that start wet or dry out.

Constraints: the 2026 season is not scored. The simulator's rain numbers are assumed, and are not tuned to pass. No
server call in the static build.

## How it is tested

The odds move as in the lab's what-if: two simulator runs on the same random draws, one at the usual rain chance and
one at the race's own; win chances move by the ratio of the two sides, podium chances by the ratio of their odds.

- Races: the 70 of 2023 to 2025. Model odds are out of sample (each race trained on earlier races only).
- Wet race: any lap on intermediates or wets. These are eight: Monaco and Zandvoort 2023, Montreal, Silverstone and
  Interlagos 2024, Melbourne, Silverstone and Spa 2025.
- Usual rain chance: 0.11 (8 of 70), at every circuit, because the model does not know about rain.
- Wet skill: the app's values; 0.8 (the reference) for drivers without one.
- Perfect foresight: rain chance 1 for the wet races and 0 for the others. The best case for the idea.
- Archived forecast: Open-Meteo's archive has the chance of rain from May 2024 on, 43 races of which 6 wet, and only
  from the day itself, so it is sharper than the forecast a day or more ahead. It is read as the app reads it: the
  wettest hour. That is the chance of any rain, not of a wet race: the chances add up to 10.44 for 6 wet races, so the
  test and the app multiply it by 0.57.
- 20,000 simulated races per side.

### Decision rule (fixed before the first score)

For each stage (race week, after qualifying) on its own. It goes live only if all three hold:

1. Perfect foresight, eight wet races: the mean win Brier score gets better, and still does with any one race left out.
2. Archived forecast, 43 races: the mean win Brier score gets better over the 6 wet races and not worse over all 43.
3. Perfect foresight, all 70 races: the mean win Brier score is at most 1% worse.

Also reported, without a say in the rule: podium scores, all drivers at the same wet skill (is it skill or only
disorder?), and the most frequent wet winner at the reference skill (the values were set by hand with these races
known).

Eight wet races are few: a pass is weak evidence, and the interval says so.
