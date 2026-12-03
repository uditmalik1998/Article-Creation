/**
 * vendorMasterSyncService.ts
 *
 * Copies all vendors from the v2srm Supabase `vendors` table (fed from SAP LFA1) into
 * our master_vendor_details. Read-only on v2srm.
 *
 * 2026-12-03: source switched from the DAB API (DY_SUPPLIER_MST) to v2srm — DAB lagged
 * behind SAP (e.g. 0000204385, created 02-12-2026, was in v2srm but never in DAB).
 * v2srm had every vendor DAB had (10,389) plus the new ones.
 *
 * - Codes are stored WITHOUT leading zeros, as before ("0000204385" → "204385").
 *   v2srm has ~66 codes twice (with and without zeros, identical data) — one row each.
 * - merge_vendor_code: v2srm uses null for "not merged" (DAB used "0"); "0"/"" → null.
 * - Also sets purchasing_blocked (+ its synced_at), so a brand-new vendor is checked at once.
 * - Upsert only: a vendor that disappears from v2srm is never deleted here.
 * - Needs SRM_SUPABASE_SERVICE_KEY (the anon key gets 401 on `vendors` since ~2026-12).
 */

import { prismaClient as prisma } from '../utils/prisma';
import { SRM_SUPABASE_URL, srmSupabaseKey } from './vendorBlockedSyncService';

const PAGE_SIZE = 1000;
const SELECT_COLS = [
  'vendor_code', 'vendor_name', 'vendor_city', 'vendor_region',
  'merge_vendor_code', 'merge_vendor_name', 'merge_vendor_city', 'merge_vendor_region',
  'purchasing_blocked',
].join(',');

interface SrmVendorRow {
  vendor_code: string | null;
  vendor_name: string | null;
  vendor_city: string | null;
  vendor_region: string | null;
  merge_vendor_code: string | null;
  merge_vendor_name: string | null;
  merge_vendor_city: string | null;
  merge_vendor_region: string | null;
  purchasing_blocked: boolean | null;
}

export interface VendorSyncResult {
  upserted: number;
  pages: number;
  durationMs: number;
  startedAt: string;
  source?: string;
  error?: string;
}

// In-memory record of the most recent sync attempt
let lastSyncResult: VendorSyncResult | null = null;
let syncInProgress = false;

export function getLastVendorSyncResult(): VendorSyncResult | null {
  return lastSyncResult;
}

export function isVendorSyncInProgress(): boolean {
  return syncInProgress;
}

/** Trim; empty → null */
function toStr(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  return s || null;
}

/** Vendor code without leading zeros; empty / all-zero → null */
function normCode(val: unknown): string | null {
  const s = toStr(val)?.replace(/^0+/, '');
  return s || null;
}

/** All v2srm vendors, one per normalised code (the zero-padded row wins a tie). */
async function fetchAllSrmVendors(): Promise<{ rows: SrmVendorRow[]; pages: number }> {
  const key = srmSupabaseKey();
  const byCode = new Map<string, SrmVendorRow>();
  let pages = 0;
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const url = `${SRM_SUPABASE_URL}/rest/v1/vendors?select=${SELECT_COLS}`
      + `&order=vendor_code.asc&limit=${PAGE_SIZE}&offset=${offset}`;
    const res = await fetch(url, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) {
      const hint = res.status === 401 ? ' — set SRM_SUPABASE_SERVICE_KEY' : '';
      throw new Error(`v2srm vendors HTTP ${res.status} ${res.statusText}${hint}`);
    }
    const rows = (await res.json()) as SrmVendorRow[];
    pages++;
    for (const r of rows) {
      const code = normCode(r.vendor_code);
      if (!code) continue;
      const padded = String(r.vendor_code ?? '').startsWith('0');
      if (!byCode.has(code) || padded) byCode.set(code, r);
    }
    if (rows.length < PAGE_SIZE) break;
  }
  return { rows: [...byCode.values()], pages };
}

/**
 * Sync all vendor records from v2srm into master_vendor_details.
 * Returns a result summary.
 */
export async function syncVendorMaster(): Promise<VendorSyncResult> {
  if (syncInProgress) {
    throw new Error('Sync already in progress');
  }

  const start = Date.now();
  const startedAt = new Date().toISOString();
  let upserted = 0;
  let pages = 0;

  syncInProgress = true;
  console.log('[VendorSync] Starting vendor master sync from v2srm vendors…');

  try {
    const fetched = await fetchAllSrmVendors();
    pages = fetched.pages;
    // Guard: an empty / tiny answer must never be mistaken for "all vendors".
    if (fetched.rows.length < 1000) {
      throw new Error(`v2srm returned only ${fetched.rows.length} vendors — nothing changed`);
    }

    const now = new Date();
    for (let i = 0; i < fetched.rows.length; i += PAGE_SIZE) {
      const chunk = fetched.rows.slice(i, i + PAGE_SIZE);
      await prisma.$transaction(
        chunk.map((row) => {
          const fields = {
            vendorName:        toStr(row.vendor_name),
            vendorCity:        toStr(row.vendor_city),
            vendorRegion:      toStr(row.vendor_region),
            mergeVendorCode:   normCode(row.merge_vendor_code),
            mergeVendorName:   toStr(row.merge_vendor_name),
            mergeVendorCity:   toStr(row.merge_vendor_city),
            mergeVendorRegion: toStr(row.merge_vendor_region),
            // null = unknown (same rule as the purchasing-blocked sync)
            purchasingBlocked: row.purchasing_blocked ?? null,
            purchasingBlockedSyncedAt: row.purchasing_blocked == null ? null : now,
          };
          return prisma.masterVendorDetail.upsert({
            where: { vendorCode: normCode(row.vendor_code)! },
            update: { ...fields, syncedAt: now },
            create: { vendorCode: normCode(row.vendor_code)!, ...fields },
          });
        }),
      );
      upserted += chunk.length;
      console.log(`[VendorSync] Upserted ${upserted}/${fetched.rows.length}`);
    }

    const durationMs = Date.now() - start;
    console.log(`[VendorSync] Done — ${upserted} vendors from v2srm (${pages} pages, ${durationMs}ms)`);
    lastSyncResult = { upserted, pages, durationMs, startedAt, source: 'v2srm' };
    return lastSyncResult;
  } catch (err: any) {
    const durationMs = Date.now() - start;
    const error = err?.message ?? 'Unknown error';
    console.error(`[VendorSync] Failed after ${pages} pages: ${error}`);
    lastSyncResult = { upserted, pages, durationMs, startedAt, source: 'v2srm', error };
    throw err;
  } finally {
    syncInProgress = false;
  }
}

/**
 * Returns the count of records in master_vendor_details
 * plus the most recent syncedAt timestamp.
 */
export async function getVendorMasterStatus(): Promise<{
  count: number;
  lastSyncedAt: Date | null;
}> {
  const [count, latest] = await Promise.all([
    prisma.masterVendorDetail.count(),
    prisma.masterVendorDetail.findFirst({
      orderBy: { syncedAt: 'desc' },
      select: { syncedAt: true },
    }),
  ]);
  return { count, lastSyncedAt: latest?.syncedAt ?? null };
}
