import { useMutation } from "@tanstack/react-query";
import { adminOnly } from "@/lib/admin-only";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { setAdminToken, useAdminToken } from "@/lib/admin-session";
import { ADMIN_TOKEN_HEADER } from "@/lib/admin-token";
import { lapCheckInput, LAP_TIMEOUT_MESSAGE, lapRequestError } from "@/lib/apify-core";
import { runLapCheck } from "@/lib/apify.functions";

export const PythonCheck = adminOnly(PythonCheckControl);

function PythonCheckControl() {
  const token = useAdminToken();
  const run = useServerFn(runLapCheck);
  const [year, setYear] = useState("2025");
  const [country, setCountry] = useState("Japan");
  const [session, setSession] = useState("Race");
  const [validation, setValidation] = useState<string | null>(null);
  const mutation = useMutation({
    retry: false,
    mutationFn: async (input: { year: number; country_name: string; session_name: string }) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          run({ data: input, headers: { [ADMIN_TOKEN_HEADER]: token ?? "" } }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error(LAP_TIMEOUT_MESSAGE)), 100_000);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
    onSuccess: (result) => {
      if (!result.ok && "reason" in result && result.reason === "unauthorized") setAdminToken(null);
    },
  });
  if (!token) return null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = lapCheckInput.safeParse({
      year: Number(year),
      country_name: country,
      session_name: session,
    });
    if (!parsed.success) {
      setValidation("Enter a year from 2023 to 2100, a country, and a session name.");
      return;
    }
    setValidation(null);
    mutation.mutate(parsed.data);
  };
  const result = mutation.isPending ? undefined : mutation.data;
  const error =
    validation ??
    (mutation.isError
      ? lapRequestError(mutation.error)
      : result && !result.ok
        ? result.message
        : null);
  return (
    <section className="panel mt-5 p-4" aria-labelledby="python-check-heading">
      <h2 id="python-check-heading" className="label-caps">
        Python check
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Runs your private Pitwall Actor on Apify. This can take up to a minute. Nothing is saved to
        the database.
      </p>
      <form onSubmit={submit} className="mt-3 flex flex-wrap items-end gap-3">
        <div className="grid gap-1">
          <Label htmlFor="lap-year">Year</Label>
          <Input
            id="lap-year"
            className="num w-24"
            type="number"
            value={year}
            onChange={(e) => setYear(e.target.value)}
            disabled={mutation.isPending}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="lap-country">Country</Label>
          <Input
            id="lap-country"
            value={country}
            onChange={(e) => setCountry(e.target.value)}
            disabled={mutation.isPending}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="lap-session">Session</Label>
          <Input
            id="lap-session"
            value={session}
            onChange={(e) => setSession(e.target.value)}
            disabled={mutation.isPending}
          />
        </div>
        <Button type="submit" variant="outline" disabled={mutation.isPending}>
          {mutation.isPending ? "Running Python check…" : "Run"}
        </Button>
      </form>
      <div aria-live="polite" className="mt-3 text-sm">
        {mutation.isPending && (
          <p className="text-muted-foreground">Waiting for Apify to finish…</p>
        )}
        {error && (
          <p role="alert" className="whitespace-pre-wrap break-words">
            {error}
          </p>
        )}
        {result?.ok && (
          <p>
            Total lap count:{" "}
            <span className="num" data-testid="lap-total">
              {result.total_laps}
            </span>{" "}
            · {result.items.length} drivers
          </p>
        )}
      </div>
      {result?.ok &&
        (result.items.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">
            The Actor returned no lap rows for this session.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-xs" aria-label="Python lap results">
              <thead className="label-caps">
                <tr>
                  {["driver_code", "team_name", "laps_recorded", "best_lap_s", "median_lap_s"].map(
                    (name) => (
                      <th key={name} className="whitespace-nowrap border-b border-border px-3 py-2">
                        {name}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {result.items.map((item, index) => (
                  <tr key={`${item.driver_code}-${index}`} className="border-b border-border">
                    <td className="num px-3 py-2">{item.driver_code ?? "—"}</td>
                    <td className="px-3 py-2">{item.team_name ?? "—"}</td>
                    <td className="num px-3 py-2">{item.laps_recorded}</td>
                    <td className="num px-3 py-2">{item.best_lap_s?.toFixed(3) ?? "—"}</td>
                    <td className="num px-3 py-2">{item.median_lap_s?.toFixed(3) ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
    </section>
  );
}
