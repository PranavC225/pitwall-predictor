import { describe, expect, it } from "vitest";
import { checkAdminToken } from "@/lib/admin-token";

describe("admin token check", () => {
  it("accepts only the exact configured token", async () => {
    expect(await checkAdminToken("s3cret-token", "s3cret-token")).toBe("ok");
  });

  it("rejects a missing, empty or wrong token", async () => {
    expect(await checkAdminToken(undefined, "s3cret-token")).toBe("unauthorized");
    expect(await checkAdminToken(null, "s3cret-token")).toBe("unauthorized");
    expect(await checkAdminToken("", "s3cret-token")).toBe("unauthorized");
    expect(await checkAdminToken("s3cret-toke", "s3cret-token")).toBe("unauthorized");
    expect(await checkAdminToken("s3cret-token ", "s3cret-token")).toBe("unauthorized");
    expect(await checkAdminToken("S3CRET-TOKEN", "s3cret-token")).toBe("unauthorized");
  });

  it("rejects everyone while no admin token is configured", async () => {
    expect(await checkAdminToken("anything", undefined)).toBe("not_configured");
    expect(await checkAdminToken("", "")).toBe("not_configured");
  });
});
