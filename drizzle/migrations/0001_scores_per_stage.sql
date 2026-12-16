ALTER TABLE public.scores ADD COLUMN stage text NOT NULL DEFAULT 'post_quali';
ALTER TABLE public.scores ADD COLUMN log_loss_win numeric;

ALTER TABLE public.scores ADD CONSTRAINT scores_stage_check CHECK (stage IN ('pre_season', 'race_week', 'post_quali'));

ALTER TABLE public.scores DROP CONSTRAINT scores_source_check;
ALTER TABLE public.scores ADD CONSTRAINT scores_source_check CHECK (source IN ('model', 'news', 'grid', 'bookmaker'));

ALTER TABLE public.scores DROP CONSTRAINT scores_race_id_source_key;
ALTER TABLE public.scores ADD CONSTRAINT scores_race_id_stage_source_key UNIQUE (race_id, stage, source);