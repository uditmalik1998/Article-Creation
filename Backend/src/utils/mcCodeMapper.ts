import { prismaClient as prisma } from './prisma';

/**
 * FG major category → MC code / division / sub-division / HSN, all read from
 * major_category_details (2026-12-16). This replaced data/mc-code-list-major-category.json
 * and data/hsncode.json.
 *
 * A major category name is matched on mc_des first (one MC code per mc_des — e.g.
 * IBW_THRM_L, L_CO-ORD_SET_KNITS), then on maj_cat only when that gives a single
 * MC code (IBW_THRM_W / L_CO-ORD_SET have several, so they resolve by mc_des only).
 * The table is cached for 5 minutes so admin edits show up quickly; if a DB read
 * fails the last good copy is kept.
 */

type McRow = { name: string; mcCode: string; division: string | null; subDivision: string | null; hsn: string | null; active: boolean };
type McMaps = { byCategory: Map<string, McRow>; hsnByMcCode: Map<string, string> };

const normalizeCategory = (value?: string | null): string =>
  (value || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_')
    .replace(/_*-_*/g, '-')
    .replace(/[^A-Z0-9_\-]/g, '');

const CACHE_TTL_MS = 5 * 60_000;
let cache: { maps: McMaps; at: number } | null = null;
let loading: Promise<McMaps> | null = null;

async function loadMaps(): Promise<McMaps> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.maps;
  if (loading) return loading;
  loading = (async () => {
    try {
      const rows = await prisma.$queryRaw<{
        maj_cat: string | null; mc_des: string | null; mc_code: string | null;
        div: string | null; sub_div: string | null; hsn_code: string | null; mc_status: string | null;
      }[]>`
        SELECT maj_cat, mc_des, TRIM(mc_code) AS mc_code, TRIM(div) AS div, TRIM(sub_div) AS sub_div,
               TRIM(hsn_code) AS hsn_code, mc_status
        FROM public.major_category_details
        WHERE COALESCE(TRIM(mc_code), '') <> ''
        ORDER BY (mc_status = 'ACT') DESC, id
      `;
      const toRow = (r: (typeof rows)[number], name: string): McRow => ({
        name,
        mcCode: r.mc_code!,
        division: r.div || null,
        subDivision: r.sub_div || null,
        hsn: r.hsn_code || null,
        active: (r.mc_status || '').trim().toUpperCase() !== 'IN',
      });

      const byCategory = new Map<string, McRow>();
      const hsnByMcCode = new Map<string, string>();
      // 1) mc_des — first (ACT-first) row wins.
      for (const r of rows) {
        const key = normalizeCategory(r.mc_des);
        if (key && !byCategory.has(key)) byCategory.set(key, toRow(r, (r.mc_des || '').trim()));
        if (r.hsn_code && !hsnByMcCode.has(r.mc_code!)) hsnByMcCode.set(r.mc_code!, r.hsn_code);
      }
      // 2) maj_cat — only where it maps to exactly one MC code and no mc_des already has the name.
      const codesByMajCat = new Map<string, Set<string>>();
      for (const r of rows) {
        const key = normalizeCategory(r.maj_cat);
        if (!key) continue;
        if (!codesByMajCat.has(key)) codesByMajCat.set(key, new Set());
        codesByMajCat.get(key)!.add(r.mc_code!);
      }
      for (const r of rows) {
        const key = normalizeCategory(r.maj_cat);
        if (!key || byCategory.has(key) || codesByMajCat.get(key)!.size !== 1) continue;
        byCategory.set(key, toRow(r, (r.maj_cat || '').trim()));
      }

      const maps = { byCategory, hsnByMcCode };
      cache = { maps, at: Date.now() };
      return maps;
    } catch (err: any) {
      console.error('[McCode] major_category_details read failed:', err?.message);
      return cache?.maps ?? { byCategory: new Map(), hsnByMcCode: new Map() };
    } finally {
      loading = null;
    }
  })();
  return loading;
}

async function rowFor(majorCategory?: string | null): Promise<McRow | null> {
  const key = normalizeCategory(majorCategory);
  if (!key) return null;
  return (await loadMaps()).byCategory.get(key) ?? null;
}

export const getMcCodeByMajorCategory = async (majorCategory?: string | null): Promise<string | null> =>
  (await rowFor(majorCategory))?.mcCode ?? null;

export const getHsnCodeByMcCode = async (mcCode?: string | number | null): Promise<string | null> => {
  if (mcCode === undefined || mcCode === null) return null;
  const key = String(mcCode).trim();
  if (!key) return null;
  return (await loadMaps()).hsnByMcCode.get(key) || null;
};

/** Division (e.g. "KIDS", "MENS") of a major category. */
export const getDivisionByMajorCategory = async (majorCategory?: string | null): Promise<string | null> =>
  (await rowFor(majorCategory))?.division ?? null;

/** Sub-division (e.g. "IB", "LU") of a major category. */
export const getSubDivisionByMajorCategory = async (majorCategory?: string | null): Promise<string | null> =>
  (await rowFor(majorCategory))?.subDivision ?? null;

/**
 * Whole FG catalog for the frontend (GET /api/article-config/mc-catalog): one entry per
 * name the lookups above accept. `active` = mc_status is not IN.
 */
export async function listMcCatalog(): Promise<Array<{ name: string; mcCode: string; division: string | null; subDivision: string | null; active: boolean }>> {
  const { byCategory } = await loadMaps();
  return Array.from(byCategory.values()).map(({ name, mcCode, division, subDivision, active }) => ({ name, mcCode, division, subDivision, active }));
}
