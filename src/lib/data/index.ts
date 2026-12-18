import type { Backend } from "./backend";
import { DATA_SOURCE } from "./source";
import { createStaticBackend, fetchTables } from "./static";
import { supabaseBackend } from "./supabase";

export type { Backend } from "./backend";
export { DATA_SOURCE } from "./source";

/** Fixed at build time: VITE_DATA_SOURCE=static reads public/data/, anything else the app's database. */
export const backend: Backend =
  DATA_SOURCE === "static" ? createStaticBackend(fetchTables()) : supabaseBackend;
