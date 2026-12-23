import { createFileRoute } from "@tanstack/react-router";
import { simulateInput, simulateRace } from "@/lib/simulate.server";

// Public, read-only HTTP form of the "simulate" contract: the stored predictions moved by the race
// simulator's what-ifs (src/lib/simulate-core.ts), capped at SERVER_MAX_SIMS races. Writes nothing.
export const Route = createFileRoute("/api/public/simulate")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        let body: unknown;
        try {
          body = await request.json();
        } catch {
          return Response.json({ error: "Body must be JSON" }, { status: 400 });
        }
        const parsed = simulateInput.safeParse(body);
        if (!parsed.success) {
          return Response.json({ error: parsed.error.flatten().fieldErrors }, { status: 400 });
        }
        try {
          return Response.json(await simulateRace(parsed.data));
        } catch {
          return Response.json({ error: "Simulation unavailable" }, { status: 502 });
        }
      },
    },
  },
});
