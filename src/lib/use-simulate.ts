import type { DriverLite, RaceDetail } from "./queries";
import type { SimSettings } from "./sim-engine";
import {
  simulationInputs,
  type SimParams,
  type SimResult,
  type SimulationInputs,
} from "./simulate-core";

/** The lab's what-if inputs from the race page's data: what simulateRace reads for the public API. */
export function raceSimulationInputs(
  detail: RaceDetail,
  drivers: DriverLite[],
  stage: string,
  settings: SimSettings | null,
): SimulationInputs {
  return simulationInputs({
    raceId: detail.race.id,
    stage,
    preds: detail.predictions.filter((p) => p.stage === stage && p.variant === "base"),
    drivers,
    weather: detail.weather,
    circuitRainBase: detail.race.circuit.rain_prob_base,
    settings,
  });
}

/** One what-if in a Web Worker, in both builds: seconds of simulation stay off the page and off the server. */
export function simulateInWorker(
  inputs: SimulationInputs,
  params: SimParams,
): Promise<SimResult[]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<SimResult[]>) => {
      worker.terminate();
      resolve(e.data);
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message));
    };
    worker.postMessage({ inputs, params });
  });
}
