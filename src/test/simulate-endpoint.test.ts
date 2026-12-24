import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ race: null as unknown, raceError: null as unknown }));

// Every read answers with an empty list, the race with what the test sets.
vi.mock("@/integrations/supabase/client", () => {
  const query = {
    select: () => query,
    eq: () => query,
    maybeSingle: () => Promise.resolve({ data: db.race, error: db.raceError }),
    then: (done: (answer: unknown) => unknown) =>
      Promise.resolve({ data: [], error: null }).then(done),
  };
  return { supabase: { from: () => query } };
});

import { Route } from "@/routes/api/public/simulate";

type Handler = (context: { request: Request }) => Promise<Response> | Response;
const { handlers } = (Route.options as unknown as { server: { handlers: Record<string, Handler> } })
  .server;

const URL = "http://localhost/api/public/simulate";
const ask = (body: string) =>
  handlers["POST"]!({ request: new Request(URL, { method: "POST", body }) });

const INPUT = {
  race_id: "00000000-0000-4000-8000-000000000000",
  stage: "pre_season",
  rain_prob: 0.2,
  sc_prob: 0.5,
  n_sims: 100,
};

describe("the public simulate endpoint", () => {
  beforeEach(() => {
    db.race = null;
    db.raceError = null;
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("tells a caller with another method to use POST", async () => {
    const answer = await handlers["ANY"]?.({ request: new Request(URL) });
    expect(answer?.status).toBe(405);
    expect(answer?.headers.get("allow")).toBe("POST");
    expect(await answer?.json()).toEqual({ error: "Use POST with a JSON body" });
  });

  it("answers 404 for a race it does not know", async () => {
    const answer = await ask(JSON.stringify(INPUT));
    expect(answer.status).toBe(404);
    expect(await answer.json()).toEqual({ error: "No race with this race_id" });
  });

  it("still answers 502 when the stored data cannot be read", async () => {
    db.raceError = { message: "no connection" };
    const answer = await ask(JSON.stringify(INPUT));
    expect(answer.status).toBe(502);
    expect(await answer.json()).toEqual({ error: "Simulation unavailable" });
  });

  it.each(["[]", "null", '"hi"', "3"])("says that the body %s is not an object", async (body) => {
    const answer = await ask(body);
    expect(answer.status).toBe(400);
    expect(await answer.json()).toEqual({ error: "Body must be a JSON object" });
  });

  it("names the fields that are wrong", async () => {
    const answer = await ask(JSON.stringify({ ...INPUT, rain_prob: 7 }));
    expect(answer.status).toBe(400);
    expect(Object.keys((await answer.json()).error)).toEqual(["rain_prob"]);
  });
});
