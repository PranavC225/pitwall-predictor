ALTER TABLE public.news_events ADD COLUMN type text NOT NULL DEFAULT 'other';
ALTER TABLE public.news_events ADD COLUMN size text NOT NULL DEFAULT 'small';
ALTER TABLE public.news_events ADD COLUMN confidence numeric NOT NULL DEFAULT 0.5;
ALTER TABLE public.news_events ADD COLUMN source_name text;
ALTER TABLE public.news_events ADD COLUMN source_url text;

-- Backfill the existing sample items from their old impact value.
UPDATE public.news_events SET
  type = CASE
    WHEN headline ILIKE '%reliab%' OR headline ILIKE '%concern%' THEN 'reliability'
    WHEN headline ILIKE '%upgrade%' OR headline ILIKE '%introduced%' OR headline ILIKE '%revised%' THEN 'upgrade'
    ELSE 'other'
  END,
  size = CASE WHEN abs(impact) <= 0.03 THEN 'small' WHEN abs(impact) <= 0.05 THEN 'medium' ELSE 'large' END,
  confidence = 0.7;

ALTER TABLE public.news_events ADD CONSTRAINT news_events_type_check CHECK (type IN ('upgrade', 'penalty', 'reliability', 'driver_change', 'other'));
ALTER TABLE public.news_events ADD CONSTRAINT news_events_size_check CHECK (size IN ('small', 'medium', 'large'));
ALTER TABLE public.news_events ADD CONSTRAINT news_events_confidence_check CHECK (confidence >= 0 AND confidence <= 1);
ALTER TABLE public.news_events ADD CONSTRAINT news_events_source_url_team_id_key UNIQUE (source_url, team_id);

COMMENT ON COLUMN public.news_events.impact IS 'Direction only: its sign sets up/down for type other and driver_change. The size of the effect now comes from size x confidence.';