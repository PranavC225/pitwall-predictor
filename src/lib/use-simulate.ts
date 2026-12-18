import { useServerFn } from "@tanstack/react-start";
import { IS_STATIC, simulateInBrowser } from "@/lib/data";
import { simulate } from "@/lib/pitwall.functions";
import { simulateInput } from "@/lib/simulate-input";

/** The lab's simulate call: the server function, or simulate-core in the browser in the static build. */
export function useSimulate() {
  const run = useServerFn(simulate);
  const inBrowser: typeof run = async (options) =>
    simulateInBrowser({ data: simulateInput.parse(options?.data) });
  return IS_STATIC ? inBrowser : run;
}
