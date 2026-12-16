import { useSyncExternalStore } from "react";

const KEY = "pitwall.adminToken";
const listeners = new Set<() => void>();

function read(): string | null {
  try {
    return window.sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** Keeps the admin token for this browser tab only; null locks admin again. */
export function setAdminToken(token: string | null) {
  try {
    if (token) window.sessionStorage.setItem(KEY, token);
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // Storage unavailable: admin simply stays locked.
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The admin token entered in this tab, or null. Always null on the server and on first paint. */
export function useAdminToken(): string | null {
  return useSyncExternalStore(subscribe, read, () => null);
}
