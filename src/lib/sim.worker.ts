import { labRun, type LabParams, type SimulationInputs } from "./simulate-core";

// The strategy lab's what-ifs, off the page's main thread (use-simulate.ts).
self.onmessage = (e: MessageEvent<{ inputs: SimulationInputs; params: LabParams }>) => {
  self.postMessage(labRun(e.data.inputs, e.data.params));
};
