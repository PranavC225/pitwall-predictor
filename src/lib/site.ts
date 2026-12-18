import { IS_STATIC } from "@/lib/data";

/** The site's base path: "/" in the Lovable build, the repository's path on GitHub Pages. */
export const BASE = import.meta.env.BASE_URL;

const GOOGLE_FONTS =
  "https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600&family=JetBrains+Mono:wght@400;500;600&family=Saira+Condensed:wght@500;600;700&display=swap";

/** The fonts' stylesheets: Google Fonts in the Lovable build; in the static build the same fonts served from
 * public/fonts/ (OFL, scripts/static/fetch-fonts.mjs), so the site makes no requests to other hosts. */
export const FONT_LINKS = IS_STATIC
  ? [{ rel: "stylesheet", href: `${BASE}fonts/fonts.css` }]
  : [
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "anonymous" as const },
      { rel: "stylesheet", href: GOOGLE_FONTS },
    ];
