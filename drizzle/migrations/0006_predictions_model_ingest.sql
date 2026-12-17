ALTER TABLE public.predictions ADD COLUMN generated_at timestamptz;
ALTER TABLE public.prediction_factors ADD COLUMN raw_value numeric;
ALTER TABLE public.prediction_factors ADD COLUMN field_mean numeric;

COMMENT ON COLUMN public.predictions.generated_at IS 'When the model computed these odds (from the ingest request); null for the built-in heuristic before its next run.';
COMMENT ON COLUMN public.prediction_factors.raw_value IS 'The input in its own units; null when unknown or for the built-in heuristic.';
COMMENT ON COLUMN public.prediction_factors.field_mean IS 'Mean contribution of this factor over all drivers of the race, stage and variant.';

UPDATE public.prediction_factors pf
SET field_mean = m.mean
FROM (
  SELECT f.id, avg(f.contribution) OVER (PARTITION BY p.race_id, p.stage, p.variant, f.factor) AS mean
  FROM public.prediction_factors f
  JOIN public.predictions p ON p.id = f.prediction_id
) m
WHERE m.id = pf.id;

CREATE INDEX IF NOT EXISTS prediction_factors_prediction_id_idx ON public.prediction_factors (prediction_id);

-- Replaces one race and stage with a model run, all or nothing.
-- The news variant of that stage is cleared too; the app recomputes it from the new base odds.
CREATE FUNCTION public.ingest_predictions(
  p_race_id uuid,
  p_stage text,
  p_model_version text,
  p_generated_at timestamptz,
  p_drivers jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  n_pred integer;
  n_fac integer;
BEGIN
  DELETE FROM public.predictions WHERE race_id = p_race_id AND stage = p_stage;

  WITH ins AS (
    INSERT INTO public.predictions (race_id, stage, driver_id, variant, p_win, p_podium, model_version, generated_at)
    SELECT p_race_id, p_stage, (d->>'driver_id')::uuid, 'base',
           (d->>'p_win')::numeric, (d->>'p_podium')::numeric, p_model_version, p_generated_at
    FROM jsonb_array_elements(p_drivers) d
    RETURNING id, driver_id
  ),
  fac AS (
    INSERT INTO public.prediction_factors (prediction_id, factor, value, weight, contribution, raw_value, field_mean)
    SELECT ins.id, f->>'factor', (f->>'value')::numeric, (f->>'weight')::numeric,
           (f->>'contribution')::numeric, (f->>'raw_value')::numeric, (f->>'field_mean')::numeric
    FROM ins
    JOIN jsonb_array_elements(p_drivers) d ON (d->>'driver_id')::uuid = ins.driver_id
    CROSS JOIN LATERAL jsonb_array_elements(d->'factors') f
    RETURNING 1
  )
  SELECT (SELECT count(*) FROM ins), (SELECT count(*) FROM fac) INTO n_pred, n_fac;

  RETURN jsonb_build_object('predictions', n_pred, 'factors', n_fac);
END;
$$;

REVOKE ALL ON FUNCTION public.ingest_predictions(uuid, text, text, timestamptz, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ingest_predictions(uuid, text, text, timestamptz, jsonb) TO service_role;