/** The title and description of every page. The routes show them, and the static build writes them into each page's
 * file (src/lib/page-files.ts), so this module has no React and no import.meta.env. */
export interface PageMeta {
  title: string;
  description: string;
}

const page = (subject: string, description: string): PageMeta => ({
  title: `${subject} — Pitwall 2027`,
  description,
});

export const SEASON_META = page(
  "2027 season calendar",
  "All 24 rounds of the 2027 Formula 1 season with sprint weekends, each race's three most likely winners and each driver's expected wins and podiums.",
);
export const SCOREBOARD_META = page(
  "Scoreboard",
  "Brier scores per race and prediction stage for the Pitwall model, its news-adjusted version, the championship-order and grid baselines and the bookmakers, scored on real results only.",
);
export const NEWS_META = page(
  "News",
  "Team-by-team Formula 1 news: upgrades, reliability updates, staff changes and rumours, with sources and clearly labelled sample items.",
);
export const REPLAY_META = page(
  "Race replay",
  "Watch any race since 2023 again on its circuit outline, with safety cars, red flags and pit stops, and compare it with the simulator's version.",
);
export const QUALIFYING_META = page(
  "Qualifying comparison",
  "Compare two drivers' fastest qualifying laps from 2023 on: speed, throttle and brake over the lap, with both cars on the circuit outline.",
);
/** /race/ opens the next race, which only the browser knows. */
export const NEXT_RACE_META = page(
  "Next race odds",
  "Win and podium probabilities for every driver at the next race of the 2027 Formula 1 season, with the factors behind them and the weekend weather.",
);

/** The lab names its race once the page knows which one it is. */
export const labMeta = (race?: string) =>
  page(
    race ? `${race} strategy lab` : "Strategy lab",
    "Set pit strategies, rain and safety-car chances for any 2027 race and watch the win and podium odds move.",
  );

export const raceMeta = (name: string) =>
  page(
    `${name} 2027 odds`,
    `Win and podium probabilities for every driver at the 2027 ${name}, by prediction stage, with the factors behind them and the weekend weather.`,
  );

export const driverMeta = (name: string, team: string) =>
  page(
    name,
    `${name} (${team}) in 2027: latest win and podium odds for every race and the factors that most often drive them.`,
  );

export const teamMeta = (name: string, drivers: string[]) =>
  page(
    name,
    `${name} in 2027: ${drivers.join(" and ")} side by side, with the latest win and podium odds for every race.`,
  );

/** A route's head() tags. */
export const metaTags = ({ title, description }: PageMeta) => [
  { title },
  { name: "description", content: description },
  { property: "og:title", content: title },
  { property: "og:description", content: description },
  { property: "og:type", content: "website" },
  { name: "twitter:card", content: "summary_large_image" },
];
