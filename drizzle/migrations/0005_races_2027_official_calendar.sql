-- Corrected official 2027 calendar: rounds, Friday-Sunday dates and sprint weekends.
-- Rows are matched by circuit and updated in place, so every race keeps its id and
-- its weather, results, odds and news stay attached to the same Grand Prix.

-- Step 1: move the rounds out of the way, because (season, round) is unique and
-- is checked row by row.
UPDATE public.races
SET round = round + 100
WHERE season = 2027 AND round BETWEEN 1 AND 24;

-- Step 2: set the official values per circuit.
UPDATE public.races r
SET round = v.round,
    start_date = v.start_date,
    race_date = v.race_date,
    is_sprint = v.is_sprint
FROM (VALUES
  ('bahrain',        1, DATE '2027-03-12', DATE '2027-03-14', true),
  ('jeddah',         2, DATE '2027-03-19', DATE '2027-03-21', false),
  ('albert-park',    3, DATE '2027-04-02', DATE '2027-04-04', true),
  ('suzuka',         4, DATE '2027-04-09', DATE '2027-04-11', true),
  ('shanghai',       5, DATE '2027-04-16', DATE '2027-04-18', false),
  ('miami',          6, DATE '2027-04-30', DATE '2027-05-02', false),
  ('montreal',       7, DATE '2027-05-21', DATE '2027-05-23', true),
  ('monaco',         8, DATE '2027-06-04', DATE '2027-06-06', true),
  ('portimao',       9, DATE '2027-06-18', DATE '2027-06-20', false),
  ('silverstone',   10, DATE '2027-07-02', DATE '2027-07-04', true),
  ('red-bull-ring', 11, DATE '2027-07-09', DATE '2027-07-11', false),
  ('spa',           12, DATE '2027-07-23', DATE '2027-07-25', false),
  ('hungaroring',   13, DATE '2027-07-30', DATE '2027-08-01', false),
  ('monza',         14, DATE '2027-09-03', DATE '2027-09-05', true),
  ('madring',       15, DATE '2027-09-10', DATE '2027-09-12', false),
  ('baku',          16, DATE '2027-09-24', DATE '2027-09-26', false),
  ('istanbul',      17, DATE '2027-10-01', DATE '2027-10-03', false),
  ('marina-bay',    18, DATE '2027-10-08', DATE '2027-10-10', false),
  ('cota',          19, DATE '2027-10-22', DATE '2027-10-24', false),
  ('mexico-city',   20, DATE '2027-10-29', DATE '2027-10-31', false),
  ('interlagos',    21, DATE '2027-11-05', DATE '2027-11-07', true),
  ('las-vegas',     22, DATE '2027-11-19', DATE '2027-11-21', false),
  ('lusail',        23, DATE '2027-12-03', DATE '2027-12-05', true),
  ('yas-marina',    24, DATE '2027-12-10', DATE '2027-12-12', true)
) AS v(slug, round, start_date, race_date, is_sprint)
JOIN public.circuits c ON c.slug = v.slug
WHERE r.circuit_id = c.id AND r.season = 2027;

-- Step 3: refuse to finish unless the calendar is complete.
DO $$
DECLARE
  n_rounds integer;
  n_sprints integer;
BEGIN
  SELECT count(*) FILTER (WHERE round BETWEEN 1 AND 24),
         count(*) FILTER (WHERE is_sprint AND round BETWEEN 1 AND 24)
  INTO n_rounds, n_sprints
  FROM public.races WHERE season = 2027;
  IF n_rounds <> 24 OR n_sprints <> 10
     OR EXISTS (SELECT 1 FROM public.races WHERE season = 2027 AND round > 24) THEN
    RAISE EXCEPTION '2027 calendar incomplete: % rounds, % sprint weekends', n_rounds, n_sprints;
  END IF;
END $$;