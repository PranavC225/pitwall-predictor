import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppHeader } from "@/components/app-header";
import { OddsRow } from "@/components/odds-row";
import { WeatherCard } from "@/components/weather-card";
import type { WeatherRow } from "@/lib/queries";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: ({ children, onClick }: { children: ReactNode; onClick?: () => void }) => (
    <a href="/" onClick={onClick}>
      {children}
    </a>
  ),
  useHydrated: () => true,
}));
vi.mock("@/components/admin-dialog", () => ({ AdminDialog: () => null }));

afterEach(cleanup);

describe("the menu on small screens", () => {
  it("gives the focus back to its button when Escape closes it", () => {
    render(<AppHeader />);
    const button = screen.getByRole("button", { name: "Open menu" });
    fireEvent.click(button);
    screen.getAllByRole("link", { name: "News" }).at(-1)?.focus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open menu" }));
  });
});

const day = (session: string, rain_prob: number, is_sample: boolean): WeatherRow => ({
  session,
  rain_prob,
  air_temp_c: 27,
  track_temp_c: 38,
  wind_kph: 14,
  humidity: 50,
  is_sample,
});

describe("the weather card", () => {
  it("says in words that placeholder numbers are not a forecast", () => {
    render(<WeatherCard weather={[day("sunday", 0.02, true)]} climatology={0.02} />);
    expect(screen.getByText(/Placeholder numbers, not a forecast\./)).toBeTruthy();
  });

  it("does not say so for a real forecast", () => {
    render(<WeatherCard weather={[day("sunday", 0.02, false)]} climatology={0.02} />);
    expect(screen.queryByText(/not a forecast/)).toBeNull();
  });

  it("credits Open-Meteo, with its licence, next to a forecast that comes from there", () => {
    const forecast: WeatherRow = { ...day("sunday", 0.02, false), source: "open-meteo" };
    render(<WeatherCard weather={[forecast]} climatology={0.02} />);
    const href = (name: string) => screen.getByRole("link", { name }).getAttribute("href");
    expect(href("Open-Meteo")).toBe("https://open-meteo.com/");
    expect(href("CC BY 4.0")).toBe("https://creativecommons.org/licenses/by/4.0/");
  });

  it("says that the usual weather is not a forecast, and where it comes from", () => {
    // AC-3 of docs/work/PRA-69-real-climate.md.
    const usual: WeatherRow = {
      ...day("sunday", 0.25, false),
      track_temp_c: null,
      source: "open-meteo",
      is_climate: true,
    };
    const { container } = render(<WeatherCard weather={[usual]} climatology={0.25} />);
    expect(screen.getByText("Usual weather")).toBeTruthy();
    expect(container.textContent).toMatch(/Not a forecast: that comes about two weeks before/);
    expect(container.textContent).toContain("within 7 days of each date in 2017–2026.");
    expect(container.textContent).toContain("Derived from Open-Meteo data, CC BY 4.0.");
    // No half-empty pair for the track temperature, and the same rain chance is not given twice.
    expect(container.querySelector("dd")?.textContent).toBe("27°");
    expect(container.textContent).not.toMatch(/track temperature|Typical rain chance/);
  });

  it("credits nobody for weather without a source", () => {
    render(<WeatherCard weather={[day("sunday", 0.02, false)]} climatology={0.02} />);
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("has a dash for a track temperature that is not known yet", () => {
    const { container } = render(
      <WeatherCard
        weather={[{ ...day("sunday", 0.02, false), track_temp_c: null }]}
        climatology={0.02}
      />,
    );
    expect(container.querySelector("dd")?.textContent).toBe("27° / —");
  });

  it("draws the rain cloud only when rain is a real possibility", () => {
    const { container } = render(
      <WeatherCard
        weather={[day("friday", 0.02, false), day("sunday", 0.4, false)]}
        climatology={0.1}
      />,
    );
    expect(container.querySelectorAll(".lucide-cloud-rain")).toHaveLength(1);
  });
});

describe("a row of the odds list", () => {
  const row = () =>
    render(
      <ol>
        <OddsRow
          rank={1}
          code="RUS"
          name="George Russell"
          team="Mercedes"
          teamName="Mercedes"
          color="#00d2be"
          pWin={0.3}
          pPodium={0.6}
          maxWin={0.3}
          dWin={0.021}
          dPodium={null}
          deltaLabel="since Pre-season"
          chips={[{ label: "Car pace", delta: 0.2, text: "+0.20", title: "Rating above average" }]}
        />
      </ol>,
    );

  it("links the driver once, by full name", () => {
    row();
    expect(screen.getAllByRole("link").map((a) => a.textContent)).toEqual([
      "George Russell",
      "Mercedes",
    ]);
  });

  it("calls a change of odds percentage points", () => {
    row();
    expect(
      screen.getByLabelText("Win odds since Pre-season: up 2.1 percentage points"),
    ).toBeTruthy();
  });

  it("gives the explanation of a factor to screen readers too", () => {
    row();
    expect(screen.getByRole("list", { name: "Top factors for RUS" }).textContent).toContain(
      "Rating above average",
    );
  });
});
