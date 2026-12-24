import { useRouterState } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

/** Long enough for a page to put its own title on the tab. */
const TITLE_SETTLES_MS = 300;

/** Tells screen readers that a link opened another page: the browser only does so for full loads. */
export function RouteAnnouncer() {
  const pathname = useRouterState({ select: (s) => s.resolvedLocation?.pathname });
  const last = useRef(pathname);
  const [title, setTitle] = useState("");

  useEffect(() => {
    const from = last.current;
    last.current = pathname;
    if (from === undefined || from === pathname) return;
    const timer = setTimeout(() => setTitle(document.title), TITLE_SETTLES_MS);
    return () => clearTimeout(timer);
  }, [pathname]);

  return (
    <p className="sr-only" role="status">
      {title}
    </p>
  );
}
