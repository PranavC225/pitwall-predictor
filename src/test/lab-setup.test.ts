import { describe, expect, it } from "vitest";
import { defaultStringifySearch, defaultParseSearch } from "@tanstack/react-router";
import type { z } from "zod";
import { DEFAULT_SETUP, readSetup, setupText, writeSetup, type LabSetup } from "@/lib/lab-setup";
import { Route as LabRoute } from "@/routes/lab";

const CODES = ["ALB", "NOR", "VER"];
const FULL: LabSetup = {
  strategies: { VER: "undercut", ALB: "long_first" },
  plans: {
    NOR: [
      [0, "SOFT"],
      [20, "MEDIUM"],
      [40, "HARD"],
    ],
  },
  rain: 80,
  rainFrom: 12,
  intensity: 1.5,
  sc: 0,
  scLap: 30,
  nSims: 5000,
};

/** The setup after a trip through the address bar, as the lab page reads it. */
const viaAddress = (setup: LabSetup) => {
  const query = defaultStringifySearch(writeSetup(setup) as Record<string, unknown>);
  const search = (LabRoute.options.validateSearch as unknown as z.ZodType).parse(
    defaultParseSearch(query),
  );
  return { query, setup: readSetup(search as object, CODES) };
};
const cars = (text: string) => readSetup({ cars: text }, CODES);

describe("a lab setup in the address", () => {
  it("opens as the same setup", () => {
    expect(viaAddress(FULL).setup).toEqual(FULL);
  });

  it("is written in plain characters, with the cars in a fixed order", () => {
    expect(viaAddress(FULL).query).toBe(
      "?cars=ALB_long_first.NOR_0S-20M-40H.VER_undercut&rain=80&rainlap=12&intensity=1.5&sc=0&sclap=30&sims=5000",
    );
  });

  it("leaves out everything at its default", () => {
    expect(viaAddress(DEFAULT_SETUP).query).toBe("");
    expect(viaAddress({ ...DEFAULT_SETUP, strategies: { VER: "standard" } }).query).toBe("");
  });

  it("has a car's own plan instead of the strategy it had before", () => {
    const setup = { ...DEFAULT_SETUP, strategies: { NOR: "undercut" }, plans: FULL.plans };
    expect(writeSetup(setup).cars).toBe("NOR_0S-20M-40H");
  });

  it("leaves out a lap that is still being typed", () => {
    const plans: LabSetup["plans"] = {
      NOR: [
        [0, "SOFT"],
        [NaN, "HARD"],
      ],
    };
    expect(viaAddress({ ...DEFAULT_SETUP, plans, rainFrom: 2.5, scLap: NaN }).query).toBe("");
  });

  it("keeps laps the race does not have, so the lab can say what is wrong", () => {
    const plans: LabSetup["plans"] = {
      NOR: [
        [0, "SOFT"],
        [40, "MEDIUM"],
        [30, "HARD"],
      ],
    };
    const setup = { ...DEFAULT_SETUP, plans, rainFrom: 999 };
    expect(viaAddress(setup).setup).toEqual(setup);
  });

  it("compares as text", () => {
    expect(setupText(writeSetup(FULL))).toBe(setupText(writeSetup(viaAddress(FULL).setup)));
    expect(setupText(writeSetup(FULL))).not.toBe(setupText(writeSetup(DEFAULT_SETUP)));
  });
});

describe("a lab address nobody wrote", () => {
  it("gives the default setup", () => {
    expect(readSetup({}, CODES)).toEqual(DEFAULT_SETUP);
  });

  it("loses only the cars that make no sense", () => {
    expect(cars("VER_undercut.XXX_undercut.NOR_fast.ALB.._.ver_two_stop").strategies).toEqual({
      VER: "undercut",
    });
    expect(cars("NOR_standard").strategies).toEqual({});
    expect(cars("NOR_constructor.__proto___undercut")).toEqual(DEFAULT_SETUP);
  });

  it("loses a plan that is no plan", () => {
    for (const plan of ["0X", "5S-20H", "0S-H", "0S-20", "0S--20H", "0S-2e1H", "0S-20H-", "0"])
      expect(cars(`NOR_${plan}`), plan).toEqual(DEFAULT_SETUP);
    const stops = [1, 2, 3, 4, 5, 6, 7].map((k) => `-${k * 5}H`);
    expect(cars(`NOR_0S${stops.slice(0, 6).join("")}`).plans["NOR"]).toHaveLength(7);
    expect(cars(`NOR_0S${stops.join("")}`)).toEqual(DEFAULT_SETUP);
  });

  it("loses numbers no control can have", () => {
    const parse = (search: object) =>
      (LabRoute.options.validateSearch as unknown as z.ZodType).parse(search);
    for (const search of [
      { rain: 101, sc: -1, sims: 1_000_000, intensity: 9 },
      { rain: "wet", sc: 12.5, sims: "2000", intensity: null },
      { rainlap: -4, sclap: 0, cars: 7 },
      { rainlap: 3.5, sclap: "x", cars: ["VER_undercut"] },
    ])
      expect(readSetup(parse(search) as object, CODES)).toEqual(DEFAULT_SETUP);
  });
});
