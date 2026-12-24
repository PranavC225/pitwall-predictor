import { QueryClient } from "@tanstack/react-query";
import { createRouter } from "@tanstack/react-router";
import { PageSkeleton } from "@/components/page-bits";
import { RouteError } from "@/components/route-states";
import { queryDefaults } from "@/lib/loading";
import { routeTree } from "./routeTree.gen";

export const getRouter = () => {
  // One client per request: a module-level QueryClient leaks cached data between SSR requests.
  const queryClient = new QueryClient({ defaultOptions: { queries: queryDefaults } });

  const router = createRouter({
    routeTree,
    context: { queryClient },
    scrollRestoration: true,
    // Lets Query own freshness; set caching defaults on the QueryClient, not the router.
    defaultPreloadStaleTime: 0,
    // One skeleton for every page while its data loads.
    defaultPendingComponent: PageSkeleton,
    // In the main bundle, so that it also shows when a page's own script does not arrive.
    defaultErrorComponent: RouteError,
    defaultPendingMs: 200,
    defaultPendingMinMs: 300,
  });

  return router;
};
