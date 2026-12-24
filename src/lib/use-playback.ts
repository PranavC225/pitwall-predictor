import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

const REFRESH_MS = 250; // how often the text follows the cars while playing

export interface Playback {
  time: number; // seconds
  playing: boolean;
  ended: boolean;
  speed: number;
  setSpeed: (speed: number) => void;
  seek: (time: number) => void;
  toggle: () => void; // from the start again once it has ended
  pause: () => void;
  /** For the slider that calls `seek`: the clock stands still while its thumb is held. */
  scrub: { onPointerDown: () => void; onLostPointerCapture: () => void };
}

/** How fast the clock runs, with its setter: held by the page, so that it stays when another race is chosen. */
export type SpeedState = [speed: number, setSpeed: (speed: number) => void];

/**
 * A clock for cars on a map. `draw` moves them every animation frame, past React; `time` follows a few times a second
 * for everything in text. `duration` is undefined while there is nothing to play.
 */
export function usePlayback(
  duration: number | undefined,
  draw: (time: number) => void,
  [speed, setSpeed]: SpeedState,
): Playback {
  const clock = useRef(0);
  const held = useRef(false);
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const ended = duration !== undefined && time >= duration;

  const seek = (t: number) => {
    clock.current = Math.min(Math.max(t, 0), duration ?? 0);
    setTime(clock.current);
  };
  const toggle = () => {
    if (ended) seek(0);
    setPlaying(!playing);
  };
  const pause = useCallback(() => setPlaying(false), []);

  // What is played next can be shorter.
  if (duration !== undefined && time > duration) setTime(duration);
  useLayoutEffect(() => {
    clock.current = Math.min(clock.current, duration ?? Infinity);
    draw(clock.current);
  }, [duration, time, draw]);

  useEffect(() => {
    if (!playing || duration === undefined) return;
    let [last, refreshed] = [performance.now(), 0];
    let request = requestAnimationFrame(function tick(now) {
      // A tab in the background gets no frames: carry on from where it stopped, without a jump.
      const passed = Math.min(Math.max(now - last, 0), 100) / 1000;
      last = now;
      if (held.current) {
        request = requestAnimationFrame(tick);
        return;
      }
      clock.current = Math.min(clock.current + passed * speed, duration);
      draw(clock.current);
      const over = clock.current === duration;
      if (over || now - refreshed > REFRESH_MS) {
        refreshed = now;
        setTime(clock.current);
      }
      if (over) setPlaying(false);
      else request = requestAnimationFrame(tick);
    });
    return () => {
      cancelAnimationFrame(request);
      setTime(clock.current); // the cars are ahead of the text
    };
  }, [playing, duration, speed, draw]);

  const scrub = useMemo(
    () => ({
      onPointerDown: () => void (held.current = true),
      onLostPointerCapture: () => void (held.current = false),
    }),
    [],
  );

  return { time, playing, ended, speed, setSpeed, seek, toggle, pause, scrub };
}
