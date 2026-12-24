import { describe, expect, it } from "vitest";
import type { z } from "zod";

import { cleanRaceKey } from "@/lib/replay";
import { Route as QualifyingRoute } from "@/routes/qualifying";
import { Route as ReplayRoute } from "@/routes/replay";

const parse = (route: { options: { validateSearch?: unknown } }, search: unknown) =>
  (route.options.validateSearch as z.ZodType).parse(search);

describe("race and driver codes in the address", () => {
  it("accepts a round without its leading zero", () => {
    expect(cleanRaceKey("2025-8")).toBe("2025-08");
    expect(cleanRaceKey("2025-08")).toBe("2025-08");
    expect(cleanRaceKey("2025-18")).toBe("2025-18");
    expect(cleanRaceKey("2025")).toBe("2025");
    expect(parse(ReplayRoute, { race: "2025-8" })).toEqual({ race: "2025-08" });
  });

  it("accepts driver codes in small letters", () => {
    expect(parse(QualifyingRoute, { race: "2025-8", a: "sai", b: "Lec" })).toEqual({
      race: "2025-08",
      a: "SAI",
      b: "LEC",
    });
  });

  it("keeps a missing value missing and a number readable", () => {
    expect(parse(QualifyingRoute, {})).toEqual({});
    expect(parse(QualifyingRoute, { race: 2024, a: 44 })).toEqual({ race: "2024", a: "44" });
  });
});
