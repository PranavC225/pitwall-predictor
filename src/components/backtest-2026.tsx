import { BACKTEST, BACKTEST_RACES, type Outcome, verdict } from "@/lib/backtest-2026";
import type { Stage } from "@/lib/model";
import { cn } from "@/lib/utils";

const REPORT = "https://github.com/PranavC225/pitwall-predictor/blob/main/reports/backtest.md";

/** How the model that makes the odds scored on last season's races, apart from the live scores of 2027. */
export function Backtest2026({
  stage,
  stageLabel,
  outcome,
}: {
  stage: Stage;
  stageLabel: string;
  outcome: Outcome;
}) {
  const result = BACKTEST[stage];
  const rows = [
    { name: "Pitwall model", note: "makes the model odds on this site", score: result.model },
    { name: "LightGBM", note: "another kind of model on the same data", score: result.lightgbm },
    { name: result.baseline.name, note: "odds from that order alone", score: result.baseline },
    { name: "Equal odds", note: "the same for every driver", score: result.equal },
  ];
  const best = Math.min(...rows.map((r) => r.score[outcome]));
  const { given, won } = result.favourite;
  return (
    <section className="panel mt-4" aria-labelledby="backtest-heading">
      <div className="p-4 pb-0">
        <h2 id="backtest-heading" className="section-title">
          Tested on the 2026 season
        </h2>
        <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">
          The model's inputs and settings were chosen on the 2023–2025 seasons, then tested on the{" "}
          {BACKTEST_RACES} races of 2026. Each race was predicted only from the races before it,
          back to 2018. Lower is better; bold marks the best score.
        </p>
      </div>
      <table className="mt-3 w-full text-sm">
        <caption className="label-caps px-4 pb-2 text-left">
          {stageLabel} · {outcome === "win" ? "Race win" : "Podium"}
        </caption>
        <thead>
          <tr className="border-b border-border text-left">
            <th scope="col" className="label-caps px-4 py-2 font-normal">
              Odds from
            </th>
            <th scope="col" className="label-caps px-4 py-2 text-right font-normal">
              Average Brier score
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name} className="border-b border-border">
              <th scope="row" className="px-4 py-2 text-left font-normal">
                {r.name}
                <span className="block text-xs text-muted-foreground">{r.note}</span>
              </th>
              <td
                className={cn(
                  "num px-4 py-2 text-right",
                  r.score[outcome] === best
                    ? "font-semibold text-foreground"
                    : "text-muted-foreground",
                )}
              >
                {r.score[outcome].toFixed(4)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="max-w-3xl space-y-2 p-4 text-sm text-muted-foreground">
        <p className="text-foreground">{verdict(stage, outcome)}</p>
        {outcome === "win" && (
          <p>
            Its favourite won {won} of the {BACKTEST_RACES} races (
            {Math.round((won / BACKTEST_RACES) * 100)}%); it had given the favourite {given}% on
            average.
          </p>
        )}
        <p>
          LightGBM did worse than the model on the 2023–2025 seasons, so the model stayed. Both had
          been scored on 2026 once before that comparison was made. In {BACKTEST_RACES} races a
          small difference can be chance.{" "}
          <a className="underline hover:text-foreground" href={REPORT}>
            Full report
          </a>
        </p>
      </div>
    </section>
  );
}
