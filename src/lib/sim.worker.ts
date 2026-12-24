import type { ReplayRace } from "./replay";
import { labRun, simulatePastRace, type LabParams, type SimulationInputs } from "./simulate-core";

export type SimulationJob =
  { inputs: SimulationInputs; params: LabParams } | { pastRace: ReplayRace };

// The strategy lab's what-ifs and the replay's simulated races, off the page's main thread (use-simulate.ts).
self.onmessage = ({ data }: MessageEvent<SimulationJob>) => {
  self.postMessage(
    "pastRace" in data ? simulatePastRace(data.pastRace) : labRun(data.inputs, data.params),
  );
};
