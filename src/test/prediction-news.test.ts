import { describe, expect, it } from "vitest";
import { NEWS_INSTRUCTIONS, NEWS_INSTRUCTIONS_STATIC } from "@/lib/news-prompt";

// PRA-66: "ridiculously early predictions for F1 2027" was stored as Hamilton's retirement, which would have
// moved the round 1 odds from race week on.
describe("prediction pieces", () => {
  it.each([
    ["the app", NEWS_INSTRUCTIONS],
    ["the static site", NEWS_INSTRUCTIONS_STATIC],
  ])("are left out by the instructions of %s, and real rumours are kept", (_, text) => {
    const leaveOut = text.split("\n").find((line) => line.includes("Leave out results about"));
    expect(leaveOut).toContain("predictions");
    expect(leaveOut).toContain("not even a rumour");
    expect(leaveOut).toContain("talk of something being considered, planned or already under way");
  });

  it("are no staff news either", () => {
    const staff = NEWS_INSTRUCTIONS_STATIC.split("\n").find((line) =>
      line.startsWith("Also keep staff news"),
    );
    expect(staff).toContain("Keep it when it is only a rumour");
    expect(staff).toContain("a writer's or pundit's prediction");
  });
});
