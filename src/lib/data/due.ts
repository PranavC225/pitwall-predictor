// What scripts/weekend/auto.sh has to do now: which race-weekend job, for which round.
import type { RoundTimes } from "./schedule";

/** In the order one round's jobs are done. All but news are named after the file they store. */
const JOBS = ["race_week", "post_quali", "weather", "news", "results"] as const;
export type Job = (typeof JOBS)[number];

const HOUR = 3_600_000;
/** Race week is Monday to Sunday: the race before, a week earlier at the closest, has been driven. */
const RACE_WEEK_STARTS = 6 * 24 * HOUR;
/** From a session's start until its data is worth asking for. It can come later: the job then says "not out yet". */
const QUALIFYING_TAKES = 2 * HOUR;
const RACE_TAKES = 3 * HOUR;
/** The stewards can change a result after the race; three days later that is over. */
const RESULT_CAN_CHANGE = 72 * HOUR;
/** How long what is stored counts as new. */
const AGAIN: Record<Job, number> = {
  race_week: 24 * HOUR,
  // A penalty can change the grid until the start.
  post_quali: 3 * HOUR,
  weather: 12 * HOUR,
  news: 12 * HOUR,
  results: 12 * HOUR,
};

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
    const old = (job: Job) => now - (lastRun(job, round)?.getTime() ?? -Infinity) >= AGAIN[job];
    const raceWeek = now >= race - RACE_WEEK_STARTS && now < race;

    const isDue: Record<Job, boolean> = {
      race_week:
        raceWeek &&
        (!before || stored("results", before.round)) &&
        (!stored("race_week", round) || (now < qualifying && old("race_week"))),
      post_quali: raceWeek && now >= qualifying + QUALIFYING_TAKES && old("post_quali"),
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
