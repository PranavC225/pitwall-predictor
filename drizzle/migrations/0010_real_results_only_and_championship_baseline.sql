-- Real results only: remove the seeded sample results and bookmaker odds, and every score computed from them.
DELETE FROM public.scores
WHERE race_id IN (
  SELECT race_id FROM public.results WHERE is_sample
  UNION
  SELECT race_id FROM public.odds WHERE is_sample
);
DELETE FROM public.results WHERE is_sample = true;
DELETE FROM public.odds WHERE is_sample = true;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.results WHERE is_sample) OR EXISTS (SELECT 1 FROM public.odds WHERE is_sample) THEN
    RAISE EXCEPTION 'sample results or odds remain';
  END IF;
END $$;

-- Sample rows can never be stored again.
ALTER TABLE public.results ADD CONSTRAINT results_not_sample CHECK (NOT is_sample);
ALTER TABLE public.odds ADD CONSTRAINT odds_not_sample CHECK (NOT is_sample);
COMMENT ON COLUMN public.results.is_sample IS 'Always false: results are entered by an admin only; sample rows were removed on 18 Dec 2026.';
COMMENT ON COLUMN public.odds.is_sample IS 'Always false: sample bookmaker odds were removed on 18 Dec 2026.';

-- The championship-order baseline is scored at pre_season and race_week.
ALTER TABLE public.scores DROP CONSTRAINT scores_source_check;
ALTER TABLE public.scores ADD CONSTRAINT scores_source_check
  CHECK (source = ANY (ARRAY['model'::text, 'news'::text, 'grid'::text, 'bookmaker'::text, 'championship'::text]));

-- Last season's final championship position (2026 driver standings, Jolpica, after round 23).
-- Used as the championship order before a season's first race, and as its last tie-break.
ALTER TABLE public.drivers ADD COLUMN last_season_position integer;
COMMENT ON COLUMN public.drivers.last_season_position IS 'Final position in last season''s drivers'' championship; null for a driver who did not take part.';
UPDATE public.drivers d
SET last_season_position = v.position
FROM (VALUES
  ('ANT',1),('VER',2),('RUS',3),('NOR',4),('HAM',5),('LEC',6),('PIA',7),('HAD',8),('LAW',9),('GAS',10),
  ('LIN',11),('COL',12),('BEA',13),('BOR',14),('HUL',15),('SAI',16),('ALO',18),('ALB',19),
  ('STR',22),('BOT',23),('PER',24),('CAM',25)
) AS v(code, position)
WHERE d.code = v.code;