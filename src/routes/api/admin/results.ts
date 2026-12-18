import { createFileRoute } from "@tanstack/react-router";
import { handleResults } from "@/lib/results.server";

// Receives a race weekend's results from the Python job (docs/results-ingest.md). The handler
// checks the INGEST_TOKEN bearer token itself before reading the body.
export const Route = createFileRoute("/api/admin/results")({
  server: {
    handlers: {
      POST: async ({ request }) => handleResults(request),
    },
  },
});
