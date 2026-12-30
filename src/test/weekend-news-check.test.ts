import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkAsk } from "../lib/data/weekend-news-check";

// The check of the news key and model (docs/work/PRA-60-news-who-gains.md, AC-8).
const answer = (url: string, more: object = {}) => ({
  source_url: url,
  type: "penalty",
  size: "medium",
  direction: "down",
  source_name: "Example",
  confidence: "confirmed",
  factor: "driver_skill",
  driver_code: "LEC",
  headline: "Leclerc gets a grid penalty",
  summary: "Leclerc drops five places on the grid.",
  helps: [{ who: "NOR", size: "small" }],
  ...more,
});

describe("the check of the news model", () => {
  it("asks about one story and says what the model made of it", async () => {
    const asked: number[] = [];
    const said = await checkAsk(async (_team, _race, stories, field) => {
      asked.push(stories.length, field?.length ?? 0);
      return [answer(stories[0]!.url)];
    });
    expect(asked).toEqual([1, 6]);
    expect(said).toBe("penalty, medium, down for LEC; helps NOR");
  });

  it.each([
    ["leaves the story out", () => [], "gave no usable answer"],
    ["answers in another form", (url: string) => [answer(url, { size: "huge" })], "gave no usable"],
    ["names nobody who gains", (url: string) => [answer(url, { helps: [] })], "who gains"],
    ["takes it for good news", (url: string) => [answer(url, { direction: "up" })], "for bad news"],
  ])("fails when the model %s", async (_what, items, why) => {
    await expect(checkAsk(async (_t, _r, stories) => items(stories[0]!.url))).rejects.toThrow(why);
  });

  it("fails with what the service said", async () => {
    const ask = () => Promise.reject(new Error("HTTP 401 from the language model: bad key"));
    await expect(checkAsk(ask)).rejects.toThrow("HTTP 401 from the language model: bad key");
  });

  it("exits 78 when there is no key", () => {
    const { status, stderr } = spawnSync(
      "bun",
      ["--env-file=/dev/null", path.resolve("scripts/weekend/news-check.ts")],
      { encoding: "utf8", env: { PATH: process.env["PATH"], HOME: "/tmp" } },
    );
    expect(stderr).toContain("NEWS_LLM");
    expect(status).toBe(78);
  });
});
