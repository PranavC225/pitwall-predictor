# Pitwall 2027 — F1 Race Predictor Spec

Written 9 December 2026; exported from the Claude Doc into this repo on 17 December 2026. From here on, this file is the spec: update it here.

## Summary

Pitwall 2027 predicts win and podium odds for every driver at each of the 24 Grands Prix of the 2027 F1 season, and updates them at three points in each race weekend. Lovable builds the prototype: visuals, connectors and the app shell. The real machine learning moves to Python with Claude Code once the screens and data contracts are stable.

| Decision | Choice |
| --- | --- |
| Series | Formula 1, 2027 season |
| First outputs | Win and podium odds, plus strategy and pace what-ifs |
| Prediction timing | Updated at each stage: pre-season, race week, after qualifying; after each race's result from the season's third on, also for every later race |
| Training data | 2026 at full weight, 2018–2025 down-weighted, driver experience as its own feature; free sources only (OpenF1, Jolpica), no F1TV subscription |
| News | Shown beside each prediction; may nudge the odds within a cap, labelled and scored separately |
| Python runtime | Apify Actors through Lovable's Apify connector (to verify); FastAPI on Render as fallback |
| Success measure | Per-race scoreboard: model vs grid-order baseline vs betting odds |

The 2027 calendar has 24 Grands Prix in 22 countries and 10 sprint weekends, from Bahrain (12–14 March) to Abu Dhabi (10–12 December). Portimão (20 June) and Istanbul (3 October) return after five years away; Barcelona and Zandvoort drop off. Monaco hosts its first sprint.

**Race distance (1 January 2027).** The 2027 races run over 290 km instead of 305 km, for this season only; Monaco keeps its 260 km. A race is the fewest whole laps that exceed the distance, so Bahrain has 54 laps instead of 57 and Monaco stays at 78. The lap counts are in the `laps` column of `actors/f1-model/calendar_2027.csv`, and the race page and the simulator's settings read them from there. They are calculated from that rule, because no official list is out yet. Jeddah (48) and Suzuka (50) are close calls: 47 laps of Jeddah are 289.9 km, and 50 of Suzuka are 290.05 km. The simulator keeps its safety-car and retirement rates per lap, which come from full-length races, so a 2027 race has slightly fewer of both. The published odds do not use the race length.

## Scope

v1 is a working prototype that looks finished but uses a simple scoring model, so the screens and data shapes can be judged before any real training.

**v1 (Lovable MVP)**

- Season overview: all 24 rounds, sprint badges, venue map, current favourite per race
- Race page: win and podium odds per driver, a stage switcher, the change since the last stage, and the top reasons
- Track view: circuit outline with corner numbers, drawn from telemetry position data
- Weather panel: climate averages pre-season, live forecast in race week
- News and upgrades feed per team, with any nudge it applied to the odds
- Staff changes and rumours in a section of their own, which never move the odds
- Strategy lab: pick strategies, set rain and safety-car chances, see the odds move
- Scoreboard: model vs grid baseline vs bookmakers, race by race, and below it the 2026 backtest of the model in use

**Later**

