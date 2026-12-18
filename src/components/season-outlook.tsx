import { DriverLink } from "@/components/entity-links";
import type { ExpectedTotals } from "@/lib/model";
import type { DriverLite } from "@/lib/queries";

const TOP = 10;

/**
 * Expected wins and podiums per driver over the season, as two bar columns with their own scales. Bars wear the
 * team colour; the code and the number beside each bar carry the identity and the value in text colours.
 */
export function SeasonOutlook({
  totals,
  drivers,
  races,
}: {
  totals: ExpectedTotals[];
  drivers: Map<string, DriverLite>;
  races: number;
}) {
  const rows = totals
    .flatMap((t) => {
      const driver = drivers.get(t.driver_id);
      return driver ? [{ ...t, driver }] : [];
    })
    .slice(0, TOP);
  if (rows.length === 0) return null;
  const columns = [
    { key: "wins", label: "Expected wins", max: Math.max(...rows.map((r) => r.wins)) },
    { key: "podiums", label: "Expected podiums", max: Math.max(...rows.map((r) => r.podiums)) },
  ] as const;

  return (
    <section className="mt-8" aria-labelledby="season-outlook">
      <h2 id="season-outlook" className="section-title">
        Season outlook
      </h2>
      <p className="mt-1 max-w-3xl text-xs text-muted-foreground">
        Expected wins = sum of each race&apos;s win chance; expected podiums = sum of each
        race&apos;s podium chance. Over the {races} {races === 1 ? "race" : "races"} with odds, each
        at the latest stage the model has sent; top {TOP} drivers by expected wins.
      </p>
      <div className="mt-4 grid gap-x-10 gap-y-6 md:grid-cols-2">
        {columns.map((col) => (
          <figure key={col.key} className="min-w-0">
            <figcaption className="label-caps">{col.label}</figcaption>
            <ol className="mt-2 grid gap-1.5">
              {rows.map((r) => {
                const value = r[col.key];
                const width = col.max > 0 ? (value / col.max) * 100 : 0;
                return (
                  <li
                    key={r.driver_id}
                    className="grid grid-cols-[3rem_minmax(0,1fr)_2.5rem] items-center gap-2"
                    title={`${r.driver.name} (${r.driver.team.short_name}): ${value.toFixed(1)} ${col.label.toLowerCase()}`}
                  >
                    <DriverLink code={r.driver.code} className="num text-xs font-semibold">
                      {r.driver.code}
                    </DriverLink>
                    <span className="h-3 rounded-[2px] bg-foreground/5" aria-hidden>
                      <span
                        className="block h-full rounded-[2px]"
                        style={{ width: `${width}%`, backgroundColor: r.driver.team.color }}
                      />
                    </span>
                    <span className="num text-right text-xs">{value.toFixed(1)}</span>
                  </li>
                );
              })}
            </ol>
          </figure>
        ))}
      </div>
    </section>
  );
}
