-- FG fabric vendor + vendor design number, filled from the FG's FABRIC ARTICLE NO. (2026-12-17).
--
-- New columns on extraction_results_flat (kept by triggers, never typed by users):
--   fabric_vendor_name, fabric_vendor_code, fabric_vendor_design_no
-- The nightly Snowflake sync adds them to BRONZE.ARTICLE_CREATION_EXTRACTION_RESULTS_FLAT by itself.
-- Not in the Prisma model on purpose: the app reads them with raw SQL only, so a deploy before
-- this file is applied cannot break Prisma queries.
--
-- Rule (public.resolve_fabric_vendor, also used by GET /api/approver/fabric-vendor for the card):
--   * no fabric article number                       -> all empty
--   * the fabric article has a real vendor            -> that vendor + its design number
--     (SRM fabrics = M_FAB_TYPE "FABRIC NOMINATED")
--     MIX VENDOR is never stored: if the FG's own vendor is MIX VENDOR the fabric vendor stays empty.
--   * the fabric says MIX VENDOR / empty, and it is a fabric made from an FG, or the FG is
--     NON-NOMINATED ("STYLE NOMINATED")               -> the FG's own vendor (it brings the fabric)
--   * otherwise                                       -> vendor empty, design number from the fabric
-- Vendor codes are stored without leading zeros (0000200681 -> 200681), like vendor_code.
--
-- Applied to Supabase (Ai-auto-mdm) 2026-12-17. Safe to re-run. Backfill: see 20261217_flat_fabric_vendor_backfill.sql.

alter table public.extraction_results_flat
  add column if not exists fabric_vendor_name      varchar(200),
  add column if not exists fabric_vendor_code      varchar(100),
  add column if not exists fabric_vendor_design_no varchar(255);

-- The fabric-side trigger finds FGs by fabric number.
create index if not exists idx_flat_fabric_article_number on public.extraction_results_flat (fabric_article_number);

create or replace function public.resolve_fabric_vendor(
  p_fab_no text, p_fab_vdr text, p_fg_vendor_name text, p_fg_vendor_code text)
returns table (vendor_name text, vendor_code text, design_no text, source text)
language plpgsql stable as $$
declare
  fab_no text := nullif(trim(p_fab_no), '');
  f record;
  real_vendor boolean;
  fg_real boolean := nullif(trim(p_fg_vendor_name), '') is not null and upper(trim(p_fg_vendor_name)) not like 'MIX VENDOR%';
begin
  if fab_no is null then
    return query select null::text, null::text, null::text, 'none'::text;
    return;
  end if;

  select d.vendor_name as vn, d.vendor_code as vc, d.design_number as dn, d.fabric_article_type as ft
    into f
    from public.fabric_article_data d
   where d.fabric_article_number = fab_no
   order by (d.approval_status::text = 'APPROVED') desc,
            (d.fabric_article_type in ('Fabric Article', 'UPLOADER')) desc,
            d.updated_at desc nulls last
   limit 1;

  real_vendor := found and nullif(trim(f.vn), '') is not null and upper(trim(f.vn)) not like 'MIX VENDOR%';

  if real_vendor then
    return query select trim(f.vn), nullif(ltrim(trim(f.vc), '0'), ''), nullif(trim(f.dn), ''), 'fabric'::text;
  elsif (found and f.ft = 'FG') or upper(trim(coalesce(p_fab_vdr, ''))) = 'NON-NOMINATED' then
    -- The FG's own vendor; never MIX VENDOR (a placeholder, not a vendor) -> empty.
    return query select case when fg_real then trim(p_fg_vendor_name) end,
                        case when fg_real then nullif(ltrim(trim(p_fg_vendor_code), '0'), '') end,
                        case when found then nullif(trim(f.dn), '') end, 'style'::text;
  else
    return query select null::text, null::text, case when found then nullif(trim(f.dn), '') end,
                        (case when found then 'fabric_no_vendor' else 'not_found' end)::text;
  end if;
end $$;

comment on function public.resolve_fabric_vendor(text, text, text, text) is
  'FG fabric vendor / vendor design number from its fabric article number. Used by trg_flat_fabric_vendor and GET /api/approver/fabric-vendor.';

-- FG side: recompute when the fabric number, M_FAB_VDR or the FG vendor changes.
create or replace function public.flat_set_fabric_vendor() returns trigger
language plpgsql as $$
declare r record;
begin
  select * into r from public.resolve_fabric_vendor(new.fabric_article_number, new.m_fab_vdr, new.vendor_name, new.vendor_code);
  new.fabric_vendor_name      := r.vendor_name;
  new.fabric_vendor_code      := r.vendor_code;
  new.fabric_vendor_design_no := r.design_no;
  return new;
end $$;

drop trigger if exists trg_flat_fabric_vendor on public.extraction_results_flat;
create trigger trg_flat_fabric_vendor
  before insert or update of fabric_article_number, m_fab_vdr, vendor_name, vendor_code
  on public.extraction_results_flat
  for each row execute function public.flat_set_fabric_vendor();

-- Fabric side: when a fabric article's number / vendor / design / status changes, refresh the FGs
-- that use it. updated_at is bumped so the nightly Snowflake sync picks the change up.
create or replace function public.fabric_refresh_flat_vendor() returns trigger
language plpgsql as $$
declare nums text[];
begin
  nums := array_remove(array[nullif(trim(new.fabric_article_number), ''),
                             case when tg_op = 'UPDATE' then nullif(trim(old.fabric_article_number), '') end], null);
  if cardinality(nums) = 0 then return null; end if;
  update public.extraction_results_flat f
     set fabric_article_number = f.fabric_article_number,   -- fires trg_flat_fabric_vendor
         updated_at = now() at time zone 'utc'
    from (select g.id, r.vendor_name, r.vendor_code, r.design_no
            from public.extraction_results_flat g
            cross join lateral public.resolve_fabric_vendor(g.fabric_article_number, g.m_fab_vdr, g.vendor_name, g.vendor_code) r
           where g.fabric_article_number = any(nums)) x
   where x.id = f.id
     and (f.fabric_vendor_name, f.fabric_vendor_code, f.fabric_vendor_design_no)
         is distinct from (x.vendor_name, x.vendor_code, x.design_no);
  return null;
end $$;

drop trigger if exists trg_fabric_refresh_flat_vendor on public.fabric_article_data;
create trigger trg_fabric_refresh_flat_vendor
  after insert or update of fabric_article_number, vendor_name, vendor_code, design_number, approval_status, fabric_article_type
  on public.fabric_article_data
  for each row execute function public.fabric_refresh_flat_vendor();