- Full finishing order, DNF and safety-car probabilities
- Sprint race predictions
- Live in-race updates (OpenF1's real-time feed is paid)
- News as a trained feature, once enough 2027 news has been archived and matched to results

**Not doing**

- Betting tips or staking advice: odds appear only as a benchmark
- User accounts in v1: a single-owner app

## Prediction stages

Each race gets three predictions, and each one is stored and scored on its own, so the scoreboard shows how much every stage adds.

| Stage | When it runs | New inputs | Output |
| --- | --- | --- | --- |
| Pre-season | After the Bahrain test (24–27 Feb 2027) | 2026 team pace, driver ratings, experience, track traits, climate averages for the race date | Win and podium odds for all 24 races |
| After a result (static site) | When a race's result is stored, from the season's third result on | The same as race week, as known on that day | Updated odds for every later race whose race week has not begun; replaced by its race-week odds |
| Race week | Monday of race week | Form from the last three races, news and upgrade events (the weather forecast is shown, not used in the odds) | Updated odds, with the change since pre-season |
| After qualifying | Saturday, after Grand Prix qualifying | Grid, gap to pole, practice long-run pace, sprint result on sprint weekends | Final odds, locked for scoring |

Odds are normalised per race, so the win odds across the field add up to 100% and the podium odds add up to 300%.

Stage values:

- `pre_season`, `race_week` and `post_quali` mark prediction runs.
- Odds made after a result start once three races of the season have one. They are `race_week` requests made early: the same features and the same model, for a race further ahead. The static site shows them as that race's `race_week` odds until the real ones exist, with the label "After round N" (the latest round with a result when they were made) in place of "Race week". They are never a stage of their own. A race that never got its real race-week odds has no `race_week` score, because the site never showed race-week odds for it.
- `history` marks collected history (input\_snapshots from `actors/f1-collector`). It is never a prediction stage.

Features and the walk-forward backtest select history by race date, not by stage. Features for round k read only races run before round k's race date, through `history.read_before` in the collector package. A test checks that no data from round k or later is read. Both `pre_season` and `race_week` are therefore cut at the race date, and in the backtest they differ only in their feature sets: `race_week` adds recent form, because there is no archived forecast or news to replay.

## Data sources

v1 runs on free sources that need no login: OpenF1 for laps, tyres, pit stops and weather from 2023 onward, and Jolpica for results back to 1950. FastF1 comes back only if an F1TV subscription is added later. Everything else plugs into the Lovable app through its connectors; the static site takes its forecast from Open-Meteo and its news from public feeds. ("F1FastAPI" is read here as FastF1 for the data plus FastAPI for serving.)

| Source | What it gives | Access | Used for |
| --- | --- | --- | --- |
| [FastF1](https://docs.fastf1.dev/) | Lap and sector times, tyres, pit stops, telemetry, track status, circuit corners, session weather | Python 3.10+, built-in cache; F1TV Access login since Oct 2026 | Pace, degradation and strategy features; track outlines |
| [Jolpica F1 API](https://github.com/jolpica/jolpica-f1) | Results, qualifying, standings since 1950; Ergast-compatible | Free REST, no key; free tier is non-commercial | Career history, experience counts, track history |
| [OpenF1](https://github.com/br-g/openf1) | Laps, telemetry, race control messages, weather from 2023 | Historical data free; real-time is paid | No-login fallback for laps and weather; cross-checks; browser-side fetches |
| [TracingInsights 2026](https://github.com/TracingInsights/2026) | 2026 session data as JSON, updated after each session | Public GitHub repo | Quick bootstrap before the Python pipeline exists |
| Google Maps Platform (Lovable connector) | Maps, geocoding, weather and air quality | Lovable connector | Venue map, race-week forecast |
| Perplexity (Lovable connector) | Cited answers from the live web | Lovable connector | News feed and upgrade-event extraction |
| [Open-Meteo](https://open-meteo.com/) | Hourly forecast: rain chance, air and ground temperature, wind, humidity | Free REST, no key, non-commercial use only; data CC BY 4.0, with a link next to it | Race-week forecast on the static site |
| Public F1 news feeds (`src/lib/data/news-feeds.ts`) and an LLM behind an OpenAI-compatible API | Stories of the last week; the LLM labels them | Feeds need no login; the LLM needs a key in `.env.local` | News on the static site |
| Firecrawl (Lovable connector) | Page scraping and structured extraction | Lovable connector | Optional: team press releases |
| Betting odds | Bookmaker win and podium prices | Not chosen yet | Benchmark on the scoreboard |

Until the forecast is fetched, about six days before the race, the page shows the usual weather: from Open-Meteo's archive, the hours of the sessions on the days within a week of each date, in the last ten years (`scripts/weekend/climate.ts`, [work doc](work/PRA-69-real-climate.md)). The archive is a weather model's reconstruction, not a rain gauge at the track. The forecast is shown on the race page and sets the rain chance the strategy lab starts from; the published odds do not use it.

## Reference repos

OpenF1 is a data source Pitwall can call directly. The other two repos are for learning from only: neither has a licence, so their code can't be copied in.

| Repo | What's in it | Licence | How Pitwall uses it |
| --- | --- | --- | --- |
| [mar-antaya/2027-f1-predictions](https://github.com/mar-antaya/2027-f1-predictions) | So far only a README: a forecast workflow, plus a planned FastF1 qualifying-order baseline | None chosen; reuse not granted | Adopt its rules: snapshot every input with its source and retrieval time, never read the target result, evaluate in a separate step. Its qualifying-order baseline is the same idea as our grid baseline. |
| [br-g/openf1](https://github.com/br-g/openf1) | Source code of the OpenF1 API: laps, telemetry, race control and weather as JSON or CSV | CC BY-NC-SA 4.0 (non-commercial) | Free historical data from 2023 onward with no login. It becomes the fallback if the F1TV login is a problem. Keeps Pitwall non-commercial. |
| [IAmTomShaw/f1-race-replay](https://github.com/IAmTomShaw/f1-race-replay) | A Python desktop app (Arcade, PySide6) that replays races from FastF1: car positions on track, safety car, tyre strategy, telemetry windows, and a Bayesian tyre-wear model | No licence file | Ideas only: the track drawn as a reference line from position data; safety-car periods from track-status code 4; the tyre model's structure (wear state, fuel effect, wrong-tyre penalties) as the starting design for our strategy simulator. Ask the author before reusing any code. |

**FastF1 now needs an F1TV login.** The race-replay repo pointed to this, and it is the biggest change to the plan. Since [FastF1 v3.9.0](https://newreleases.io/project/github/theOehrly/Fast-F1/release/v3.9.0), loading data needs an F1TV Access plan or higher, because Formula 1 put its data APIs behind a login in October 2026. Login tokens usually expire after four days. FastF1's [authentication page](https://docs.fastf1.dev/api_reference/accounts_auth.html) still says only live timing needs a login, so check which sessions actually need it during setup.

What this means for Pitwall:

- Decision: no F1TV subscription for now. v1 builds on OpenF1 and Jolpica, which need no login.
- If F1TV is added later, the Python job stores the credentials as secrets and signs in by itself, since it runs with nobody at the keyboard.
- Every downloaded session is cached and stored, so each one is fetched only once.

## Modelling approach

The model scores each driver in each race, then turns the scores into win and podium probabilities for that race. v1 does this with a hand-weighted formula inside Lovable. v2, in Python, learns the weights with a gradient-boosted model or a Plackett–Luce ranking model, then runs a Monte Carlo race simulation for the what-ifs.

| Feature group | Examples | History used |
| --- | --- | --- |
| Car pace (team) | Qualifying gap to pole in %, race-pace delta, trend over the last five races | 2026 only: the cars changed in 2026 |
| Driver skill | Teammate head-to-heads in qualifying and races, wet-race record, positions gained | All eras, decayed by age |
| Experience | Career starts (log-scaled), starts and podiums at this track, seasons in F1 | All eras |
| Track | Street, high-speed or technical; overtaking difficulty; safety-car rate; pole-to-win conversion | All eras, per circuit |
| Conditions | Rain chance, air and track temperature (on the static site missing at some tracks until the forecast has it, about six days ahead), wind | Depends on stage |
| Reliability | Team DNF rate, power-unit maker | 2026 only |
| This weekend | Grid, gap to pole, practice long runs, sprint result | Current weekend |
| News nudge | Upgrades, grid penalties, driver changes, and who gains from a rival's bad news | Current race only |

**Era weighting.** Rows from 2026 carry full weight, 2022–2025 less, 2018–2021 least. Start with 1.0 / 0.3 / 0.1, then tune the weights on a walk-forward test over late-2026 races. The weights are relative to the season being predicted: 1.0 for its regulation era, 0.3 for the era before, 0.1 for the one before that. So for a 2025 race, 2022–2025 rows weigh 1.0 and 2018–2021 rows 0.3. Before 2023 only Jolpica results exist (no laps or weather), so older seasons feed only the driver-skill, experience and track features.

**Experience.** Hamilton, Alonso, Verstappen and Hülkenberg bring long careers, but career length is tangled up with skill and car quality. The model keeps experience as its own feature so its effect can be measured, not assumed. The best test is the two returning tracks: only drivers who raced in 2020–2021 have F1 laps at Portimão and Istanbul, so a "has raced here" flag should matter most there. Pitwall's history starts in 2018, so career starts and starts at a track count only from 2018: veterans are undercounted, which biases the measured effect.

**Circuit models (tested 23 December 2026, `reports/circuit-models.md`).** Before qualifying, r3 gives each driver nearly the same odds at every circuit: every track feature is the same for all drivers of a race, so it cannot reorder them. On the development set (2023–2025) these were compared with r3: r3 plus circuit-fit features (a circuit profile from the outline in `data/tracks/` and qualifying speeds, combined with each team's and driver's record at similar circuits), the same in LightGBM, one model per circuit cluster, partial pooling across clusters, and one model per circuit.

- One model per circuit is clearly worse: Brier (win) +0.0076 against r3 before qualifying, 95% interval [+0.0036, +0.0116]. About 8 winners per circuit since 2018 are too few to fit a model on.
- No arm beats r3. The circuit-fit features make the odds move between circuits (about 5× more at the season start), but accuracy does not improve, and shuffled circuit profiles score as well. With 2022–2025 data, how well a car suits a circuit is not detectable in win odds or in qualifying pace.
- Odds made again after each result, for races two or more rounds ahead (2023–2025, against the same races' season-start odds): win Brier −9.6% [−15.6, −3.0], podium Brier −1.6% [−6.9, +4.0]. More than five rounds ahead, the podium odds are no better and may be slightly worse (+2.4% and +5.9%, both intervals include zero). In 2025 the win odds gained nothing (+3.5% [−7.7, +16.8]). By races already run: after one or two, win −1.5% and −5.3% but podium +4.6% and +9.0%; after three, win −13.3% and podium −2.1%. So they start after the third result, a limit chosen after seeing these numbers, from three seasons only. Details in `docs/work/PRA-62-later-races.md`.
- Predicted at the season start, as the 2027 odds are, r3 (Brier win 0.0377) does not beat last season's championship order (0.0371). The walk-forward `pre_season` score reads history up to each race's date, so it flatters the model.

Decision: r3 stays, and nothing was scored on 2026. Not decided yet: circuit effects entering through a pace model and the race simulator, where each race gives every team's pace rather than one winner.

**Car fit (tested 23 December 2026, `reports/pace-fit.md`).** Qualifying telemetry from 2023–2026 (`reports/telemetry.md`) gives each car's strength in five parts of a lap: full throttle, braking, and slow, medium and fast corners. The test asked whether a car's profile, set against a circuit's mix of those parts, predicts where its qualifying gap moves against its last five races. The rule was fixed and pushed before the first run (`pitwall_model/pace_fit.py`). A pass needed three things: the correlation's 95% interval above 0, a correlation above 95% of runs with the circuit mixes shuffled, and a walk-forward calibrated error below predicting no change.

- Result: FAIL on 55 races (543 team rows). Correlation +0.068 [−0.011, +0.153], shuffled 95th percentile +0.084, error 0.4048 against 0.4050 for no change.
- So there is no car-fit effect of correlation 0.4 or more, and the interval puts any effect below about 0.15.
- Race pace corrected for tyres and fuel (`reports/race-pace.md`) shows none either: +0.097, interval [−0.016, +0.200].

Decision: car fit stays out of the win model. Circuits enter through the race simulator instead: tyre wear, pit-lane loss and safety-car chance per circuit, which change strategy and race outcomes rather than raw pace.

**Race simulator (scored 23 December 2026, `reports/simulator.md`).** A lap-by-lap Monte Carlo simulator (`pitwall_model/simulator.py`). It models race-day pace draws, tyre wear and compound offsets, fuel, pit stops, safety cars and VSCs, retirements, and overtaking with dirty-air queues. Its inputs come only from races before each race's date (`pitwall_model/sim_inputs.py`):

- team and driver pace maps from rolled race pace and this weekend's qualifying;
- per-circuit wear, pit loss, safety-car rate and grid-finish correlation;
- strategies drawn from past finishers.

The decision rule was fixed and pushed before the first score (`pitwall_model/sim_backtest.py`). The simulator replaces r3 at a stage only if its calibrated win Brier beats r3's with the paired 95% interval below 0, and its race realism checks pass.

- Result v1 (70 development races), simulator minus r3 in win Brier:
  - post_quali: +0.0060 [+0.0018, +0.0103], also worse than the grid baseline (0.0321 against 0.0310);
  - race_week: +0.0035 [+0.0007, +0.0065];
  - season_start: +0.0027 [−0.0005, +0.0057].
- Realism: stops, safety-car periods and retirements pass. Grid-to-finish change fails: 4.15 simulated against 2.86 actual.

Decision: the simulator does not replace r3 at any stage. It is used for what-ifs only (strategy, safety-car and weather scenarios), as changes on top of r3's odds. Every scored version is logged in `reports/simulator-runs.json`.

The weather forecast is shown on the race page but does not change the published odds. Moving them by the forecast rain chance and `wet_skill` was tested on 2023–2025 and did not improve the win odds, not even when the wet races were known in advance (31 December 2026, `docs/work/PRA-61-rain-in-odds.md`).

**History gaps at 2027 tracks.** Checked against the collected sources on 17 December 2026; the circuit map is `actors/f1-collector/circuits_map.csv`.

- **Portimão and Istanbul:** Jolpica results for 2020–2021 only. Both are before OpenF1, so there are no laps, stints or weather there. Pace and degradation features for these two tracks must come from similar tracks.
- **Madring:** one race of history (2026), in both sources.
- **Every other 2027 track:** OpenF1 data from 2023 or 2024 onward, and Jolpica results back to 2018.

**News nudge.** An LLM reads news items (Perplexity results in the Lovable app, F1 news feeds for the static site) and pulls out structured events: team, race, type (upgrade, penalty, reliability, driver change), size (small, medium, large), confidence and source link. Each event shifts that team's pace score by a bounded amount. The app shows base odds and news-adjusted odds side by side and scores both, which turns "does news help?" into something you can measure. Each story counts once, however many reports of it are stored, and made-up sample items never count. On the static site, news found after qualifying has started is stored for the after-qualifying stage, so it does not change the race-week odds, which are scored too. The Lovable app stores all its news for race week.

**Staff news and rumours (static site, PRA-64).** The news step also collects stories about a team's people: a team boss, engineer or executive who joins, leaves, changes job or is linked with the team, and talk about a driver's contract for a later season. They are stored with the type `staff` and the direction `none`, never move the odds and are not listed on the race page. The News page shows them under "Staff and rumours", each marked as confirmed, reported or a rumour. Why they do not count: after seven changes of team boss since 2023, four teams were faster over the next six races and three were slower, with no clear effect next to teams that kept their boss (`docs/work/PRA-64-staff-news.md`). Seven cases are weak evidence, and they say nothing about the car of a later season. Reports count as one story when their headlines share enough telling words, such as the name of the person; a claim and its denial stay two stories. Staff news comes with the news step, so it is as new as that step's last run. The Lovable app does not collect staff news, because its database does not know the type.

**Who gains from a rival's bad news (static site, PRA-60).** For a story that is bad news, the model also names up to three drivers or teams who gain and how much (small, medium, large). It picks them from the race's drivers in the order of their latest base odds. The code checks the names, never lets a gain be larger than the story itself, and counts each gain as half of what a story of that size would do (`NEWS_GAIN_SHARE` in `src/lib/model.ts`). The half is an assumption, not a fitted number. The limit per factor and driver stays. The list is stored on the story as `helps` in the round's `news.json`, not as news of the rival. A rival who has good news of its own from the same article is left off the list, so that one article does not help it twice. The Lovable app's news job does not ask for it.

**Penalties after qualifying (PRA-60).** The after-qualifying odds use the official grid, which has the grid penalties in it. A story of type `penalty` therefore moves the "with news" odds only before qualifying, for the driver and for those who gain. After it, both pages still show the story, and the race page marks it as not counted. Until the official grid is out, the odds start from the qualifying order and have no grid penalties in them. On the static site, the race-weekend job then makes them again at every run until that grid is out, at the latest until the race starts. If the grid never comes out, the last odds stay without grid penalties.

**Strategy what-ifs (built 23 December 2026).** The strategy lab and `POST /api/public/simulate` run the race simulator, ported to TypeScript (`src/lib/sim-engine.ts`), on per-race settings that `python -m pitwall_model sim-export` writes to `data/sim/<season>-<round>-<stage>.json` (pace, team, grid or qualifying score per driver; circuit wear, pit loss, safety-car hazard; the pool of past strategies). `data/sim/fixtures/parity.json` holds the Python engine's odds on two fixed races, and `src/test/sim-engine.test.ts` checks the port matches them within Monte Carlo error.

- **What-if, not forecast:** each run simulates the race twice with the same random draws, once at the baseline and once with the user's changes, and moves the stored r3 odds by the difference (one simulated race added to each side so a driver the simulator never puts first keeps odds). Win odds move by the ratio of the two simulated chances and are renormalised to 1. Podium odds move by the ratio of the two simulated odds and are fitted to a total of 3, each between the driver's win odds and 1. The lab says how large a change in win odds chance alone can make, and names no gain or loss below that.
- **Baseline:** rain is the race's Sunday forecast, else the circuit's base rate; the safety-car chance is the settings' per-lap hazard over the race distance. At the baseline, or for a race and stage with no settings file, the result is the stored odds unchanged.
- **Controls:** rain makes cars switch to intermediates within two laps and slows each driver by their `wet_skill`, and doubles the safety-car hazard. Strategies: standard draws from the pool; one-stop and two-stop take the most common tyre order in the pool with that many stops and at least two compounds, on its middle stop laps (medium then hard in even stints when the pool has none); early undercut stops 3 laps earlier; long first stint stops 5 laps later.
- **Lab-only controls (24 December 2026):** a custom plan per driver (starting compound, then up to 6 stops with lap and compound), a lap for the rain to start, a rain intensity and a safety car on a chosen lap. The public endpoint does not take them. Choosing a rain lap puts the rain chance at 100% unless the user has set the chance.
  - A custom plan's laps are exact in the dry: no random shift and no early stop under a safety car. Cars still switch to intermediates in the rain.
  - Intensity multiplies every wet effect (lost pace, `wet_skill`, extra safety cars) by 0.5, 1 or 1.5; 1 is the rain described above. These factors are assumed, not fitted.
  - The chosen safety car comes out in every simulated race, on top of the random ones. If one is already out on that lap, it stays out for a full period from there.
- **Lap chart:** the lab draws one simulated race, the one whose finishing order is closest to the average finish over all of them, and labels it as an example. Beside each driver it shows the change in average finish against the baseline.
- **Best strategy per driver (29 December 2026):** the lab tries the four presets for each driver alone, under the lab's conditions and with rivals as set there, 1,000 races each on the same random draws. It shows the places gained in the average finish against that driver's standard strategy, not simulated odds. A best strategy is named only if its gain is beyond chance (2.24 standard errors of the paired differences, which allows for picking the best of four), and others whose gain is also beyond chance are named with it when chance cannot separate them.
- **Where it runs:** the lab runs it in a Web Worker in both builds, at most 5,000 races per side (about 3 seconds at Monaco). The comparison of strategies is shared out over up to 4 workers. The public endpoint runs on the server, capped at 1,000.

**Race replay (built 24 December 2026).** `/replay` plays the races since 2023 (92 of the 93 up to 2026; each 2027 race is added once its result is stored) from one file per race, `data/replay/<season>-<round>.json`, which `python -m pitwall_model replay-export` writes from the collected OpenF1 data. Miami 2025 is left out because its lap data is incomplete at the source.

- **Positions:** worked out from lap times, not GPS. A car crosses the start line at its recorded times. In between it follows one speed profile per circuit, taken from a qualifying lap and stretched to its lap time, so positions between two crossings are approximate.
- **Clock:** starts with the race and leaves out the time a red flag stopped it for.
- **Simulated race:** the same view plays one simulated race, the one whose finishing order is closest to the average over 2,000. Its settings come from that weekend's qualifying and from earlier races, with two exceptions: the effect of fuel on lap time is estimated from all races at a circuit, later ones too, and until 2026 the number of laps at a circuit's first race since 2023 is the number that race ran (from 2027 it is the calendar's). A race with too little before it (Bahrain 2023) has no simulated version. This shows what the simulator produces; it does not score it.
- **Licence:** the files are derived from OpenF1 data and are under CC BY-NC-SA 4.0, not the repo's MIT licence.

**Qualifying comparison (built 24 December 2026).** `/qualifying` compares two drivers' fastest qualifying laps since 2023 (each 2027 session is added after qualifying): speed, throttle and brake over the distance of the lap, with both cars driving the lap on the circuit's outline and the time gap between them. Each session is one file, `public/data/quali/<season>-<round>.json`, which `python -m pitwall_model quali-export` writes from the collected OpenF1 telemetry. The browser fetches only the session it shows. Azerbaijan 2025 is left out because it has no qualifying telemetry.

- **A car's place:** every lap is matched by its OpenF1 positions to the session's fastest usable lap, and that lap is fitted to the circuit's outline. A place on the track is good to about 30 m.
- **Times:** lap and sector times come from OpenF1's timing data. A lap time that matches none of the driver's official qualifying times (70 of 1,812 laps) is marked with a star. The page gives no braking points, because about four samples a second (22 m at 300 km/h) cannot carry them.
- **Time gap:** worked out from each car's speed over the distance and tied to the official sector times, so it is exact at both sector ends and at the finish. In between it is good to about 0.1 s, and less exact in slow corners. A sector where either car's data has a hole gets no line, and the page names the driver.
- **Left out:** a lap with a hole of more than 2 s in its samples, or whose positions stand still, jump or do not match its sector times, is not shown; the page names the driver and the reason. Red Bull Ring 2026 is the worst, with 9 of 22 laps shown. Where the car feed stood still (243 stretches, the longest 25 s), the lines have a gap.
- **Which lap:** the fastest in the timing data. Where it is not the driver's official best (a deleted time, for example), the page says so and gives the official best.

**Corner numbers (built 24 December 2026).** The maps of `/replay` and `/qualifying` and the qualifying chart number the corners. The numbers are in `data/corners.json`, as metres along each circuit's outline.

- **Not official:** no source of corner positions with a usable licence was found. The FIA's maps need written consent, and FastF1 takes its corners from MultiViewer, which states no licence. So this project placed them by hand from the bends of the outline and the cars' qualifying speed. Where the count did not fit at first, published track guides settled which bends count (facts only). Both pages say that the numbers are not official.
- **Check:** the number of corners per circuit comes from f1db (CC BY 4.0, credited on both pages and in the footer). Which bend carries which number can still be wrong at chicanes and slight bends.
- **Where:** the 26 circuits that have a replay or a qualifying session. Istanbul and Portimão have none yet.
- **Labels:** corners too close together for separate labels share one, such as 6-8.
- **Licence:** CC BY-NC-SA 4.0, like the race replay files.

## Architecture

Python computes the predictions; the Lovable app reads them. In v1 a heuristic edge function stands in for the Python side, with the same contract.

```mermaid
flowchart TB
    app["Lovable app (React)<br/>Race page · Season · Strategy lab · News · Scoreboard"]
    labsim["Race simulator in a Web Worker<br/>settings from data/sim/"]
    subgraph cloud["Lovable Cloud (built-in backend)"]
        db["Database<br/>predictions, news, scores"]
        fn["Server functions<br/>predict, simulate"]
        jobs["Scheduled jobs<br/>start each stage run"]
    end
    px["Perplexity<br/>news feed, upgrade-event extraction"]
    gm["Google Maps<br/>venue map, race-week forecast"]
    ap["Apify<br/>runs Python Actors"]
    subgraph py["Python model: Apify Actors in actors/"]
        ingest["Ingest<br/>OpenF1 + Jolpica"] --> feat["Features<br/>pace, skill, track"] --> model["Model<br/>win + podium odds"] --> sim["Simulator<br/>strategy what-ifs"]
    end
    data["F1 data<br/>OpenF1 laps, tyres, weather (2023+) · Jolpica results since 1950 · no login"]

    app -->|reads| db
    app -->|strategy lab runs| labsim
    py -->|sim-export, committed| labsim
    cloud -->|calls| px
    cloud --> gm
    cloud --> ap
    ap -->|runs| py
    data -->|pulls| ingest
    py -->|writes predictions| db
```

The app only ever reads the database; the strategy lab runs the race simulator in the browser on settings files the Python side exports (Strategy what-ifs, above), and the public simulate endpoint runs the same code on the server. Whatever produces the predictions, first a heuristic edge function and later the Python model, can change without touching the screens. The Python model writes through the app's ingest endpoint (`docs/predictions-ingest.md`), not straight into the database; the heuristic only fills races and stages the model has not sent. Apify was the one unverified piece; it passed on 17 December 2026, when Lovable's Apify connector ran the private Python Actor actors/openf1-laps.

The diagram shows the Lovable app. The static site has no database: on a race weekend `scripts/weekend/` runs the same collector and model, stores their requests, the results, the forecast and the news in `data/weekends/<season>-<round>/`, and rebuilds `public/data/` with the rules of the app's database functions. `scripts/weekend/auto.sh` starts what is due after each session and pushes the files (`docs/RUNBOOK.md`). Between race weekends it collects the news for the next race once a day, from 6:00 in Stockholm on (`docs/work/PRA-65-daily-news.md`). `.github/workflows/race-weekend.yml` runs it on GitHub, so no computer at home is needed.

## Hosting

Decided 18 December 2026. The Lovable plan ends on 31 December 2026, so a static version of the app goes live on GitHub Pages before then. The plan, its steps and their status are in `docs/MIGRATION.md`.

- **One codebase, two data sources.** Every data read goes through `src/lib/queries.ts`, which picks a backend at build time: `VITE_DATA_SOURCE=supabase` (the Lovable build, unchanged) or `VITE_DATA_SOURCE=static` (JSON files under `public/data/`).
- **The static build makes no server calls.** The strategy lab runs the race simulator in a Web Worker, as it does in the Lovable build. Admin controls (run model, fetch news, enter results) are hidden. Deep links such as `/race/7` work on GitHub Pages.
- **Static data comes from files, not the app's database.** An export script writes `public/data/*.json` from the backup of the app's tables (`data/app-export/`), from the model's publish output, so pre-season odds come straight from `pitwall-model/r3`, and from the race weekends stored in `data/weekends/`.
- **Deployment** is a GitHub Actions workflow that builds and deploys on every push to main. A second workflow, run by hand, rebuilds the pre-season odds and commits `public/data/`. Both use only `GITHUB_TOKEN`.
- **What stops with Lovable:** the database, the server functions (predict, simulate, ingest), the scheduled jobs and the Perplexity and Google Maps calls. The weekend scripts replace them for the static site: odds, results, scores, news and weather (PRA-59).

## App screens

Eight screens make up the prototype. The race page is the core one and should be built first.

| Screen | What it shows | Reads from |
| --- | --- | --- |
| Season overview | 24-round calendar, sprint badges, venue map, favourite per race | races, circuits, predictions |
| Race page | Track outline with corners; win and podium bars per driver; stage switcher; change since the last stage; top 3 reasons per driver; weather panel | predictions, prediction\_factors, weather |
| Strategy lab | Strategy per driver or team, rain and safety-car sliders, odds updating live, best strategy per driver; the setup is kept in the address | `data/sim/` settings, race simulator in a Web Worker |
| Race replay | A race since 2023 moving on its track outline, with the running order, a timeline of safety cars, red flags and pit stops, and a switch to one simulated race | `data/replay/`, `data/tracks/`, `data/corners.json`, race simulator in a Web Worker |
| Qualifying comparison | Two drivers' fastest qualifying laps of a session since 2023: speed, throttle, brake and time gap over distance, lap and sector times, and both cars on the track outline | `public/data/quali/`, `data/tracks/`, `data/corners.json` |
| News and upgrades | Per-team feed with extracted events and the odds each one moved; filter by team and type; staff changes and rumours in a second section | news\_events |
| Driver and team pages | 2026 form, experience, history at each track, teammate head-to-head | drivers, teams, results |
| Scoreboard | Per-race and running score for model, news-adjusted model, grid baseline and bookmakers; the 2026 backtest of the model in use, apart from the live scores | scores; the backtest is a copy of `reports/rounds.json` in `src/lib/backtest-2026.ts` |

Track outlines come from FastF1 position data turned into SVG, not from official F1 track artwork, which is copyrighted.

## Evaluation

The model passes v1 if it beats the grid-order baseline on Brier score over a walk-forward test of the 2026 season. Beating the bookmakers is the stretch goal.

| Competitor | How its odds are made |
| --- | --- |
| Model (base) | Python model, no news |
| Model (news-adjusted) | Same model plus capped news nudges |
| Championship-order baseline | Before qualifying (`pre_season`, `race_week`): odds from the championship order before the race, made the same way as the grid baseline. Before a season's first race it is last season's final order. In the app the order counts the stored points of earlier races and sprints (`results.points`, `sprint_results.points`) |
| Grid baseline | Historical win and podium rate for each grid slot, from Jolpica results. The slot is the actual starting grid (`results.grid`, which includes penalties and the sprint-set grids of 2021–2022), not the qualifying order; grid 0 (pit-lane start) counts as the back of the grid |
| Bookmakers | Implied probabilities from prices, with the margin removed so they add up to 100% |

- **Metrics:** Brier score for win and for podium, log-loss, how often the favourite wins, and a calibration plot (do 20% predictions come true about 20% of the time?).
- **Backtest:** train on everything up to round k−1 of 2026, predict round k, repeat. This mimics live use and avoids leaking future results.
- **Live:** from the 2027 opener, the scoreboard updates after every race, with each of the three stages scored separately. Only real results are scored: the sample results and sample bookmaker odds were removed on 18 December 2026, the database refuses new sample rows, and a result arrives from the Python job at `POST /api/admin/results` (`docs/results-ingest.md`) or is entered by an admin on the race page, for races stopped early or changed by the stewards.

## Data contracts

Lovable and the Python side meet only at these tables and one simulation endpoint. If both sides keep to them, the heuristic model can be swapped for the real one without touching the UI.

| Table | Key columns |
| --- | --- |
| circuits | id, name, country, lat, lng, length\_km, type, outline\_svg, corners\_json |
| races | id, season, round, name, circuit\_id, race\_date, is\_sprint |
| teams / drivers | id, name, team\_id, code, colour, career\_starts, first\_season |
| predictions | race\_id, stage, driver\_id, variant (base or news), p\_win, p\_podium, model\_version, created\_at |
| prediction\_factors | prediction\_id, factor, contribution |
| news\_events | id, team\_id, race\_id, type, size, confidence, summary, source\_url, published\_at |
| weather | race\_id, stage, rain\_prob, air\_temp\_c, track\_temp\_c, wind\_kph, source |
| results | race\_id, driver\_id, grid, finish, status, points |
| sprint\_results | the same columns, for the sprint of a sprint weekend |
| odds | race\_id, driver\_id, bookmaker, p\_win, p\_podium, captured\_at |
| scores | race\_id, stage, competitor, brier\_win, brier\_podium, log\_loss |

Each prediction run also records its inputs: an input\_snapshots table (race\_id, stage, source, retrieved\_at, storage\_path) points to a frozen copy of the data the run saw. A forecast can then be re-run and checked later, even after the sources change.

Ingestion (`actors/f1-collector`, built 17 December 2026) implements this as files.

- Each weekend's raw Jolpica and OpenF1 responses go to `snapshots/{source}/{season}/{round}/{started_at}/`, with a sha256 manifest.
- Parquet tables are built from those snapshots only.
- One input\_snapshots row per weekend and source is written as Parquet in the columns above. The table itself is not in the database yet.
- Historical collection uses stage `history`.
- A weekend with no rows for a table records it as `missing` in `parquet/coverage`, with no Parquet file: unknown, never zero. OpenF1 has no pit stops for 2023 rounds 1–6 (Bahrain to Monaco), so pit-stop features for those races are unknown. Sprint results on a weekend without a sprint are `not_applicable`.
- `race_id` there is `{season}-{round}-{jolpica circuitId}` (for example `2026-03-suzuka`). Ingestion data joins on season and round, not on the app's circuit slugs.

Simulation endpoint (`src/routes/api/public/simulate.ts`; the strategy what-ifs above, with `strategies` keyed by driver code and valued by the lab's strategy ids, and `n_sims` capped at 1,000 on the server):

```json
POST /simulate
{
  "race_id": "2027-01-bahrain",
  "stage": "race_week",
  "strategies": { "VER": "one_stop", "NOR": "undercut" },
  "rain_prob": 0.2,
  "sc_prob": 0.4,
  "n_sims": 1000
}
→ [{ "driver_id": "VER", "p_win": 0.31, "p_podium": 0.72 }, …]
```

The numbers in the example only show the format; they are not predictions. An empty list means the race has no stored odds for that stage yet. Errors come as `{ "error": … }`: 400 for a wrong body, 404 for an unknown `race_id`, 405 for any method but POST, 502 when the stored data cannot be read.

## Build plan

The goal is to have the prototype running before the Bahrain test on 24 February 2027, so pre-season predictions can go live from that test. Status on 18 December 2026: steps 1–6 are done, and since the first model ingest the real model owns the 2027 odds: the built-in placeholder is no longer shown on race pages, the Season page or the scoreboard, is never scored, and is stored only for races without model odds (strategy lab mock). The app works end to end (corrected calendar, scoring by stage, admin lock, live Perplexity news), and the gate passed: Lovable’s Apify connector runs the private Python Actor actors/openf1-laps and shows its OpenF1 lap table. Step 6 built ingestion (`actors/f1-collector`, see Data contracts), features, the walk-forward backtest and the frozen model (`actors/f1-model`, results in `reports/backtest.md`), and the prediction writer: `python -m pitwall_model publish` validates every request against `docs/predictions-ingest.md` and its JSON Schema, then posts it to `POST /api/admin/predictions` with its own `INGEST_TOKEN`. Pre-season odds for all 24 races of 2027 are live from `pitwall-model/r3@7d38484` (22 drivers and 110 factors stored per race, sent 18 December 2026). The app keeps model predictions from being overwritten by the heuristic, derives the news variant from the model's base odds in log-odds, and shows the model version on the race page. The strategy simulator was not part of this and is still to build. Race-week and post-qualifying odds are sent once each weekend's data exists.

1. **Lovable: schema and seed data.** Create the tables above; seed the 2027 calendar and the current driver and team lineup.
2. **Lovable: heuristic predictor.** An edge function that scores drivers from seeded factors and writes predictions for all three stages.
3. **Lovable: screens.** Race page first, then season overview, scoreboard, news, strategy lab, driver and team pages.
4. **Lovable: connectors.** Perplexity for news, Google Maps for the venue map and forecast, Apify for Python.
5. **Gate: prove Python runs behind Lovable.** Deploy a hello-world Apify Actor that fetches one 2026 race's lap times from OpenF1, then call it from the app. If the connector can't run a custom Actor, switch to FastAPI on Render with the same `/simulate` contract.
6. **Export to GitHub, continue in Claude Code.** Build the Python repo: ingestion (OpenF1 and Jolpica into Parquet), features, walk-forward backtest on 2026, model, simulator, and a job that writes predictions to the Lovable database.
7. **Swap and go live.** Replace the heuristic with the real model, run the backtest scoreboard, then predict live from the Bahrain test onward.

## Lovable starter prompt

Paste this as the first message of a new Lovable project with the built-in backend (Cloud) turned on. It covers build plan steps 1–3; add connectors in follow-up prompts.

```text
Build "Pitwall 2027", an F1 race prediction app for the 2027 season.

Backend (use the built-in backend / Cloud):
- Tables: circuits, races, teams, drivers, predictions, prediction_factors, news_events, weather, results, odds, scores.
- predictions: race_id, stage ('pre_season' | 'race_week' | 'post_quali'), driver_id, variant ('base' | 'news'), p_win, p_podium, model_version, created_at.
- Seed the 2027 calendar: 24 rounds from Bahrain (12-14 Mar) to Abu Dhabi (10-12 Dec), with is_sprint for the 10 sprint weekends. Seed teams and drivers with placeholder data I can edit.
- An edge function "predict" that scores each driver as a weighted sum of team_pace, driver_skill, experience, track_fit and weather_fit (seeded 0-1 values), applies a softmax per race, and writes p_win and p_podium for all three stages. Store each factor's contribution in prediction_factors.
- An edge function "simulate" with this contract: input {race_id, stage, strategies: {driver_code: string}, rain_prob, sc_prob, n_sims}; output [{driver_id, p_win, p_podium}]. Mock it for now by perturbing the stored predictions.

Screens:
1. Race page (build first): circuit outline as SVG, a stage switcher, horizontal bars of win and podium odds per driver in team colours, arrows showing the change since the previous stage, the top 3 factors per driver, and a weather card.
2. Season overview: 24-round calendar with sprint badges and the favourite per race.
3. Strategy lab: choose a race, set strategies, rain and safety-car sliders; call "simulate" and animate the odds changing.
4. Scoreboard: Brier score per race for model, grid baseline and bookmakers, plus a running total line chart.

Style: dark pit-wall look, monospace numbers, team colours as the only strong colours. Desktop-first but responsive.
```

## Lovable prompts: round 2

Paste these into Lovable one at a time, in this order, and check the app works between them. They fix the calendar, then get scoring and the news table ready before Perplexity is connected. The admin lock comes before Perplexity, so nobody else can spend your credits.

**1. Fix the 2027 calendar**

```text
Fix the 2027 races table: rounds, dates (Fri–Sun) and is_sprint must match the official calendar. Then re-run predict.
1 Bahrain 12–14 Mar (sprint) · 2 Saudi Arabia 19–21 Mar · 3 Australia 2–4 Apr (sprint) · 4 Japan 9–11 Apr (sprint) · 5 China 16–18 Apr · 6 Miami 30 Apr–2 May · 7 Canada 21–23 May (sprint) · 8 Monaco 4–6 Jun (sprint) · 9 Portugal 18–20 Jun · 10 Britain 2–4 Jul (sprint) · 11 Austria 9–11 Jul · 12 Belgium 23–25 Jul · 13 Hungary 30 Jul–1 Aug · 14 Italy 3–5 Sep (sprint) · 15 Spain (Madring) 10–12 Sep · 16 Azerbaijan 24–26 Sep · 17 Turkey 1–3 Oct · 18 Singapore 8–10 Oct · 19 USA 22–24 Oct · 20 Mexico City 29–31 Oct · 21 Brazil 5–7 Nov (sprint) · 22 Las Vegas 19–21 Nov · 23 Qatar 3–5 Dec (sprint) · 24 Abu Dhabi 10–12 Dec (sprint)
Keep the sample weather, results and odds attached to the same Grands Prix after renumbering.
```

**2. Score every stage and the news variant**

```text
Change scoring so every prediction stage is scored, not only post_quali.
- scores table: add stage (pre_season | race_week | post_quali), add 'news' as an allowed source (the news-adjusted model), add log_loss_win numeric. Unique key becomes (race_id, stage, source).
- In runPredict: for each stage, score source 'model' (base variant) and 'news' (news variant). Grid and bookmaker baselines only exist after qualifying, so store them under stage post_quali only.
- Put the log-loss maths in src/lib/model.ts next to brier(), clamping probabilities to [1e-6, 1-1e-6], and add unit tests for it and for one race scored across all stages.
- Scoreboard page: add a stage switcher (default post_quali), show model, news, grid and bookmaker side by side, and a running-total Brier line chart with one line per source.
```

**3. Get the news table ready, with a cap**

```text
Prepare news_events for real news and cap its effect.
- Add columns: type (upgrade | penalty | reliability | driver_change | other), size (small | medium | large), direction (up | down | none), confidence numeric 0–1 default 0.5, source_name text, source_url text. Add a unique constraint on (source_url, team_id).
- In src/lib/model.ts: a news item's adjustment = size value (small 0.02, medium 0.05, large 0.08) × direction (up +1, down −1, none 0) × confidence. Defaults: upgrade up, penalty and reliability down; driver_change and other are set per item. Clamp the summed adjustment per driver per factor to ±0.10 (export NEWS_CAP). Add tests showing the cap holds.
- Race page: a Base / With news toggle, and under each driver the news items that moved them, each with its source link.
```

**4. Lock the actions that write or cost money**

```text
Protect the predict server function, and any future fetchNews function, with an admin token.
- Read ADMIN_TOKEN from Secrets on the server; reject calls without a matching token.
- Hide the Run model button unless an admin token has been entered in a small Admin dialog (kept in sessionStorage for the tab).
- simulate and POST /api/public/simulate stay public and read-only.
```

**5. Connect Perplexity for news**

```text
Connect the Perplexity connector and add a server function fetchNews({ race_id }) in src/lib/news.functions.ts (not an edge function), protected by the admin token.
- For each team, ask Perplexity for F1 news from the last 7 days that could affect the upcoming race: car upgrades, grid penalties, reliability problems, driver changes. Ask for citations.
- Use Lovable AI to turn each cited item into one news_events row: team, driver (optional), type, size, factor, confidence, headline, one-sentence summary, source_name, source_url, published_at. Size must be one of small | medium | large, and direction one of up | down | none (a strong replacement driver is up, a rookie stand-in is down, unclear is none); never let the AI choose a number.
- Drop any item without a source URL. Skip rows whose (source_url, team_id) already exists.
- Save with is_sample = false, then re-run predict for that race.
- Race page: a Fetch news button (admin only) and a "News last fetched" time. Never fetch on page load.
```

## Open questions

These decide the details, not the direction. Each one blocks a specific build step.

- [ ] Revisit F1TV Access only if missing pre-2023 lap data or FastF1-only data turns out to hurt the model. (Decided for v1: free sources only.)
- [ ] Where do bookmaker odds come from? Free historical F1 odds are hard to find, and without them the scoreboard is model vs grid only. (Blocks: scoreboard.)
- [ ] How big may a news nudge be? A cap such as ±10% relative to a team's pace score keeps one rumour from overturning the model. (Blocks: news-adjusted odds.)
- [ ] Does Lovable's Apify connector run a custom private Actor? Lovable's docs describe running Actors but don't say outright that custom ones work. (Blocks: step 5 gate.)
- [ ] Is the app private, or a public link for friends? Public means Perplexity and Apify costs scale with visitors, so cache predictions and never call live APIs on page load.
- [ ] Monthly budget for Perplexity, Apify and the backend? This sets how often news and predictions refresh.
- [ ] Predict sprint races too, or only Grands Prix? Ten sprint weekends add ten more results to learn from.
- [ ] Where does the 2027 driver lineup come from, and who updates it if seats change before Bahrain?

## Sources

- [Formula 1: 2027 calendar announcement](https://www.formula1.com/en/latest/article/formula-1-reveals-calendar-for-2027-season-with-10-sprint-events.5J8ePLyjRuMyWEIDNUKgY4)
- [ESPN: 2027 calendar, Portugal and Türkiye return](https://www.espn.com/story/_/id/49955561)
- [Khaleej Times: 2027 race dates](https://www.khaleejtimes.com/sports/f1/2027-f1-calendar-announced-as-abu-dhabi-keeps-final-race?amp=1)
- [Lovable docs index: connectors, Cloud, edge functions](https://docs.lovable.dev/llms.txt)
- [Lovable docs: Apify connector](https://docs.lovable.dev/integrations/apify.md)
- [Lovable docs: Replicate connector](https://docs.lovable.dev/integrations/replicate.md)
- [Apify SDK for Python](https://docs.apify.com/sdk/python/docs/overview.md)
- [FastF1 documentation](https://www.mintlify.com/theOehrly/Fast-F1/introduction)
- [Jolpica F1 API](https://github.com/jolpica/jolpica-f1)
- [OpenF1 API](https://github.com/br-g/openf1)
