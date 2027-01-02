// What scripts/weekend/auto.sh has to do now: which race-weekend job, for which round.
import type { RoundTimes } from "./schedule";

/** In the order one round's jobs are done. All but practice and news are named after the file they store. */
const JOBS = ["race_week", "practice", "post_quali", "weather", "news", "results"] as const;
/** Each round's files for the qualifying and the replay page. They take long and no odds need them: done last. */
const PAGE_JOBS = ["quali_laps", "replay"] as const;
/** outlook is the odds of all later races after a round's result: one job, with that round's number. */
export type Job = (typeof JOBS)[number] | (typeof PAGE_JOBS)[number] | "outlook";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Race week is Monday to Sunday: the race before, a week earlier at the closest, has been driven. */
const RACE_WEEK_STARTS = 6 * DAY;
/** From a session's start until its data is worth asking for. It can come later: the job then says "not out yet". */
// The first practice and the day's other session: Practice 2, or Sprint Qualifying on a sprint weekend.
const PRACTICE_DAY_TAKES = 6 * HOUR;
const QUALIFYING_TAKES = 2 * HOUR;
const RACE_TAKES = 3 * HOUR;
/** The last look at the grid before the race: a penalty can change it until the start. */
const LAST_LOOK = 3 * HOUR;
/** The stewards can change a result after the race; three days later that is over. */
const RESULT_CAN_CHANGE = 72 * HOUR;
/** How long a forecast, race week's news and a fresh result count as new. Odds follow the sessions instead. */
const AGAIN = 12 * HOUR;
/** The page files are last made this long after the race: by then the last look at its result is over. */
const PAGES_END = RESULT_CAN_CHANGE + AGAIN;
/** A session's job that is not done, as its data was not out or it failed, is tried again this much later. */
const TRY_AGAIN = HOUR / 2;
/** The latest that is done after a race's start: a cancelled one never gets a result. */
const WAIT_ENDS = 12 * HOUR;
/** Sessions start at a multiple of this, on the clock. */
const LOOK_STEP = HOUR / 12;
/** Before race week the next race's news is due once a day, from this hour in Stockholm on. */
const DAILY_NEWS_HOUR = 6;
const stockholmHour = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Stockholm",
  hour: "2-digit",
  hourCycle: "h23",
});
/**
 * How many races of the season must have a result before the later races get new odds. After one or two, over 2023 to
 * 2025, those odds gained little on wins and were worse on podiums than the season-start ones, and one bad race moved
 * them far (docs/work/PRA-62-later-races.md, Backtest).
 */
const RACES_BEFORE_OUTLOOK = 3;

export type DueInput = {
  rounds: RoundTimes[];
  /**
   * The job's file is stored. For an outlook: one made from the results that are stored now. For a page's file: the
   * page's index has the round, shown or left out.
   */
  stored: (job: Job, round: number) => boolean;
  lastRun: (job: Job, round: number) => Date | undefined;
  now: Date;
};

const withResult = ({ rounds, stored }: Pick<DueInput, "rounds" | "stored">): number[] =>
  rounds.map(({ round }) => round).filter((round) => stored("results", round));

const byRound = (rounds: RoundTimes[]): RoundTimes[] =>
  [...rounds].sort((a, b) => a.round - b.round);

/**
 * The races whose missing result the next race's race_week odds wait for. They do not wait for ever: a result that is
 * missing when the stewards can no longer change it may never come, such as a cancelled race's. Nor do they wait for a
 * race that was moved to after the next one.
 */
export const awaitedResults = ({ rounds, stored, now }: Omit<DueInput, "lastRun">): number[] =>
  byRound(rounds)
    .filter(({ round, race }, i, inOrder) => {
      const next = inOrder[i + 1];
      const start = Date.parse(race);
      return (
        next !== undefined &&
        start < Date.parse(next.race) &&
        now.getTime() < start + RESULT_CAN_CHANGE &&
        !stored("results", round)
      );
    })
    .map(({ round }) => round);

/**
 * The start of a race's race week, 00:00 UTC on its Monday. The app calls race_week odds made from then on "Race week"
 * and earlier ones "After round N" (src/lib/format.ts).
 */
export const raceWeekMonday = (race: string): number =>
  Math.floor((Date.parse(race) - RACE_WEEK_STARTS) / DAY) * DAY;

/**
 * The races after the latest one with a result that need new odds because of it, once enough races have one. A race gets none from the Monday of
 * its race week on: its race-week odds come that day, and the app tells the two apart by the day they were made.
 */
export const outlookRounds = ({ rounds, stored, now }: Omit<DueInput, "lastRun">): number[] => {
  const raced = withResult({ rounds, stored });
  if (raced.length < RACES_BEFORE_OUTLOOK) return [];
  const latest = Math.max(...raced);
  return rounds
    .filter(
      ({ round, race }) =>
        round > latest &&
        now.getTime() < raceWeekMonday(race) &&
        !stored("race_week", round) &&
        !stored("outlook", round),
    )
    .map(({ round }) => round);
};

/** The latest time the clocks in Stockholm showed the hour of the daily news, in summer and winter time alike. */
function latestNewsHour(now: number): number {
  let hour = Math.floor(now / HOUR) * HOUR;
  while (Number(stockholmHour.format(hour)) !== DAILY_NEWS_HOUR) hour -= HOUR;
  return hour;
}

