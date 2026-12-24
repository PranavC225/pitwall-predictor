import { z } from "zod";
import { COMPOUNDS, MAX_STOPS, type Stint } from "@/lib/sim-engine";
import { MAX_SIMS, RAIN_INTENSITIES, STRATEGIES } from "@/lib/simulate-core";

/** The numbers of simulated races the lab offers. */
export const N_SIMS = [1000, 2000, MAX_SIMS];

/** What the lab's controls are set to. A chance or lap that nobody set is null. */
export interface LabSetup {
  strategies: Record<string, string>;
  /** A car with its own plan runs that, whatever its strategy. */
  plans: Record<string, Stint[]>;
  rain: number | null;
  rainFrom: number | null;
  intensity: number;
  sc: number | null;
  scLap: number | null;
  nSims: number;
}

export const DEFAULT_SETUP: LabSetup = {
  strategies: {},
  plans: {},
  rain: null,
  rainFrom: null,
  intensity: 1,
  sc: null,
  scLap: null,
  nSims: 2000,
};

const optional = <T extends z.ZodType>(type: T) => type.optional().catch(undefined);
const percent = z.number().int().min(0).max(100);
const lap = z.number().int().positive();

/** The setup in the address. Only what differs from the default is there. */
export const labSetupSearch = z.object({
  /** Cars by driver code: `VER_undercut.NOR_0S-20M-40H`, the second with its own plan. */
  cars: optional(z.string()),
  rain: optional(percent),
  rainlap: optional(lap),
  intensity: optional(z.number().refine((v) => RAIN_INTENSITIES.some((r) => r.value === v))),
  sc: optional(percent),
  sclap: optional(lap),
  sims: optional(z.number().refine((v) => N_SIMS.includes(v))),
});
export type LabSetupSearch = z.infer<typeof labSetupSearch>;

const compoundOf = (letter: string) => COMPOUNDS.find((c) => c.startsWith(letter));

/** `0S-20H`: the lap each stint starts on and its tyre. Null for a plan with a lap missing. */
function writePlan(plan: Stint[]): string | null {
  if (!plan.every(([from]) => Number.isInteger(from) && from >= 0)) return null;
  return plan.map(([from, compound]) => `${from}${compound[0]}`).join("-");
}

function readPlan(text: string): Stint[] | null {
  if (!/^0[A-Z](-\d+[A-Z])*$/.test(text)) return null;
  const plan: Stint[] = [];
  for (const stint of text.split("-")) {
    const compound = compoundOf(stint.slice(-1));
    if (!compound) return null;
    plan.push([Number(stint.slice(0, -1)), compound]);
  }
  return plan.length <= MAX_STOPS + 1 ? plan : null;
}

/** The address for a setup. What it cannot hold, such as a lap still being typed, is left out. */
export function writeSetup(setup: LabSetup): LabSetupSearch {
  const cars = [...new Set([...Object.keys(setup.strategies), ...Object.keys(setup.plans)])]
    .sort()
    .flatMap((code) => {
      const plan = setup.plans[code];
      const value = plan ? writePlan(plan) : setup.strategies[code];
      return value && value !== "standard" ? [`${code}_${value}`] : [];
    });
  // Through the schema, so that what is written is what will be read.
  const search = labSetupSearch.parse({
    cars: cars.join(".") || undefined,
    rain: setup.rain ?? undefined,
    rainlap: setup.rainFrom ?? undefined,
    intensity: setup.intensity === DEFAULT_SETUP.intensity ? undefined : setup.intensity,
    sc: setup.sc ?? undefined,
    sclap: setup.scLap ?? undefined,
    sims: setup.nSims === DEFAULT_SETUP.nSims ? undefined : setup.nSims,
  });
  return Object.fromEntries(Object.entries(search).filter(([, value]) => value !== undefined));
}

/** The setup an address asks for, for these drivers. Anything the lab does not know is ignored. */
export function readSetup(search: LabSetupSearch, codes: string[]): LabSetup {
  const strategies: LabSetup["strategies"] = {};
  const plans: LabSetup["plans"] = {};
  for (const car of search.cars?.split(".") ?? []) {
    // The strategies' names have underscores too, so only the first one separates.
    const at = car.indexOf("_");
    const code = car.slice(0, at);
    const value = car.slice(at + 1);
    if (at < 0 || !codes.includes(code)) continue;
    const plan = readPlan(value);
    if (plan) plans[code] = plan;
    else if (value !== "standard" && STRATEGIES.some((s) => s.id === value))
      strategies[code] = value;
  }
  return {
    strategies,
    plans,
    rain: search.rain ?? null,
    rainFrom: search.rainlap ?? null,
    intensity: search.intensity ?? DEFAULT_SETUP.intensity,
    sc: search.sc ?? null,
    scLap: search.sclap ?? null,
    nSims: search.sims ?? DEFAULT_SETUP.nSims,
  };
}

/** Two setups are the same when these texts are. */
export const setupText = (search: LabSetupSearch) => JSON.stringify(search);
