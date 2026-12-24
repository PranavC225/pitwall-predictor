import { BASE } from "@/lib/site";

/** Credits for data the site ships (docs/MIGRATION.md, step 5): both builds carry the outlines of data/tracks/, the corners of data/corners.json, the races of data/replay/ and the laps of public/data/quali/. */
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
      . Corner numbers placed by this project, not official; corners per circuit from{" "}
      <a className="underline hover:text-foreground" href="https://github.com/f1db/f1db">
        f1db
      </a>
      ,{" "}
      <a
        className="underline hover:text-foreground"
        href="https://creativecommons.org/licenses/by/4.0/"
      >
        CC BY 4.0
      </a>
      . Race replays and qualifying laps derived from{" "}
      <a className="underline hover:text-foreground" href="https://openf1.org">
        OpenF1
      </a>{" "}
      data, shared under{" "}
      <a
        className="underline hover:text-foreground"
        href="https://creativecommons.org/licenses/by-nc-sa/4.0/"
      >
        CC BY-NC-SA 4.0
      </a>
      .
    </footer>
  );
}
