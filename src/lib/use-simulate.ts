import type { DriverLite, RaceDetail } from "./queries";
import type { ReplayRace, SimulatedRace } from "./replay";
import type { SimSettings } from "./sim-engine";
import type { SimulationJob } from "./sim.worker";
import {
  simulationInputs,
  type LabParams,
  type LabResult,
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

/** One job in a Web Worker, in both builds: seconds of simulation stay off the page and off the server. */
function inWorker<T>(job: SimulationJob): Promise<T> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./sim.worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (e: MessageEvent<T>) => {
      worker.terminate();
      resolve(e.data);
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message));
    };
    worker.postMessage(job);
  });
}

export const simulateInWorker = (inputs: SimulationInputs, params: LabParams) =>
  inWorker<LabResult>({ inputs, params });

export const simulatePastInWorker = (pastRace: ReplayRace) =>
  inWorker<SimulatedRace | null>({ pastRace });
