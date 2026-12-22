-- GM Duplicate button (2026-12-22). Applied to Supabase the same day.
ALTER TABLE public.gm_article_data ADD COLUMN IF NOT EXISTS isduplicate boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.gm_article_data.isduplicate IS 'true = made with the Duplicate button on the GM New page; division, sub-division and major category are locked';
