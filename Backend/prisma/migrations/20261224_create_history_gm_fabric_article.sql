-- Per-field change history for GM articles (gm_article_data) and Fabric articles
-- (fabric_article_data). Same shape as history_fg_article.
-- Written by Backend/src/services/articleHistoryService.ts. Applied live 2026-12-24.

CREATE TABLE IF NOT EXISTS public.history_gm_article (
  id              SERIAL PRIMARY KEY,
  article_id      TEXT NOT NULL,
  changed_by_id   INTEGER,
  changed_by_name VARCHAR(200),
  changed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  field_name      VARCHAR(100) NOT NULL,
  old_value       TEXT,
  new_value       TEXT
);
CREATE INDEX IF NOT EXISTS idx_history_gm_article_id   ON public.history_gm_article (article_id);
CREATE INDEX IF NOT EXISTS idx_history_gm_article_time ON public.history_gm_article (changed_at DESC);
ALTER TABLE public.history_gm_article ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.history_fabric_article (
  id              SERIAL PRIMARY KEY,
  article_id      TEXT NOT NULL,
  changed_by_id   INTEGER,
  changed_by_name VARCHAR(200),
  changed_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  field_name      VARCHAR(100) NOT NULL,
  old_value       TEXT,
  new_value       TEXT
);
CREATE INDEX IF NOT EXISTS idx_history_fabric_article_id   ON public.history_fabric_article (article_id);
CREATE INDEX IF NOT EXISTS idx_history_fabric_article_time ON public.history_fabric_article (changed_at DESC);
ALTER TABLE public.history_fabric_article ENABLE ROW LEVEL SECURITY;
