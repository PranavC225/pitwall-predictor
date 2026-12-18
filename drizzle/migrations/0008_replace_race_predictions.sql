-- Replaces everything runPredict owns for one race, all or nothing: every news variant,
-- every base row that is not the Python model's, their factors and the race's scores.
-- Base rows whose model_version starts with 'pitwall-model/' are never deleted or written.
CREATE FUNCTION public.replace_race_predictions(
  p_race_id uuid,
  p_predictions jsonb,
  p_factors jsonb,
  p_scores jsonb
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  n_pred integer;
  n_fac integer;
  n_score integer;
BEGIN
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_predictions) r
    WHERE r->>'variant' = 'base'
      AND (starts_with(r->>'model_version', 'pitwall-model/')
        OR EXISTS (
          SELECT 1 FROM public.predictions p
          WHERE p.race_id = p_race_id AND p.stage = r->>'stage' AND p.variant = 'base'
            AND starts_with(p.model_version, 'pitwall-model/')))
  ) THEN
    RAISE EXCEPTION 'refusing to write base odds for a stage the Python model owns';
  END IF;

  DELETE FROM public.predictions
  WHERE race_id = p_race_id
    AND (variant <> 'base' OR NOT starts_with(model_version, 'pitwall-model/'));

  INSERT INTO public.predictions (id, race_id, stage, driver_id, variant, p_win, p_podium, model_version, generated_at)
  SELECT (r->>'id')::uuid, p_race_id, r->>'stage', (r->>'driver_id')::uuid, r->>'variant',
         (r->>'p_win')::numeric, (r->>'p_podium')::numeric, r->>'model_version',
         (r->>'generated_at')::timestamptz
  FROM jsonb_array_elements(p_predictions) r;
  GET DIAGNOSTICS n_pred = ROW_COUNT;

  INSERT INTO public.prediction_factors (prediction_id, factor, value, weight, contribution, field_mean)
  SELECT (f->>'prediction_id')::uuid, f->>'factor', (f->>'value')::numeric, (f->>'weight')::numeric,
         (f->>'contribution')::numeric, (f->>'field_mean')::numeric
  FROM jsonb_array_elements(p_factors) f;
  GET DIAGNOSTICS n_fac = ROW_COUNT;

  DELETE FROM public.scores WHERE race_id = p_race_id;
  INSERT INTO public.scores (race_id, stage, source, brier_win, brier_podium, log_loss_win, n_drivers, computed_at)
  SELECT p_race_id, s->>'stage', s->>'source', (s->>'brier_win')::numeric, (s->>'brier_podium')::numeric,
         (s->>'log_loss_win')::numeric, (s->>'n_drivers')::integer, (s->>'computed_at')::timestamptz
  FROM jsonb_array_elements(p_scores) s;
  GET DIAGNOSTICS n_score = ROW_COUNT;

  RETURN jsonb_build_object('predictions', n_pred, 'factors', n_fac, 'scores', n_score);
END;
$$;

REVOKE ALL ON FUNCTION public.replace_race_predictions(uuid, jsonb, jsonb, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.replace_race_predictions(uuid, jsonb, jsonb, jsonb) TO service_role;