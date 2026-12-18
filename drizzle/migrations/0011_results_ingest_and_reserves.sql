ALTER TABLE public.drivers ADD COLUMN is_reserve boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.drivers.is_reserve IS 'True for a stand-in driver stored from an ingest request''s reserves list. Never part of the season line-up.';

ALTER TABLE public.results ADD COLUMN points numeric NOT NULL DEFAULT 0;
COMMENT ON COLUMN public.results.points IS 'Championship points scored in the race.';

CREATE TABLE public.sprint_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  race_id uuid NOT NULL REFERENCES public.races(id) ON DELETE CASCADE,
  driver_id uuid NOT NULL REFERENCES public.drivers(id) ON DELETE CASCADE,
  grid_position integer,
  finish_position integer,
  status text NOT NULL DEFAULT 'finished' CHECK (status IN ('finished','dnf','dns','dsq')),
  is_sample boolean NOT NULL DEFAULT false CHECK (NOT is_sample),
  points numeric NOT NULL DEFAULT 0,
  UNIQUE (race_id, driver_id)
);
COMMENT ON TABLE public.sprint_results IS 'The sprint result of a sprint weekend, in the same shape as results.';
CREATE INDEX sprint_results_driver_id_idx ON public.sprint_results (driver_id);
GRANT SELECT ON public.sprint_results TO anon, authenticated;
GRANT ALL ON public.sprint_results TO service_role;
ALTER TABLE public.sprint_results ENABLE ROW LEVEL SECURITY;
CREATE POLICY "Anyone can read sprint_results" ON public.sprint_results FOR SELECT TO anon, authenticated USING (true);

-- Stores the reserves of an ingest request: an unknown code becomes a reserve driver of the team
-- named; a known reserve is reused with his number updated. A line-up driver is never touched.
CREATE FUNCTION public.store_reserves(p_reserves jsonb) RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  r jsonb;
  v_team uuid;
  v_reserve boolean;
  n integer := 0;
BEGIN
  FOR r IN SELECT * FROM jsonb_array_elements(coalesce(p_reserves, '[]'::jsonb)) LOOP
    SELECT id INTO v_team FROM public.teams WHERE name = r->>'team';
    IF v_team IS NULL THEN
      RAISE EXCEPTION 'reserve %: no team named %', r->>'driver_code', r->>'team';
    END IF;
    SELECT is_reserve INTO v_reserve FROM public.drivers WHERE code = r->>'driver_code';
    IF NOT FOUND THEN
      INSERT INTO public.drivers (code, name, number, team_id, is_reserve)
      VALUES (r->>'driver_code', r->>'full_name', (r->>'driver_number')::integer, v_team, true);
    ELSIF v_reserve THEN
      UPDATE public.drivers SET number = (r->>'driver_number')::integer WHERE code = r->>'driver_code';
    ELSE
      RAISE EXCEPTION 'reserve % is on the season line-up', r->>'driver_code';
    END IF;
    n := n + 1;
  END LOOP;
  RETURN n;
END;
$$;
REVOKE ALL ON FUNCTION public.store_reserves(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_reserves(jsonb) TO service_role;

-- Replaces a race weekend's results, all or nothing. A null list leaves that session as it is;
-- an empty list clears it. Entries: {driver_code, grid, finish_position, status, points}.
CREATE FUNCTION public.ingest_results(
  p_race_id uuid,
  p_reserves jsonb,
  p_race jsonb,
  p_sprint jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  n_race integer := 0;
  n_sprint integer := 0;
BEGIN
  PERFORM public.store_reserves(p_reserves);

  IF p_race IS NOT NULL AND jsonb_typeof(p_race) = 'array' THEN
    DELETE FROM public.results WHERE race_id = p_race_id;
    INSERT INTO public.results (race_id, driver_id, grid_position, finish_position, status, points, is_sample)
    SELECT p_race_id, d.id, (e->>'grid')::integer, (e->>'finish_position')::integer,
           e->>'status', (e->>'points')::numeric, false
    FROM jsonb_array_elements(p_race) e
    JOIN public.drivers d ON d.code = e->>'driver_code';
    GET DIAGNOSTICS n_race = ROW_COUNT;
    IF n_race <> jsonb_array_length(p_race) THEN
      RAISE EXCEPTION 'race result names a driver the app does not know';
    END IF;
  END IF;

  IF p_sprint IS NOT NULL AND jsonb_typeof(p_sprint) = 'array' THEN
    DELETE FROM public.sprint_results WHERE race_id = p_race_id;
    INSERT INTO public.sprint_results (race_id, driver_id, grid_position, finish_position, status, points, is_sample)
    SELECT p_race_id, d.id, (e->>'grid')::integer, (e->>'finish_position')::integer,
           e->>'status', (e->>'points')::numeric, false
    FROM jsonb_array_elements(p_sprint) e
    JOIN public.drivers d ON d.code = e->>'driver_code';
    GET DIAGNOSTICS n_sprint = ROW_COUNT;
    IF n_sprint <> jsonb_array_length(p_sprint) THEN
      RAISE EXCEPTION 'sprint result names a driver the app does not know';
    END IF;
  END IF;

  RETURN jsonb_build_object('race', n_race, 'sprint', n_sprint);
END;
$$;
REVOKE ALL ON FUNCTION public.ingest_results(uuid, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_results(uuid, jsonb, jsonb, jsonb) TO service_role;

-- The predictions ingest now stores reserves first, in the same transaction, and looks drivers up
-- by code (a driver_id is still accepted). Called without p_reserves it behaves as before.
DROP FUNCTION public.ingest_predictions(uuid, text, text, timestamptz, jsonb);
CREATE FUNCTION public.ingest_predictions(
  p_race_id uuid,
  p_stage text,
  p_model_version text,
  p_generated_at timestamptz,
  p_drivers jsonb,
  p_reserves jsonb DEFAULT '[]'::jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  n_pred integer;
  n_fac integer;
BEGIN
  PERFORM public.store_reserves(p_reserves);

  DELETE FROM public.predictions WHERE race_id = p_race_id AND stage = p_stage;

  WITH src AS (
    SELECT d AS body,
           coalesce((d->>'driver_id')::uuid,
                    (SELECT x.id FROM public.drivers x WHERE x.code = d->>'driver_code')) AS driver_id
    FROM jsonb_array_elements(p_drivers) d
  ),
  ins AS (
    INSERT INTO public.predictions (race_id, stage, driver_id, variant, p_win, p_podium, model_version, generated_at)
    SELECT p_race_id, p_stage, src.driver_id, 'base',
           (src.body->>'p_win')::numeric, (src.body->>'p_podium')::numeric, p_model_version, p_generated_at
    FROM src
    RETURNING id, driver_id
  ),
  fac AS (
    INSERT INTO public.prediction_factors (prediction_id, factor, value, weight, contribution, raw_value, field_mean)
    SELECT ins.id, f->>'factor', (f->>'value')::numeric, (f->>'weight')::numeric,
           (f->>'contribution')::numeric, (f->>'raw_value')::numeric, (f->>'field_mean')::numeric
    FROM ins
    JOIN src ON src.driver_id = ins.driver_id
    CROSS JOIN LATERAL jsonb_array_elements(src.body->'factors') f
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM ins), (SELECT count(*) FROM fac) INTO n_pred, n_fac;

  RETURN jsonb_build_object('predictions', n_pred, 'factors', n_fac);
END;
$$;
REVOKE ALL ON FUNCTION public.ingest_predictions(uuid, text, text, timestamptz, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_predictions(uuid, text, text, timestamptz, jsonb, jsonb) TO service_role;