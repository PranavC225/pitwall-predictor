import { Cloud, CloudRain, Thermometer, Wind } from "lucide-react";
import { CLIMATE } from "@/lib/climate-years";
import type { WeatherRow } from "@/lib/queries";

const ORDER = ["friday", "saturday", "sunday"];
/** From this chance on, the day gets the rain cloud. */
const RAIN_ICON_FROM = 0.1;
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
  const climate = rows.some((r) => r.is_climate);
  const openMeteo = rows.some((r) => r.source === "open-meteo");
  return (
    <section className="panel p-4" aria-labelledby="weather-heading">
      <div className="flex items-center justify-between gap-2">
        <h2 id="weather-heading" className="label-caps">
          Weather
        </h2>
        {sample && <span className="chip label-caps">Placeholder</span>}
        {climate && <span className="chip label-caps">Usual weather</span>}
      </div>
      {rows.length === 0 ? (
        <p className="mt-3 text-sm text-muted-foreground">
          No forecast stored for this weekend yet.
        </p>
      ) : (
        <div className="mt-3 grid grid-cols-3 gap-2">
          {rows.map((r) => {
            const Icon = r.rain_prob >= RAIN_ICON_FROM ? CloudRain : Cloud;
            return (
              <div key={r.session} className="rounded-[2px] border border-border bg-muted/40 p-2.5">
                <div className="label-caps">{LABEL[r.session] ?? r.session}</div>
                <div className="mt-2 flex items-center gap-1.5">
                  <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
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
                    <dt className="sr-only">
                      {r.is_climate ? "Air temperature" : "Air and track temperature"}
                    </dt>
                    <dd className="num">
                      {r.is_climate ? (
                        `${Math.round(r.air_temp_c)}°`
                      ) : (
                        <>
                          <span className="whitespace-nowrap">{Math.round(r.air_temp_c)}° /</span>{" "}
                          <span className="whitespace-nowrap">
                            {r.track_temp_c === null ? "—" : `${Math.round(r.track_temp_c)}°`}
                          </span>
                        </>
                      )}
                    </dd>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Wind className="size-3 shrink-0" aria-hidden />
                    <dt className="sr-only">Wind</dt>
                    <dd className="num">{Math.round(r.wind_kph)} km/h</dd>
                  </div>
                </dl>
              </div>
            );
          })}
        </div>
      )}
      <p className="mt-3 text-xs text-muted-foreground">
        {climate ? (
          <>
            Not a forecast: that comes about two weeks before the race. Rain chance, air temperature
            and wind as they usually are at these hours, from the days within {CLIMATE.days} days of
            each date in {CLIMATE.from}–{CLIMATE.to}.
          </>
        ) : (
          <>
            {sample ? "Placeholder numbers, not a forecast. " : ""}
            Rain chance, air / track temperature and wind. Typical rain chance at this circuit:{" "}
            <span className="num text-foreground">{Math.round(climatology * 100)}%</span>.
          </>
        )}
        {openMeteo && (
          <>
            {" "}
            {climate ? "Derived" : "Forecast derived"} from{" "}
            <a className="underline hover:text-foreground" href="https://open-meteo.com/">
              Open-Meteo
            </a>{" "}
            data,{" "}
            <a
              className="underline hover:text-foreground"
              href="https://creativecommons.org/licenses/by/4.0/"
            >
              CC BY 4.0
            </a>
            .
          </>
        )}
      </p>
    </section>
  );
}
