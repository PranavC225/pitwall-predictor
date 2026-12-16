import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { predict } from "@/lib/pitwall.functions";
import { cn } from "@/lib/utils";

export function RunModelButton({ label = "Re-run model" }: { label?: string }) {
  const run = useServerFn(predict);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: () => run({ data: {} }),
    onSuccess: async (res) => {
      await queryClient.invalidateQueries();
      toast.success(`Model updated: ${res.predictions} predictions across ${res.races} races`);
    },
    onError: () => toast.error("The model run failed. Please try again."),
  });
  return (
    <Button variant="outline" size="sm" onClick={() => mutation.mutate()} disabled={mutation.isPending}>
      <RefreshCw className={cn("size-3.5", mutation.isPending && "animate-spin")} aria-hidden />
      {mutation.isPending ? "Running…" : label}
    </Button>
  );
}
