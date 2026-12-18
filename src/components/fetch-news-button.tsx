import { useMutation, useQueryClient } from "@tanstack/react-query";
import { adminOnly } from "@/lib/admin-only";
import { useServerFn } from "@tanstack/react-start";
import { Newspaper } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { setAdminToken, useAdminToken } from "@/lib/admin-session";
import { ADMIN_TOKEN_HEADER } from "@/lib/admin-token";
import { fetchNews } from "@/lib/news.functions";

const FAILURE = {
  not_configured: "No admin token has been set for this app yet.",
  not_found: "This race could not be found.",
  credits: "The workspace is out of credits, so news could not be fetched.",
  failed: "News could not be fetched. Please try again.",
} as const;

/** Admin only. Fetches news for one race when pressed; nothing is fetched on page load. */
export const FetchNewsButton = adminOnly(FetchNewsButtonControl);

function FetchNewsButtonControl({ raceId }: { raceId: string }) {
  const token = useAdminToken();
  const run = useServerFn(fetchNews);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (adminToken: string) =>
      run({ data: { race_id: raceId }, headers: { [ADMIN_TOKEN_HEADER]: adminToken } }),
    onSuccess: async (res) => {
      if (!res.ok) {
        if (res.reason === "unauthorized") {
          setAdminToken(null);
          toast.error("The admin token was rejected. Enter it again under Admin.");
        } else {
          toast.error(FAILURE[res.reason]);
        }
        return;
      }
      await queryClient.invalidateQueries();
      const s = res.summary;
      const parts = [
        s.saved === 1 ? "1 new item saved" : `${s.saved} new items saved`,
        s.skipped_existing > 0 ? `${s.skipped_existing} already stored` : "",
        s.failed_teams > 0 ? `${s.failed_teams} of ${s.teams} teams could not be checked` : "",
      ].filter(Boolean);
      toast.success(`News fetched: ${parts.join(", ")}. Odds updated.`);
    },
    onError: () => toast.error(FAILURE.failed),
  });
  if (!token) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => mutation.mutate(token)}
      disabled={mutation.isPending}
    >
      <Newspaper className="size-3.5" aria-hidden />
      {mutation.isPending ? "Fetching news…" : "Fetch news"}
    </Button>
  );
}
