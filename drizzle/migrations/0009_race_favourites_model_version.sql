CREATE OR REPLACE VIEW public.race_favourites WITH (security_invoker = on) AS
SELECT DISTINCT ON (race_id, stage) race_id, stage, driver_id, p_win, p_podium, model_version
FROM public.predictions
WHERE variant = 'base'
ORDER BY race_id, stage, p_win DESC;