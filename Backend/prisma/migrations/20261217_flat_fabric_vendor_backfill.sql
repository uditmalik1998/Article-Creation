-- One-time backfill for 20261217_flat_fabric_vendor.sql (apply that first).
-- Fills fabric_vendor_name / _code / _design_no on existing FGs that have a FABRIC ARTICLE NO.,
-- using the same rule as the trigger. updated_at is bumped on changed rows only, so the next
-- nightly Snowflake sync sends them.

-- 1) PREVIEW (no writes): what each FG would get, by source.
select r.source, f.approval_status::text as status, count(*) as fgs
from public.extraction_results_flat f
cross join lateral public.resolve_fabric_vendor(f.fabric_article_number, f.m_fab_vdr, f.vendor_name, f.vendor_code) r
where nullif(trim(f.fabric_article_number), '') is not null
group by 1, 2 order by 1, 2;

-- Fabric Article rows that still say MIX VENDOR (the PD team should enter the real vendor).
select fabric_article_number, approval_status::text as status, vendor_name, vendor_code, design_number,
       fabric_article_description, created_at::date as created
from public.fabric_article_data
where fabric_article_type = 'Fabric Article' and upper(vendor_name) like 'MIX VENDOR%'
order by approval_status, created_at;

-- 2) WRITE (run only after checking the preview). Ran 2026-12-17: 14,154 FGs updated.
-- update public.extraction_results_flat f
--    set fabric_article_number = f.fabric_article_number,   -- fires trg_flat_fabric_vendor
--        updated_at = now() at time zone 'utc'
--   from (select g.id, r.vendor_name, r.vendor_code, r.design_no
--           from public.extraction_results_flat g
--           cross join lateral public.resolve_fabric_vendor(g.fabric_article_number, g.m_fab_vdr, g.vendor_name, g.vendor_code) r
--          where nullif(trim(g.fabric_article_number), '') is not null) x
--  where x.id = f.id
--    and (f.fabric_vendor_name, f.fabric_vendor_code, f.fabric_vendor_design_no)
--        is distinct from (x.vendor_name, x.vendor_code, x.design_no);
