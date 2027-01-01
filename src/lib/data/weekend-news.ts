// One round's news for the static site: the feeds' stories, labelled by a language model behind any service that
// speaks the OpenAI chat API. The prompt and the checks of the answer are the app's own.
import { z } from "zod";
import { STAGES } from "@/lib/model";
import {
  aiNewsItemOrStaff,
  buildNewsRows,
  httpUrl,
  skipExistingNews,
  type NewsEventInsert,
  type SearchResult,
} from "@/lib/news-core";
import { gainsNotTwice, newsHelps, type NewsCar, type NewsHelp } from "@/lib/news-gains";
import {
  NEWS_INSTRUCTIONS,
  NEWS_INSTRUCTIONS_STATIC,
  newsInput,
  newsSchema,
  type NewsRace,
  type NewsTeam,
} from "@/lib/news-prompt";
import { storiesAbout } from "./news-feeds";

/** A story the model was asked about and gave no answer for. One with an unusable answer is asked about again. */
type LeftOut = { team_id: string; source_url: string };
/** With the field of the race it also asks who gains from bad news, and for staff news. */
type Ask = (
  team: NewsTeam,
  race: NewsRace,
  stories: SearchResult[],
  field?: NewsCar[],
) => Promise<unknown[]>;
/** A news row of the static site. The Lovable app's table has no column for who gains. */
export type WeekendNewsRow = NewsEventInsert & { helps?: NewsHelp[] | undefined };

/** The cars of a race for the news question, from the best to the worst chance in its latest base odds. */
export function fieldInOrder(
  tables: {
    teams: { id: string; name: string }[];
    drivers: {
      id: string;
      code: string;
      name: string;
      team_id: string | null;
      is_reserve: boolean;
    }[];
    predictions: {
      race_id: string;
      driver_id: string;
      variant: string;
      stage: string;
      p_win: number;
      p_podium: number;
    }[];
  },
  raceId: string,
): NewsCar[] {
  const base = tables.predictions.filter((p) => p.race_id === raceId && p.variant === "base");
  const stage = STAGES.filter((s) => base.some((p) => p.stage === s)).at(-1);
  const odds = new Map(base.filter((p) => p.stage === stage).map((p) => [p.driver_id, p]));
  const teams = new Map(tables.teams.map((t) => [t.id, t.name]));
  return tables.drivers
    .flatMap(({ id, code, name, team_id, is_reserve }) => {
      const team = team_id === null ? undefined : teams.get(team_id);
      return is_reserve || team_id === null || team === undefined
        ? []
        : [{ id, code, name, team_id, team }];
    })
    .sort((a, b) => {
      const [x, y] = [odds.get(a.id), odds.get(b.id)];
      if (!x || !y) return Number(!x) - Number(!y);
      return y.p_win - x.p_win || y.p_podium - x.p_podium;
    });
}

/** Free plans take some 8,000 tokens a minute, and refuse a longer question however long one waits. */
const QUESTION = 12_000;
function parts(stories: SearchResult[]): SearchResult[][] {
  const made: SearchResult[][] = [];
  let left = 0;
  for (const s of stories) {
    const size = JSON.stringify(s).length + 1;
    if (size > left) {
      made.push([]);
      left = QUESTION - 2;
    }
    made.at(-1)?.push(s);
    left -= size;
  }
  return made;
}

/**
 * Asks about each team's stories, some at a time, and makes rows of the answers. A story is asked about once per team:
 * `stored` is what all rounds have, kept or left out. One question that fails is a warning, and its stories are asked
 * about again next time; when all fail it is an error, so nothing is stored.
 */
export async function collectNews(input: {
  race: NewsRace & { id: string; qualifying: string };
  teams: { id: string; name: string; drivers: { id: string; code: string; name: string }[] }[];
  stories: SearchResult[];
  stored: { team_id: string | null; source_url: string | null }[];
  now: Date;
  ask: Ask;
  warn: (message: string) => void;
  /** All cars of the race. With them a row of bad news also says who gains from it. */
  field?: NewsCar[];
}): Promise<{ rows: WeekendNewsRow[]; left_out: LeftOut[] }> {
  const race = {
    name: input.race.name,
    circuit: input.race.circuit,
    race_date: input.race.race_date,
  };
  // The race-week odds are scored too, so nothing that came out later may change them.
  const stage =
    input.now.getTime() < Date.parse(input.race.qualifying) ? "race_week" : "post_quali";
  const rows: WeekendNewsRow[] = [];
  const left_out: LeftOut[] = [];
  const failed: string[] = [];
  let asked = 0;
  for (const { id, name, drivers } of input.teams) {
    const team = { name, drivers: drivers.map((d) => ({ code: d.code, name: d.name })) };
    const about = storiesAbout(team, input.stories).map((s) => ({
      ...s,
      team_id: id,
      source_url: s.url,
    }));
    const fresh = skipExistingNews(about, input.stored).fresh.map(
      ({ title, url, snippet, date }) => ({ title, url, snippet, date }),
    );
    for (const results of parts(fresh)) {
      asked += 1;
      try {
        const answers = await input.ask(team, race, results, input.field);
        const items = answers.filter((item) => !namesStranger(item, drivers));
        const made = buildNewsRows({
          raceId: input.race.id,
          teamId: id,
          drivers,
          results,
          items,
          now: input.now.toISOString(),
          stage,
          staff: input.field !== undefined,
        });
        const dropped = answers.length - items.length + made.dropped;
        if (dropped > 0) input.warn(`${name}: ${dropped} unusable answers dropped`);
        for (const row of made.rows) {
          const answer = items.find(
            (i) => citedUrl(i) === row.source_url && aiNewsItemOrStaff.safeParse(i).success,
          );
          const helps = input.field ? newsHelps(answer, row, input.field) : [];
          rows.push(helps.length > 0 ? { ...row, helps } : row);
        }
        const cited = new Set(answers.map(citedUrl));
        for (const { url } of results)
          if (!cited.has(httpUrl(url))) left_out.push({ team_id: id, source_url: url });
      } catch (e) {
        failed.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
        input.warn(failed.at(-1) ?? name);
      }
    }
  }
  if (asked > 0 && failed.length === asked)
    throw new Error(`no team's news could be labelled; the last: ${failed.at(-1)}`);
  return {
    rows: rows.map((made) => {
      const { helps: _, ...row } = made;
      const helps = gainsNotTwice(made, rows);
      return helps.length > 0 ? { ...row, helps } : row;
    }),
    left_out,
  };
}

