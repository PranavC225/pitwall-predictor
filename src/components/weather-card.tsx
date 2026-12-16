import { CloudRain, Thermometer, Wind } from "lucide-react";
import type { WeatherRow } from "@/lib/queries";

const ORDER = ["friday", "saturday", "sunday"];
const LABEL: Record<string, string> = { friday: "FRI", saturday: "SAT", sunday: "SUN" };

export function WeatherCard({
  weather,
  climatology,
}: {
  weather: WeatherRow[];
  climatology: number;
}) {
  const rows = [...weather].sort((a, b) => ORDER.indexOf(a.session) - ORDER.indexOf(b.session));
  const sample = rows.some((r) => r.is_sample);
  return (
    <section className="panel p-4" aria-labelledby="weather-heading">
      <div className="flex items-center justify-between gap-2">
        <h2 id="weather-heading" className="label-caps">
          Weather
        </h2>
        {sample && (
          <span className="label-caps rounded-[2px] border border-border px-1.5 py-0.5">
            Placeholder
          </span>
        )}
      </div>
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No forecast stored for this weekend yet.
        </p>
      ) : (
        <div className="mt-3 grid grid-cols-3 gap-2">
          {rows.map((r) => (
            <div key={r.session} className="rounded-[2px] border border-border bg-muted/40 p-2.5">
              <div className="label-caps">{LABEL[r.session] ?? r.session}</div>
              <div className="mt-2 flex items-center gap-1.5">
                <CloudRain className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                <span className="num text-lg leading-none">{Math.round(r.rain_prob * 100)}%</span>
              </div>
              <div className="mt-1.5 h-1 rounded-[1px] bg-track" aria-hidden>
                <div
                  className="h-full rounded-[1px] bg-foreground/70"
                  style={{ width: `${r.rain_prob * 100}%` }}
                />
              </div>
              <dl className="mt-2.5 space-y-1 text-[0.6875rem] text-muted-foreground">
                <div className="flex items-center gap-1.5">
                  <Thermometer className="size-3 shrink-0" aria-hidden />
                  <dt className="sr-only">Air and track temperature</dt>
                  <dd className="num whitespace-nowrap">
                    {Math.round(r.air_temp_c)}° / {Math.round(r.track_temp_c)}°
                  </dd>
                </div>
                <div className="flex items-center gap-1.5">
                  <Wind className="size-3 shrink-0" aria-hidden />
                  <dt className="sr-only">Wind</dt>
                  <dd className="num">{Math.round(r.wind_kph)} km/h</dd>
                </div>
              </dl>
            </div>
          ))}
        </div>
      )}
      <p className="mt-3 text-xs text-muted-foreground">
        Rain chance, air / track temperature and wind. Typical rain chance at this circuit:{" "}
        <span className="num text-foreground">{Math.round(climatology * 100)}%</span>.
      </p>
    </section>
  );
}
