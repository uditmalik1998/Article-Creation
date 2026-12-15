/**
 * Variant Creation Service
 *
 * After a generic ExtractionResultFlat is created, this service reads the
 * active sizes for the MAJ_CAT from the `maj_cat_sizes` table (status='ACT')
 * and creates size variant copies of the generic article.
 */
import { randomUUID } from 'crypto';
import { prismaClient as prisma } from '../utils/prisma';

/**
 * Active sizes for a major category, read from the `maj_cat_sizes` table
 * (status = 'ACT'). Replaces the old active-size-mapping.xlsx source.
 * Order is preserved by row id (the order the size master was uploaded in).
 */
export async function getSizesForMajCat(majCat: string): Promise<string[]> {
  const upper = (majCat || '').trim().toUpperCase();
  if (!upper) return [];

  const rows = await prisma.$queryRaw<{ size: string }[]>`
    SELECT size
    FROM maj_cat_sizes
    WHERE UPPER(TRIM(major_category)) = ${upper}
      AND UPPER(TRIM(status)) = 'ACT'
      AND size IS NOT NULL AND TRIM(size) <> ''
    ORDER BY id
  `;

  const seen = new Set<string>();
  const out: string[] = [];
  for (const r of rows) {
    const s = String(r.size).trim();
    if (s && !seen.has(s)) { seen.add(s); out.push(s); }
  }
  return out;
}

/**
 * Server-side size guard: is `size` allowed for `majorCategory`?
 * Calls the Supabase RPC public.is_size_allowed via Prisma (no @supabase/supabase-js).
 * Throws on DB error so callers can surface a 500.
 */
export async function isSizeAllowed(majorCategory: string, size: string): Promise<boolean> {
  const mc = (majorCategory || '').trim();
  const sz = (size || '').trim();
  if (!mc || !sz) return false;
  const rows = await prisma.$queryRaw<{ ok: boolean }[]>`
    SELECT public.is_size_allowed(${mc}, ${sz}) AS ok
  `;
  return rows[0]?.ok === true;
}

// Fields that should NOT be synced from generic to variants (variant-specific)
export const VARIANT_ONLY_FIELDS = ['variantSize', 'variantColor', 'size', 'colour'];

export async function createVariantsForGeneric(genericId: string): Promise<void> {
  try {
    const generic = await prisma.extractionResultFlat.findUnique({ where: { id: genericId } });
    if (!generic || !generic.majorCategory) return;
    if (!generic.isGeneric) return;

    const sizes = await getSizesForMajCat(generic.majorCategory);
    if (sizes.length === 0) {
      console.log(`[VariantCreation] No sizes found for ${generic.majorCategory}`);
      return;
    }

    console.log(`[VariantCreation] Creating ${sizes.length} variants for ${generic.majorCategory}`);

    const {
      id: _id, jobId: _jobId, imageUncPath: _unc, createdAt: _ca, updatedAt: _ua,
      approvalStatus: _as, approvedBy: _ab, approvedAt: _aat,
      sapSyncStatus: _sss, sapArticleId: _sai, sapSyncMessage: _ssm,
      isGeneric: _ig,
      imageExtractionRawData: _ied1,
      ...rest
    } = generic;

    for (const size of sizes) {
      try {
        const variantId = randomUUID();

        // Write only to fg_variants_article_data (new table).
        // Legacy variants already in extraction_results_flat are kept as-is for reads.
        await prisma.fgVariantArticleData.create({
          data: {
            id: variantId,
            genericArticleId: genericId,
            genericArticleNumber: generic.articleNumber || null,
            variantColor: generic.colour || null,
            variantSize: size,
            division: generic.division || null,
            subDivision: generic.subDivision || null,
            majorCategory: generic.majorCategory || null,
            vendorName: generic.vendorName || null,
            vendorCode: generic.vendorCode || null,
            designNumber: generic.designNumber || null,
            mrp: generic.mrp ?? null,
            rate: generic.rate ?? null,
            imageUrl: generic.imageUrl || null,
            approvalStatus: 'PENDING',
            sapSyncStatus: 'NOT_SYNCED',
          },
        });

        console.log(`[VariantCreation] Created variant size=${size} for generic=${genericId}`);
      } catch (err: any) {
        console.error(`[VariantCreation] Failed for size ${size}:`, err?.message);
      }
    }
  } catch (err: any) {
    console.error('[VariantCreation] Unexpected error:', err?.message);
  }
}

