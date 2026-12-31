// What scripts/weekend/auto.sh has to do now: which race-weekend job, for which round.
import type { RoundTimes } from "./schedule";

/** In the order one round's jobs are done. All but practice and news are named after the file they store. */
const JOBS = ["race_week", "practice", "post_quali", "weather", "news", "results"] as const;
export type Job = (typeof JOBS)[number];

const HOUR = 3_600_000;
/** Race week is Monday to Sunday: the race before, a week earlier at the closest, has been driven. */
const RACE_WEEK_STARTS = 6 * 24 * HOUR;
/** From a session's start until its data is worth asking for. It can come later: the job then says "not out yet". */
// The first practice and the day's other session: Practice 2, or Sprint Qualifying on a sprint weekend.
const PRACTICE_DAY_TAKES = 6 * HOUR;
const QUALIFYING_TAKES = 2 * HOUR;
const RACE_TAKES = 3 * HOUR;
/** The last look at the grid before the race: a penalty can change it until the start. */
const LAST_LOOK = 3 * HOUR;
/** The stewards can change a result after the race; three days later that is over. */
const RESULT_CAN_CHANGE = 72 * HOUR;
/** How long a forecast, the news and a fresh result count as new. Odds follow the sessions instead. */
const AGAIN = 12 * HOUR;

export type DueInput = {
  rounds: RoundTimes[];
  stored: (job: Job, round: number) => boolean;
  lastRun: (job: Job, round: number) => Date | undefined;
  now: Date;
};

export function due({ rounds, stored, lastRun, now: at }: DueInput): { job: Job; round: number }[] {
  const now = at.getTime();
  const inOrder = [...rounds].sort((a, b) => a.round - b.round);
  return inOrder.flatMap((times, i) => {
    const { round } = times;
    const race = Date.parse(times.race);
    const qualifying = Date.parse(times.qualifying);
    const before = inOrder[i - 1];
    const last = (job: Job) => lastRun(job, round)?.getTime() ?? -Infinity;
    const old = (job: Job) => now - last(job) >= AGAIN;
    /** `time` has passed and the job has not started since. */
    const newSince = (job: Job, time: number) => now >= time && last(job) < time;
    const raceWeek = now >= race - RACE_WEEK_STARTS && now < race;

    const isDue: Record<Job, boolean> = {
      race_week:
        raceWeek && (!before || stored("results", before.round)) && !stored("race_week", round),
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
      news: raceWeek && old("news"),
      // Missing results stay due: the next round's odds and the scores need them.
      results:
        now >= race + RACE_TAKES &&
        (!stored("results", round) || (now < race + RESULT_CAN_CHANGE && old("results"))),
    };
    return JOBS.filter((job) => isDue[job]).map((job) => ({ job, round }));
  });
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
