import { whatIf, type SimParams, type SimulationInputs } from "./simulate-core";

// The strategy lab's what-ifs, off the page's main thread (use-simulate.ts).
self.onmessage = (e: MessageEvent<{ inputs: SimulationInputs; params: SimParams }>) => {
  self.postMessage(whatIf(e.data.inputs, e.data.params));
};
