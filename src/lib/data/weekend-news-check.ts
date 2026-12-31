// Asks the news model about one made-up story, so that a wrong key or model name shows on the day it is entered and
// not on a race weekend (docs/RUNBOOK.md).
import type { NewsCar } from "../news-gains";
import { collectNews, type classifier } from "./weekend-news";

const TEAMS: [name: string, drivers: [code: string, name: string][]][] = [
  [
    "Ferrari",
    [
      ["LEC", "Charles Leclerc"],
      ["HAM", "Lewis Hamilton"],
    ],
  ],
  [
    "McLaren",
    [
      ["NOR", "Lando Norris"],
      ["PIA", "Oscar Piastri"],
    ],
  ],
  [
    "Mercedes",
    [
      ["RUS", "George Russell"],
      ["ANT", "Kimi Antonelli"],
    ],
  ],
];
const FIELD: NewsCar[] = TEAMS.flatMap(([team, drivers]) =>
  drivers.map(([code, name]) => ({ id: code, code, name, team_id: team, team })),
);
const NOW = new Date("2027-03-05T12:00:00Z");
const STORY = {
  title: "Leclerc gets a ten-place grid penalty for the test race",
  url: "https://example.com/made-up-story",
  snippet:
    "The stewards confirmed that Ferrari's Charles Leclerc drops ten places on Sunday's grid for a new gearbox. " +
    "Lando Norris and George Russell, his closest rivals in practice, move up.",
  date: NOW.toISOString(),
};

/** What the model made of the story, in a few words. Throws when a race weekend could not use its answer. */
export async function checkAsk(ask: ReturnType<typeof classifier>): Promise<string> {
  const { rows } = await collectNews({
    race: {
      id: "check",
      name: "Test race",
      circuit: "Test circuit",
      race_date: "2027-03-07",
      qualifying: "2027-03-06T16:00:00Z",
    },
    teams: TEAMS.slice(0, 1).map(([name]) => ({
      id: name,
      name,
      drivers: FIELD.filter((c) => c.team === name),
    })),
    stories: [STORY],
    stored: [],
    now: NOW,
    ask,
    warn: () => {},
    field: FIELD,
  });
  const [row] = rows;
  if (!row) throw new Error("the language model gave no usable answer about the made-up story");
  if (row.direction !== "down")
    throw new Error("the language model did not take a grid penalty for bad news");
  if (!row.helps) throw new Error("the language model did not say who gains from a grid penalty");
  return (
    `${row.type}, ${row.size}, ${row.direction} for ${row.driver_id ?? row.team_id}; ` +
    `helps ${row.helps.map((h) => h.driver_id ?? h.team_id).join(", ")}`
  );
}
