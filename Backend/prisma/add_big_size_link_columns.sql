-- Big Size copy link (2026-12-10). Set on the Big Size copy (B- major category):
--   big_size_id              = extraction_results_flat.id of the base (Normal) article it was copied from
--   big_size_generic_article = the base article's SAP generic article number (filled once the base has one)
-- The base row stays untouched; its Big copy is found with WHERE big_size_id = <base id>.
-- Additive and nullable: existing rows are untouched.
ALTER TABLE public.extraction_results_flat
    ADD COLUMN IF NOT EXISTS big_size_id              TEXT,
    ADD COLUMN IF NOT EXISTS big_size_generic_article VARCHAR(100);
CREATE INDEX IF NOT EXISTS idx_extraction_results_flat_big_size_id
    ON public.extraction_results_flat (big_size_id);

-- 2026-12-10: base (Normal) major category on the Big Size copy. Segment Master ranges and the
-- mandatory grid are read with this instead of the B- major category (they have no B- rows).
ALTER TABLE public.extraction_results_flat ADD COLUMN IF NOT EXISTS big_size_base_maj_cat VARCHAR(100);
UPDATE public.extraction_results_flat c SET big_size_base_maj_cat = b.major_category
FROM public.extraction_results_flat b
WHERE c.big_size_id = b.id AND c.big_size_base_maj_cat IS NULL;

-- 2026-12-15: price groups — each Big Size copy keeps only its group's sizes (max 2 copies per base).
ALTER TABLE public.extraction_results_flat ADD COLUMN IF NOT EXISTS big_size_sizes TEXT;
ANALYZE public.extraction_results_flat (big_size_sizes);
