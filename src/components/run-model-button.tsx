import { useMutation, useQueryClient } from "@tanstack/react-query";
import { adminOnly } from "@/lib/admin-only";
import { useServerFn } from "@tanstack/react-start";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { setAdminToken, useAdminToken } from "@/lib/admin-session";
import { ADMIN_TOKEN_HEADER } from "@/lib/admin-token";
import { predict } from "@/lib/pitwall.functions";
import { cn } from "@/lib/utils";

/** Shown only once an admin token has been entered in the Admin dialog. */
export const RunModelButton = adminOnly(RunModelButtonControl);

function RunModelButtonControl({ label = "Re-run model" }: { label?: string }) {
  const token = useAdminToken();
  const run = useServerFn(predict);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (adminToken: string) =>
      run({ data: {}, headers: { [ADMIN_TOKEN_HEADER]: adminToken } }),
    onSuccess: async (res) => {
      if (!res.ok) {
        if (res.reason === "unauthorized") {
          setAdminToken(null);
          toast.error("The admin token was rejected. Enter it again under Admin.");
        } else {
          toast.error("No admin token has been set for this app yet.");
        }
        return;
      }
      await queryClient.invalidateQueries();
      toast.success(
        `Model updated: ${res.summary.predictions} predictions across ${res.summary.races} races` +
          (res.summary.model_stages > 0
            ? `; ${res.summary.model_stages} race stages kept from the Python model`
            : ""),
      );
    },
    onError: () => toast.error("The model run failed. Please try again."),
  });
  if (!token) return null;
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => mutation.mutate(token)}
      disabled={mutation.isPending}
    >
      <RefreshCw className={cn("size-3.5", mutation.isPending && "animate-spin")} aria-hidden />
      {mutation.isPending ? "Running…" : label}
    </Button>
  );
}
