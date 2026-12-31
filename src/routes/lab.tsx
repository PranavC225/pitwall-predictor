import { useSuspenseQuery } from "@tanstack/react-query";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { MissingData, RouteNotFound } from "@/components/route-states";
import { StrategyLab } from "@/components/strategy-lab";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { nextRound, pad2, stageName, todayISO } from "@/lib/format";
import { labSetupSearch, readSetup, setupText, type LabSetupSearch } from "@/lib/lab-setup";
import { defaultStage, isStage, STAGES, type Stage } from "@/lib/model";
import { calendarQuery, driversQuery, raceQuery } from "@/lib/queries";

const searchSchema = z.object({
  round: z.number().optional().catch(undefined),
  stage: z.string().optional().catch(undefined),
  ...labSetupSearch.shape,
});

export const Route = createFileRoute("/lab")({
  validateSearch: searchSchema,
  loaderDeps: ({ search }) => ({ round: search.round }),
  loader: async ({ context, deps }) => {
    const [cal] = await Promise.all([
      context.queryClient.ensureQueryData(calendarQuery),
      context.queryClient.ensureQueryData(driversQuery),
    ]);
    const wanted = deps.round;
    if (wanted !== undefined && !cal.races.some((r) => r.round === wanted)) {
      // No such race: open the next one, and don't leave the wrong round in the address, nor a
      // setup that was made for another race.
      throw redirect({
        to: "/lab",
        search: (prev) => ({ stage: prev.stage }),
        replace: true,
      });
    }
    const round = wanted ?? nextRound(cal.races, todayISO());
    const { race } = await context.queryClient.ensureQueryData(raceQuery(round));
    return { round, title: `${race.name} strategy lab — Pitwall 2027` };
  },
  head: ({ loaderData }) => ({
    meta: [
      { title: loaderData?.title ?? "Strategy lab — Pitwall 2027" },
      {
        name: "description",
        content:
          "Set pit strategies, rain and safety-car chances for any 2027 race and watch the win and podium odds move.",
      },
      { property: "og:title", content: loaderData?.title ?? "Strategy lab — Pitwall 2027" },
      {
        property: "og:description",
        content:
          "Set pit strategies, rain and safety-car chances for any 2027 race and watch the win and podium odds move.",
      },
      { property: "og:type", content: "website" },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: LabPage,
  notFoundComponent: RouteNotFound,
});

/**
 * The setup in the address, and how to put the lab's own there. `opened` counts the setups that
 * came from the address (a link, or Back) and not from the lab's controls: the lab starts again
 * from each of those.
 */
function useSetupInAddress(round: number, stage: Stage) {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const router = useRouter();
  const address = setupText(labSetupSearch.parse(search));
  const [seen, setSeen] = useState({ address, written: address, opened: 0 });
  if (address !== seen.address)
    setSeen({
      address,
      written: address,
      opened: seen.opened + (address === seen.written ? 0 : 1),
    });

  const write = (setup: LabSetupSearch) => {
    // The visitor may have just clicked away, and the new page is still loading: writing now
    // would bring them back here.
    const { pathname, search: latest } = router.latestLocation;
    const now = searchSchema.parse(latest);
    if (pathname.replace(/\/$/, "") !== "/lab") return;
    if ((now.round ?? round) !== round || (now.stage ?? stage) !== stage) return;
    setSeen((prev) => ({ ...prev, written: setupText(setup) }));
    // The race and stage too: without them the address means the next race, whichever that is.
    void navigate({
      to: ".",
      search: { round, stage, ...setup },
      hash: true,
      replace: true,
      resetScroll: false,
    });
  };
  return { opened: seen.opened, write };
}

function LabPage() {
  const { round } = Route.useLoaderData();
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { data: cal } = useSuspenseQuery(calendarQuery);
  const { data: drivers } = useSuspenseQuery(driversQuery);
  const { data: detail } = useSuspenseQuery(raceQuery(round));
  // Open on a stage that has stored odds to start from.
  const stage: Stage = isStage(search.stage)
    ? search.stage
    : defaultStage(new Set(detail.predictions.map((p) => p.stage)), false);
  const nameOf = (s: Stage) => {
    const base = detail.predictions.find((p) => p.stage === s && p.variant === "base");
    return stageName(s, detail.race, base?.generated_at, cal.races);
  };
  const { opened, write } = useSetupInAddress(round, stage);

  // Without the weather the lab would start from the wrong rain chance and not say so.
  const missing = detail.missing.filter((part) => part === "weather");

  return (
    <div className="page">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="label-caps">Strategy lab</p>
          <h1 className="page-title mt-1">What if?</h1>
          <p className="mt-1.5 max-w-xl text-sm text-muted-foreground">
            Pick a race, set each driver's strategy and the race conditions, then run the simulator
            to see how the odds move from the stored prediction. The page's address keeps your
            setup, so you can bookmark or share it.
          </p>
        </div>
        <div className="flex flex-wrap items-end gap-3 max-sm:w-full">
          <div className="max-sm:w-full">
            <label htmlFor="lab-race" className="label-caps">
              Race
            </label>
            <Select
              value={String(round)}
              onValueChange={(v) =>
                void navigate({
                  to: ".",
                  search: (prev) => ({ stage: prev.stage, round: Number(v) }),
                })
              }
            >
              <SelectTrigger id="lab-race" className="mt-1 w-full sm:w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {cal.races.map((r) => (
                  <SelectItem key={r.id} value={String(r.round)}>
                    <span className="num text-muted-foreground">R{pad2(r.round)}</span> {r.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="max-sm:w-full">
            <label htmlFor="lab-stage" className="label-caps">
              Starting from
            </label>
            <Select
              value={stage}
              onValueChange={(v) =>
                void navigate({ to: ".", search: (prev) => ({ round: prev.round, stage: v }) })
              }
            >
              <SelectTrigger id="lab-stage" className="mt-1 w-full sm:w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STAGES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {nameOf(s)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>
      <MissingData missing={missing} queryKey={raceQuery(round).queryKey} />
      <StrategyLab
        key={`${round}-${stage}-${opened}`}
        detail={detail}
        drivers={drivers}
        stage={stage}
        stageName={nameOf(stage)}
        setup={readSetup(
          search,
          drivers.map((d) => d.code),
        )}
        onSetupChange={write}
      />
    </div>
  );
}
