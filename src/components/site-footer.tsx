import { BASE } from "@/lib/site";

/** Credits for data the site ships (docs/MIGRATION.md, step 5): both builds carry the outlines of data/tracks/. */
export function SiteFooter() {
  return (
    <footer className="mx-auto max-w-[1400px] border-t border-border px-4 py-4 text-xs text-muted-foreground sm:px-6">
      Circuit outlines from{" "}
      <a className="underline hover:text-foreground" href="https://github.com/bacinger/f1-circuits">
        bacinger/f1-circuits
      </a>
      , © Tomislav Bacinger,{" "}
      <a className="underline hover:text-foreground" href={`${BASE}licenses/f1-circuits.txt`}>
        MIT licence
      </a>
      .
    </footer>
  );
}
