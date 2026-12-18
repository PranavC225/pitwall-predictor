import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { adminOnly } from "@/lib/admin-only";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { setAdminToken, useAdminToken } from "@/lib/admin-session";
import { ADMIN_TOKEN_HEADER } from "@/lib/admin-token";
import { resultsQuery, type DriverLite, type StoredResult } from "@/lib/queries";
import { saveResult } from "@/lib/results.functions";
import {
  pointsFor,
  RESULT_STATUSES,
  type ResultSession,
  type ResultStatus,
} from "@/lib/results-core";

const STATUS_LABEL: Record<ResultStatus, string> = {
  finished: "Finished",
  dnf: "Did not finish",
  dns: "Did not start",
  dsq: "Disqualified",
};
const SESSION_LABEL: Record<ResultSession, string> = { race: "Race", sprint: "Sprint" };

interface Row {
  /** The line-up driver whose seat this is. */
  seat: string;
  /** Who drove it: the line-up driver or a reserve of his team. */
  driver: string;
  grid: string;
  finish: string;
  status: string;
  points: string;
}

const wholeOrNull = (text: string): number | null => (text.trim() === "" ? null : Number(text));

/** One row per seat of the season line-up, filled from the stored result when there is one. */
function initialRows(drivers: DriverLite[], stored: StoredResult[], session: ResultSession): Row[] {
  const byDriver = new Map(stored.map((r) => [r.driver_id, r]));
  const usedReserves = new Set<string>();
  const lineup = drivers
    .filter((d) => !d.is_reserve)
    .sort((a, b) => a.team.sort_order - b.team.sort_order || a.code.localeCompare(b.code));
  return lineup.map((seat) => {
    let who = seat;
    let row = byDriver.get(seat.id);
    if (!row) {
      const standIn = drivers.find(
        (d) =>
          d.is_reserve &&
          d.team.id === seat.team.id &&
          byDriver.has(d.id) &&
          !usedReserves.has(d.id),
      );
      if (standIn) {
        usedReserves.add(standIn.id);
        who = standIn;
        row = byDriver.get(standIn.id);
      }
    }
    return {
      seat: seat.code,
      driver: who.code,
      grid: row?.grid_position != null ? String(row.grid_position) : "",
      finish: row?.finish_position != null ? String(row.finish_position) : "",
      status: row?.status ?? "finished",
      points: String(row ? row.points : pointsFor(session, null)),
    };
  });
}

const selectClass =
  "h-8 rounded-md border border-input bg-transparent px-2 text-sm focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50";

