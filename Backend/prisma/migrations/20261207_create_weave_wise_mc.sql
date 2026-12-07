-- Migration: Weave Wise MC — reference photos per (major category, weave, MVGR-2).
--
-- Source: "WEAVE WISE REPORT.xlsx" (sheets MAJ CAT MASTER, WEAVE01, MVGR02).
-- Admin > Expenses > Weave Wise MC shows a folder per major category; inside it,
-- one folder per WEAVE x MVGR-2 combination, named <WEAVE>-<MVGR>-<MAJ_CAT>
-- (e.g. INT-PRT_ABST-M_TEES_HS). Images go to the app's R2 bucket (articlecreation)
-- at weave-wise-mc/<MAJ_CAT>/<WEAVE>-<MVGR>-<MAJ_CAT>/<file>; this table indexes them.
--
-- Apply to the MDM project (hgdftqswlvkspzjtlrll) before deploying the code.

-- The three lists, replaced as a whole by the master Excel upload.
CREATE TABLE IF NOT EXISTS public.weave_wise_master (
  id          SERIAL PRIMARY KEY,
  kind        VARCHAR(10)  NOT NULL,          -- MAJ_CAT | WEAVE | MVGR
  code        VARCHAR(100) NOT NULL,          -- e.g. M_TEES_HS | INT | PRT_ABST
  sort_order  INTEGER      NOT NULL DEFAULT 0, -- order in the Excel sheet
  CONSTRAINT chk_weave_wise_master_kind CHECK (kind IN ('MAJ_CAT', 'WEAVE', 'MVGR')),
  CONSTRAINT uq_weave_wise_master UNIQUE (kind, code)
);

-- One row per uploaded image.
CREATE TABLE IF NOT EXISTS public.weave_wise_image (
  id              SERIAL PRIMARY KEY,
  major_category  VARCHAR(100) NOT NULL,
  weave           VARCHAR(100) NOT NULL,
  mvgr            VARCHAR(100) NOT NULL,
  folder_name     VARCHAR(310) NOT NULL,      -- <WEAVE>-<MVGR>-<MAJ_CAT>
  r2_key          TEXT         NOT NULL,      -- weave-wise-mc/<MAJ_CAT>/<folder_name>/<file>
  file_name       TEXT         NOT NULL,      -- name as uploaded
  mime_type       VARCHAR(100),
  size_bytes      INTEGER,
  uploaded_by     VARCHAR(200),
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_weave_wise_image_key UNIQUE (r2_key)
);

CREATE INDEX IF NOT EXISTS idx_weave_wise_image_folder
  ON public.weave_wise_image (major_category, weave, mvgr);

-- Server-side only (Article Creation backend). No anon access.
ALTER TABLE public.weave_wise_master ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.weave_wise_image  ENABLE ROW LEVEL SECURITY;
