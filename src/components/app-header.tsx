import { Link } from "@tanstack/react-router";
import { AdminDialog } from "@/components/admin-dialog";
import { BASE } from "@/lib/site";

const linkClass =
  "label-caps rounded-[2px] px-2.5 py-1.5 transition-colors hover:text-foreground data-[status=active]:bg-accent data-[status=active]:text-foreground";

export function AppHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background/90 backdrop-blur-sm">
      <div className="mx-auto flex max-w-[1400px] flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2.5 sm:px-6">
        <Link to="/" className="flex items-center gap-2" aria-label="Pitwall 2027 home">
          <img src={`${BASE}favicon.svg`} alt="" className="size-6" />
          <span className="font-display text-xl font-semibold uppercase tracking-wide">
            Pitwall <span className="num text-sm font-normal text-muted-foreground">2027</span>
          </span>
        </Link>
        <nav className="flex flex-wrap items-center gap-1" aria-label="Main">
          <Link to="/" className={linkClass} activeOptions={{ exact: true }}>
            Season
          </Link>
          <Link to="/race" className={linkClass}>
            Race
          </Link>
          <Link to="/lab" className={linkClass}>
            Strategy lab
          </Link>
          <Link to="/scoreboard" className={linkClass}>
            Scoreboard
          </Link>
          <Link to="/news" className={linkClass}>
            News
          </Link>
        </nav>
        <AdminDialog />
      </div>
    </header>
  );
}
