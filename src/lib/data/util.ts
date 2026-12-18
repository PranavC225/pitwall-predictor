export function one<T>(v: T | T[] | null | undefined): T | null {
  if (Array.isArray(v)) return v[0] ?? null;
  return v ?? null;
}
export function fail(what: string, message: string): never {
  console.error(`[pitwall] ${what}: ${message}`);
  throw new Error(`Could not load ${what}`);
}
