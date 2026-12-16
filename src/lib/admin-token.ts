// Pure admin-token check, shared by the server guard and the tests.

export const ADMIN_TOKEN_HEADER = "x-admin-token";

export type AdminCheck = "ok" | "unauthorized" | "not_configured";

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/**
 * Compares the token a caller sent with the configured one.
 * Both are hashed first so the comparison takes the same time whatever the input.
 */
export async function checkAdminToken(
  given: string | null | undefined,
  expected: string | null | undefined,
): Promise<AdminCheck> {
  if (!expected) return "not_configured";
  if (!given) return "unauthorized";
  const [a, b] = await Promise.all([sha256(given), sha256(expected)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0 ? "ok" : "unauthorized";
}
