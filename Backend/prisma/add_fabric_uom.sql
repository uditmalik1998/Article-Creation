-- UOM row in the Fabric Article FAB card (2026-12-22). Applied to Supabase the same day.
ALTER TABLE public.fabric_article_data ADD COLUMN IF NOT EXISTS uom varchar(10);
COMMENT ON COLUMN public.fabric_article_data.uom IS 'UOM picked in the Fabric FAB card: YD / KG / M. Saved in the DB only, not sent to SAP. No default';
