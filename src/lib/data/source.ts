export type DataSource = "supabase" | "static";

/** The backend chosen at build time by VITE_DATA_SOURCE. Unset means supabase: the Lovable build never sets it. */
export function dataSource(env: Record<string, unknown>): DataSource {
  const value = env["VITE_DATA_SOURCE"];
  if (value === undefined || value === "" || value === "supabase") return "supabase";
  if (value === "static") return "static";
  throw new Error(`VITE_DATA_SOURCE must be "supabase" or "static", not ${JSON.stringify(value)}`);
}

export const DATA_SOURCE: DataSource = dataSource(import.meta.env);