/** The story an answer is about, also when the answer itself cannot be used. */
function citedUrl(item: unknown): string | null {
  const url =
    typeof item === "object" && item !== null && "source_url" in item ? item.source_url : null;
  return typeof url === "string" ? httpUrl(url) : null;
}

/** buildNewsRows takes a driver it does not know for none, which makes the story one about the whole team. */
function namesStranger(item: unknown, drivers: { code: string }[]): boolean {
  const code =
    typeof item === "object" && item !== null && "driver_code" in item ? item.driver_code : null;
  return typeof code === "string" && !drivers.some((d) => d.code === code);
}

export type NewsConfig = { url: string; model: string; key: string };

const SETTINGS = {
  url: "NEWS_LLM_BASE_URL",
  model: "NEWS_LLM_MODEL",
  key: "NEWS_LLM_API_KEY",
} as const;

export function newsConfig(
  env: Record<string, string | undefined>,
): NewsConfig | { problem: string } {
  const value = (name: string) => env[name]?.trim() ?? "";
  const missing = Object.values(SETTINGS).filter((name) => !value(name));
  if (missing.length > 0) return { problem: `${missing.join(", ")} not set` };
  // fetch refuses such a key with a message that has the key in it.
  if (!/^[\x21-\x7e]+$/.test(value(SETTINGS.key)))
    return {
      problem: `${SETTINGS.key} has a space in it, or a character that is not plain ASCII`,
    };
  return {
    url: value(SETTINGS.url).replace(/\/+$/, ""),
    model: value(SETTINGS.model),
    key: value(SETTINGS.key),
  };
}

const reply = z.object({
  choices: z.array(z.object({ message: z.object({ content: z.string() }) })).min(1),
});
const labelled = z.object({ items: z.array(z.unknown()) });

const TRIES = 5;
/** Free plans count the words of each minute, so a wait past a minute and a half would not help. */
const LONGEST_WAIT_S = 90;

const sleep = (seconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, seconds * 1000));

/** Asks the model to label one team's stories. Too many questions, or a busy service: waits and asks again. */
export function classifier(
  config: NewsConfig,
  http: (url: string, init: RequestInit) => Promise<Response> = fetch,
  wait: (seconds: number) => Promise<void> = sleep,
): Ask {
  // Some services, and fetch itself, repeat the key in what they say about it.
  const hideKey = (text: string) => text.replaceAll(config.key, "***");
  return async (team, race, stories, field) => {
    const body = JSON.stringify({
      model: config.model,
      messages: [
        { role: "system", content: field ? NEWS_INSTRUCTIONS_STATIC : NEWS_INSTRUCTIONS },
        { role: "user", content: newsInput(team, race, stories, field) },
      ],
      response_format: {
        type: "json_schema",
        json_schema: { name: "team_news", strict: true, schema: newsSchema(team, field) },
      },
    });
    for (let attempt = 1; ; attempt++) {
      const res = await http(`${config.url}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${config.key}`, "Content-Type": "application/json" },
        body,
        signal: AbortSignal.timeout(120_000),
      }).catch((e: unknown) => {
        throw new Error(hideKey(e instanceof Error ? e.message : String(e)));
      });
      if (res.ok) return items(await res.text());
      if ((res.status === 429 || res.status >= 500) && attempt < TRIES) {
        const asked = Number(res.headers.get("retry-after") ?? NaN);
        await wait(Math.min(asked > 0 ? asked : 5 * 2 ** (attempt - 1), LONGEST_WAIT_S));
        continue;
      }
      const why = hideKey(await res.text()).replace(/\s+/g, " ");
      throw new Error(`HTTP ${res.status} from the language model: ${why.slice(0, 200)}`);
    }
  };
}

function items(text: string): unknown[] {
  try {
    const content = reply.parse(JSON.parse(text)).choices[0]?.message.content ?? "";
    return labelled.parse(JSON.parse(content)).items;
  } catch {
    throw new Error("the language model's answer could not be read");
  }
}