function pagesDue({ rounds, stored, lastRun, now }: DueInput): { job: Job; round: number }[] {
  return byRound(rounds).flatMap(({ round, race, qualifying }) => {
    if (now.getTime() >= Date.parse(race) + PAGES_END) return [];
    const last = (job: Job) => lastRun(job, round)?.getTime() ?? -Infinity;
    const isDue: Record<(typeof PAGE_JOBS)[number], boolean> = {
      quali_laps:
        now.getTime() >= Date.parse(qualifying) + QUALIFYING_TAKES && !stored("quali_laps", round),
      // The stewards may have changed the result since the replay was made.
      replay:
        stored("results", round) && (!stored("replay", round) || last("replay") < last("results")),
    };
    return PAGE_JOBS.filter((job) => isDue[job]).map((job) => ({ job, round }));
  });
}

export function due(input: DueInput): { job: Job; round: number }[] {
  const { rounds, stored, lastRun } = input;
  const now = input.now.getTime();
  const inOrder = byRound(rounds);
  const awaited = awaitedResults(input);
  // Of any round: the evening after a race, the next one's news waits for the morning.
  const newsToday = rounds.some(
    ({ round }) => (lastRun("news", round)?.getTime() ?? -Infinity) >= latestNewsHour(now),
  );
  const jobs = inOrder.flatMap((times, i): { job: Job; round: number }[] => {
    const { round } = times;
    const race = Date.parse(times.race);
    const qualifying = Date.parse(times.qualifying);
    const before = inOrder[i - 1];
    const last = (job: Job) => lastRun(job, round)?.getTime() ?? -Infinity;
    const old = (job: Job) => now - last(job) >= AGAIN;
    /** `time` has passed and the job has not started since. */
    const newSince = (job: Job, time: number) => now >= time && last(job) < time;
    const raceWeek = now >= race - RACE_WEEK_STARTS && now < race;
    const nextRace = now < race && (!before || now >= Date.parse(before.race));

    const isDue: Record<(typeof JOBS)[number], boolean> = {
      race_week:
        raceWeek && !(before && awaited.includes(before.round)) && !stored("race_week", round),
      practice:
        raceWeek &&
        now < qualifying &&
        stored("race_week", round) &&
        newSince("practice", Date.parse(times.practice) + PRACTICE_DAY_TAKES),
      post_quali:
        raceWeek &&
        (newSince("post_quali", qualifying + QUALIFYING_TAKES) ||
          newSince("post_quali", race - LAST_LOOK)),
      weather: raceWeek && old("weather"),
      news: raceWeek ? old("news") : nextRace && !newsToday,
      // Missing results stay due: the scores and the odds for later rounds need them, however late.
      results:
        now >= race + RACE_TAKES &&
        (!stored("results", round) || (now < race + RESULT_CAN_CHANGE && old("results"))),
    };
    return JOBS.filter((job) => isDue[job]).map((job) => ({ job, round }));
  });
  // Last: a race weekend's own jobs are more urgent.
  if (outlookRounds(input).length > 0)
    jobs.push({ job: "outlook", round: Math.max(...withResult({ rounds, stored })) });
  return [...jobs, ...pagesDue(input)];
}

/** The rounds that start before long and have no post_quali odds. */
export const withoutOdds = ({ rounds, stored, now }: Omit<DueInput, "lastRun">): number[] =>
  rounds
    .filter(({ round, race }) => {
      const start = Date.parse(race);
      return (
        start - LAST_LOOK <= now.getTime() && now.getTime() < start && !stored("post_quali", round)
      );
    })
    .map(({ round }) => round);

/**
 * The runs auto.sh wrote down, one "<time> <job> <round>" per line. A line it was stopped in the middle of is no run,
 * and neither is one later than `now`: a rehearsal made it.
 */
export function parseRuns(text: string, now: Date): DueInput["lastRun"] {
  const last = new Map<string, number>();
  for (const line of text.split("\n")) {
    const [, time = "", run = ""] = /^(\S+) (\S+ \d+)$/.exec(line) ?? [];
    const at = Date.parse(time);
    if (at <= now.getTime() && at > (last.get(run) ?? -Infinity)) last.set(run, at);
  }
  return (job, round) => {
    const at = last.get(`${job} ${round}`);
    return at === undefined ? undefined : new Date(at);
  };
}

/**
 * When the next odds or result that follow a session are due, in the day from now on: GitHub starts the hourly runs
 * hours late, so a run waits for this time and then starts another one (scripts/weekend/ci.sh). Nothing else is worth
 * waiting for. What is due now has just been tried: it is due again a little later. The practice odds count also while
 * the race-week odds, which they need, are missing: the run that waits for them makes those first.
 */
export function nextLook(input: DueInput): Date | undefined {
  const races = new Map(input.rounds.map(({ round, race }) => [round, Date.parse(race)]));
  const stored: DueInput["stored"] = (job, round) =>
    job === "race_week" || input.stored(job, round);
  const isDue = (at: number) =>
    due({ ...input, stored, now: new Date(at) }).some(
      ({ job, round }) =>
        at < races.get(round)! + WAIT_ENDS &&
        (job === "practice" ||
          job === "post_quali" ||
          (job === "results" && !input.stored(job, round))),
    );
  const now = input.now.getTime();
  let at = isDue(now) ? now + TRY_AGAIN : now;
  while (!isDue(at)) {
    at = (Math.floor(at / LOOK_STEP) + 1) * LOOK_STEP;
    if (at > now + DAY) return undefined;
  }
  return new Date(at);
}
