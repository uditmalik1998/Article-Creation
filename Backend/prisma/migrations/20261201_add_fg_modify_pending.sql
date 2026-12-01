-- FG Created "Modify" that timed out at the RFC proxy (Cloudflare 524 after 100 s).
-- SAP keeps running, so the change is parked here; a backend job reads SAP
-- (RFC_READ_TABLE) after 10 min, every 5 min, up to 30 min, and saves to the DB
-- once SAP shows the new values (2026-12-01).
-- Must be applied BEFORE the backend deploy.
CREATE TABLE IF NOT EXISTS fg_modify_pending (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    flat_id          TEXT NOT NULL,              -- extraction_results_flat.id
    article_number   VARCHAR(40) NOT NULL,
    env              VARCHAR(10) NOT NULL DEFAULT 'prod',
    changes          JSONB NOT NULL,             -- DB fields, same body as /modify
    sap_changes      JSONB NOT NULL,             -- SAP key -> value sent (NORMT, FREE_CHAR, M_WASH …)
    status           VARCHAR(12) NOT NULL DEFAULT 'PENDING', -- PENDING | DONE | FAILED
    message          TEXT,
    attempts         INT NOT NULL DEFAULT 0,
    created_by       INT,
    created_by_user  JSONB,                      -- {id,email,name,role} for History / modify_user
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
    checked_at       TIMESTAMPTZ,
    resolved_at      TIMESTAMPTZ,
    notified_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_fg_modify_pending_status ON fg_modify_pending (status);
CREATE INDEX IF NOT EXISTS idx_fg_modify_pending_flat ON fg_modify_pending (flat_id);
CREATE INDEX IF NOT EXISTS idx_fg_modify_pending_user ON fg_modify_pending (created_by, notified_at);
