import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { CarMark, CornerNote, TrackDrawing } from "@/components/track-drawing";
import { lapCorners, type PlacedCorner } from "@/lib/corners";
import { trackMap } from "@/lib/replay";

const square: [number, number][] = [
  [0, 0],
  [1000, 0],
  [1000, 1000],
  [0, 1000],
  [0, 0],
];
const placed: PlacedCorner[] = [
  ["1", 1000],
  ["2", 2000],
  ["3", 3000],
];
const track = { start: 0.1, direction: 1 } as const;

const draw = (corners: PlacedCorner[]) =>
  render(
    <TrackDrawing
      map={trackMap(square, track)}
      corners={lapCorners(corners, square, track)}
      label="A square"
    >
      <CarMark code="VER" title="Car" color="#000" />
    </TrackDrawing>,
  );

describe("the corner numbers of a map", () => {
  it("are grey and under the cars, once per text size", () => {
    const { container } = draw(placed);
    const groups = screen.getAllByTestId("corner-numbers");
    expect(groups).toHaveLength(2);
    const car = container.querySelector("[data-car]")!;
    for (const group of groups) {
      expect([...group.querySelectorAll("text")].map((t) => t.textContent)).toEqual([
        "1",
        "2",
        "3",
      ]);
      expect(group).toHaveClass("fill-muted-foreground");
      // What comes later in an SVG is drawn on top.
      expect(group.compareDocumentPosition(car)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });

  it("are left out where the circuit has none", () => {
    const { container } = draw([]);
    expect(container.querySelectorAll('[data-testid="corner-numbers"] text')).toHaveLength(0);
  });

  it("are said to be unofficial, with credit to f1db", () => {
    const { container } = render(<CornerNote />);
    expect(container).toHaveTextContent("The corner numbers are not official.");
    expect(container).toHaveTextContent("CC BY 4.0");
    expect(screen.getByRole("link", { name: "f1db" })).toHaveAttribute(
      "href",
      "https://github.com/f1db/f1db",
    );
  });
});
