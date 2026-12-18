import type { HTMLAttributes, ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/** The one empty view: a panel with a clear message, an explanation and, where it helps, an action. */
export function EmptyState({
  title,
  children,
  action,
  className,
  ...props
}: {
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
} & Omit<HTMLAttributes<HTMLDivElement>, "title">) {
  return (
    <div
      className={cn("panel flex flex-col items-center gap-2 px-4 py-12 text-center", className)}
      {...props}
    >
      <p className="text-lg font-medium">{title}</p>
      {children && <p className="max-w-sm text-sm text-muted-foreground">{children}</p>}
      {action}
    </div>
  );
}

/** Shown while a page's data loads: the same outline on every page. */
export function PageSkeleton() {
  return (
    <div className="page" role="status" aria-busy="true" data-testid="page-skeleton">
      <span className="sr-only">Loading…</span>
      <Skeleton className="h-3 w-28" />
      <Skeleton className="mt-2 h-10 w-64 max-w-full sm:h-12" />
      <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-hidden>
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="panel p-4">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="mt-3 h-6 w-3/4" />
            <Skeleton className="mt-4 h-3 w-full" />
            <Skeleton className="mt-2 h-3 w-2/3" />
          </div>
        ))}
      </div>
    </div>
  );
}
