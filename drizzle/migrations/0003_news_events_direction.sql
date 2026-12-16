ALTER TABLE public.news_events ADD COLUMN direction text;

-- Existing rows: direction from the sign of the old impact value (0 -> none).
UPDATE public.news_events SET direction = CASE WHEN impact > 0 THEN 'up' WHEN impact < 0 THEN 'down' ELSE 'none' END;

ALTER TABLE public.news_events ADD CONSTRAINT news_events_direction_check CHECK (direction IS NOT NULL AND direction IN ('up', 'down', 'none'));

CREATE FUNCTION public.news_events_default_direction() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  IF NEW.direction IS NULL THEN
    IF NEW.type = 'upgrade' THEN
      NEW.direction := 'up';
    ELSIF NEW.type IN ('penalty', 'reliability') THEN
      NEW.direction := 'down';
    ELSE
      RAISE EXCEPTION 'news_events.direction must be set (up, down or none) for type %', NEW.type;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.news_events_default_direction() FROM public, anon, authenticated;

CREATE TRIGGER news_events_default_direction BEFORE INSERT OR UPDATE ON public.news_events
FOR EACH ROW EXECUTE FUNCTION public.news_events_default_direction();

COMMENT ON COLUMN public.news_events.impact IS 'DEPRECATED: replaced by direction, size and confidence';