import { createFileRoute, redirect } from "@tanstack/react-router";
import { RouteError, RouteNotFound } from "@/components/route-states";
import { nextRound, todayISO } from "@/lib/format";
import { calendarQuery } from "@/lib/queries";

export const Route = createFileRoute("/race/")({
  loader: async ({ context }) => {
    const cal = await context.queryClient.ensureQueryData(calendarQuery);
    throw redirect({
      to: "/race/$round",
      params: { round: String(nextRound(cal.races, todayISO())) },
    });
  },
  errorComponent: RouteError,
  notFoundComponent: RouteNotFound,
});
