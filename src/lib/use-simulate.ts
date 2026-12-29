import type { DriverLite, RaceDetail } from "./queries";
import type { ReplayRace, SimulatedRace } from "./replay";
import type { SimSettings } from "./sim-engine";
import type { SimulationJob } from "./sim.worker";
import {
  simulationInputs,
  type LabParams,
  type LabResult,
  type SimulationInputs,
  type StrategyGains,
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
function inWorker<T>(job: SimulationJob, signal?: AbortSignal): Promise<T> {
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
    signal?.addEventListener("abort", () => {
      worker.terminate();
      reject(signal.reason);
    });
    worker.postMessage(job);
  });
}

export const simulateInWorker = (inputs: SimulationInputs, params: LabParams) =>
  inWorker<LabResult>({ inputs, params });

/** Every driver's preset strategies compared, the drivers shared out over a few workers. All of them stop when the
 * signal aborts or one of them fails. */
export async function compareInWorkers(
  inputs: SimulationInputs,
  params: LabParams,
  signal: AbortSignal,
): Promise<StrategyGains[]> {
  signal.throwIfAborted();
  const codes = inputs.field.map((f) => f.code);
  const workers = Math.min(4, navigator.hardwareConcurrency || 2, codes.length);
  const stop = new AbortController();
  signal.addEventListener("abort", () => stop.abort(signal.reason));
  try {
    const parts = await Promise.all(
      Array.from({ length: workers }, (_, w) =>
        inWorker<StrategyGains[]>(
          { inputs, params, compare: codes.filter((_code, i) => i % workers === w) },
          stop.signal,
        ),
      ),
    );
    return parts.flat();
  } finally {
    stop.abort();
  }
}

export const simulatePastInWorker = (pastRace: ReplayRace) =>
  inWorker<SimulatedRace | null>({ pastRace });
