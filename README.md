# Pitwall Predictor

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

This project was built with [Lovable](https://lovable.dev).

## Build with Lovable

Continue developing this project in the [Lovable editor](https://lovable.dev/projects/36a1d5f6-3ae4-4f25-8e31-646f4ac072d8).

- **Ship faster**: describe what you want to build and Lovable handles the code.
- **Stay in sync**: every change made in Lovable is committed straight to this repository.
- **Full ownership**: this code is yours. Push to `main` on GitHub and your changes sync back into Lovable, ready for your next prompt.

## Development

Prefer working locally? You need Node.js and npm — [install with nvm](https://github.com/nvm-sh/nvm#installing-and-updating).

```sh
git clone <this-repository-url>
cd <repository-name>
npm i
npm run dev
```
