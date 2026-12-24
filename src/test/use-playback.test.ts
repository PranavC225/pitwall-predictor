import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePlayback } from "@/lib/use-playback";

let frames = new Map<number, FrameRequestCallback>();
let now = 0;

beforeEach(() => {
  let id = 0;
  frames = new Map();
  now = 1000;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    frames.set(++id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (request: number) => frames.delete(request));
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Lets `ms` pass in animation frames of 20 ms. */
const pass = (ms: number) =>
  act(() => {
    for (const end = now + ms; now < end;) {
      now += 20;
      const due = [...frames.values()];
      frames.clear();
      for (const callback of due) callback(now);
    }
  });

function start(duration = 100) {
  const drawn: number[] = [];
  const draw = (time: number) => void drawn.push(time);
  const { result } = renderHook(() => usePlayback(duration, draw, [10, () => {}]));
  act(() => result.current.toggle());
  return { result, cars: () => drawn.at(-1)! };
}

describe("playback", () => {
  it("shows the moment the cars stopped at after Pause", () => {
    const { result, cars } = start();
    pass(400); // the text was last refreshed before this
    act(() => result.current.toggle());
    expect(result.current.playing).toBe(false);
    expect(cars()).toBeCloseTo(4);
    expect(result.current.time).toBe(cars());
  });

  it("waits while the slider is held and goes on from where it is let go", () => {
    const { result, cars } = start();
    pass(200);
    act(() => {
      result.current.scrub.onPointerDown();
      result.current.seek(50);
    });
    pass(1000);
    expect(cars()).toBe(50);
    expect(result.current.playing).toBe(true);
    act(() => result.current.scrub.onLostPointerCapture());
    pass(200);
    expect(cars()).toBeCloseTo(52);
  });

  it("ends after the slider is let go at the end, not while it is held there", () => {
    const { result } = start();
    act(() => {
      result.current.scrub.onPointerDown();
      result.current.seek(100);
    });
    pass(200);
    expect(result.current.playing).toBe(true);
    act(() => result.current.scrub.onLostPointerCapture());
    pass(200);
    expect(result.current.playing).toBe(false);
    expect(result.current.ended).toBe(true);
  });
});
