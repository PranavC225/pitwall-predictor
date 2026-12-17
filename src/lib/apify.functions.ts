import { createServerFn } from "@tanstack/react-start";
import { checkAdminRequest } from "./admin.server";
import { lapCheckInput } from "./apify-core";

export const runLapCheck = createServerFn({ method: "POST" })
  .inputValidator((data) => lapCheckInput.parse(data))
  .handler(async ({ data }) => {
    const admin = await checkAdminRequest();
    if (admin !== "ok")
      return {
        ok: false as const,
        reason: admin,
        message:
          admin === "unauthorized"
            ? "The admin token was rejected. Enter it again under Admin."
            : "No admin token has been set for this app yet.",
      };
    const { setResponseHeader } = await import("@tanstack/react-start/server");
    setResponseHeader("Cache-Control", "no-store");
    const { runActorLapCheck } = await import("./apify.server");
    return runActorLapCheck(data);
  });
