import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LabParams, SimulationInputs } from "@/lib/simulate-core";
import { compareInWorkers } from "@/lib/use-simulate";

class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  constructor() {
    FakeWorker.all.push(this);
  }
}

const inputs = { field: ["VER", "NOR", "LEC"].map((code) => ({ code })) } as SimulationInputs;
const params = {} as LabParams;
const stopped = () => FakeWorker.all.map((w) => w.terminate.mock.calls.length > 0);

beforeEach(() => {
  FakeWorker.all = [];
  vi.stubGlobal("Worker", FakeWorker);
  vi.stubGlobal("navigator", { hardwareConcurrency: 3 });
});
afterEach(() => vi.unstubAllGlobals());

describe("compareInWorkers", () => {
  it("joins the rows of all workers", async () => {
    const result = compareInWorkers(inputs, params, new AbortController().signal);
    expect(FakeWorker.all).toHaveLength(3);
    FakeWorker.all.forEach((w, i) => w.onmessage!({ data: [i] }));
    expect(await result).toEqual([0, 1, 2]);
    expect(stopped()).toEqual([true, true, true]);
  });

  it("stops every worker when it is aborted", async () => {
    const stop = new AbortController();
    const result = compareInWorkers(inputs, params, stop.signal);
    stop.abort();
    expect(stopped()).toEqual([true, true, true]);
    await expect(result).rejects.toThrow(/abort/i);
  });

  it("starts no worker when it is already aborted", async () => {
    await expect(compareInWorkers(inputs, params, AbortSignal.abort())).rejects.toThrow(/abort/i);
    expect(FakeWorker.all).toEqual([]);
  });

  it("stops the other workers when one fails, and reports that failure", async () => {
    const result = compareInWorkers(inputs, params, new AbortController().signal);
    FakeWorker.all[1]!.onerror!({ message: "broken" });
    await expect(result).rejects.toThrow("broken");
    expect(stopped()).toEqual([true, true, true]);
  });
});
