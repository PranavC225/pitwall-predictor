import { getRequestHeader } from "@tanstack/react-start/server";
import { ADMIN_TOKEN_HEADER, checkAdminToken, type AdminCheck } from "./admin-token";

/**
 * Guard for admin-only server functions (predict, and any future fetchNews).
 * Call it first in the handler and stop unless it returns "ok".
 */
export async function checkAdminRequest(): Promise<AdminCheck> {
  const result = await checkAdminToken(
    getRequestHeader(ADMIN_TOKEN_HEADER),
    process.env["ADMIN_TOKEN"],
  );
  if (result === "not_configured") console.error("[admin] ADMIN_TOKEN is not set");
  return result;
}
