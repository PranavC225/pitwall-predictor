import { Pause, Play, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Playback } from "@/lib/use-playback";

/** Play, pause and speed; `children` go to the right of them. */
export function PlaybackControls({
  playback: { playing, ended, speed, setSpeed, toggle },
  speeds,
  disabled,
  children,
}: {
  playback: Playback;
  speeds: number[];
  disabled?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      <Button type="button" disabled={disabled} onClick={toggle}>
        {playing ? <Pause aria-hidden /> : ended ? <RotateCcw aria-hidden /> : <Play aria-hidden />}
        {playing ? "Pause" : ended ? "Play again" : "Play"}
      </Button>
      <div className="flex gap-1" role="group" aria-label="Speed">
        {speeds.map((s) => (
          <button
            key={s}
            type="button"
            className="seg"
            aria-pressed={s === speed}
            onClick={() => setSpeed(s)}
          >
            {s}×
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}
