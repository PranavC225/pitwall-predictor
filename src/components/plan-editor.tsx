import { useId } from "react";
import { Plus, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { COMPOUNDS, MAX_STOPS, type Stint } from "@/lib/sim-engine";
import { compoundLabel, lapProblem } from "@/lib/simulate-core";

function CompoundSelect({
  value,
  label,
  onChange,
}: {
  value: string;
  label: string;
  onChange: (compound: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="h-8 text-xs" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {COMPOUNDS.map((c) => (
          <SelectItem key={c} value={c}>
            {compoundLabel(c)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const ROW = "grid grid-cols-[3.5rem_4.5rem_minmax(0,1fr)_2rem] items-center gap-2";

/** One driver's exact plan: the starting compound, then each stop's lap and compound. */
export function PlanEditor({
  name,
  plan,
  laps,
  problem,
  onChange,
}: {
  name: string;
  plan: Stint[];
  laps: number;
  problem: string | null;
  onChange: (plan: Stint[]) => void;
}) {
  const set = (k: number, stint: Stint) => onChange(plan.map((s, i) => (i === k ? stint : s)));
  const add = () => {
    const last = plan[plan.length - 1]?.[0] ?? 0;
    onChange([...plan, [Math.max(2, Math.round((last + laps) / 2)), "HARD"]]);
  };
  const oneCompound = new Set(plan.map(([, c]) => c)).size === 1;
  const full = plan.length > MAX_STOPS;
  const problemId = useId();
  const wrong = (k: number) =>
    lapProblem(plan[k]![0], laps) !== null || (k > 1 && plan[k]![0] <= plan[k - 1]![0]);

  return (
    <fieldset className="mb-2 mt-1.5 grid gap-1.5 border-l border-border pl-3 text-xs">
      <legend className="sr-only">Custom plan for {name}</legend>
      {plan.map(([lap, compound], k) => (
        <div key={k} className={ROW}>
          <span className="text-muted-foreground">{k === 0 ? "Start" : `Stop ${k}`}</span>
          {k === 0 ? (
            <span className="text-muted-foreground">on</span>
          ) : (
            <Input
              type="number"
              inputMode="numeric"
              className="num h-8 px-2 aria-invalid:border-foreground md:text-xs"
              aria-label={`Lap of stop ${k} for ${name}`}
              aria-invalid={wrong(k) || undefined}
              aria-describedby={wrong(k) ? problemId : undefined}
              min={2}
              max={laps - 1}
              value={Number.isNaN(lap) ? "" : lap}
              onChange={(e) => set(k, [e.target.valueAsNumber, compound])}
            />
          )}
          <CompoundSelect
            value={compound}
            label={k === 0 ? `Starting tyres for ${name}` : `Tyres at stop ${k} for ${name}`}
            onChange={(c) => set(k, [lap, c])}
          />
          {k > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-8"
              aria-label={`Remove stop ${k} for ${name}`}
              onClick={() => onChange(plan.filter((_, i) => i !== k))}
            >
              <X className="size-3.5" aria-hidden />
            </Button>
          )}
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="h-7 justify-self-start text-xs aria-disabled:opacity-60"
        aria-disabled={full || undefined}
        onClick={() => {
          if (!full) add();
        }}
      >
        <Plus className="size-3" aria-hidden /> Add stop
      </Button>
      {full && <p className="text-muted-foreground">Six stops is the most a plan can have.</p>}
      {problem && (
        <p role="alert" id={problemId}>
          {problem}
        </p>
      )}
      {!problem && oneCompound && (
        <p className="text-muted-foreground">
          The rules require two different compounds in a dry race. The simulator does not enforce
          it.
        </p>
      )}
    </fieldset>
  );
}
