import { useMutation } from "@tanstack/react-query";
import { adminOnly } from "@/lib/admin-only";
import { useHydrated, useLocation, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { LockOpen } from "lucide-react";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { setAdminToken, useAdminToken } from "@/lib/admin-session";
import { ADMIN_TOKEN_HEADER } from "@/lib/admin-token";
import { verifyAdmin } from "@/lib/pitwall.functions";

const MESSAGE = {
  unauthorized: "That token doesn't match.",
  not_configured: "No admin token has been set for this app yet.",
  failed: "Could not check the token. Please try again.",
} as const;

/**
 * Nothing for visitors. The developer opens any page with `#admin` at the end of the address to enter the
 * token; the header then shows "Admin on" for as long as the tab holds it.
 */
export const AdminDialog = adminOnly(AdminDialogControl);

function AdminDialogControl() {
  const token = useAdminToken();
  // The server never sees the hash, so it counts only once the page is hydrated.
  const hydrated = useHydrated();
  const asked = useLocation({ select: (l) => l.hash === "admin" }) && hydrated;
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const verify = useServerFn(verifyAdmin);
  const mutation = useMutation({
    mutationFn: (candidate: string) => verify({ headers: { [ADMIN_TOKEN_HEADER]: candidate } }),
    onSuccess: ({ result }, candidate) => {
      if (result !== "ok") {
        setError(MESSAGE[result]);
        return;
      }
      setAdminToken(candidate);
      close();
      toast.success("Admin unlocked for this tab");
    },
    onError: () => setError(MESSAGE.failed),
  });

  function close() {
    setOpen(false);
    setValue("");
    setError(null);
    if (asked)
      void navigate({ to: ".", search: true, hash: "", replace: true, resetScroll: false });
  }

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const candidate = value.trim();
    if (!candidate) {
      setError("Enter the admin token.");
      return;
    }
    mutation.mutate(candidate);
  };

  if (!token && !asked) return null;
  return (
    <Dialog open={open || asked} onOpenChange={(o) => (o ? setOpen(true) : close())}>
      {token && (
        <DialogTrigger asChild>
          <Button variant="ghost" size="sm" className="label-caps ml-auto h-8 gap-1.5 px-2.5">
            <LockOpen className="size-3.5" aria-hidden />
            Admin on
          </Button>
        </DialogTrigger>
      )}
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Admin</DialogTitle>
          <DialogDescription>
            {token
              ? "Admin is unlocked in this tab. You can run the model from the Season, Race and Strategy lab pages."
              : "Enter the admin token to run the model. It is kept for this browser tab only."}
          </DialogDescription>
        </DialogHeader>
        {token ? (
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setAdminToken(null);
                close();
                toast("Admin locked");
              }}
            >
              Lock admin
            </Button>
          </DialogFooter>
        ) : (
          <form onSubmit={submit} className="grid gap-3" noValidate>
            <div className="grid gap-1.5">
              <Label htmlFor="admin-token">Admin token</Label>
              <Input
                id="admin-token"
                type="password"
                autoComplete="off"
                value={value}
                onChange={(e) => {
                  setValue(e.target.value);
                  setError(null);
                }}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "admin-token-error" : undefined}
              />
              {error && (
                <p id="admin-token-error" role="alert" className="text-xs text-muted-foreground">
                  <span className="text-foreground">{error}</span>
                </p>
              )}
            </div>
            <DialogFooter>
              <Button type="submit" disabled={mutation.isPending}>
                {mutation.isPending ? "Checking…" : "Unlock"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
