import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { teamSlug } from "@/lib/format";
import { cn } from "@/lib/utils";

const linkClass = "underline-offset-4 hover:underline focus-visible:underline";

/** A driver's name or code, linked to his page. */
export function DriverLink({
  code,
  className,
  children,
}: {
  code: string;
  className?: string | undefined;
  children: ReactNode;
}) {
  return (
    <Link
      to="/driver/$code"
      params={{ code: code.toLowerCase() }}
      className={cn(linkClass, className)}
    >
      {children}
    </Link>
  );
}

/** A team's name, linked to its page. `name` is the team's full name. */
export function TeamLink({
  name,
  className,
  children,
}: {
  name: string;
  className?: string | undefined;
  children: ReactNode;
}) {
  return (
    <Link to="/team/$slug" params={{ slug: teamSlug(name) }} className={cn(linkClass, className)}>
      {children}
    </Link>
  );
}
