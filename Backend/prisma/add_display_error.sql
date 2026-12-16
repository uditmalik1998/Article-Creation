
-- 2026-12-16: plain-language SAP error for FG FAILED rows (applied via migration add_display_error_to_flat)
ALTER TABLE extraction_results_flat ADD COLUMN IF NOT EXISTS display_error TEXT;
