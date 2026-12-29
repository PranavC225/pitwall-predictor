import type { ReplayRace } from "./replay";
import {
  labRun,
  simulatePastRace,
  strategyGains,
  type LabParams,
  type SimulationInputs,
} from "./simulate-core";

export type SimulationJob =
  | { inputs: SimulationInputs; params: LabParams }
  | { inputs: SimulationInputs; params: LabParams; compare: string[] } // driver codes
  | { pastRace: ReplayRace };

function result(job: SimulationJob) {
  if ("pastRace" in job) return simulatePastRace(job.pastRace);
  if ("compare" in job) return strategyGains(job.inputs, job.params, job.compare);
  return labRun(job.inputs, job.params);
}

// The strategy lab's what-ifs and the replay's simulated races, off the page's main thread (use-simulate.ts).
self.onmessage = ({ data }: MessageEvent<SimulationJob>) => {
  self.postMessage(result(data));
};
