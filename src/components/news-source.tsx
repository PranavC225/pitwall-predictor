import { ExternalLink } from "lucide-react";

function httpUrl(raw: string | null): URL | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" || u.protocol === "http:" ? u : null;
  } catch {
    return null;
  }
}

/** Where a news item came from: a link to the source, or a plain label when there is none. */
export function NewsSource({
  name,
  url,
  sample,
}: {
  name: string | null;
  url: string | null;
  sample: boolean;
}) {
  const link = httpUrl(url);
  if (link) {
    return (
      <a
        href={link.href}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex items-center gap-1 text-foreground underline underline-offset-4 hover:no-underline"
      >
        {name ?? link.hostname.replace(/^www\./, "")}
        <ExternalLink className="size-3" aria-hidden />
        <span className="sr-only">(opens in a new tab)</span>
      </a>
    );
  }
  return <span>{name ?? (sample ? "Sample item, no source" : "No source link")}</span>;
}
