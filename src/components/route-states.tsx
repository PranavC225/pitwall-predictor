import { useSyncExternalStore } from "react";
import { useIsFetching, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { Link, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { isTooSlow, scriptMissed, type SideData } from "@/lib/loading";

function watchConnection(onChange: () => void) {
  window.addEventListener("online", onChange);
  window.addEventListener("offline", onChange);
  return () => {
    window.removeEventListener("online", onChange);
    window.removeEventListener("offline", onChange);
  };
}

const useOnline = () =>
  useSyncExternalStore(
    watchConnection,
    () => navigator.onLine,
    () => true,
  );

function whatWentWrong(error: unknown, online: boolean) {
  if (!online) return "You are offline. Connect to the internet, then try again.";
  if (scriptMissed()) return "A part of the app did not arrive. Try again to reload the page.";
  if (isTooSlow(error))
    return "The data took too long to arrive. Check your connection, then try again.";
  return "The data feed didn't respond. Try again in a moment.";
}

export function RouteError({ error, reset }: ErrorComponentProps) {
  const router = useRouter();
  const online = useOnline();
  console.error(error);
  return (
    <div className="mx-auto max-w-md px-4 py-24 text-center">
      <p className="label-caps">Signal lost</p>
      <h1 className="mt-2 text-3xl font-semibold">This page didn't load</h1>
      <p className="mt-2 text-sm text-muted-foreground">{whatWentWrong(error, online)}</p>
      <Button
        className="mt-6"
        onClick={() => {
          if (online && scriptMissed()) return window.location.reload();
          void router.invalidate();
          reset();
        }}
      >
        Try again
      </Button>
    </div>
  );
}

const SIDE_NAMES: Record<SideData, string> = {
  factors: "the factors behind the odds",
  weather: "the weather",
  news: "the news",
  results: "the race result",
};

/** Names the parts of a race page that did not load; empty parts would otherwise read as "there is none". */
export function MissingData({ missing, queryKey }: { missing: SideData[]; queryKey: QueryKey }) {
  const queryClient = useQueryClient();
  const loading = useIsFetching({ queryKey, exact: true }) > 0;
  if (missing.length === 0) return null;
  const names = new Intl.ListFormat("en-GB").format(missing.map((part) => SIDE_NAMES[part]));
  return (
    <div
      className="panel mt-4 flex flex-wrap items-center gap-x-4 gap-y-3 p-4 text-sm"
      role="alert"
    >
      <p className="min-w-0 flex-1 basis-64">
        Could not load {names}. The rest of the page is complete.
      </p>
      <Button
        type="button"
        variant="outline"
        // Not disabled: that would drop the keyboard focus.
        aria-disabled={loading}
        className="aria-disabled:opacity-60"
        onClick={() => {
          if (!loading) void queryClient.invalidateQueries({ queryKey, exact: true });
        }}
      >
        {loading ? "Loading…" : "Try again"}
      </Button>
    </div>
  );
}

export function NotFoundPanel({
  label,
  title,
  text,
}: {
  label: string;
  title: string;
  text: string;
}) {
  return (
    <div className="mx-auto max-w-md px-4 py-24 text-center">
      <p className="label-caps">{label}</p>
      <h1 className="mt-2 text-3xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{text}</p>
      <Button asChild className="mt-6">
        <Link to="/">Back to the season</Link>
      </Button>
    </div>
  );
}

export function RouteNotFound() {
  return (
    <div className="mx-auto max-w-md px-4 py-24 text-center">
      <p className="label-caps">Not on the calendar</p>
      <h1 className="mt-2 text-3xl font-semibold">Race not found</h1>
      <p className="mt-2 text-sm text-muted-foreground">The 2027 season has 24 rounds.</p>
      <Button asChild className="mt-6">
        <Link to="/">Back to the season</Link>
      </Button>
    </div>
  );
}
