import { useEffect } from "react";

/** Names the tab after what a page shows, where only the data loaded in the browser can tell. */
export function usePageTitle(subject: string) {
  useEffect(() => {
    document.title = `${subject} — Pitwall 2027`;
  }, [subject]);
}
