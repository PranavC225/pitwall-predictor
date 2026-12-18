import type { ReactNode } from "react";
import { IS_STATIC } from "@/lib/data";

/** An admin control (it calls a server function), rendered as nothing in the static build, which has no server. */
export function adminOnly<P extends object>(
  Component: (props: P) => ReactNode,
): (props: P) => ReactNode {
  return IS_STATIC ? () => null : Component;
}
