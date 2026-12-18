import { useServerFn } from "@tanstack/react-start";
import { IS_STATIC, simulateInBrowser } from "@/lib/data";
import { simulate } from "@/lib/pitwall.functions";

/** The lab's simulate call: the server function, or simulate-core in the browser in the static build. */
export function useSimulate() {
  const run = useServerFn(simulate);
  const inBrowser: typeof run = simulateInBrowser;
  return IS_STATIC ? inBrowser : run;
}
