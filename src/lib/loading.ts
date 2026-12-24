import { isNotFound } from "@tanstack/react-router";

// How long pages wait for their data, and what they do when a request fails.

/** The longest a page waits for data it cannot be shown without. */
export const PAGE_LIMIT_MS = 15_000;
/** The longest it waits for data it can be shown without. */
export const SIDE_LIMIT_MS = 8_000;
const RETRY_DELAY_MS = 500;

const TOO_SLOW = "No answer within";

/** Data that did not arrive in time. */
export class TooSlowError extends Error {
  constructor(ms: number) {
    super(`${TOO_SLOW} ${ms / 1000} seconds`);
    this.name = "TooSlowError";
  }
}

/** Reads the message: an error from the server render reaches the browser as a plain Error. */
export const isTooSlow = (error: unknown) =>
  error instanceof Error && error.message.startsWith(TOO_SLOW);

/** The result of `run`, or a TooSlowError once `ms` have passed. The request itself is not cancelled. */
export function within<T>(ms: number, run: () => Promise<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new TooSlowError(ms)), ms);
    run()
      .then(resolve, reject)
      .finally(() => clearTimeout(timer));
  });
}

/** Defaults of every query. Set here because loaders (ensureQueryData) do not retry on their own. */
export const queryDefaults = {
  retry: (failures: number, error: Error) =>
    failures < 2 && !isNotFound(error) && !isTooSlow(error),
  retryDelay: (failures: number) => RETRY_DELAY_MS * 2 ** failures,
};

/** The parts of a race's data that its page can be shown without. */
export type SideData = "factors" | "weather" | "news" | "results";

/** Loads side data: a part that fails twice or is late comes back empty and is named in `missing`. */
export function sideLoader() {
  const missing: SideData[] = [];
  async function side<T>(part: SideData, run: () => Promise<T[]>): Promise<T[]> {
    try {
      return await within(SIDE_LIMIT_MS, () =>
        run().catch(async () => {
          await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
          return run();
        }),
      );
    } catch (error) {
      console.error(`[pitwall] page shown without ${part}: ${String(error)}`);
      missing.push(part);
      return [];
    }
  }
  return { missing, side };
}

let missed = false;

/** Whether a script of the app did not arrive. The router keeps that failure, so only a reload helps. */
export const scriptMissed = () => missed;

// When a page's script does not arrive, the router reloads the page once, to pick up a new release. Offline
// that ends on the browser's own error page, so there the failure goes to the app's error panel instead.
if (typeof window !== "undefined") {
  window.addEventListener("vite:preloadError", (event) => {
    missed = true;
    if (!navigator.onLine) event.preventDefault();
  });
}
