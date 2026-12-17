import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ check: vi.fn(), actor: vi.fn(), header: vi.fn() }));
vi.mock("@tanstack/react-start", () => ({
  createServerFn: () => ({ inputValidator: () => ({ handler: (handler: unknown) => handler }) }),
}));
vi.mock("@tanstack/react-start/server", () => ({ setResponseHeader: mocks.header }));
vi.mock("@/lib/admin.server", () => ({ checkAdminRequest: mocks.check }));
vi.mock("@/lib/apify.server", () => ({ runActorLapCheck: mocks.actor }));
import { runLapCheck } from "@/lib/apify.functions";
const data = { year: 2025, country_name: "Japan", session_name: "Race" };
beforeEach(() => vi.clearAllMocks());
describe("lap check admin guard", () => {
  it.each(["unauthorized", "not_configured"])(
    "does not run the private Actor when admin is %s",
    async (reason) => {
      mocks.check.mockResolvedValue(reason);
      expect(await runLapCheck({ data })).toMatchObject({ ok: false, reason });
      expect(mocks.actor).not.toHaveBeenCalled();
      expect(mocks.header).not.toHaveBeenCalled();
    },
  );
  it("checks admin before running the Actor and prevents response caching", async () => {
    mocks.check.mockResolvedValue("ok");
    mocks.actor.mockResolvedValue({ ok: true, items: [], total_laps: 0 });
    expect(await runLapCheck({ data })).toEqual({ ok: true, items: [], total_laps: 0 });
    expect(mocks.actor).toHaveBeenCalledWith(data);
    expect(mocks.check.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.actor.mock.invocationCallOrder[0]!,
    );
    expect(mocks.header).toHaveBeenCalledWith("Cache-Control", "no-store");
  });
});
