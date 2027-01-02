# PRA-69: Replace the made-up weather and news with real data

Linear: PRA-69 | Branch: `feat/PRA-69-real-climate` | Status: Done

## Intent

The site still publishes rows that somebody made up: 72 weather rows, three for each race, and seven news items
marked as samples. A real forecast reaches 16 days ahead, so for most of the year every race page shows placeholder
weather, and the strategy lab starts from a rain chance that means nothing. Pranav asked for sample data to be
replaced by real data.

## Spec

- [x] AC-1: `scripts/weekend/climate.ts` works out, for each session of each round, what the weather was at that place
      in the same hours within a week of that date in the ten years 2017–2026, from Open-Meteo's archive, and writes
      `data/climate/2027.json`. It measures rain as the forecast does: the share of days with more than 0.1 mm in an
      hour, for the wettest hour of the session. A gap in the archive's answer stops it.
- [x] AC-2: The export puts these rows in place of the made-up ones. A stored forecast still replaces them. A circuit
      that is not in the file has no weather rows, and the page says that no forecast is stored.
- [x] AC-3: The race page says that these are the usual conditions and not a forecast, over which years, and credits
      Open-Meteo.
- [x] AC-4: The strategy lab starts from the same rain chance, and the circuit's typical rain chance is that value too.
- [x] AC-5: The sample news rows are gone. No row of `public/data/` is marked as a sample.
- [x] AC-6: The published odds do not change.

Out of scope: the server version in `supabase/`, which keeps its sample rows and the words for them. Using the weather
in the odds: this was tested and did not help (`docs/SPEC.md`).

## Plan

1. The climate calculation, next to the forecast's and with the same hours, and its script.
2. Run the script once and check the numbers against what is known of the places.
3. The export, the loader, the weather card and the news page, which has nothing to say about samples without one.
4. Documents, and `public/data/` exported again.