/** big_size_sizes ("36,38") → upper-cased set; null when the article has no size limit. */
export function parseBigSizeSizes(v: string | null | undefined): Set<string> | null {
  const list = (v ?? '').split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);
  return list.length ? new Set(list) : null;
}

export async function addColorVariants(
  genericId: string,
  color: string,
  sizesOverride?: string[],
  imageUrlOverride?: string,
): Promise<number> {
  const generic = await prisma.extractionResultFlat.findUnique({ where: { id: genericId } });
  if (!generic) return 0;
  // Set parts get variants too, from their own category's sizes.

  if (!generic.majorCategory) throw new Error('No Major Category found on this article — cannot create variants.');
  let allowedSizes = await getSizesForMajCat(generic.majorCategory);
  if (allowedSizes.length === 0) throw new Error(`No active sizes are defined for Major Category "${generic.majorCategory}". Please upload them via the Size Master in the Admin page.`);
  // A Big Size copy only has its price group's sizes (big_size_sizes, 2026-12-15).
  const groupSizes = parseBigSizeSizes(generic.bigSizeSizes);
  if (groupSizes) {
    allowedSizes = allowedSizes.filter((s) => groupSizes.has(s.trim().toUpperCase()));
    if (allowedSizes.length === 0) throw new Error(`None of this Big Size article's sizes (${generic.bigSizeSizes}) are active for "${generic.majorCategory}".`);
  }

  // Manual mode: restrict to the requested sizes, keeping only those actually
  // allowed for this Major Category (the dropdown is MC-filtered, but this also
  // guards against tampering). Auto mode (no override) uses all allowed sizes.
  const requestedSizes = sizesOverride && sizesOverride.length > 0
    ? allowedSizes.filter((s) => sizesOverride.some((o) => o.trim().toUpperCase() === s.trim().toUpperCase()))
    : allowedSizes;
  if (requestedSizes.length === 0) throw new Error('None of the selected sizes are valid for this Major Category.');

  // Skip any (size, color) combinations that already exist for this generic so
  // re-adding a color for a new size never duplicates existing variant rows.
  const colorUpper = color.trim().toUpperCase();
  const existingForColor = await prisma.fgVariantArticleData.findMany({
    where: { genericArticleId: genericId },
    select: { variantSize: true, variantColor: true },
  });
  const existingSizesForColor = new Set(
    existingForColor
      .filter((v) => (v.variantColor || '').trim().toUpperCase() === colorUpper)
      .map((v) => (v.variantSize || '').trim().toUpperCase()),
  );
  const sizes = requestedSizes.filter((s) => !existingSizesForColor.has(s.trim().toUpperCase()));
  if (sizes.length === 0) return 0; // every requested size already has this color

  // A per-color image (uploaded in the Add Color flow) overrides the generic's
  // image so every size of this color shows that color's photo.
  const variantImageUrl = (imageUrlOverride && imageUrlOverride.trim()) || generic.imageUrl || '';

  let created = 0;
  for (const size of sizes) {
    try {
      const colorVariantId = randomUUID();
      // Write only to fg_variants_article_data (new table).
      // Legacy variants already in extraction_results_flat are kept as-is for reads.
      await prisma.fgVariantArticleData.create({
        data: {
          id: colorVariantId,
          genericArticleId: genericId,
          genericArticleNumber: generic.articleNumber || null,
          variantColor: color,
          variantSize: size,
          division: generic.division || null,
          subDivision: generic.subDivision || null,
          majorCategory: generic.majorCategory || null,
          vendorName: generic.vendorName || null,
          vendorCode: generic.vendorCode || null,
          designNumber: generic.designNumber || null,
          mrp: generic.mrp ?? null,
          rate: generic.rate ?? null,
          imageUrl: variantImageUrl || null,
          approvalStatus: 'PENDING',
          sapSyncStatus: 'NOT_SYNCED',
        },
      });

      created++;
    } catch (err: any) {
      console.error(`[VariantCreation] addColor failed for size=${size}:`, err?.message);
    }
  }
  return created;
}

