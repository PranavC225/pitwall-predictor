import { fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { RacePlayer } from "@/components/race-replay";
import type { ReplayRace } from "@/lib/replay";
import china from "../../data/replay/2024-05.json";

const race = china as unknown as ReplayRace;
const circle = Array.from({ length: 100 }, (_, i): [number, number] => [
  500 + 400 * Math.cos((i / 50) * Math.PI),
  500 + 400 * Math.sin((i / 50) * Math.PI),
]);

function player(followed: string[] = []) {
  return render(
    createElement(RacePlayer, {
      run: race,
      track: race.track,
      points: circle,
      corners: [],
      waiting: "",
      speed: [30, () => {}],
      followed: new Set(followed),
      onToggle: () => {},
    }),
  );
}
const toTheEnd = () => fireEvent.keyDown(screen.getByRole("slider"), { key: "End" });

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

/** jsdom has no PointerEvent, so the fields that the strip reads are added to a mouse event. */
function touch(element: Element, type: string, clientX: number) {
  const event = new MouseEvent(type, { bubbles: true, clientX });
  Object.defineProperty(event, "pointerType", { value: "touch" });
  fireEvent(element, event);
}

describe("the end of a replay", () => {
  it("names the winner on the map, on top of the other finished cars", () => {
    const { container } = player();
    toTheEnd();
    const cars = [...container.querySelectorAll("[data-car]")];
    expect(cars.at(-1)?.getAttribute("data-car")).toBe("VER");
    expect(cars.at(-1)?.querySelector("text")?.textContent).toBe("VER");
    expect(cars.filter((car) => car.querySelector("text"))).toHaveLength(1);
  });

  it("says on which lap a driver went out", () => {
    player();
    toTheEnd();
    const bottas = race.cars.find((c) => c.code === "BOT")!;
    const row = within(screen.getByTestId("running-order")).getByTitle(/Bottas/);
    expect(row.textContent).toContain(`Out, lap ${bottas.times.length + 1}`);
  });
});

describe("a pit stop on the timeline", () => {
  it("stays readable after a tap", () => {
    player();
    const line = screen.getByTestId("replay-timeline");
    const strip = within(line).getByRole("img");
    strip.getBoundingClientRect = () => ({ left: 0, width: 300 }) as DOMRect;
    // Across a phone's strip at least one tap in ten is close to a stop.
    const taps = Array.from({ length: 10 }, (_, i) => {
      touch(strip, "pointerdown", 15 + i * 30);
      touch(strip, "pointerout", 15 + i * 30);
      return line.textContent;
    });
    expect(taps.some((text) => /[A-Z]{3} lap \d+, /.test(text ?? ""))).toBe(true);
  });
});
