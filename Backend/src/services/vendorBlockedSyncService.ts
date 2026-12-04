/**
 * vendorBlockedSyncService.ts
 *
 * Shared v2srm access + the purchasing-blocked Save & Submit guard.
 *
 * History: 2026-11-24 a separate cron (06:00 / 12:00 IST) copied v2srm
 * `vendors.purchasing_blocked` into master_vendor_details. Removed 2026-12-04 at the user's
 * request — the vendor master sync (vendorMasterSyncService, 11:00 / 15:00 IST) reads the
 * same v2srm table and sets purchasing_blocked itself.
 *
 * Codes: v2srm has leading zeros ("0000200370"), ours don't ("200370") — match on ltrim(code, '0').
 */

import { prismaClient as prisma } from '../utils/prisma';

export const SRM_SUPABASE_URL = 'https://pymdqnnwwxrgeolvgvgv.supabase.co';

/**
 * Key for reading v2srm REST. NOTE (2026-12-03): the public anon key now gets 401 on
 * `vendors` — production needs SRM_SUPABASE_SERVICE_KEY for the vendor master sync.
 */
export function srmSupabaseKey(): string {
  return process.env.SRM_SUPABASE_SERVICE_KEY
    || process.env.SRM_SUPABASE_ANON_KEY
    || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InB5bWRxbm53d3hyZ2VvbHZndmd2Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NTMzMzU0NzYsImV4cCI6MjA2ODkxMTQ3Nn0.jUrb0jIg6qjj2Rlh9DxYesSnbstoD4uoDCswqOqAkUM';
}

const normCode = (code: unknown): string => String(code ?? '').trim().replace(/^0+/, '');

/**
 * Save & Submit guard (FG / Fabric / GM, 2026-11-24): returns a user-facing message when
 * any of the given articles has a purchasing-blocked vendor, else null. NULL flag = allowed.
 */
export async function blockedVendorSubmitMessage(
  articles: { vendorCode: string | null; designNumber?: string | null; id: string }[],
): Promise<string | null> {
  const codes = [...new Set(articles.map((a) => normCode(a.vendorCode)).filter(Boolean))];
  if (codes.length === 0) return null;
  const rows = await prisma.$queryRaw<{ code: string; vendor_name: string | null }[]>`
    SELECT ltrim(vendor_code, '0') AS code, vendor_name
      FROM public.master_vendor_details
     WHERE purchasing_blocked = true
       AND ltrim(vendor_code, '0') = ANY(${codes}::text[])`;
  if (rows.length === 0) return null;
  const nameByCode = new Map(rows.map((r) => [r.code, r.vendor_name]));
  const hits = articles
    .filter((a) => nameByCode.has(normCode(a.vendorCode)))
    .map((a) => {
      const code = normCode(a.vendorCode);
      const name = nameByCode.get(code);
      return `${a.designNumber || a.id}: vendor ${code}${name ? ` (${name})` : ''}`;
    });
  return `Vendor is blocked for purchasing — pick another vendor before Save & Submit. ${hits.join('; ')}`;
}
