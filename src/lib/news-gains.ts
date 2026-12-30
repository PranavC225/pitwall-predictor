// Who gains when a rival is in trouble. The model that labels the news names them, on the story that is bad news; the
// checks here and the assumed share in model.ts decide what that is worth. Only the static site's news has this.
import { z } from "zod";
import { NEWS_GAIN_SHARE, NEWS_SIZES, NEWS_SIZE_VALUE, type NewsSize, type Stage } from "./model";

/** A car of the field the model picks from. */
export type NewsCar = { id: string; code: string; name: string; team_id: string; team: string };

/** One who gains: a driver, or both cars of a team when driver_id is null. */
export type NewsHelp = { team_id: string; driver_id: string | null; size: string };

/** The most that may gain from one story. */
export const NEWS_HELPS_MAX = 3;

const listed = z.object({ helps: z.array(z.unknown()) });
const entry = z.object({ who: z.string(), size: z.enum(NEWS_SIZES) });

const smaller = (a: NewsSize, b: NewsSize): NewsSize =>
  NEWS_SIZE_VALUE[a] <= NEWS_SIZE_VALUE[b] ? a : b;

/**
 * The usable part of what a model said about who gains from one story. Only bad news helps others: never those the
 * story is about, nobody twice, and nobody by more than the story hurts.
 */
export function newsHelps(
  answer: unknown,
  row: { team_id: string; driver_id: string | null; direction: string; size: string },
  field: NewsCar[],
): NewsHelp[] {
  const said = listed.safeParse(answer);
  const most = z.enum(NEWS_SIZES).safeParse(row.size);
  if (row.direction !== "down" || !said.success || !most.success) return [];
  const taken = new Set(
    field
      .filter((c) => (row.driver_id ? c.id === row.driver_id : c.team_id === row.team_id))
      .map((c) => c.id),
  );
  const helps: NewsHelp[] = [];
  for (const raw of said.data.helps) {
    const one = entry.safeParse(raw);
    if (!one.success || helps.length === NEWS_HELPS_MAX) continue;
    const { who, size } = one.data;
    const driver = field.find((c) => c.code === who);
    const cars = driver ? [driver] : field.filter((c) => c.team === who);
    const [first] = cars;
    if (!first || cars.some((c) => taken.has(c.id))) continue;
    for (const c of cars) taken.add(c.id);
    helps.push({
      team_id: first.team_id,
      driver_id: driver ? driver.id : null,
      size: smaller(size, most.data),
    });
  }
  return helps;
}

/** The good news for others inside one story, as items of their own: what the odds count and the pages show. */
export function newsGains<
  T extends { id: string; confidence: number; helps?: NewsHelp[] | null | undefined },
>(item: T) {
  return (item.helps ?? []).map((gain, n) => ({
    ...item,
    ...gain,
    id: `${item.id}+${n}`,
    direction: "up",
    confidence: item.confidence * NEWS_GAIN_SHARE,
    helps: null,
  }));
}

/** After qualifying the odds start from the real grid, which has the grid penalties in it already. */
export const newsInGrid = (item: { type: string }, stage: Stage): boolean =>
  stage === "post_quali" && item.type === "penalty";