/**
 * Major category changed on a generic: its size variants were built from the old
 * category's sizes, so delete them and re-create every colour (keeping its photo)
 * with all active sizes of the new category. The caller must already have
 * checked that no variant is in SAP and passes the new category's sizes.
 * One read + one transaction (deleteMany + createMany), so the save stays quick.
 */
export async function rebuildVariantsForMajCat(
  generic: {
    id: string; articleNumber: string | null; division: string | null; subDivision: string | null;
    majorCategory: string | null; vendorName: string | null; vendorCode: string | null;
    designNumber: string | null; mrp: any; rate: any; imageUrl: string | null;
  },
  sizes: string[],
): Promise<{ colors: string[]; created: number }> {
  const old = await prisma.fgVariantArticleData.findMany({
    where: { genericArticleId: generic.id },
    orderBy: { createdAt: 'asc' },
    select: { variantColor: true, imageUrl: true },
  });
  const imageByColor = new Map<string, string | null>();
  for (const v of old) {
    const color = (v.variantColor || '').trim().toUpperCase();
    if (color && !imageByColor.has(color)) imageByColor.set(color, v.imageUrl || generic.imageUrl || null);
  }
  const rows = [...imageByColor].flatMap(([color, imageUrl]) =>
    sizes.map((size) => ({
      id: randomUUID(),
      genericArticleId: generic.id,
      genericArticleNumber: generic.articleNumber || null,
      variantColor: color,
      variantSize: size,
      division: generic.division || null,
      subDivision: generic.subDivision || null,
      majorCategory: generic.majorCategory || null,
      vendorName: generic.vendorName || null,
      vendorCode: generic.vendorCode || null,
      designNumber: generic.designNumber || null,
      mrp: generic.mrp ?? null,
      rate: generic.rate ?? null,
      imageUrl,
      approvalStatus: 'PENDING',
      sapSyncStatus: 'NOT_SYNCED',
    })),
  );
  await prisma.$transaction([
    prisma.fgVariantArticleData.deleteMany({ where: { genericArticleId: generic.id } }),
    prisma.fgVariantArticleData.createMany({ data: rows }),
  ]);
  return { colors: [...imageByColor.keys()], created: rows.length };
}

export async function syncGenericToVariants(genericId: string, updatedData: Record<string, any>): Promise<void> {
  try {
    // Remove variant-specific fields from sync payload
    const syncData: Record<string, any> = {};
    for (const [key, val] of Object.entries(updatedData)) {
      if (!VARIANT_ONLY_FIELDS.includes(key)) {
        syncData[key] = val;
      }
    }

    // Special case: sync colour from generic to variants that have no variantColor set yet
    // (variants with explicit variantColor keep their own colour)
    if (updatedData.colour !== undefined) {
      await prisma.fgVariantArticleData.updateMany({
        where: { genericArticleId: genericId, variantColor: null },
        data: { variantColor: updatedData.colour }
      });
    }

    if (Object.keys(syncData).length === 0) return;

    const variantIds = await prisma.fgVariantArticleData.findMany({
      where: { genericArticleId: genericId },
      select: { id: true }
    });

    // Sync overlapping fields to fg_variants_article_data (it holds only these columns)
    const fgSyncFields = ['mrp', 'rate', 'vendorCode', 'vendorName', 'designNumber', 'division', 'subDivision', 'majorCategory', 'imageUrl'];
    const fgSyncData: Record<string, any> = {};
    for (const key of fgSyncFields) {
      if (key in syncData) fgSyncData[key] = syncData[key];
    }
    if (Object.keys(fgSyncData).length > 0) {
      await prisma.fgVariantArticleData.updateMany({
        where: { genericArticleId: genericId },
        data: fgSyncData,
      }).catch((e: any) => console.error(`[VariantSync] fg_variant sync failed for generic=${genericId}:`, e?.message));
    }

  } catch (err: any) {
    // Log but do not rethrow — variant sync failure must not crash the main update request
    console.error(`[VariantSync] Failed to sync variants for generic=${genericId}:`, err?.message ?? err);
  }
}
