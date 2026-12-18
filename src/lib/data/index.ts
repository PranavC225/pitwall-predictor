import type { Backend } from "./backend";
import { DATA_SOURCE } from "./source";
import { createStaticBackend, fetchTables, simulateFromTables } from "./static";
import { supabaseBackend } from "./supabase";

export type { Backend } from "./backend";
export { DATA_SOURCE } from "./source";

/** The static GitHub Pages build: no database, no server functions, no admin controls (docs/SPEC.md, Hosting). */
export const IS_STATIC = DATA_SOURCE === "static";

const load = fetchTables();

/** Fixed at build time: VITE_DATA_SOURCE=static reads public/data/, anything else the app's database. */
export const backend: Backend = IS_STATIC ? createStaticBackend(load) : supabaseBackend;

/** The lab's simulation without a server, for the static build. */
export const simulateInBrowser = ({ data }: { data: Parameters<typeof simulateFromTables>[1] }) =>
  simulateFromTables(load, data);
