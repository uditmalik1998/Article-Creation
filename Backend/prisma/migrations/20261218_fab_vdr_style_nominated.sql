-- M_FAB_VDR gets a third value STYLE-NOMINATED (shown as STYLE NOMINATED) on 2026-12-18.
-- resolve_fabric_vendor: STYLE-NOMINATED takes the FG's own vendor like NON-NOMINATED when the
-- fabric article has no real vendor. Everything else is unchanged from 20261217_flat_fabric_vendor.sql.
-- Existing FGs are not touched (no FG has STYLE-NOMINATED yet). Safe to re-run.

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
  elsif (found and f.ft = 'FG') or upper(trim(coalesce(p_fab_vdr, ''))) in ('NON-NOMINATED', 'STYLE-NOMINATED') then
    -- The FG's own vendor; never MIX VENDOR (a placeholder, not a vendor) -> empty.
    return query select case when fg_real then trim(p_fg_vendor_name) end,
                        case when fg_real then nullif(ltrim(trim(p_fg_vendor_code), '0'), '') end,
                        case when found then nullif(trim(f.dn), '') end, 'style'::text;
  else
    return query select null::text, null::text, case when found then nullif(trim(f.dn), '') end,
                        (case when found then 'fabric_no_vendor' else 'not_found' end)::text;
  end if;
end $$;

