import { createFileRoute } from "@tanstack/react-router";
import { handleIngest } from "@/lib/ingest.server";

// Receives the Python model's odds (docs/predictions-ingest.md). The handler checks the
// INGEST_TOKEN bearer token itself before reading the body.
export const Route = createFileRoute("/api/admin/predictions")({
  server: {
    handlers: {
      POST: async ({ request }) => handleIngest(request),
    },
  },
});