function SessionForm({
  round,
  session,
  drivers,
  stored,
  token,
}: {
  round: number;
  session: ResultSession;
  drivers: DriverLite[];
  stored: StoredResult[];
  token: string;
}) {
  const queryClient = useQueryClient();
  const save = useServerFn(saveResult);
  const [rows, setRows] = useState(() => initialRows(drivers, stored, session));
  // A stored result that is off the full scale was entered with reduced points.
  const [reduced, setReduced] = useState(() =>
    stored.some((r) => Math.abs(r.points - pointsFor(session, r.finish_position)) > 1e-9),
  );
  const byCode = new Map(drivers.map((d) => [d.code, d]));
  const mutation = useMutation({
    retry: false,
    mutationFn: () =>
      save({
        headers: { [ADMIN_TOKEN_HEADER]: token },
        data: {
          round,
          session,
          reduced_points: reduced,
          entries: rows.map((r) => ({
            driver_code: r.driver,
            grid: wholeOrNull(r.grid),
            finish_position: wholeOrNull(r.finish),
            status: r.status,
            points: reduced ? Number(r.points) : pointsFor(session, wholeOrNull(r.finish)),
          })),
        },
      }),
    onSuccess: async (result) => {
      if (!result.ok) {
        if ("reason" in result && result.reason === "unauthorized") setAdminToken(null);
        return;
      }
      await Promise.all(
        [["race", round], ["scores"], ["calendar"]].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      );
    },
  });
  const update = (index: number, patch: Partial<Row>) =>
    setRows((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
  const [typo, setTypo] = useState<string | null>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const bad = rows.find((r) =>
      [r.grid, r.finish, reduced ? r.points || "x" : "0"].some(
        (v) => v.trim() !== "" && !Number.isFinite(Number(v)),
      ),
    );
    setTypo(bad ? `${bad.driver}: Grid, Finish and Points must be numbers.` : null);
    if (!bad) mutation.mutate();
  };
  const result = mutation.isPending ? undefined : mutation.data;
  const errors = typo
    ? [typo]
    : mutation.isError
      ? ["The result could not be saved. Check your connection and try again."]
      : result && !result.ok
        ? result.errors
        : [];
  const name = SESSION_LABEL[session].toLowerCase();

  return (
    <form onSubmit={submit} className="mt-3">
      <div className="flex items-center gap-2">
        <Checkbox
          id={`reduced-${session}`}
          checked={reduced}
          disabled={mutation.isPending}
          onCheckedChange={(v) => {
            const on = v === true;
            setReduced(on);
            // Back on the full scale, points follow the positions again.
            setRows((prev) =>
              prev.map((r) => ({
                ...r,
                points: String(pointsFor(session, wholeOrNull(r.finish))),
              })),
            );
          }}
        />
        <Label htmlFor={`reduced-${session}`}>Reduced points</Label>
        <span className="text-xs text-muted-foreground">
          {reduced
            ? "Enter each driver's points; none may exceed the full scale for the position."
            : "Points follow the finishing position."}
        </span>
      </div>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-sm" aria-label={`${SESSION_LABEL[session]} result`}>
          <thead className="label-caps">
            <tr>
              {["Driver", "Grid", "Finish", "Status", "Points"].map((h) => (
                <th key={h} className="whitespace-nowrap border-b border-border px-2 py-2">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => {
              const seat = byCode.get(r.seat);
              if (!seat) return null;
              const standIns = drivers.filter((d) => d.is_reserve && d.team.id === seat.team.id);
              const who = byCode.get(r.driver) ?? seat;
              return (
                <tr key={r.seat} className="border-b border-border">
                  <td className="px-2 py-1.5">
                    <div className="flex items-center gap-2">
                      <span
                        aria-hidden
                        className="h-5 w-1 shrink-0 rounded-[1px]"
                        style={{ backgroundColor: seat.team.color }}
                      />
                      {standIns.length > 0 ? (
                        <select
                          aria-label={`Driver in ${seat.code}'s seat`}
                          className={selectClass}
                          value={r.driver}
                          disabled={mutation.isPending}
                          onChange={(e) => update(i, { driver: e.target.value })}
                        >
                          {[seat, ...standIns].map((d) => (
                            <option key={d.code} value={d.code}>
                              {d.code} · {d.name}
                              {d.is_reserve ? " (reserve)" : ""}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span>
                          <span className="num">{who.code}</span>{" "}
                          <span className="text-muted-foreground">{who.name}</span>
                        </span>
                      )}
                    </div>
                  </td>
                  <td className="px-2 py-1.5">
                    <Input
                      aria-label={`${who.code} grid slot`}
                      className="num h-8 w-16"
                      inputMode="numeric"
                      placeholder="—"
                      value={r.grid}
                      disabled={mutation.isPending}
                      onChange={(e) => update(i, { grid: e.target.value })}
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <Input
                      aria-label={`${who.code} finishing position`}
                      className="num h-8 w-16"
                      inputMode="numeric"
                      placeholder="—"
                      value={r.finish}
                      disabled={mutation.isPending}
                      onChange={(e) =>
                        update(i, {
                          finish: e.target.value,
                          ...(reduced
                            ? {}
                            : { points: String(pointsFor(session, wholeOrNull(e.target.value))) }),
                        })
                      }
                    />
                  </td>
                  <td className="px-2 py-1.5">
                    <select
                      aria-label={`${who.code} status`}
                      className={selectClass}
                      value={r.status}
                      disabled={mutation.isPending}
                      onChange={(e) => update(i, { status: e.target.value })}
                    >
                      {RESULT_STATUSES.map((s) => (
                        <option key={s} value={s}>
                          {STATUS_LABEL[s]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="px-2 py-1.5">
                    <Input
                      aria-label={`${who.code} points`}
                      className="num h-8 w-20"
                      inputMode="decimal"
                      value={
                        reduced ? r.points : String(pointsFor(session, wholeOrNull(r.finish)) || 0)
                      }
                      readOnly={!reduced}
                      disabled={mutation.isPending}
                      onChange={(e) => update(i, { points: e.target.value })}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        Leave Grid empty for a pit-lane start or no slot, and Finish empty for a driver who was not
        classified.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" disabled={mutation.isPending}>
          {mutation.isPending ? `Saving ${name} result…` : `Save ${name} result`}
        </Button>
        <div aria-live="polite" className="text-sm">
          {result?.ok && (
            <p data-testid="result-saved">
              Saved: {session === "race" ? result.stored.race : result.stored.sprint} drivers. The
              race has been re-scored.
            </p>
          )}
        </div>
      </div>
      {errors.length > 0 && (
        <div role="alert" className="mt-3 text-sm" data-testid="result-errors">
          <p>Nothing was saved. Fix {errors.length === 1 ? "this" : "these"} and save again:</p>
          <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
            {errors.map((e) => (
              <li key={e} className="break-words">
                {e}
              </li>
            ))}
          </ul>
        </div>
      )}
    </form>
  );
}

/** Admin only: enter or correct a race or sprint result by hand, for the exceptions. */
export const ResultEntry = adminOnly(ResultEntryControl);

function ResultEntryControl({
  race,
  drivers,
}: {
  race: { id: string; round: number; is_sprint: boolean };
  drivers: DriverLite[];
}) {
  const token = useAdminToken();
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState<ResultSession>("race");
  const stored = useQuery({ ...resultsQuery(race.id), enabled: token !== null && open });
  if (!token) return null;
  const current = stored.data ? stored.data[session] : undefined;
  return (
    <section className="panel mt-5 p-4" aria-labelledby="result-entry-heading">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 id="result-entry-heading" className="label-caps">
            Enter result
          </h2>
          <p className="mt-1 text-xs text-muted-foreground">
            For a race stopped early or changed by the stewards. Results normally arrive from the
            Python job; saving here replaces the stored {race.is_sprint ? "race or sprint" : "race"}{" "}
            result and re-scores the race.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Close" : "Open form"}
        </Button>
      </div>
      {open && (
        <div className="mt-3">
          {race.is_sprint && (
            <div className="flex gap-1" role="group" aria-label="Session">
              {(["race", "sprint"] as const).map((s) => (
                <Button
                  key={s}
                  type="button"
                  size="sm"
                  variant={s === session ? "default" : "outline"}
                  aria-pressed={s === session}
                  onClick={() => setSession(s)}
                >
                  {SESSION_LABEL[s]}
                </Button>
              ))}
            </div>
          )}
          {stored.isError ? (
            <p role="alert" className="mt-3 text-sm">
              The stored result could not be loaded.
            </p>
          ) : current === undefined ? (
            <p className="mt-3 text-sm text-muted-foreground">Loading the stored result…</p>
          ) : (
            <>
              <p className="mt-3 text-xs text-muted-foreground" data-testid="result-stored">
                {current.length > 0
                  ? `A ${session} result for ${current.length} drivers is stored; the form shows it.`
                  : `No ${session} result is stored yet.`}
              </p>
              <SessionForm
                key={`${session}-${stored.dataUpdatedAt}`}
                round={race.round}
                session={session}
                drivers={drivers}
                stored={current}
                token={token}
              />
            </>
          )}
        </div>
      )}
    </section>
  );
}
