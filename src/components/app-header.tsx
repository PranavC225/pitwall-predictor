import { Link, useHydrated } from "@tanstack/react-router";
import { Menu, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AdminDialog } from "@/components/admin-dialog";
import { Button } from "@/components/ui/button";
import { BASE } from "@/lib/site";

const NAV = [
  { to: "/", label: "Season" },
  { to: "/race", label: "Race" },
  { to: "/lab", label: "Strategy lab" },
  { to: "/replay", label: "Replay" },
  { to: "/qualifying", label: "Qualifying" },
  { to: "/scoreboard", label: "Scoreboard" },
  { to: "/news", label: "News" },
] as const;

// Match on the path alone, so shared links with tracking parameters (?utm_source=…) or a hash still mark
// their page. Module constants keep the options' identity stable across renders.
const NAV_ACTIVE = {
  exact: { exact: true, includeSearch: false, includeHash: false },
  prefix: { includeSearch: false, includeHash: false },
} as const;

const linkClass =
  "label-caps rounded-[2px] px-2.5 py-1.5 transition-colors hover:text-foreground data-[status=active]:bg-accent data-[status=active]:text-foreground";

export function AppHeader() {
  const [open, setOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  const hydrated = useHydrated();
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      // The focused menu link goes away with the menu.
      menuButton.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <header className="sticky top-0 z-40 border-b border-border bg-background">
      <a
        href="#main"
        className="label-caps sr-only rounded-[2px] bg-primary px-3 py-2 text-primary-foreground focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-50"
      >
        Skip to content
      </a>
      <div className="mx-auto flex max-w-[1400px] items-center gap-x-6 px-4 py-2.5 sm:px-6">
        <Link
          key={`home:${hydrated}`}
          to="/"
          className="flex items-center gap-2"
          aria-label="Pitwall 2027 home"
          activeOptions={NAV_ACTIVE.exact}
          // Not a nav item: no "active" class (aria-current still marks the home page).
          activeProps={{}}
        >
          <img src={`${BASE}favicon.svg`} alt="" className="size-6" />
          <span className="font-display text-xl font-semibold uppercase tracking-wide">
            Pitwall <span className="num text-sm font-normal text-muted-foreground">2027</span>
          </span>
        </Link>
        <nav className="hidden items-center gap-1 min-[880px]:flex" aria-label="Main">
          {NAV.map((item) => (
            <Link
              // The static build's HTML shell is rendered at "/", and hydration keeps its attributes, so
              // "Season" would stay active on every page. Remounting once hydrated sets them from the real URL.
              key={`${item.to}:${hydrated}`}
              to={item.to}
              className={linkClass}
              activeOptions={item.to === "/" ? NAV_ACTIVE.exact : NAV_ACTIVE.prefix}
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <div className="ml-auto flex items-center gap-1">
          <AdminDialog />
          <Button
            ref={menuButton}
            variant="ghost"
            size="icon"
            className="-my-1 size-11 min-[880px]:hidden"
            aria-label={open ? "Close menu" : "Open menu"}
            aria-expanded={open}
            aria-controls="mobile-nav"
            onClick={() => setOpen((o) => !o)}
          >
            {open ? <X aria-hidden /> : <Menu aria-hidden />}
          </Button>
        </div>
      </div>
      {open && (
        <nav
          id="mobile-nav"
          className="grid border-t border-border px-2 py-2 min-[880px]:hidden"
          aria-label="Main"
        >
          {NAV.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className={`${linkClass} px-3 py-3`}
              activeOptions={item.to === "/" ? NAV_ACTIVE.exact : NAV_ACTIVE.prefix}
              onClick={() => setOpen(false)}
            >
              {item.label}
            </Link>
          ))}
        </nav>
      )}
    </header>
  );
}
