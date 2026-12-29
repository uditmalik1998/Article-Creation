import { Request, Response } from 'express';
import { ApprovalStatus, SapSyncStatus, Prisma } from '../generated/prisma';
import { getHsnCodeByMcCode, getMcCodeByMajorCategory } from '../utils/mcCodeMapper';
import { parseNumericValue } from '../utils/mrpCalculator';
import { getSegmentFromMaster } from '../services/segmentMasterService';
import { syncApprovedItemsToSap } from '../services/sapSyncService';
import { syncArticlesToSapViaRfc, buildModifyChangesPayload, previewRfcPayloads } from '../services/zmmArtCreationService';
import { patchArticleAttributes } from '../services/sapModifyService';
import { FLAT_TO_RFC, FLAT_TO_SAP_KEY } from '../data/flatToRfcMap';
import { validateAgainstNationalGrid } from '../services/nationalGridValidation';
import { syncVariantsToSapViaRfc } from '../services/zmmVarArtCreationService';
import { syncGmVariantsToSap, type GmVariantSyncSummary } from '../services/zmmGMVarArtCreationService';
import { buildHandoffArticle, sendHandoffToPoWise } from '../services/poWiseHandoffService';
import { getQuietHours, isInQuietWindow, isOlderArticle, quietQueueMessage } from '../utils/sapQuietWindow';
import { checkSapHasChanges, parseIvChanges } from '../services/modifyPendingService';
import {
    articleLockFromSrm, modifyLockBeforeSap, modifyLockMessage, sapMrpOf, vendorAccountGroup, FG_BLOCKED_VENDOR_GROUPS,
} from '../services/grcLockService';
import { storageService, type WatermarkLabel } from '../services/storageService';
import { ARTICLE_DESCRIPTION_SOURCE_FIELDS, buildArticleDescription } from '../utils/articleDescriptionBuilder';
import { getExcludedDescriptionFields } from '../utils/categoryFieldVisibility';
import { prismaClient as prisma } from '../utils/prisma';
import { typesInclude } from '../middleware/auth';
import { buildSapDisplayError } from '../services/sapDisplayError';
import { computeFabricSegment } from '../utils/fabricSegment';
import { syncGenericToVariants, addColorVariants, getSizesForMajCat, rebuildVariantsForMajCat, parseBigSizeSizes, syncVariantSizesWithMaster, activeSizesToMatch } from '../services/variantCreationService';
import { hasVendorCode, isValidVendorCode, normalizeVendorCode } from '../utils/vendorCode';
import { getSetMcIndex, setProblems, SET_PARTS_USE_SET_MC, normalMcForCategory } from '../services/setMcMasterService';
import { linkComboGroupForRow, recomputeComboParent, syncSetsFromRaw, COMBO_PARENT_DERIVED_FIELDS, groupSetParts } from '../services/comboLinkService';
import { linkSetPart, retryPendingSetLinks } from '../services/setLinkService';
import { getArticleHistory, recordArticleHistory } from '../services/articleHistoryService';

// Fields a client is allowed to update / modify on an article. Shared by
// updateItem (PUT) and modifyItem (SAP patch-bulk). Anything not in this list
// (ids, status, timestamps, SAP metadata) is never client-writable.
const ITEM_UPDATE_ALLOWED_FIELDS = [
    'articleNumber', 'division', 'subDivision', 'majorCategory', 'vendorName', 'designNumber',
    'pptNumber', 'rate', 'yarn1', 'yarn2', 'fabricMainMvgr', 'weave',
    'composition', 'finish', 'gsm', 'shade', 'weight', 'lycra', 'neck', 'neckDetails',
    // Body fields (full set)
    'collar', 'collarStyle', 'placket', 'sleeve', 'sleeveFold', 'mSet', 'bottomFold',
    'frontOpenStyle', 'noOfPocket', 'pocketType', 'extraPocket',
    'fit', 'pattern', 'length', 'colour', 'fatherBelt', 'childBelt',
    // Fabric detail fields
    'fCount', 'fConstruction', 'fOunce', 'fWidth', 'fabDiv', 'fabVdr',
    // VA Accessories
    'drawcord', 'dcShape', 'button', 'btnColour', 'zipper', 'zipColour',
    'patches', 'patchesType',
    // VA Accessories — new
    'htrfType', 'htrfStyle',
    // VA Processing
    'printType', 'printStyle', 'printPlacement',
    'embroidery', 'embroideryType', 'embPlacement', 'wash',
    // Business
    'ageGroup', 'articleFashionType', 'articleDimension', 'mNoOfSize', 'mNoOfClr',
    'referenceArticleNumber', 'referenceArticleDescription',
    'impAtrbt2', 'buyingType', // M_BUYING_TYPE (UI/DB only, not sent to SAP)
    // Business / SAP fields
    'macroMvgr', 'mainMvgr', 'mFab2',
    'vendorCode', 'mrp', 'mcCode', 'segment', 'season',
    'hsnTaxCode', 'articleDescription', 'fashionGrid', 'year',
    // Body article cost fields
    'fWidth',
    'autoBgt', 'roughV2', 'vendorFabricRate', 'finalCost',
    'roughRatio', 'roughConsumptionKg', 'roughConsumptionMeter',
    'preciseRatio', 'preciseConsumptionKg', 'preciseConsumptionMeter',
    // CMP Cost PR VAL per process × scenario
    'cuttingBgtPrVal', 'cuttingActPrVal', 'cuttingVendorPrVal', 'cuttingFinalPrVal',
    'stitchingBgtPrVal', 'stitchingActPrVal', 'stitchingVendorPrVal', 'stitchingFinalPrVal',
    'ironingBgtPrVal', 'ironingActPrVal', 'ironingVendorPrVal', 'ironingFinalPrVal',
    'finishingBgtPrVal', 'finishingActPrVal', 'finishingVendorPrVal', 'finishingFinalPrVal',
    'totalBgtPrVal', 'totalActPrVal', 'totalVendorPrVal', 'totalFinalPrVal',
    // B TRIM costing (values belong to the tab in bTrimType)
    'bTrimType', 'bTrimTotalAutoBgt', 'bTrimTotalRoughV2', 'bTrimTotalVdrCost', 'bTrimTotalFinalCost',
    'mBtnAutoBgt', 'mBtnRoughV2', 'mBtnVdrCost', 'mBtnFinalCost',
    'dcAutoBgt', 'dcRoughV2', 'dcVdrCost', 'dcFinalCost',
    'zipAutoBgt', 'zipRoughV2', 'zipVdrCost', 'zipFinalCost',
    'patchAutoBgt', 'patchRoughV2', 'patchVdrCost', 'patchFinalCost',
    'hTrfAutoBgt', 'hTrfRoughV2', 'hTrfVdrCost', 'hTrfFinalCost',
    'elasticAutoBgt', 'elasticRoughV2', 'elasticVdrCost', 'elasticFinalCost',
    'fusingAutoBgt', 'fusingRoughV2', 'fusingVdrCost', 'fusingFinalCost',
    'badgeAutoBgt', 'badgeRoughV2', 'badgeVdrCost', 'badgeFinalCost',
    'rivetAutoBgt', 'rivetRoughV2', 'rivetVdrCost', 'rivetFinalCost',
    'tapeAutoBgt', 'tapeRoughV2', 'tapeVdrCost', 'tapeFinalCost',
    'otherAutoBgt', 'otherRoughV2', 'otherVdrCost', 'otherFinalCost',
    'adjusterAutoBgt', 'adjusterRoughV2', 'adjusterVdrCost', 'adjusterFinalCost',
    'brotchAutoBgt', 'brotchRoughV2', 'brotchVdrCost', 'brotchFinalCost',
    'buckleAutoBgt', 'buckleRoughV2', 'buckleVdrCost', 'buckleFinalCost',
    'eyeletsAutoBgt', 'eyeletsRoughV2', 'eyeletsVdrCost', 'eyeletsFinalCost',
    'hangingDRingAutoBgt', 'hangingDRingRoughV2', 'hangingDRingVdrCost', 'hangingDRingFinalCost',
    'hookAutoBgt', 'hookRoughV2', 'hookVdrCost', 'hookFinalCost',
    'labelAutoBgt', 'labelRoughV2', 'labelVdrCost', 'labelFinalCost',
    'laceAutoBgt', 'laceRoughV2', 'laceVdrCost', 'laceFinalCost',
    'pockettingFabricAutoBgt', 'pockettingFabricRoughV2', 'pockettingFabricVdrCost', 'pockettingFabricFinalCost',
    'pockettingReadymadeAutoBgt', 'pockettingReadymadeRoughV2', 'pockettingReadymadeVdrCost', 'pockettingReadymadeFinalCost',
    'santaAutoBgt', 'santaRoughV2', 'santaVdrCost', 'santaFinalCost',
    'stopperAutoBgt', 'stopperRoughV2', 'stopperVdrCost', 'stopperFinalCost',
    'tagAutoBgt', 'tagRoughV2', 'tagVdrCost', 'tagFinalCost',
    'tasselsAutoBgt', 'tasselsRoughV2', 'tasselsVdrCost', 'tasselsFinalCost',
    // B TRIM COLLAR / AOP / RIB (app only, not sent to SAP)
    'collarAutoBgt', 'collarRoughV2', 'collarVdrCost', 'collarFinalCost', 'aopAutoBgt', 'aopRoughV2', 'aopVdrCost', 'aopFinalCost', 'ribAutoBgt', 'ribRoughV2', 'ribVdrCost', 'ribFinalCost', 'btCollarType', 'btCollarStyle', 'btCollarClr', 'collarRate', 'collarQty', 'btAopType', 'btAopStyle', 'btAopClr', 'aopRate', 'aopQty', 'btRibType', 'btRibStyle', 'btRibClr', 'ribRate', 'ribQty',
    'mBtnRate', 'mBtnQty', 'dcRate', 'dcQty', 'zipRate', 'zipQty', 'patchRate', 'patchQty', 'hTrfRate', 'hTrfQty', 'elasticRate', 'elasticQty', 'fusingRate', 'fusingQty', 'badgeRate', 'badgeQty', 'rivetRate', 'rivetQty', 'tapeRate', 'tapeQty', 'otherRate', 'otherQty', 'adjusterRate', 'adjusterQty', 'brotchRate', 'brotchQty', 'buckleRate', 'buckleQty', 'eyeletsRate', 'eyeletsQty', 'hangingDRingRate', 'hangingDRingQty', 'hookRate', 'hookQty', 'labelRate', 'labelQty', 'laceRate', 'laceQty', 'pockettingFabricRate', 'pockettingFabricQty', 'pockettingReadymadeRate', 'pockettingReadymadeQty', 'santaRate', 'santaQty', 'stopperRate', 'stopperQty', 'tagRate', 'tagQty', 'tasselsRate', 'tasselsQty',
    // V. ADD costing per item
    'printAutoBgt', 'printRoughV2', 'printVendorCost', 'printFinalCost',
    'embAutoBgt', 'embRoughV2', 'embVendorCost', 'embFinalCost',
    'washingAutoBgt', 'washingRoughV2', 'washingVendorCost', 'washingFinalCost',
    'vaddTotalAutoBgt', 'vaddTotalRoughV2', 'vaddTotalVendorCost', 'vaddTotalFinalCost',
    // V. ADD extra PRINT / EMB rows (JSON arrays, app only — not in FLAT_TO_RFC so never sent to SAP)
    'vaddPrintJson', 'vaddEmpJson',
    // PKG COST (net prices belong to the tab in pkgCostType)
    'pkgCostType', 'boppNetPrice', 'ctnNetPrice', 'barcodeNetPrice',
    'kimbleNetPrice', 'taftaNetPrice', 'threadNetPrice',
    // Card footer fields (fabric/body article builder)
    'fabricArticleNumber', 'fabricArticleDescription',
    'bodyArticle', 'bodyArticleDescription',
    'attrArticleNums',
    // MC Description (from fabric_article_master mc_des, per major category)
    'mcDescription',
    // Brand vendor MVGR
    'mvgrBrandVendor',
];

// Fields never written to history_fg_article (auto-derived or explicitly excluded by product)
const HISTORY_EXCLUDED_FIELDS = new Set([
    'fabricArticleDescription', 'bodyArticleDescription',
    'articleDescription', 'mcCode', 'hsnTaxCode', 'mcDescription', 'attrArticleNums',
    'vaddPrintJson', 'vaddEmpJson',
]);

// V. ADD extra-row JSON columns: the client sends a JSON string (or an array);
// store an array, or SQL NULL when empty / invalid.
const VADD_JSON_FIELDS = new Set(['vaddPrintJson', 'vaddEmpJson']);
function parseVaddJson(value: unknown): unknown {
    let v = value;
    if (typeof v === 'string') {
        if (!v.trim()) return Prisma.DbNull;
        try { v = JSON.parse(v); } catch { return Prisma.DbNull; }
    }
    return Array.isArray(v) && v.length > 0 ? v : Prisma.DbNull;
}

// camelCase → snake_case (e.g. fabDiv → fab_div, mrp → mrp)
function camelToSnake(s: string): string {
    return s.replace(/([A-Z])/g, '_$1').toLowerCase();
}

export class ApproverController {
    private static readonly STARTUP_BACKFILL_BATCH_SIZE = parseInt(process.env.STARTUP_BACKFILL_BATCH_SIZE || '250', 10);
    private static readonly STARTUP_BACKFILL_DELAY_MS = parseInt(process.env.STARTUP_BACKFILL_DELAY_MS || '15000', 10);
    private static readonly STARTUP_BACKFILLS_ENABLED = String(process.env.STARTUP_BACKFILLS_ENABLED ?? 'true').toLowerCase() !== 'false';
    private static readonly STARTUP_BACKFILLS_IN_DEV = String(process.env.STARTUP_BACKFILLS_IN_DEV ?? 'false').toLowerCase() === 'true';
    private static startupBackfillRunning = false;
    // Short-lived cache for getItems responses (8s TTL). Eliminates redundant DB hits
    // when multiple users load the same page simultaneously or filters haven't changed.
    private static readonly ITEMS_CACHE_TTL_MS = 8_000;
    private static readonly ITEMS_CACHE_MAX = 100;
    private static itemsCache = new Map<string, { data: any; expiresAt: number }>();
    // Count cache (60s TTL). COUNT(*) is a full-table scan — cache it so only the
    // very first request per filter combination pays the cost.
    private static readonly COUNT_CACHE_TTL_MS = 60_000;
    private static readonly COUNT_CACHE_MAX = 200;
    private static countCache = new Map<string, { value: number; expiresAt: number }>();

    private static extractNumericWeight(value: unknown): string | null {
        if (value === null || value === undefined) return null;
        const text = String(value).trim();
        if (!text) return null;
        const match = text.replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
        return match ? match[1] : null;
    }

    private static readonly SEGMENT_RANGE_ERROR = 'MRP is outside the allowed segment ranges for this category.';

    private static normalizeText(value?: string | null): string {
        return String(value || '').trim().toUpperCase();
    }

    private static getDivisionVariants(value?: string | null): string[] {
        if (!value) return [];

        const tokens = String(value)
            .split(/[;,|]+/)
            .map((t) => ApproverController.normalizeText(t))
            .filter(Boolean);

        const variants: string[] = [];
        for (const token of tokens) {
            if (token === 'MEN' || token === 'MENS') {
                variants.push('MEN', 'MENS');
            } else if (token === 'LADIES' || token === 'WOMEN' || token === 'WOMAN') {
                variants.push('LADIES', 'WOMEN');
            } else if (token === 'KID' || token === 'KIDS') {
                variants.push('KID', 'KIDS');
            } else {
                variants.push(token);
            }
        }

        return Array.from(new Set(variants));
    }

    private static getSubDivisionVariants(value?: string | null): string[] {
        if (!value) return [];

        const tokens = String(value)
            .split(/[;,|]+/)
            .map((item) => ApproverController.normalizeText(item))
            .filter(Boolean);

        return Array.from(new Set(tokens));
    }

    private static getCurrentYearString(): string {
        return String(new Date().getFullYear());
    }

    private static getCurrentSeasonConfig(now: Date = new Date()): { seasonName: string; seasonCode: string; yearFull: string; yearShort: string } {
        const month = now.getMonth() + 1; // 1-12
        const yearFull = String(now.getFullYear());
        const yearShort = yearFull.slice(-2);

        if (month >= 1 && month <= 3) {
            return {
                seasonName: 'SPRING-SUMMER',
                seasonCode: `SP${yearShort}`,
                yearFull,
                yearShort
            };
        }

        if (month >= 4 && month <= 6) {
            return {
                seasonName: 'SUMMER',
                seasonCode: `S${yearShort}`,
                yearFull,
                yearShort
            };
        }

        if (month >= 7 && month <= 9) {
            return {
                seasonName: 'AUTUMN',
                seasonCode: `A${yearShort}`,
                yearFull,
                yearShort
            };
        }

        return {
            seasonName: 'WINTER',
            seasonCode: `W${yearShort}`,
            yearFull,
            yearShort
        };
    }

    private static applyApproverScope(where: any, user?: Express.Request['user']) {
        const role = String(user?.role || '');

        const addDivisionScope = (divisionValue?: string | null) => {
            const variants = ApproverController.getDivisionVariants(divisionValue);
            if (variants.length === 0) return;

            // SRM records are cross-divisional presentations — always visible regardless
            // of the approver's assigned division.
            where.AND = where.AND || [];
            where.AND.push({
                OR: [
                    { source: 'SRM' },
                    ...variants.map((variant) => ({
                        division: { equals: variant, mode: 'insensitive' }
                    }))
                ]
            });
        };

        const addSubDivisionScope = (subDivisionValue?: string | null) => {
            const variants = ApproverController.getSubDivisionVariants(subDivisionValue);
            if (variants.length === 0) return;

            // Include articles with matching subDivision OR with null/empty subDivision
            // (articles extracted without category assignment should still be visible).
            // NOTE: SRM records are NOT exempt here — an SRM article with subDivision='LN&L'
            // must NOT appear for a user scoped to LK&L,LW. Only SRM articles with
            // null/empty subDivision pass through (via the null/'' conditions below).
            where.AND = where.AND || [];
            where.AND.push({
                OR: [
                    ...variants.map((variant) => ({
                        subDivision: { equals: variant, mode: 'insensitive' }
                    })),
                    { subDivision: null },
                    { subDivision: '' }
                ]
            });
        };

        if (role === 'APPROVER' || role === 'SUB_DIVISION_HEAD' || role === 'CREATOR') {
            addDivisionScope(user?.division);
            addSubDivisionScope(user?.subDivision);
            return;
        }

        if (role === 'CATEGORY_HEAD') {
            addDivisionScope(user?.division);
            return;
        }
    }

    private static async backfillMissingMcCodes(baseWhere: any): Promise<number> {
        const missingRows = await prisma.extractionResultFlat.findMany({
            where: {
                ...baseWhere,
                mcCode: null,
                majorCategory: { not: null }
            },
            select: {
                id: true,
                majorCategory: true
            },
            take: ApproverController.STARTUP_BACKFILL_BATCH_SIZE
        });

        if (missingRows.length === 0) return 0;

        const idsByCode = new Map<string, string[]>();

        for (const row of missingRows) {
            const code = await getMcCodeByMajorCategory(row.majorCategory);
            if (!code) continue;

            const ids = idsByCode.get(code) || [];
            ids.push(row.id);
            idsByCode.set(code, ids);
        }

        if (idsByCode.size === 0) return 0;

        const hsnByCode = new Map<string, string | null>();
        for (const mcCode of idsByCode.keys()) hsnByCode.set(mcCode, await getHsnCodeByMcCode(mcCode));

        const updates = Array.from(idsByCode.entries()).map(([mcCode, ids]) =>
            prisma.extractionResultFlat.updateMany({
                where: { id: { in: ids } },
                data: {
                    mcCode,
                    hsnTaxCode: hsnByCode.get(mcCode) ?? null
                }
            })
        );

        const results = await Promise.all(updates);
        return results.reduce((sum, r) => sum + r.count, 0);
    }

    private static async backfillMissingHsnCodes(baseWhere: any): Promise<number> {
        const rows = await prisma.extractionResultFlat.findMany({
            where: {
                ...baseWhere,
                mcCode: { not: null },
                hsnTaxCode: null
            },
            select: {
                id: true,
                mcCode: true
            },
            take: ApproverController.STARTUP_BACKFILL_BATCH_SIZE
        });

        if (rows.length === 0) return 0;

        const idsByHsn = new Map<string, string[]>();

        for (const row of rows) {
            const mappedHsn = await getHsnCodeByMcCode(row.mcCode);
            if (!mappedHsn) continue;

            const ids = idsByHsn.get(mappedHsn) || [];
            ids.push(row.id);
            idsByHsn.set(mappedHsn, ids);
        }

        if (idsByHsn.size === 0) return 0;

        const updates = Array.from(idsByHsn.entries()).map(([hsnTaxCode, ids]) =>
            prisma.extractionResultFlat.updateMany({
                where: { id: { in: ids } },
                data: { hsnTaxCode }
            })
        );

        const results = await Promise.all(updates);
        return results.reduce((sum, r) => sum + r.count, 0);
    }

    private static async backfillMissingSegments(baseWhere: any): Promise<number> {
        const rows = await prisma.extractionResultFlat.findMany({
            where: {
                ...baseWhere,
                segment: null,
                majorCategory: { not: null },
                mrp: { not: null }
            },
            select: {
                id: true,
                majorCategory: true,
                bigSizeBaseMajCat: true,
                mrp: true
            },
            take: ApproverController.STARTUP_BACKFILL_BATCH_SIZE
        });

        if (rows.length === 0) return 0;

        const idsBySegment = new Map<string, string[]>();

        for (const row of rows) {
            // Big Size copy: Segment Master is read with the base major category.
            const segment = await getSegmentFromMaster(row.bigSizeBaseMajCat || row.majorCategory, row.mrp);
            if (!segment) continue;

            const ids = idsBySegment.get(segment) || [];
            ids.push(row.id);
            idsBySegment.set(segment, ids);
        }

        if (idsBySegment.size === 0) return 0;

        const updates = Array.from(idsBySegment.entries()).map(([segment, ids]) =>
            prisma.extractionResultFlat.updateMany({
                where: { id: { in: ids } },
                data: { segment }
            })
        );

        const results = await Promise.all(updates);
        return results.reduce((sum, r) => sum + r.count, 0);
    }

    private static async backfillMissingYears(baseWhere: any): Promise<number> {
        const currentYear = ApproverController.getCurrentYearString();
        const result = await prisma.extractionResultFlat.updateMany({
            where: {
                ...baseWhere,
                OR: [
                    { year: null },
                    { year: '' }
                ]
            },
            data: {
                year: currentYear
            }
        });

        return result.count;
    }

    private static async backfillMissingSeasonCodes(baseWhere: any): Promise<number> {
        const { seasonCode } = ApproverController.getCurrentSeasonConfig();
        const result = await prisma.extractionResultFlat.updateMany({
            where: {
                ...baseWhere,
                OR: [
                    { season: null },
                    { season: '' }
                ]
            },
            data: {
                season: seasonCode
            }
        });

        return result.count;
    }

    private static async refreshArticleDescriptions(baseWhere: any): Promise<number> {
        const BATCH = 500;
        const DESC_FIELDS = {
            id: true,
            articleDescription: true,
            fabDiv: true, yarn1: true, fabricMainMvgr: true, weave: true, mFab2: true,
            lycra: true, neck: true, collar: true, sleeve: true, sleeveFold: true, mSet: true,
            pocketType: true, childBelt: true, length: true,
            fit: true, pattern: true, printType: true, embroideryType: true,
            embroidery: true, wash: true,
        } as const;

        let total = 0;
        let cursor: string | undefined;

        // eslint-disable-next-line no-constant-condition
        while (true) {
            const rows = await prisma.extractionResultFlat.findMany({
                where: { ...baseWhere },
                select: DESC_FIELDS,
                orderBy: { id: 'asc' },
                take: BATCH,
                ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
            });

            if (rows.length === 0) break;
            cursor = rows[rows.length - 1].id;

            const idsByDescription = new Map<string, string[]>();
            const idsToNull: string[] = [];

            for (const row of rows) {
                const computedDescription = buildArticleDescription(row as any, 40, {
                    excludeFields: await getExcludedDescriptionFields((row as any).majorCategory) as any,
                });
                const currentDescription = row.articleDescription ? String(row.articleDescription).trim() : null;

                if ((computedDescription || null) === (currentDescription || null)) continue;

                if (!computedDescription) {
                    idsToNull.push(row.id);
                    continue;
                }

                const ids = idsByDescription.get(computedDescription) || [];
                ids.push(row.id);
                idsByDescription.set(computedDescription, ids);
            }

            const updates = Array.from(idsByDescription.entries()).map(([articleDescription, ids]) =>
                prisma.extractionResultFlat.updateMany({ where: { id: { in: ids } }, data: { articleDescription } })
            );

            if (idsToNull.length > 0) {
                updates.push(
                    prisma.extractionResultFlat.updateMany({ where: { id: { in: idsToNull } }, data: { articleDescription: null } })
                );
            }

            for (const update of updates) {
                const result = await update;
                total += result.count;
            }

            if (rows.length < BATCH) break; // last page
        }

        return total;
    }

    // Admin endpoint: backfill article descriptions for a date range.
    static async backfillDescriptions(req: Request, res: Response) {
        try {
            // Default: April 10 2026 → now
            const fromDate = req.query.fromDate
                ? new Date(req.query.fromDate as string)
                : new Date('2026-04-10T00:00:00.000Z');
            const toDate = req.query.toDate
                ? new Date(req.query.toDate as string)
                : new Date();

            if (isNaN(fromDate.getTime()) || isNaN(toDate.getTime())) {
                return res.status(400).json({ error: 'Invalid fromDate or toDate' });
            }

            console.log(`[Backfill] Article descriptions from ${fromDate.toISOString()} to ${toDate.toISOString()}`);

            const where = {
                createdAt: {
                    gte: fromDate,
                    lte: toDate,
                }
            };

            const updated = await ApproverController.refreshArticleDescriptions(where);
            return res.json({ success: true, updated, fromDate, toDate });
        } catch (err: any) {
            console.error('[Backfill] Error:', err);
            return res.status(500).json({ error: err?.message || 'Backfill failed' });
        }
    }

    // Run once at server startup to backfill missing computed fields across all records.
    static runStartupBackfills(): void {
        if (!ApproverController.STARTUP_BACKFILLS_ENABLED) {
            console.log('[Backfill] Startup backfills disabled by STARTUP_BACKFILLS_ENABLED=false');
            return;
        }

        if (process.env.NODE_ENV === 'development' && !ApproverController.STARTUP_BACKFILLS_IN_DEV) {
            console.log('[Backfill] Skipping startup backfills in development. Set STARTUP_BACKFILLS_IN_DEV=true to enable.');
            return;
        }

        if (ApproverController.startupBackfillRunning) {
            return;
        }

        ApproverController.startupBackfillRunning = true;

        const run = async () => {
            // Small delay between each step so normal user requests can acquire a
            // DB connection without competing with the backfill the entire time.
            const pause = () => new Promise<void>(resolve => setTimeout(resolve, 2_000));
            try {
                await ApproverController.backfillMissingMcCodes({}); await pause();
                await ApproverController.backfillMissingHsnCodes({}); await pause();
                await ApproverController.backfillMissingSegments({}); await pause();
                await ApproverController.backfillMissingYears({}); await pause();
                await ApproverController.backfillMissingSeasonCodes({}); await pause();
                // Article description backfill disabled — new formula applied to new articles only
                // await ApproverController.refreshArticleDescriptions({}); await pause();
                console.log('✅ Startup backfills completed');
            } catch (err: any) {
                console.warn('⚠️ Startup backfills failed (non-critical):', err?.message);
            } finally {
                ApproverController.startupBackfillRunning = false;
            }
        };
        // Delay heavier startup backfills so the first page load is not competing for DB sessions.
        setTimeout(() => { void run(); }, ApproverController.STARTUP_BACKFILL_DELAY_MS);
    }

    // Get items for approver dashboard
    // Filters: approvalStatus (default: PENDING), division, date range, search
    //
    // "Old article" classification (old-path folder markers + 10-digit numeric SAP ids,
    // PENDING-gated) is now persisted in the `is_old_article` column and maintained by the
    // DB trigger trg_set_is_old_article. The old runtime ILIKE+regex scan and the cached
    // ID-set helpers (getOldArticleIds / getNumericOldArticleIds) have been removed — the
    // queries below just filter on `isOldArticle`.

    private static isCardGroupBy(value: unknown): value is 'vendor' | 'category' {
        return value === 'vendor' || value === 'category';
    }

    /**
     * One page of a card list grouped by vendor code or major category (the UI's
     * "Group by"). Groups are ordered by their NEWEST article — so the vendor /
     * category with today's uploads comes first — and each group is newest-first.
     * Prisma's orderBy can't sort rows by a per-group max, so: aggregate the groups,
     * order them here, then fetch only the group slices that fall on this page.
     * A group is contiguous across pages, so the UI never splits it mid-page.
     */
    private static async findGroupedPage(model: any, args: {
        where: any;
        select: any;
        skip: number;
        take: number;
        groupBy: 'vendor' | 'category';
        dateField: 'createdAt' | 'approvedAt';
    }): Promise<{ rows: any[]; total: number }> {
        const { where, select, skip, take, groupBy, dateField } = args;
        const field = groupBy === 'vendor' ? 'vendorCode' : 'majorCategory';

        const groups: any[] = await model.groupBy({
            by: [field],
            where,
            _max: { [dateField]: true },
            _count: { _all: true },
        });
        // Newest group first; groups with no date at all go last, ties by key.
        const latest = (g: any) => (g._max?.[dateField] as Date | null)?.getTime() ?? -Infinity;
        groups.sort((a, b) => (latest(b) - latest(a)) || String(a[field] ?? '').localeCompare(String(b[field] ?? '')));

        const total = groups.reduce((sum, g) => sum + g._count._all, 0);

        // Which part of which group lands in [skip, skip + take).
        const slices: { key: string | null; skip: number; take: number }[] = [];
        let cursor = 0;
        for (const g of groups) {
            const start = cursor;
            const end = cursor + g._count._all;
            cursor = end;
            if (end <= skip) continue;
            if (start >= skip + take) break;
            const localSkip = Math.max(0, skip - start);
            slices.push({ key: g[field] ?? null, skip: localSkip, take: Math.min(end, skip + take) - (start + localSkip) });
        }

        const rowOrder = dateField === 'approvedAt'
            ? [{ approvedAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }]
            : [{ createdAt: 'desc' }, { id: 'asc' }];
        const pages = await Promise.all(slices.map((s) => model.findMany({
            // AND keeps any existing vendorCode / majorCategory filter in `where` intact.
            where: { AND: [where, { [field]: s.key }] },
            orderBy: rowOrder,
            skip: s.skip,
            take: s.take,
            select,
        })));
        return { rows: pages.flat(), total };
    }

    static async getItems(req: Request, res: Response) {
        try {
            const { status, division, subDivision, majorCategory, startDate, endDate, search, page = 1, limit = 50, pathType, source, presentationsType, groupBy } = req.query;

            // SRM sets processed without set support arrive unlinked — link them
            // before listing so a set shows as one row (throttled, never blocks the list).
            try {
                if (await syncSetsFromRaw() > 0) {
                    ApproverController.itemsCache.clear();
                    ApproverController.countCache.clear();
                }
            } catch (setErr: any) {
                console.error('[Combo] set sync failed:', setErr?.message);
            }

            // ── Response cache (8 s TTL) ───────────────────────────────────────────
            // Key includes all query params + user scope so different users/filters
            // never share a cached response.
            const role = String(req.user?.role || '');
            // ADMIN, PO_COMMITTEE and PD are unscoped — they see/act across all divisions.
            const isUnscoped = role === 'ADMIN' || role === 'PO_COMMITTEE' || role === 'PD';
            const cacheKey = JSON.stringify({
                role,
                userId: !isUnscoped ? req.user?.id : undefined,
                userDiv: !isUnscoped ? req.user?.division : undefined,
                userSubDiv: !isUnscoped ? req.user?.subDivision : undefined,
                status, division, subDivision, majorCategory, startDate, endDate, search, page, limit, pathType, source, presentationsType, groupBy,
                sapSyncStatus: req.query.sapSyncStatus,
            });
            const cached = ApproverController.itemsCache.get(cacheKey);
            if (cached && cached.expiresAt > Date.now()) {
                return res.json(cached.data);
            }
            // Evict oldest entries when cache is full (hard cap prevents unbounded growth)
            if (ApproverController.itemsCache.size >= ApproverController.ITEMS_CACHE_MAX) {
                const firstKey = ApproverController.itemsCache.keys().next().value;
                if (firstKey !== undefined) ApproverController.itemsCache.delete(firstKey);
            }

            const where: any = {};

            // SRM records are cross-divisional presentations — bypass scope so any authenticated
            // user can see them regardless of their assigned division.
            const bypassScope = source === 'SRM';

            // RBAC: Enforce scope by role
            if (!bypassScope) {
                if (isUnscoped) {
                    // ADMIN / PO_COMMITTEE can filter freely — use case-insensitive variant
                    // matching so "MEN" matches both "MEN" and "MENS" stored values.
                    if (division && division !== 'ALL') {
                        const divVariants = ApproverController.getDivisionVariants(division as string);
                        if (divVariants.length > 0) {
                            where.AND = where.AND || [];
                            where.AND.push({
                                OR: divVariants.map(v => ({ division: { equals: v, mode: 'insensitive' } }))
                            });
                        }
                    }
                    if (subDivision && subDivision !== 'ALL') where.subDivision = { equals: subDivision as string, mode: 'insensitive' };
                } else {
                    // Apply profile-based scope first (division + subDivision from user record)
                    ApproverController.applyApproverScope(where, req.user);

                    // Then narrow by the dropdown filters the user explicitly selected.
                    // These AND on top of the scope — they can only narrow, never expand.
                    if (division && division !== 'ALL') {
                        const divVariants = ApproverController.getDivisionVariants(division as string);
                        if (divVariants.length > 0) {
                            where.AND = where.AND || [];
                            where.AND.push({
                                OR: divVariants.map(v => ({ division: { equals: v, mode: 'insensitive' } }))
                            });
                        }
                    }
                    if (subDivision && subDivision !== 'ALL') {
                        where.AND = where.AND || [];
                        where.AND.push({ subDivision: { equals: subDivision as string, mode: 'insensitive' } });
                    }
                }
            }

            // Path-type filter — backed by the persistent `is_old_article` column
            // (maintained by the DB trigger trg_set_is_old_article). This replaces the
            // old runtime ILIKE+regex scan and the ~25k-row IN/NOT IN list that was
            // shipped to Postgres on every request — the root cause of Disk IO blowout.
            // The column's value is computed by the SAME formula as the legacy
            // getOldArticleIds, so the old/new/created tab contents are unchanged.
            if (pathType === 'old') {
                where.isOldArticle = true;
            } else if (pathType === 'new') {
                where.approvalStatus = ApprovalStatus.PENDING;
                where.isOldArticle = false;
            } else if (pathType === 'rejected') {
                where.approvalStatus = ApprovalStatus.REJECTED;
            } else if (pathType === 'created') {
                where.approvalStatus = ApprovalStatus.APPROVED;
                where.isOldArticle = false;
            } else if (pathType === 'failed') {
                // Failed Creations: generics whose SAP creation failed. User-specific —
                // a user sees only the ones they approved; ADMIN/PD see all.
                where.isGeneric = true;
                where.isOldArticle = false;
                where.sapSyncStatus = SapSyncStatus.FAILED;
                const role = (req.user as any)?.role;
                if (role !== 'ADMIN' && role !== 'PD') {
                    where.approvedBy = (req.user as any)?.id ? Number((req.user as any).id) : -1;
                }
            }

            // Presentations type filter — isolates FG Article vs Fabric Article tabs
            if (presentationsType) {
                where.presentationsType = String(presentationsType);
            }

            // Combo/set children (Kurti Set, Baba Suit, ...) are never listed as
            // independent rows — they only ever surface nested under their parent.
            where.comboRole = { not: 'CHILD' };

            // Status Filtering (Multi-select support)
            // Supports virtual FAILED status mapped from sapSyncStatus=FAILED.
            // Skip status filter when pathType already forces a specific status.
            if (status && status !== 'ALL' && !pathType) {
                const requestedStatuses = (status as string)
                    .split(',')
                    .map(s => String(s || '').trim().toUpperCase())
                    .filter(Boolean);

                const approvalStatuses = requestedStatuses.filter((s) =>
                    s === ApprovalStatus.PENDING ||
                    s === ApprovalStatus.APPROVED ||
                    s === ApprovalStatus.REJECTED
                ) as ApprovalStatus[];

                const includeFailed = requestedStatuses.includes('FAILED');

                if (approvalStatuses.length > 0 || includeFailed) {
                    const statusPredicates: any[] = [];

                    if (approvalStatuses.length > 0) {
                        statusPredicates.push({ approvalStatus: { in: approvalStatuses } });
                    }

                    if (includeFailed) {
                        statusPredicates.push({ sapSyncStatus: SapSyncStatus.FAILED });
                    }

                    where.AND = where.AND || [];
                    where.AND.push(
                        statusPredicates.length === 1
                            ? statusPredicates[0]
                            : { OR: statusPredicates }
                    );
                }
            }

            // Date Range Filtering
            // Created Articles tab filters by approvedAt (when the article was actually approved);
            // every other tab filters by createdAt (when the article was first extracted).
            if (startDate && endDate) {
                const dateField = pathType === 'created' ? 'approvedAt' : 'createdAt';
                (where as any)[dateField] = {
                    gte: new Date(startDate as string),
                    lte: new Date(endDate as string)
                };
            }

            // Text Search — pushed into AND so it never overrides path/status filters
            if (search) {
                const searchTerm = search as string;
                where.AND = where.AND || [];
                where.AND.push({
                    OR: [
                        { articleNumber: { contains: searchTerm, mode: 'insensitive' } },
                        { designNumber: { contains: searchTerm, mode: 'insensitive' } },
                        { vendorCode: { contains: searchTerm, mode: 'insensitive' } },
                        { vendorName: { contains: searchTerm, mode: 'insensitive' } },
                        { pptNumber: { contains: searchTerm, mode: 'insensitive' } },
                        { referenceArticleNumber: { contains: searchTerm, mode: 'insensitive' } },
                    ],
                });
            }

            // Major category filter
            if (majorCategory) where.majorCategory = majorCategory as string;

            // Source filter — 'SRM', 'WATCHER', 'USER', or omitted for all
            if (source && source !== 'ALL') where.source = source as string;

            // SAP sync-status filter — works alongside pathType (e.g. on the Created
            // tab) so users can find FAILED / still-queued (PENDING) syncs.
            const sapSyncFilter = String(req.query.sapSyncStatus || '').trim().toUpperCase();
            if (['SYNCED', 'PENDING', 'FAILED', 'NOT_SYNCED'].includes(sapSyncFilter)) {
                where.sapSyncStatus = sapSyncFilter as SapSyncStatus;
            }

            // Only show generic articles in the main list (variants are fetched via /items/:id/variants)
            where.isGeneric = true;

            // Exclude orphaned records with empty imageUrl (old import artifacts, source=null)
            where.imageUrl = { not: '' };

            // SRM extraction gate: hide SRM records while Gemini is still running.
            // Show when: (a) not SRM, (b) SRM + COMPLETED, (c) SRM + SRM_IMPORT for >30min (Gemini gave up).
            // This prevents a race condition where an approver edits a field that Gemini later overwrites.
            const srmGateTime = new Date(Date.now() - 30 * 60 * 1000);
            where.AND = where.AND || [];
            where.AND.push({
                OR: [
                    { source: { not: 'SRM' } },
                    { source: null },
                    { source: 'SRM', extractionStatus: { not: 'SRM_IMPORT' } },
                    { source: 'SRM', extractionStatus: 'SRM_IMPORT', createdAt: { lt: srmGateTime } },
                ]
            });

            const skip = (Number(page) - 1) * Number(limit);

            // ── Count: serve from cache instantly; fetch synchronously on cache miss ──
            // On the first request for a given filter, run COUNT and findMany in parallel
            // so the response always shows the real total (not a placeholder).
            // The 60-second cache means subsequent requests pay no extra cost.
            const whereKey = JSON.stringify(where);
            const cachedCount = ApproverController.countCache.get(whereKey);
            let total: number;

            // Created tab is ordered by approvedAt (most-recently-approved first) so a
            // freshly-created SAP article appears at the top — consistent with the
            // Created tab's approvedAt date filter/export/card date. NULLs (older
            // approvals without a timestamp) sort last. Every other tab uses createdAt.
            const orderBy = pathType === 'created'
                ? ({ approvedAt: { sort: 'desc', nulls: 'last' } } as const)
                : ({ createdAt: 'desc' } as const);

            const findManyArgs = {
                where,
                skip,
                take: Number(limit),
                orderBy,
                select: {
                    id: true,
                    imageUrl: true,
                    oldImageUrl: true,
                    backImageUrl: true,
                    imageUncPath: true,
                    articleNumber: true,
                    division: true,
                    subDivision: true,
                    majorCategory: true,
                    vendorName: true,
                    vendorCode: true,
                    designNumber: true,
                    pptNumber: true,
                    referenceArticleNumber: true,
                    referenceArticleDescription: true,
                    approvalStatus: true,
                    approvedAt: true,
                    sapSyncStatus: true,
                    sapSyncMessage: true,
                    displayError: true,
                    sapArticleId: true,
                    createdAt: true,
                    updatedAt: true,
                    userName: true,
                    source: true,
                    rate: true,
                    mrp: true,
                    colour: true,
                    fabricMainMvgr: true,
                    pattern: true,
                    fit: true,
                    neck: true,
                    neckDetails: true,
                    sleeve: true,
                    sleeveFold: true, mSet: true,
                    length: true,
                    collar: true,
                    collarStyle: true,
                    placket: true,
                    bottomFold: true,
                    frontOpenStyle: true,
                    pocketType: true,
                    noOfPocket: true,
                    extraPocket: true,
                    composition: true,
                    gsm: true,
                    weight: true,
                    finish: true,
                    shade: true,
                    lycra: true,
                    yarn1: true,
                    yarn2: true,
                    weave: true,
                    macroMvgr: true,
                    mainMvgr: true,
                    mFab2: true,
                    fabDiv: true, fabVdr: true,
                    fCount: true,
                    fConstruction: true,
                    fOunce: true,
                    fWidth: true,
                    wash: true,
                    drawcord: true,
                    dcShape: true,
                    button: true,
                    btnColour: true,
                    zipper: true,
                    zipColour: true,
                    fatherBelt: true,
                    childBelt: true,
                    printType: true,
                    printStyle: true,
                    printPlacement: true,
                    patches: true,
                    patchesType: true,
                    embroidery: true,
                    embroideryType: true,
                    embPlacement: true,
                    htrfType: true,
                    htrfStyle: true,
                    ageGroup: true, bigSizeBaseMajCat: true, bigSizeSizes: true, mNoOfSize: true, mNoOfClr: true,
                    articleFashionType: true,
                    articleDimension: true,
                    mcCode: true,
                    mcDescription: true,
                    impAtrbt2: true, buyingType: true,
                    segment: true,
                    season: true,
                    hsnTaxCode: true,
                    articleDescription: true,
                    fashionGrid: true,
                    year: true,
                    autoBgt: true, roughV2: true, vendorFabricRate: true, finalCost: true,
                    roughRatio: true, roughConsumptionKg: true, roughConsumptionMeter: true,
                    preciseRatio: true, preciseConsumptionKg: true, preciseConsumptionMeter: true,
                    cuttingBgtPrVal: true, cuttingActPrVal: true, cuttingVendorPrVal: true, cuttingFinalPrVal: true,
                    aiCmpCostCutting: true, aiCmpCostStitching: true, aiCmpCostIroning: true, aiCmpCostFinishing: true,
                    fgAiAttributes: true,
                    stitchingBgtPrVal: true, stitchingActPrVal: true, stitchingVendorPrVal: true, stitchingFinalPrVal: true,
                    ironingBgtPrVal: true, ironingActPrVal: true, ironingVendorPrVal: true, ironingFinalPrVal: true,
                    finishingBgtPrVal: true, finishingActPrVal: true, finishingVendorPrVal: true, finishingFinalPrVal: true, totalBgtPrVal: true, totalActPrVal: true, totalVendorPrVal: true, totalFinalPrVal: true,
                    bTrimType: true, bTrimTotalAutoBgt: true, bTrimTotalRoughV2: true, bTrimTotalVdrCost: true, bTrimTotalFinalCost: true,
                    mBtnAutoBgt: true, mBtnRoughV2: true, mBtnVdrCost: true, mBtnFinalCost: true,
                    dcAutoBgt: true, dcRoughV2: true, dcVdrCost: true, dcFinalCost: true,
                    zipAutoBgt: true, zipRoughV2: true, zipVdrCost: true, zipFinalCost: true,
                    patchAutoBgt: true, patchRoughV2: true, patchVdrCost: true, patchFinalCost: true,
                    hTrfAutoBgt: true, hTrfRoughV2: true, hTrfVdrCost: true, hTrfFinalCost: true,
                    elasticAutoBgt: true, elasticRoughV2: true, elasticVdrCost: true, elasticFinalCost: true,
                    fusingAutoBgt: true, fusingRoughV2: true, fusingVdrCost: true, fusingFinalCost: true,
                    badgeAutoBgt: true, badgeRoughV2: true, badgeVdrCost: true, badgeFinalCost: true,
                    rivetAutoBgt: true, rivetRoughV2: true, rivetVdrCost: true, rivetFinalCost: true,
                    tapeAutoBgt: true, tapeRoughV2: true, tapeVdrCost: true, tapeFinalCost: true,
                    otherAutoBgt: true, otherRoughV2: true, otherVdrCost: true, otherFinalCost: true,
                    adjusterAutoBgt: true, adjusterRoughV2: true, adjusterVdrCost: true, adjusterFinalCost: true,
                    brotchAutoBgt: true, brotchRoughV2: true, brotchVdrCost: true, brotchFinalCost: true,
                    buckleAutoBgt: true, buckleRoughV2: true, buckleVdrCost: true, buckleFinalCost: true,
                    eyeletsAutoBgt: true, eyeletsRoughV2: true, eyeletsVdrCost: true, eyeletsFinalCost: true,
                    hangingDRingAutoBgt: true, hangingDRingRoughV2: true, hangingDRingVdrCost: true, hangingDRingFinalCost: true,
                    hookAutoBgt: true, hookRoughV2: true, hookVdrCost: true, hookFinalCost: true,
                    labelAutoBgt: true, labelRoughV2: true, labelVdrCost: true, labelFinalCost: true,
                    laceAutoBgt: true, laceRoughV2: true, laceVdrCost: true, laceFinalCost: true,
                    pockettingFabricAutoBgt: true, pockettingFabricRoughV2: true, pockettingFabricVdrCost: true, pockettingFabricFinalCost: true,
                    pockettingReadymadeAutoBgt: true, pockettingReadymadeRoughV2: true, pockettingReadymadeVdrCost: true, pockettingReadymadeFinalCost: true,
                    santaAutoBgt: true, santaRoughV2: true, santaVdrCost: true, santaFinalCost: true,
                    stopperAutoBgt: true, stopperRoughV2: true, stopperVdrCost: true, stopperFinalCost: true,
                    tagAutoBgt: true, tagRoughV2: true, tagVdrCost: true, tagFinalCost: true,
                    tasselsAutoBgt: true, tasselsRoughV2: true, tasselsVdrCost: true, tasselsFinalCost: true,
                    collarAutoBgt: true, collarRoughV2: true, collarVdrCost: true, collarFinalCost: true, aopAutoBgt: true, aopRoughV2: true, aopVdrCost: true, aopFinalCost: true, ribAutoBgt: true, ribRoughV2: true, ribVdrCost: true, ribFinalCost: true, btCollarType: true, btCollarStyle: true, btCollarClr: true, collarRate: true, collarQty: true, btAopType: true, btAopStyle: true, btAopClr: true, aopRate: true, aopQty: true, btRibType: true, btRibStyle: true, btRibClr: true, ribRate: true, ribQty: true,
                    mBtnRate: true, mBtnQty: true, dcRate: true, dcQty: true, zipRate: true, zipQty: true, patchRate: true, patchQty: true, hTrfRate: true, hTrfQty: true, elasticRate: true, elasticQty: true, fusingRate: true, fusingQty: true, badgeRate: true, badgeQty: true, rivetRate: true, rivetQty: true, tapeRate: true, tapeQty: true, otherRate: true, otherQty: true, adjusterRate: true, adjusterQty: true, brotchRate: true, brotchQty: true, buckleRate: true, buckleQty: true, eyeletsRate: true, eyeletsQty: true, hangingDRingRate: true, hangingDRingQty: true, hookRate: true, hookQty: true, labelRate: true, labelQty: true, laceRate: true, laceQty: true, pockettingFabricRate: true, pockettingFabricQty: true, pockettingReadymadeRate: true, pockettingReadymadeQty: true, santaRate: true, santaQty: true, stopperRate: true, stopperQty: true, tagRate: true, tagQty: true, tasselsRate: true, tasselsQty: true,
                    printAutoBgt: true, printRoughV2: true, printVendorCost: true, printFinalCost: true,
                    embAutoBgt: true, embRoughV2: true, embVendorCost: true, embFinalCost: true,
                    washingAutoBgt: true, washingRoughV2: true, washingVendorCost: true, washingFinalCost: true,
                    vaddTotalAutoBgt: true, vaddTotalRoughV2: true, vaddTotalVendorCost: true, vaddTotalFinalCost: true,
                    vaddPrintJson: true, vaddEmpJson: true,
                    pkgCostType: true, boppNetPrice: true, ctnNetPrice: true, barcodeNetPrice: true,
                    kimbleNetPrice: true, taftaNetPrice: true, threadNetPrice: true,
                    // Article reference fields
                    bodyArticle: true,
                    bodyArticleDescription: true,
                    fabricArticleNumber: true,
                    fabricArticleDescription: true,
                    attrArticleNums: true,
                    // Brand vendor MVGR
                    mvgrBrandVendor: true,
                    isGeneric: true,
                    approvedBy: true,
                    approver: {
                        select: { name: true, email: true },
                    },
                    comboRole: true,
                    comboParentId: true,
                    comboChildOrder: true,
                }
            };

            let items: any[];
            if (ApproverController.isCardGroupBy(groupBy)) {
                // Grouped cards: groups ordered by their newest article (see findGroupedPage).
                const page = await ApproverController.findGroupedPage(prisma.extractionResultFlat, {
                    where, select: findManyArgs.select, skip, take: Number(limit), groupBy,
                    dateField: pathType === 'created' ? 'approvedAt' : 'createdAt',
                });
                items = page.rows;
                total = page.total;
            } else if (cachedCount && cachedCount.expiresAt > Date.now()) {
                // Cache hit — total is known; only one DB query needed
                total = cachedCount.value;
                items = await prisma.extractionResultFlat.findMany(findManyArgs);
            } else {
                // Cache miss — run findMany + COUNT in parallel so first load shows real total
                const [fetchedItems, countResult] = await Promise.all([
                    prisma.extractionResultFlat.findMany(findManyArgs),
                    prisma.extractionResultFlat.count({ where }),
                ]);
                items = fetchedItems;
                total = countResult;
                ApproverController.countCache.set(whereKey, {
                    value: total,
                    expiresAt: Date.now() + ApproverController.COUNT_CACHE_TTL_MS,
                });
                // Hard cap — evict oldest entry when full
                if (ApproverController.countCache.size >= ApproverController.COUNT_CACHE_MAX) {
                    const firstKey = ApproverController.countCache.keys().next().value;
                    if (firstKey !== undefined) ApproverController.countCache.delete(firstKey);
                }
            }

            // Last-page detection: if fewer rows returned than limit, we know the exact total.
            if (items.length < Number(limit)) {
                total = skip + items.length;
                ApproverController.countCache.set(whereKey, {
                    value: total,
                    expiresAt: Date.now() + ApproverController.COUNT_CACHE_TTL_MS,
                });
            }

            const responseBody = {
                data: items,
                meta: {
                    total,
                    page: Number(page),
                    div: Number(limit),
                    totalPages: Math.ceil(total / Number(limit))
                }
            };
            ApproverController.itemsCache.set(cacheKey, {
                data: responseBody,
                expiresAt: Date.now() + ApproverController.ITEMS_CACHE_TTL_MS,
            });
            if (res.headersSent) return; // timeout fired while we were querying
            return res.json(responseBody);
        } catch (error) {
            console.error('Error fetching approver items:', error);
            if (res.headersSent) return; // timeout fired before catch ran
            return res.status(500).json({ error: 'Failed to fetch items' });
        }
    }

    // Builds the shared `where` predicate for export endpoints (exportAll + exportAllWithVariants).
    // Reads the same req.query fields and applies the same RBAC, path-type, status, date, search,
    // majorCategory, isGeneric, imageUrl, and SRM-gate logic as the original exportAll body.
    private static buildExportWhere(req: Request): any {
        const { status, division, subDivision, majorCategory, startDate, endDate, search, pathType } = req.query;

        const where: any = {};

        // RBAC — ADMIN, PO_COMMITTEE and PD are unscoped (all divisions).
        const role = String(req.user?.role || '');
        if (role === 'ADMIN' || role === 'PO_COMMITTEE' || role === 'PD') {
            if (division && division !== 'ALL') {
                const divVariants = ApproverController.getDivisionVariants(division as string);
                if (divVariants.length > 0) {
                    where.AND = where.AND || [];
                    where.AND.push({
                        OR: divVariants.map((v: string) => ({ division: { equals: v, mode: 'insensitive' } }))
                    });
                }
            }
            if (subDivision && subDivision !== 'ALL') where.subDivision = { equals: subDivision as string, mode: 'insensitive' };
        } else {
            // Apply profile-based scope first, then narrow by dropdown filters
            ApproverController.applyApproverScope(where, req.user);
            if (division && division !== 'ALL') {
                const divVariants = ApproverController.getDivisionVariants(division as string);
                if (divVariants.length > 0) {
                    where.AND = where.AND || [];
                    where.AND.push({
                        OR: divVariants.map((v: string) => ({ division: { equals: v, mode: 'insensitive' } }))
                    });
                }
            }
            if (subDivision && subDivision !== 'ALL') {
                where.AND = where.AND || [];
                where.AND.push({ subDivision: { equals: subDivision as string, mode: 'insensitive' } });
            }
        }

        // Path-type filter — backed by the persistent `is_old_article` column
        // (see getItems for rationale). No ILIKE scan, no giant IN/NOT IN list.
        if (pathType === 'old') {
            where.isOldArticle = true;
        } else if (pathType === 'new') {
            where.approvalStatus = ApprovalStatus.PENDING;
            where.isOldArticle = false;
        } else if (pathType === 'created') {
            where.approvalStatus = ApprovalStatus.APPROVED;
            where.isOldArticle = false;
        } else if (pathType === 'failed') {
            where.isGeneric = true;
            where.isOldArticle = false;
            where.sapSyncStatus = SapSyncStatus.FAILED;
            const role = (req.user as any)?.role;
            if (role !== 'ADMIN' && role !== 'PD') {
                where.approvedBy = (req.user as any)?.id ? Number((req.user as any).id) : -1;
            }
        }

        // Status filter
        if (status && status !== 'ALL') {
            const requestedStatuses = (status as string)
                .split(',')
                .map(s => String(s || '').trim().toUpperCase())
                .filter(Boolean);

            const approvalStatuses = requestedStatuses.filter((s) =>
                s === ApprovalStatus.PENDING ||
                s === ApprovalStatus.APPROVED ||
                s === ApprovalStatus.REJECTED
            ) as ApprovalStatus[];

            const includeFailed = requestedStatuses.includes('FAILED');

            if (approvalStatuses.length > 0 || includeFailed) {
                const statusPredicates: any[] = [];
                if (approvalStatuses.length > 0) {
                    statusPredicates.push({ approvalStatus: { in: approvalStatuses } });
                }
                if (includeFailed) {
                    statusPredicates.push({ sapSyncStatus: SapSyncStatus.FAILED });
                }
                where.AND = where.AND || [];
                where.AND.push(
                    statusPredicates.length === 1
                        ? statusPredicates[0]
                        : { OR: statusPredicates }
                );
            }
        }

        // Date range — mirror getItems(): Created tab filters by approvedAt, every other
        // tab by createdAt. The export's date column uses the matching field per tab.
        if (startDate && endDate) {
            const dateField = pathType === 'created' ? 'approvedAt' : 'createdAt';
            (where as any)[dateField] = {
                gte: new Date(startDate as string),
                lte: new Date(endDate as string)
            };
        }

        // ?ids=a,b,c — only the cards selected on the page (Rough / Precise Costing).
        // A set card is its parent; its parts are not cards, so a selected parent
        // brings its parts along.
        const ids = String(req.query.ids || '').split(',').map((s) => s.trim()).filter(Boolean);
        if (ids.length > 0) {
            where.AND = where.AND || [];
            where.AND.push({ OR: [{ id: { in: ids } }, { comboRole: 'CHILD', comboParentId: { in: ids } }] });
        }

        // Text search — pushed into AND so it never overrides path/status filters
        if (search) {
            const searchTerm = search as string;
            where.AND = where.AND || [];
            where.AND.push({
                OR: [
                    { articleNumber: { contains: searchTerm, mode: 'insensitive' } },
                    { designNumber: { contains: searchTerm, mode: 'insensitive' } },
                    { vendorCode: { contains: searchTerm, mode: 'insensitive' } },
                    { vendorName: { contains: searchTerm, mode: 'insensitive' } },
                    { pptNumber: { contains: searchTerm, mode: 'insensitive' } },
                    { referenceArticleNumber: { contains: searchTerm, mode: 'insensitive' } },
                ],
            });
        }

        // Major category filter
        if (majorCategory) where.majorCategory = majorCategory as string;

        // Only generic articles (variants are sub-rows, not top-level exports)
        where.isGeneric = true;
        where.imageUrl = { not: '' };

        // Same SRM extraction gate as getItems
        const srmGateTimeExport = new Date(Date.now() - 30 * 60 * 1000);
        where.AND = where.AND || [];
        where.AND.push({
            OR: [
                { source: { not: 'SRM' } },
                { source: null },
                { source: 'SRM', extractionStatus: { not: 'SRM_IMPORT' } },
                { source: 'SRM', extractionStatus: 'SRM_IMPORT', createdAt: { lt: srmGateTimeExport } },
            ]
        });

        return where;
    }

    // Export ALL items matching current filters (no pagination) — used for bulk Excel download
    static async exportAll(req: Request, res: Response) {
        try {
            const where = ApproverController.buildExportWhere(req);
            const { pathType } = req.query;

            console.log(`[ApproverController] exportAll pathType=${pathType ?? 'none'}`);

            // No row cap — select only the ~55 fields the frontend export uses.
            // The narrow select keeps each row small enough that even 50k+ rows stays well
            // under the heap limit (vs. fetching all 100+ columns which caused OOM).
            const items = await prisma.extractionResultFlat.findMany({
                where,
                orderBy: pathType === 'created'
                    ? ({ approvedAt: { sort: 'desc', nulls: 'last' } } as const)
                    : ({ createdAt: 'desc' } as const),
                select: {
                    id: true,
                    articleNumber: true,
                    division: true,
                    subDivision: true,
                    majorCategory: true,
                    approvalStatus: true,
                    vendorName: true,
                    vendorCode: true,
                    designNumber: true,
                    pptNumber: true,
                    rate: true,
                    mrp: true,
                    pattern: true,
                    fit: true,
                    wash: true,
                    macroMvgr: true,
                    mainMvgr: true,
                    yarn1: true,
                    fabricMainMvgr: true,
                    weave: true,
                    mFab2: true,
                    composition: true,
                    finish: true,
                    gsm: true,
                    weight: true,
                    lycra: true,
                    shade: true,
                    neck: true,
                    neckDetails: true,
                    sleeve: true,
                    length: true,
                    collar: true,
                    placket: true,
                    bottomFold: true,
                    frontOpenStyle: true,
                    pocketType: true,
                    drawcord: true,
                    button: true,
                    zipper: true,
                    zipColour: true,
                    fatherBelt: true,
                    childBelt: true,
                    printType: true,
                    printStyle: true,
                    printPlacement: true,
                    patches: true,
                    patchesType: true,
                    embroidery: true,
                    embroideryType: true,
                    referenceArticleNumber: true,
                    referenceArticleDescription: true,
                    // Body / fabric article numbers linked to the FG article (Excel columns)
                    bodyArticle: true,
                    fabricArticleNumber: true,
                    mcCode: true,
                    mcDescription: true,
                    segment: true,
                    season: true,
                    hsnTaxCode: true,
                    articleDescription: true,
                    fashionGrid: true,
                    year: true,
                    userName: true,
                    creatorUser: true, modifyUser: true,
                    createdAt: true,
                    updatedAt: true,
                    approvedAt: true,
                    sapSyncStatus: true,
                    // BOM
                    impAtrbt2: true, buyingType: true,
                    // FAB extras
                    fCount: true,
                    fConstruction: true,
                    fOunce: true,
                    fWidth: true,
                    fabDiv: true,
                    autoBgt: true, roughV2: true, vendorFabricRate: true, finalCost: true,
                    roughRatio: true, roughConsumptionKg: true, roughConsumptionMeter: true,
                    preciseRatio: true, preciseConsumptionKg: true, preciseConsumptionMeter: true,
                    cuttingBgtPrVal: true, cuttingActPrVal: true, cuttingVendorPrVal: true, cuttingFinalPrVal: true,
                    aiCmpCostCutting: true, aiCmpCostStitching: true, aiCmpCostIroning: true, aiCmpCostFinishing: true,
                    fgAiAttributes: true,
                    stitchingBgtPrVal: true, stitchingActPrVal: true, stitchingVendorPrVal: true, stitchingFinalPrVal: true,
                    ironingBgtPrVal: true, ironingActPrVal: true, ironingVendorPrVal: true, ironingFinalPrVal: true,
                    finishingBgtPrVal: true, finishingActPrVal: true, finishingVendorPrVal: true, finishingFinalPrVal: true, totalBgtPrVal: true, totalActPrVal: true, totalVendorPrVal: true, totalFinalPrVal: true,
                    bTrimType: true, bTrimTotalAutoBgt: true, bTrimTotalRoughV2: true, bTrimTotalVdrCost: true, bTrimTotalFinalCost: true,
                    mBtnAutoBgt: true, mBtnRoughV2: true, mBtnVdrCost: true, mBtnFinalCost: true,
                    dcAutoBgt: true, dcRoughV2: true, dcVdrCost: true, dcFinalCost: true,
                    zipAutoBgt: true, zipRoughV2: true, zipVdrCost: true, zipFinalCost: true,
                    patchAutoBgt: true, patchRoughV2: true, patchVdrCost: true, patchFinalCost: true,
                    hTrfAutoBgt: true, hTrfRoughV2: true, hTrfVdrCost: true, hTrfFinalCost: true,
                    elasticAutoBgt: true, elasticRoughV2: true, elasticVdrCost: true, elasticFinalCost: true,
                    fusingAutoBgt: true, fusingRoughV2: true, fusingVdrCost: true, fusingFinalCost: true,
                    badgeAutoBgt: true, badgeRoughV2: true, badgeVdrCost: true, badgeFinalCost: true,
                    rivetAutoBgt: true, rivetRoughV2: true, rivetVdrCost: true, rivetFinalCost: true,
                    tapeAutoBgt: true, tapeRoughV2: true, tapeVdrCost: true, tapeFinalCost: true,
                    otherAutoBgt: true, otherRoughV2: true, otherVdrCost: true, otherFinalCost: true,
                    adjusterAutoBgt: true, adjusterRoughV2: true, adjusterVdrCost: true, adjusterFinalCost: true,
                    brotchAutoBgt: true, brotchRoughV2: true, brotchVdrCost: true, brotchFinalCost: true,
                    buckleAutoBgt: true, buckleRoughV2: true, buckleVdrCost: true, buckleFinalCost: true,
                    eyeletsAutoBgt: true, eyeletsRoughV2: true, eyeletsVdrCost: true, eyeletsFinalCost: true,
                    hangingDRingAutoBgt: true, hangingDRingRoughV2: true, hangingDRingVdrCost: true, hangingDRingFinalCost: true,
                    hookAutoBgt: true, hookRoughV2: true, hookVdrCost: true, hookFinalCost: true,
                    labelAutoBgt: true, labelRoughV2: true, labelVdrCost: true, labelFinalCost: true,
                    laceAutoBgt: true, laceRoughV2: true, laceVdrCost: true, laceFinalCost: true,
                    pockettingFabricAutoBgt: true, pockettingFabricRoughV2: true, pockettingFabricVdrCost: true, pockettingFabricFinalCost: true,
                    pockettingReadymadeAutoBgt: true, pockettingReadymadeRoughV2: true, pockettingReadymadeVdrCost: true, pockettingReadymadeFinalCost: true,
                    santaAutoBgt: true, santaRoughV2: true, santaVdrCost: true, santaFinalCost: true,
                    stopperAutoBgt: true, stopperRoughV2: true, stopperVdrCost: true, stopperFinalCost: true,
                    tagAutoBgt: true, tagRoughV2: true, tagVdrCost: true, tagFinalCost: true,
                    tasselsAutoBgt: true, tasselsRoughV2: true, tasselsVdrCost: true, tasselsFinalCost: true,
                    collarAutoBgt: true, collarRoughV2: true, collarVdrCost: true, collarFinalCost: true, aopAutoBgt: true, aopRoughV2: true, aopVdrCost: true, aopFinalCost: true, ribAutoBgt: true, ribRoughV2: true, ribVdrCost: true, ribFinalCost: true, btCollarType: true, btCollarStyle: true, btCollarClr: true, collarRate: true, collarQty: true, btAopType: true, btAopStyle: true, btAopClr: true, aopRate: true, aopQty: true, btRibType: true, btRibStyle: true, btRibClr: true, ribRate: true, ribQty: true,
                    mBtnRate: true, mBtnQty: true, dcRate: true, dcQty: true, zipRate: true, zipQty: true, patchRate: true, patchQty: true, hTrfRate: true, hTrfQty: true, elasticRate: true, elasticQty: true, fusingRate: true, fusingQty: true, badgeRate: true, badgeQty: true, rivetRate: true, rivetQty: true, tapeRate: true, tapeQty: true, otherRate: true, otherQty: true, adjusterRate: true, adjusterQty: true, brotchRate: true, brotchQty: true, buckleRate: true, buckleQty: true, eyeletsRate: true, eyeletsQty: true, hangingDRingRate: true, hangingDRingQty: true, hookRate: true, hookQty: true, labelRate: true, labelQty: true, laceRate: true, laceQty: true, pockettingFabricRate: true, pockettingFabricQty: true, pockettingReadymadeRate: true, pockettingReadymadeQty: true, santaRate: true, santaQty: true, stopperRate: true, stopperQty: true, tagRate: true, tagQty: true, tasselsRate: true, tasselsQty: true,
                    printAutoBgt: true, printRoughV2: true, printVendorCost: true, printFinalCost: true,
                    embAutoBgt: true, embRoughV2: true, embVendorCost: true, embFinalCost: true,
                    washingAutoBgt: true, washingRoughV2: true, washingVendorCost: true, washingFinalCost: true,
                    vaddTotalAutoBgt: true, vaddTotalRoughV2: true, vaddTotalVendorCost: true, vaddTotalFinalCost: true,
                    pkgCostType: true, boppNetPrice: true, ctnNetPrice: true, barcodeNetPrice: true,
                    kimbleNetPrice: true, taftaNetPrice: true, threadNetPrice: true,
                    // BODY extras
                    collarStyle: true,
                    sleeveFold: true, mSet: true,
                    noOfPocket: true,
                    extraPocket: true,
                    // VA ACC extras
                    dcShape: true,
                    btnColour: true,
                    htrfType: true,
                    htrfStyle: true,
                    // VA PRCS extras
                    embPlacement: true,
                    // BUSINESS extras
                    ageGroup: true, bigSizeBaseMajCat: true, bigSizeSizes: true, mNoOfSize: true, mNoOfClr: true,
                    articleFashionType: true,
                    mvgrBrandVendor: true,
                    // Approver identity — used by the Created Articles export
                    approvedBy: true,
                    approver: { select: { name: true, email: true } },
                },
            });

            console.log(`[ApproverController] exportAll returning ${items.length} rows`);

            if (res.headersSent) return; // timeout fired while querying
            return res.json({ data: items, meta: { total: items.length, capped: false } });
        } catch (error) {
            console.error('Error in exportAll:', error);
            if (res.headersSent) return; // timeout fired before catch ran
            return res.status(500).json({ error: 'Failed to export items' });
        }
    }

    // Export ALL items WITH their SAP-created variants interleaved (generic row followed immediately
    // by its variant rows) — used by the frontend to build a single Excel with variant data.
    // Uses the same filter/where logic as exportAll via buildExportWhere.
    static async exportAllWithVariants(req: Request, res: Response) {
        try {
            const where = ApproverController.buildExportWhere(req);
            const { pathType, ids } = req.query;

            // When specific article IDs are provided, scope the export to those only
            if (ids && typeof ids === 'string') {
                const idList = ids.split(',').map((id) => id.trim()).filter(Boolean);
                if (idList.length > 0) where.id = { in: idList };
            }

            // Shared select object — same ~65 fields as exportAll's findMany.
            const sharedSelect = {
                id: true,
                articleNumber: true,
                division: true,
                subDivision: true,
                majorCategory: true,
                approvalStatus: true,
                vendorName: true,
                vendorCode: true,
                designNumber: true,
                pptNumber: true,
                rate: true,
                mrp: true,
                pattern: true,
                fit: true,
                wash: true,
                macroMvgr: true,
                mainMvgr: true,
                yarn1: true,
                fabricMainMvgr: true,
                weave: true,
                mFab2: true,
                composition: true,
                finish: true,
                gsm: true,
                weight: true,
                lycra: true,
                shade: true,
                neck: true,
                neckDetails: true,
                sleeve: true,
                length: true,
                collar: true,
                placket: true,
                bottomFold: true,
                frontOpenStyle: true,
                pocketType: true,
                drawcord: true,
                button: true,
                zipper: true,
                zipColour: true,
                fatherBelt: true,
                childBelt: true,
                printType: true,
                printStyle: true,
                printPlacement: true,
                patches: true,
                patchesType: true,
                embroidery: true,
                embroideryType: true,
                referenceArticleNumber: true,
                referenceArticleDescription: true,
                // Body / fabric article numbers linked to the FG article (Excel columns)
                bodyArticle: true,
                fabricArticleNumber: true,
                mcCode: true,
                segment: true,
                season: true,
                hsnTaxCode: true,
                articleDescription: true,
                fashionGrid: true,
                year: true,
                userName: true,
                createdAt: true,
                updatedAt: true,
                approvedAt: true,
                sapSyncStatus: true,
                // BOM
                impAtrbt2: true, buyingType: true,
                // FAB extras
                fCount: true,
                fConstruction: true,
                fOunce: true,
                fWidth: true,
                fabDiv: true,
                // BODY extras
                collarStyle: true,
                sleeveFold: true, mSet: true,
                noOfPocket: true,
                extraPocket: true,
                // VA ACC extras
                dcShape: true,
                btnColour: true,
                htrfType: true,
                htrfStyle: true,
                // VA PRCS extras
                embPlacement: true,
                // BUSINESS extras
                ageGroup: true, bigSizeBaseMajCat: true, bigSizeSizes: true, mNoOfSize: true, mNoOfClr: true,
                articleFashionType: true,
                mvgrBrandVendor: true,
                // Approver identity
                approvedBy: true,
                approver: { select: { name: true, email: true } },
            };

            // Same generics query as exportAll
            const generics = await prisma.extractionResultFlat.findMany({
                where,
                orderBy: pathType === 'created'
                    ? ({ approvedAt: { sort: 'desc', nulls: 'last' } } as const)
                    : ({ createdAt: 'desc' } as const),
                select: sharedSelect,
            });

            const genericIds = generics.map((g: any) => g.id);
            const genericById = new Map<string, any>(generics.map((g: any) => [g.id, g]));

            // Fetch SAP-created variants (own article number present), chunked to bound the IN clause.
            const variantsByGeneric = new Map<string, any[]>();
            const CHUNK = 1000;
            for (let i = 0; i < genericIds.length; i += CHUNK) {
                const chunk = genericIds.slice(i, i + CHUNK);
                if (chunk.length === 0) continue;
                // Variants live in fg_variants_article_data. It only holds the
                // variant's own fields, so the row inherits the generic's attributes.
                const fgVs = await prisma.fgVariantArticleData.findMany({
                    where: {
                        genericArticleId: { in: chunk },
                        variantArticleNumber: { not: null },
                        NOT: { variantArticleNumber: '' },
                    },
                    orderBy: [{ variantColor: 'asc' }, { variantSize: 'asc' }],
                });
                for (const fv of fgVs) {
                    const key = fv.genericArticleId as string;
                    const g = genericById.get(key);
                    if (!g) continue;
                    if (!variantsByGeneric.has(key)) variantsByGeneric.set(key, []);
                    variantsByGeneric.get(key)!.push({
                        ...g,
                        id: fv.id,
                        genericArticleId: key,
                        articleNumber: fv.variantArticleNumber,
                        sapArticleId: fv.variantArticleNumber,
                        variantSize: fv.variantSize,
                        variantColor: fv.variantColor,
                        division: fv.division ?? g.division,
                        subDivision: fv.subDivision ?? g.subDivision,
                        majorCategory: fv.majorCategory ?? g.majorCategory,
                        vendorName: fv.vendorName ?? g.vendorName,
                        vendorCode: fv.vendorCode ?? g.vendorCode,
                        designNumber: fv.designNumber ?? g.designNumber,
                        rate: fv.rate ?? g.rate,
                        mrp: fv.mrp ?? g.mrp,
                        approvalStatus: fv.approvalStatus,
                        sapSyncStatus: fv.sapSyncStatus,
                        approvedAt: fv.approvedAt ?? g.approvedAt,
                        createdAt: fv.createdAt,
                        updatedAt: fv.updatedAt,
                    });
                }
            }

            // Interleave: each generic row immediately followed by its variant rows.
            const rows: any[] = [];
            for (const g of generics) {
                rows.push({ ...g, _rowType: 'Generic', _parentArticleNumber: '' });
                const vs = variantsByGeneric.get((g as any).id) || [];
                for (const v of vs) rows.push({ ...v, _rowType: 'Variant', _parentArticleNumber: (g as any).articleNumber || '' });
            }

            console.log(`[ApproverController] exportAllWithVariants returning ${rows.length} rows (${generics.length} generics)`);
            if (res.headersSent) return;
            return res.json({ data: rows, meta: { total: rows.length, generics: generics.length } });
        } catch (error) {
            console.error('Error in exportAllWithVariants:', error);
            if (res.headersSent) return;
            return res.status(500).json({ error: 'Failed to export with variants' });
        }
    }

    // Rough Costing Excel export — for FG Created articles.
    // Produces 6 rows per article: 1 summary row + 5 component rows (Fab_art, Body Article, Basic Trim Cost, Value Add Acc Cost, Value Add Prcs Cost).
    // Joins body_article_data (by bodyArticleNumber) and fabric_article_data (by fabricArticleNumber) for cost data.
    static async roughCostingExport(req: Request, res: Response) {
        try {
            const where = ApproverController.buildExportWhere(req);

            const fgArticles = await prisma.extractionResultFlat.findMany({
                where,
                orderBy: { approvedAt: { sort: 'desc', nulls: 'last' } },
                select: {
                    id: true,
                    sapArticleId: true,
                    articleNumber: true,
                    articleDescription: true,
                    division: true,
                    subDivision: true,
                    majorCategory: true,
                    mrp: true,
                    segment: true,
                    vendorCode: true,
                    vendorName: true,
                    fabricArticleNumber: true,
                    fabricArticleDescription: true,
                    bodyArticle: true,
                    bodyArticleDescription: true,
                    autoBgt: true, roughV2: true, vendorFabricRate: true, finalCost: true,
                    roughRatio: true, roughConsumptionKg: true, roughConsumptionMeter: true,
                    preciseRatio: true, preciseConsumptionKg: true, preciseConsumptionMeter: true,
                    cuttingBgtPrVal: true, cuttingActPrVal: true, cuttingVendorPrVal: true, cuttingFinalPrVal: true,
                    aiCmpCostCutting: true, aiCmpCostStitching: true, aiCmpCostIroning: true, aiCmpCostFinishing: true,
                    fgAiAttributes: true,
                    stitchingBgtPrVal: true, stitchingActPrVal: true, stitchingVendorPrVal: true, stitchingFinalPrVal: true,
                    ironingBgtPrVal: true, ironingActPrVal: true, ironingVendorPrVal: true, ironingFinalPrVal: true,
                    finishingBgtPrVal: true, finishingActPrVal: true, finishingVendorPrVal: true, finishingFinalPrVal: true, totalBgtPrVal: true, totalActPrVal: true, totalVendorPrVal: true, totalFinalPrVal: true,
                    bTrimType: true, bTrimTotalAutoBgt: true, bTrimTotalRoughV2: true, bTrimTotalVdrCost: true, bTrimTotalFinalCost: true,
                    mBtnAutoBgt: true, mBtnRoughV2: true, mBtnVdrCost: true, mBtnFinalCost: true,
                    dcAutoBgt: true, dcRoughV2: true, dcVdrCost: true, dcFinalCost: true,
                    zipAutoBgt: true, zipRoughV2: true, zipVdrCost: true, zipFinalCost: true,
                    patchAutoBgt: true, patchRoughV2: true, patchVdrCost: true, patchFinalCost: true,
                    hTrfAutoBgt: true, hTrfRoughV2: true, hTrfVdrCost: true, hTrfFinalCost: true,
                    elasticAutoBgt: true, elasticRoughV2: true, elasticVdrCost: true, elasticFinalCost: true,
                    fusingAutoBgt: true, fusingRoughV2: true, fusingVdrCost: true, fusingFinalCost: true,
                    badgeAutoBgt: true, badgeRoughV2: true, badgeVdrCost: true, badgeFinalCost: true,
                    rivetAutoBgt: true, rivetRoughV2: true, rivetVdrCost: true, rivetFinalCost: true,
                    tapeAutoBgt: true, tapeRoughV2: true, tapeVdrCost: true, tapeFinalCost: true,
                    otherAutoBgt: true, otherRoughV2: true, otherVdrCost: true, otherFinalCost: true,
                    adjusterAutoBgt: true, adjusterRoughV2: true, adjusterVdrCost: true, adjusterFinalCost: true,
                    brotchAutoBgt: true, brotchRoughV2: true, brotchVdrCost: true, brotchFinalCost: true,
                    buckleAutoBgt: true, buckleRoughV2: true, buckleVdrCost: true, buckleFinalCost: true,
                    eyeletsAutoBgt: true, eyeletsRoughV2: true, eyeletsVdrCost: true, eyeletsFinalCost: true,
                    hangingDRingAutoBgt: true, hangingDRingRoughV2: true, hangingDRingVdrCost: true, hangingDRingFinalCost: true,
                    hookAutoBgt: true, hookRoughV2: true, hookVdrCost: true, hookFinalCost: true,
                    labelAutoBgt: true, labelRoughV2: true, labelVdrCost: true, labelFinalCost: true,
                    laceAutoBgt: true, laceRoughV2: true, laceVdrCost: true, laceFinalCost: true,
                    pockettingFabricAutoBgt: true, pockettingFabricRoughV2: true, pockettingFabricVdrCost: true, pockettingFabricFinalCost: true,
                    pockettingReadymadeAutoBgt: true, pockettingReadymadeRoughV2: true, pockettingReadymadeVdrCost: true, pockettingReadymadeFinalCost: true,
                    santaAutoBgt: true, santaRoughV2: true, santaVdrCost: true, santaFinalCost: true,
                    stopperAutoBgt: true, stopperRoughV2: true, stopperVdrCost: true, stopperFinalCost: true,
                    tagAutoBgt: true, tagRoughV2: true, tagVdrCost: true, tagFinalCost: true,
                    tasselsAutoBgt: true, tasselsRoughV2: true, tasselsVdrCost: true, tasselsFinalCost: true,
                    collarAutoBgt: true, collarRoughV2: true, collarVdrCost: true, collarFinalCost: true, aopAutoBgt: true, aopRoughV2: true, aopVdrCost: true, aopFinalCost: true, ribAutoBgt: true, ribRoughV2: true, ribVdrCost: true, ribFinalCost: true, btCollarType: true, btCollarStyle: true, btCollarClr: true, collarRate: true, collarQty: true, btAopType: true, btAopStyle: true, btAopClr: true, aopRate: true, aopQty: true, btRibType: true, btRibStyle: true, btRibClr: true, ribRate: true, ribQty: true,
                    mBtnRate: true, mBtnQty: true, dcRate: true, dcQty: true, zipRate: true, zipQty: true, patchRate: true, patchQty: true, hTrfRate: true, hTrfQty: true, elasticRate: true, elasticQty: true, fusingRate: true, fusingQty: true, badgeRate: true, badgeQty: true, rivetRate: true, rivetQty: true, tapeRate: true, tapeQty: true, otherRate: true, otherQty: true, adjusterRate: true, adjusterQty: true, brotchRate: true, brotchQty: true, buckleRate: true, buckleQty: true, eyeletsRate: true, eyeletsQty: true, hangingDRingRate: true, hangingDRingQty: true, hookRate: true, hookQty: true, labelRate: true, labelQty: true, laceRate: true, laceQty: true, pockettingFabricRate: true, pockettingFabricQty: true, pockettingReadymadeRate: true, pockettingReadymadeQty: true, santaRate: true, santaQty: true, stopperRate: true, stopperQty: true, tagRate: true, tagQty: true, tasselsRate: true, tasselsQty: true,
                    printAutoBgt: true, printRoughV2: true, printVendorCost: true, printFinalCost: true,
                    embAutoBgt: true, embRoughV2: true, embVendorCost: true, embFinalCost: true,
                    washingAutoBgt: true, washingRoughV2: true, washingVendorCost: true, washingFinalCost: true,
                    vaddTotalAutoBgt: true, vaddTotalRoughV2: true, vaddTotalVendorCost: true, vaddTotalFinalCost: true,
                    pkgCostType: true, boppNetPrice: true, ctnNetPrice: true, barcodeNetPrice: true,
                    kimbleNetPrice: true, taftaNetPrice: true, threadNetPrice: true,
                    approvedAt: true,
                    approver: { select: { name: true } },
                },
            });

            // Batch-load body_article_data by body article number
            const bodyNums = [...new Set(fgArticles.map(a => a.bodyArticle).filter(Boolean) as string[])];
            const bodyRows = bodyNums.length > 0
                ? await prisma.bodyArticleData.findMany({
                    where: { bodyArticleNumber: { in: bodyNums } },
                    select: { bodyArticleNumber: true, consumptionKg: true, consumptionMeter: true, majorCategory: true },
                })
                : [];
            const bodyMap = new Map(bodyRows.map(r => [r.bodyArticleNumber!, r]));

            // Basic trim cost always comes from the major-category master
            const trimCostByMajCat = await ApproverController.lookupBasicTrimCosts(
                bodyRows.map(r => r.majorCategory),
            );

            // Batch-load fabric_article_data by fabric article number
            const fabricNums = [...new Set(fgArticles.map(a => a.fabricArticleNumber).filter(Boolean) as string[])];
            const fabricRows = fabricNums.length > 0
                ? await prisma.fabricArticleData.findMany({
                    where: { fabricArticleNumber: { in: fabricNums } },
                    select: { fabricArticleNumber: true, v2FabricRate: true, valueAddCost: true },
                })
                : [];
            const fabricMap = new Map(fabricRows.map(r => [r.fabricArticleNumber!, r]));

            const ExcelJS = (await import('exceljs')).default;
            const wb = new ExcelJS.Workbook();
            const ws = wb.addWorksheet('Rough Costing');

            // Column widths
            const colWidths = [14, 10, 14, 16, 16, 32, 8, 10, 12, 24, 16, 18, 28, 8, 10, 10, 8, 10, 10, 8, 20];
            colWidths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });

            // Row 1: title
            ws.addRow(['Rough Costing Report']);
            ws.getCell('A1').font = { bold: true, size: 13 };

            // Row 2: group headers above Vdr/V2 columns
            const grpRow = ws.addRow([null, null, null, null, null, null, null, null, null, null, null, null, null, 'Vendor', 'Vendor', 'Vendor', 'v2', 'v2', 'v2']);
            [14, 15, 16].forEach(c => {
                const cell = grpRow.getCell(c);
                cell.alignment = { horizontal: 'center' };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFDCE6F1' } };
            });
            [17, 18, 19].forEach(c => {
                const cell = grpRow.getCell(c);
                cell.font = { bold: true };
                cell.alignment = { horizontal: 'center' };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2EFDA' } };
            });

            // Row 3: column headers
            const headers = [
                'FG Article Date', 'Division', 'Sub Division', 'Major Category',
                'Fg Article No.', 'Fg Article Description', 'MRP', 'Segment',
                'Vendor Code', 'Vendor Name',
                'Comp Description', 'Comp Article Number', 'Comp Article Description',
                'Cons', 'Vdr Rate', 'Cost',
                'Cons', 'V2 Rate', 'Cost',
                'Diff', 'FG Approved By',
            ];
            const hdrRow = ws.addRow(headers);
            hdrRow.eachCell(cell => {
                cell.font = { bold: true };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF4F81BD' } };
                cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
                cell.border = { bottom: { style: 'thin' } };
            });

            const toNum = (v: any) => v == null ? null : Number(v);
            const fmtDate = (d: Date | null | undefined) => d ? new Date(d).toLocaleDateString('en-GB') : '';

            let dataRow = 4; // next row index (1-based) after 3 header rows

            for (const a of fgArticles) {
                const bodyData = a.bodyArticle ? bodyMap.get(a.bodyArticle) : null;
                const fabricData = a.fabricArticleNumber ? fabricMap.get(a.fabricArticleNumber) : null;

                const fgNum = a.sapArticleId || a.articleNumber || '';
                const fabCons = toNum(bodyData?.consumptionKg) ?? toNum(bodyData?.consumptionMeter) ?? 0;
                const vdrRate = toNum(a.vendorFabricRate);
                const v2Rate = toNum(fabricData?.v2FabricRate);
                const basicTrim = bodyData?.majorCategory
                    ? trimCostByMajCat.get(bodyData.majorCategory.trim().toUpperCase()) ?? null
                    : null;
                const cmpCost: number | null = null;
                const fgValAdd = 0;
                const fgProcessCost = 0;

                const summaryRowNum = dataRow;
                const compStart = dataRow + 1;
                const compEnd = dataRow + 5;

                // Common FG columns A–J for all 5 rows
                const fgCols = [
                    fmtDate(a.approvedAt),
                    a.division || '', a.subDivision || '', a.majorCategory || '',
                    fgNum, a.articleDescription || '',
                    toNum(a.mrp), a.segment || '',
                    a.vendorCode || '', a.vendorName || '',
                ];

                // Summary row
                const sumRow = ws.addRow([
                    ...fgCols,
                    null, null, null, null, null,
                    { formula: `SUM(P${compStart}:P${compEnd})*1.1` },
                    null, null,
                    { formula: `SUM(S${compStart}:S${compEnd})` },
                    { formula: `P${summaryRowNum}-S${summaryRowNum}` },
                    a.approver?.name || '',
                ]);
                sumRow.getCell(16).numFmt = '#,##0.00';
                sumRow.getCell(19).numFmt = '#,##0.00';
                sumRow.getCell(20).numFmt = '#,##0.00';
                sumRow.font = { bold: true };
                sumRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFACD' } };
                dataRow++;

                // Fabric Article row
                const fabRow = ws.addRow([
                    ...fgCols,
                    'Fabric Article', a.fabricArticleNumber || '', a.fabricArticleNumber ? (a.fabricArticleDescription || '') : '',
                    fabCons, vdrRate,
                    vdrRate != null ? { formula: `N${dataRow}*O${dataRow}` } : null,
                    fabCons, v2Rate,
                    v2Rate != null ? { formula: `Q${dataRow}*R${dataRow}` } : null,
                    null, null,
                ]);
                [14, 15, 16, 17, 18, 19].forEach(c => { fabRow.getCell(c).numFmt = '#,##0.00'; });
                dataRow++;

                // Body Article row
                const bodyRow = ws.addRow([
                    ...fgCols,
                    'Body Article', a.bodyArticle || '', a.bodyArticle ? (a.bodyArticleDescription || '') : '',
                    null, null, cmpCost ?? 0,
                    null, null, cmpCost ?? 0,
                    null, null,
                ]);
                [14, 16, 17, 19].forEach(c => { bodyRow.getCell(c).numFmt = '#,##0.00'; });
                dataRow++;

                // Basic Trim Cost row
                const trimRow = ws.addRow([
                    ...fgCols,
                    'Basic Trim Cost', null, null,
                    null, null, basicTrim,
                    null, null, basicTrim,
                    null, null,
                ]);
                [16, 19].forEach(c => { trimRow.getCell(c).numFmt = '#,##0.00'; });
                dataRow++;

                // Value Add Acc Cost row (from extraction_results_flat.value_add_cost)
                const valAccRow = ws.addRow([
                    ...fgCols,
                    'Value Add Acc Cost', null, null,
                    null, null, fgValAdd,
                    null, null, fgValAdd,
                    null, null,
                ]);
                [16, 19].forEach(c => { valAccRow.getCell(c).numFmt = '#,##0.00'; });
                dataRow++;

                // Value Add Process Cost row (from extraction_results_flat.value_add_process_cost)
                const valPrcsRow = ws.addRow([
                    ...fgCols,
                    'Value Add Prcs Cost', null, null,
                    null, null, fgProcessCost,
                    null, null, fgProcessCost,
                    null, null,
                ]);
                [16, 19].forEach(c => { valPrcsRow.getCell(c).numFmt = '#,##0.00'; });

                // Light grey separator between articles
                [0, 1, 2, 3, 4, 5].forEach(offset => {
                    ws.getRow(summaryRowNum + offset).getCell(1).border = { left: { style: 'medium', color: { argb: 'FFAAAAAA' } } };
                });

                dataRow++;
            }

            const buf = await wb.xlsx.writeBuffer();
            const fileName = `Rough_Costing_${new Date().toISOString().slice(0, 10)}.xlsx`;
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
            return res.send(Buffer.from(buf));
        } catch (error) {
            console.error('Error in roughCostingExport:', error);
            if (res.headersSent) return;
            return res.status(500).json({ error: 'Failed to generate rough costing report' });
        }
    }

    // Precise Costing export — one block per FG article, laid out like the
    // "OUT FORMAT- RAM SIR" Sheet2: article header, cost summary, then a
    // material table (FAB / B TRIM / PKG. COST / VAL. ADD. / BODY). AUTO-BGT and
    // ROUGH-V2 and VDR PR PC COST come from the saved costing cards; FINAL is
    // left blank for the user. Totals and DIFF (= FINAL − ROUGH-V2) are formulas.
    static async preciseCostingExport(req: Request, res: Response) {
        // Phase 1 — fetch all data before touching the response stream
        let fgArticles: any[];
        try {
            const where = ApproverController.buildExportWhere(req);
            fgArticles = await prisma.extractionResultFlat.findMany({
                where,
                orderBy: { approvedAt: { sort: 'desc', nulls: 'last' } },
                select: {
                    id: true,
                    comboRole: true, comboParentId: true, comboChildOrder: true,
                    sapArticleId: true,
                    articleNumber: true,
                    articleDescription: true,
                    majorCategory: true,
                    mrp: true,
                    vendorName: true,
                    fabricArticleNumber: true,
                    fabricArticleDescription: true,
                    autoBgt: true, roughV2: true, vendorFabricRate: true, finalCost: true,
                    fWidth: true, preciseConsumptionKg: true, roughConsumptionKg: true,
                    preciseConsumptionMeter: true, roughConsumptionMeter: true,
                    bodyArticle: true,
                    bodyArticleDescription: true,
                    cuttingBgtPrVal: true, cuttingActPrVal: true,
                    stitchingBgtPrVal: true, stitchingActPrVal: true,
                    ironingBgtPrVal: true, ironingActPrVal: true,
                    finishingBgtPrVal: true, finishingActPrVal: true,
                    mBtnAutoBgt: true, mBtnRoughV2: true,
                    dcAutoBgt: true, dcRoughV2: true,
                    zipAutoBgt: true, zipRoughV2: true,
                    patchAutoBgt: true, patchRoughV2: true,
                    hTrfAutoBgt: true, hTrfRoughV2: true,
                    elasticAutoBgt: true, elasticRoughV2: true,
                    fusingAutoBgt: true, fusingRoughV2: true,
                    badgeAutoBgt: true, badgeRoughV2: true,
                    rivetAutoBgt: true, rivetRoughV2: true,
                    tapeAutoBgt: true, tapeRoughV2: true,
                    otherAutoBgt: true, otherRoughV2: true,
                    adjusterAutoBgt: true, adjusterRoughV2: true,
                    brotchAutoBgt: true, brotchRoughV2: true,
                    buckleAutoBgt: true, buckleRoughV2: true,
                    eyeletsAutoBgt: true, eyeletsRoughV2: true,
                    hangingDRingAutoBgt: true, hangingDRingRoughV2: true,
                    hookAutoBgt: true, hookRoughV2: true,
                    labelAutoBgt: true, labelRoughV2: true,
                    laceAutoBgt: true, laceRoughV2: true,
                    pockettingFabricAutoBgt: true, pockettingFabricRoughV2: true,
                    pockettingReadymadeAutoBgt: true, pockettingReadymadeRoughV2: true,
                    santaAutoBgt: true, santaRoughV2: true,
                    stopperAutoBgt: true, stopperRoughV2: true,
                    tagAutoBgt: true, tagRoughV2: true,
                    tasselsAutoBgt: true, tasselsRoughV2: true,
                    collarAutoBgt: true, collarRoughV2: true,
                    aopAutoBgt: true, aopRoughV2: true,
                    ribAutoBgt: true, ribRoughV2: true,
                    printAutoBgt: true, printRoughV2: true,
                    embAutoBgt: true, embRoughV2: true,
                    washingAutoBgt: true, washingRoughV2: true,
                    boppNetPrice: true, ctnNetPrice: true, barcodeNetPrice: true,
                    kimbleNetPrice: true, taftaNetPrice: true, threadNetPrice: true,
                    // Vendor cost (VDR PR PC COST) — the FG costing grid's VDR column
                    mBtnVdrCost: true, patchVdrCost: true, zipVdrCost: true, dcVdrCost: true, hTrfVdrCost: true,
                    otherVdrCost: true, adjusterVdrCost: true, badgeVdrCost: true, brotchVdrCost: true, buckleVdrCost: true,
                    elasticVdrCost: true, eyeletsVdrCost: true, fusingVdrCost: true, hangingDRingVdrCost: true, hookVdrCost: true,
                    labelVdrCost: true, laceVdrCost: true, pockettingFabricVdrCost: true, pockettingReadymadeVdrCost: true, rivetVdrCost: true,
                    santaVdrCost: true, stopperVdrCost: true, tagVdrCost: true, tapeVdrCost: true, tasselsVdrCost: true,
                    collarVdrCost: true, aopVdrCost: true, ribVdrCost: true,
                    printVendorCost: true, embVendorCost: true, washingVendorCost: true,
                    cuttingVendorPrVal: true, stitchingVendorPrVal: true, ironingVendorPrVal: true, finishingVendorPrVal: true,
                    cuttingFinalPrVal: true, stitchingFinalPrVal: true, ironingFinalPrVal: true, finishingFinalPrVal: true,
                    // CMP COST card totals — used when that column has no process values
                    totalBgtPrVal: true, totalActPrVal: true, totalVendorPrVal: true, totalFinalPrVal: true,
                },
            });
        } catch (err) {
            console.error('[preciseCostingExport] DB error', err);
            return res.status(500).json({ error: 'Failed to generate precise costing report' });
        }
        fgArticles = groupSetParts(fgArticles);
        const parentArticleNo = new Map(fgArticles.filter((a) => a.comboRole === 'PARENT').map((a) => [a.id, a.sapArticleId || a.articleNumber || '']));
        const setLabel = (a: any): string =>
            a.comboRole === 'PARENT' ? 'WHOLE SET'
                : a.comboRole === 'CHILD' ? `PART ${a.comboChildOrder ?? ''} OF SET ${parentArticleNo.get(a.comboParentId) ?? ''}`.replace(/\s+/g, ' ').trim()
                    : '';

        // Phase 2 — stream Excel row-by-row (each row is flushed immediately, no full-workbook buffer)
        try {
            const ExcelJS = (await import('exceljs')).default;

            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename="Precise_Costing_${new Date().toISOString().slice(0, 10)}.xlsx"`);

            const wb: any = new (ExcelJS as any).stream.xlsx.WorkbookWriter({ stream: res, useStyles: true, useSharedStrings: true });
            const ws: any = wb.addWorksheet('PRECISE COSTING');

            // A..Q — widths must be declared before any rows in streaming mode.
            // I = AUTO-BGT PR PC CONS., J = ACT-V2 PR PC CONS. (added 2026-11-19, later columns moved right).
            ws.columns = [
                { width: 14 }, { width: 22 }, { width: 16 }, { width: 32 }, { width: 7 }, { width: 8 },
                { width: 8 }, { width: 10 }, { width: 13 }, { width: 13 }, { width: 11 }, { width: 11 },
                { width: 15 }, { width: 11 }, { width: 10 }, { width: 8 }, { width: 16 },
            ];

            const DARK_BLUE  = 'FF1F4E79';
            const LIGHT_BLUE = 'FFD6E4F0';
            const PURPLE     = 'FFE8DAEF';
            const AMBER      = 'FFFFF2CC';
            const LT_GREEN   = 'FFE2EFDA';
            const GREY       = 'FFF2F2F2';
            const COLS = 17; // A..Q

            const num = (v: any) => (v == null || v === '' ? null : Number(v));
            const fill = (argb: string) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });

            // Writes a row (A=index 0) and returns its 1-based row number.
            const addRow = (data: any[], style?: { fill?: string; bold?: boolean; white?: boolean; from?: number; to?: number }): number => {
                const row = ws.addRow(data);
                if (style) {
                    const from = style.from ?? 1, to = style.to ?? COLS;
                    for (let c = from; c <= to; c++) {
                        const cell = row.getCell(c);
                        if (style.fill) cell.fill = fill(style.fill);
                        if (style.bold || style.white) cell.font = { bold: !!style.bold, color: style.white ? { argb: 'FFFFFFFF' } : undefined };
                    }
                }
                for (let c = 11; c <= 15; c++) row.getCell(c).numFmt = '0.00';
                const n = row.number;
                row.commit();
                return n;
            };
            const blank = () => addRow([]);

            // Material row: A..Q, cost values in K..N and DIFF (O) = FINAL − ROUGH-V2 once FINAL is filled.
            // rowNo is predicted (addRow returns it) so the DIFF formula can reference its own row.
            let nextRow = 0;
            const matRow = (r: {
                type: string; mc: string; artNo?: any; artDesc?: any; uom?: string; qty?: any;
                dash?: boolean; k?: any; l?: any; m?: any; n?: any; kFormula?: string; lFormula?: string; mFormula?: string; nFormula?: string;
            }, style?: { fill?: string; bold?: boolean }) => {
                const rn = nextRow;
                const d = r.dash ? '-' : null;
                const k = r.kFormula ? { formula: r.kFormula } : r.k;
                const l = r.lFormula ? { formula: r.lFormula } : r.l;
                const m = r.mFormula ? { formula: r.mFormula } : r.m;
                const fin = r.nFormula ? { formula: r.nFormula } : r.n;
                const n = addRow([
                    r.type, r.mc, r.artNo ?? null, r.artDesc ?? null, r.uom ?? null, r.qty ?? null,
                    null, d, d, d, k ?? null, l ?? null, m ?? null, fin ?? null,
                    { formula: `IF(N${rn}="","",N${rn}-L${rn})` }, null, null,
                ], style);
                nextRow = n + 1;
                return n;
            };

            // Keep nextRow in step with every write.
            const track = (n: number) => { nextRow = n + 1; return n; };

            const BTRIM_ROWS: [string, string | null][] = [
                ['BTN', 'mBtn'], ['PATCH', 'patch'], ['ZIP', 'zip'], ['DC', 'dc'], ['H_TRF', 'hTrf'],
                ['COLLAR', 'collar'], ['AOP', 'aop'], ['RIB', 'rib'],
                ['OTHER', 'other'], ['ADJUSTER', 'adjuster'], ['BADGE', 'badge'], ['BROTCH', 'brotch'], ['BUCKLE', 'buckle'],
                ['ELASTIC', 'elastic'], ['EYELETS', 'eyelets'], ['FUSING', 'fusing'], ['HANGING D-RING', 'hangingDRing'],
                ['HOOK', 'hook'], ['LABEL', 'label'], ['LACE', 'lace'], ['POCKETTING FABRIC', 'pockettingFabric'],
                ['POCKETTING READYMADE', 'pockettingReadymade'], ['RIVETS', 'rivet'], ['SANTA', 'santa'], ['STOPPER', 'stopper'],
                ['TAG', 'tag'], ['TAPE', 'tape'], ['TASSELS', 'tassels'],
            ];
            const PKG_ROWS: [string, string][] = [
                ['BOPP', 'boppNetPrice'], ['CTN', 'ctnNetPrice'], ['BARCODE', 'barcodeNetPrice'],
                ['KIMBLE', 'kimbleNetPrice'], ['TAFTA', 'taftaNetPrice'], ['THREAD', 'threadNetPrice'],
            ];
            const VADD_ROWS: [string, string][] = [['WASH', 'washing'], ['EMB', 'emb'], ['PRINTING', 'print']];
            const BODY_ROWS: [string, string][] = [
                ['CUTTING', 'cutting'], ['STITCHING', 'stitching'], ['IRONING', 'ironing'], ['FINISHING', 'finishing'],
            ];
            const MAT_HDR = [
                'MATERIAL TYPE', 'MATERIAL_MC', 'ART. NO.', 'ART. DES', 'UOM', 'TTL QTY', 'RATE',
                'FAB WIDTH', 'AUTO-BGT PR PC CONS.', 'ACT-V2 PR PC CONS.', 'AUTO -BGT', 'ROUGH-V2', 'VDR PR PC COST', 'FINAL', 'DIFF', 'RATIO', 'REMARKS',
            ];

            track(addRow([null, 'Detailed 360 Degree Format'], { bold: true, from: 2, to: 2 }));

            // B TRIM / PKG. COST / VAL. ADD. / BODY rows with no cost value at all
            // (AUTO-BGT, ROUGH-V2, VDR, FINAL all empty) are left out. Decided up
            // front so every row of an article's block (and its height) is known.
            const hasCost = (...v: any[]) => v.some((x) => x != null);
            const materialPlan = (a: any) => {
                const btrimKeep = BTRIM_ROWS
                    .map(([name, key]) => ({ name, k: key ? num(a[`${key}AutoBgt`]) : null, l: key ? num(a[`${key}RoughV2`]) : null, m: key ? num(a[`${key}VdrCost`]) : null }))
                    .filter((r) => hasCost(r.k, r.l, r.m));
                const pkgKeep = PKG_ROWS
                    .map(([name, field]) => ({ name, rate: num(a[field]) }))
                    .filter((r) => hasCost(r.rate));
                const vaddKeep = VADD_ROWS
                    .map(([name, key]) => ({ name, k: num(a[`${key}AutoBgt`]), l: num(a[`${key}RoughV2`]), m: num(a[`${key}VendorCost`]) }))
                    .filter((r) => hasCost(r.k, r.l, r.m));
                const bodyKeep = BODY_ROWS
                    .map(([name, key]) => ({
                        name, k: num(a[`${key}BgtPrVal`]), l: num(a[`${key}ActPrVal`]),
                        m: num(a[`${key}VendorPrVal`]), f: num(a[`${key}FinalPrVal`]),
                    }))
                    .filter((r) => hasCost(r.k, r.l, r.m, r.f));
                // CMP COST card totals (BGT / ACT / VENDOR / FINAL) — the CMP COST row falls back
                // to these for a column whose process values are all empty.
                const bodyTotals = {
                    k: num(a.totalBgtPrVal), l: num(a.totalActPrVal),
                    m: num(a.totalVendorPrVal), f: num(a.totalFinalPrVal),
                };
                const hasBody = bodyKeep.length > 0 || hasCost(bodyTotals.k, bodyTotals.l, bodyTotals.m, bodyTotals.f);
                return { btrimKeep, pkgKeep, vaddKeep, bodyKeep, bodyTotals, hasBody };
            };
            // Rows one article's block takes. Full block: 2 blank, header, values, blank,
            // summary header, summary values (7), blank, COST, table header, TOTAL, blank,
            // FAB (6), then each non-empty section as blank + its rows. A set parent whose
            // parts are in the export is only the first 7 rows: its summary adds up the parts.
            const SUMMARY_OFFSET = 6; // summary value row, counted from the block's first row
            const blockHeight = (a: any, compact: boolean): number => {
                if (compact) return 7;
                const pl = materialPlan(a);
                let h = 13;
                for (const n of [pl.btrimKeep.length, pl.pkgKeep.length, pl.vaddKeep.length]) if (n > 0) h += 1 + n;
                if (pl.hasBody) h += 2 + pl.bodyKeep.length;
                return h;
            };
            const partsInExport = (parentId: string) =>
                fgArticles.filter((x) => x.comboRole === 'CHILD' && x.comboParentId === parentId);

            for (const a of fgArticles) {
                const parts = a.comboRole === 'PARENT' ? partsInExport(a.id) : [];
                const compact = parts.length > 0;
                const blockStart = nextRow;
                track(blank());
                track(blank());

                // Article header
                const role = setLabel(a);
                track(addRow(['FG-MAJ', 'FG-ARTICLE', 'ART DESC', 'VDR_NM', ...(role ? ['SET'] : [])], { fill: DARK_BLUE, bold: true, white: true, from: 1, to: role ? 5 : 4 }));
                track(addRow([a.majorCategory || '', a.sapArticleId || a.articleNumber || '', a.articleDescription || '', a.vendorName || '', ...(role ? [role] : [])]));
                track(blank());

                track(addRow(['MRP', 'AUTO -V2', 'ROUGH-V2', 'VDR PR PC COST', 'FINAL'], { fill: AMBER, bold: true, from: 1, to: 5 }));
                const sumValRow = nextRow;
                const totRow = sumValRow + 4;

                if (compact) {
                    // Whole set: no material table of its own. AUTO-V2 / ROUGH-V2 / VDR /
                    // FINAL = the sum of its parts' summary rows, which follow this block
                    // (groupSetParts puts them right after it).
                    const partRows: number[] = [];
                    let at = blockStart + blockHeight(a, true);
                    for (const p of parts) {
                        partRows.push(at + SUMMARY_OFFSET);
                        at += blockHeight(p, false);
                    }
                    const sumOf = (col: string) => ({ formula: partRows.map((r) => `${col}${r}`).join('+') });
                    const sv = ws.addRow([num(a.mrp), sumOf('B'), sumOf('C'), sumOf('D'), sumOf('E')]);
                    for (let c = 1; c <= 5; c++) sv.getCell(c).numFmt = '0.00';
                    for (let c = 2; c <= 5; c++) sv.getCell(c).fill = fill(LT_GREEN);
                    track(sv.number);
                    sv.commit();
                    if (sumValRow !== blockStart + SUMMARY_OFFSET) console.warn('[preciseCostingExport] set summary drift', sumValRow, blockStart);
                    continue;
                }

                // Cost summary — values point at the material table's total row,
                // which sits 5 rows below the summary value row.
                const sv = ws.addRow([
                    num(a.mrp),
                    { formula: `K${totRow}` }, { formula: `L${totRow}` }, { formula: `M${totRow}` }, { formula: `N${totRow}` },
                ]);
                for (let c = 1; c <= 5; c++) sv.getCell(c).numFmt = '0.00';
                track(sv.number);
                sv.commit();

                track(blank());
                track(addRow([null, null, null, null, null, null, null, null, null, null, 'COST'], { bold: true, from: 11, to: 11 }));
                track(addRow(MAT_HDR, { fill: DARK_BLUE, bold: true, white: true }));

                const { btrimKeep, pkgKeep, vaddKeep, bodyKeep, bodyTotals, hasBody } = materialPlan(a);

                // Total row — rows are predicted: FAB starts 2 rows after it, then
                // each non-empty section follows a blank row.
                const firstMat = totRow + 2;
                let lastNonBody = firstMat; // FAB
                for (const n of [btrimKeep.length, pkgKeep.length, vaddKeep.length]) {
                    if (n > 0) lastNonBody += 1 + n;
                }
                const cmpRow = lastNonBody + 2;
                // TOTAL = (materials + CMP COST) + 10% margin, for AUTO -BGT / ROUGH-V2 / VDR PR PC COST / FINAL.
                const sumCol = (c: string) =>
                    `(SUM(${c}${firstMat}:${c}${lastNonBody})` + (hasBody ? `+${c}${cmpRow}` : '') + `)*1.1`;
                const tr = ws.addRow([
                    'TOTAL', null, null, null, null, null, null, null, null, null,
                    { formula: sumCol('K') }, { formula: sumCol('L') }, { formula: sumCol('M') }, { formula: sumCol('N') },
                    { formula: `IF(N${totRow}=0,"",N${totRow}-L${totRow})` },
                ]);
                for (let c = 1; c <= COLS; c++) {
                    tr.getCell(c).fill = fill(GREY);
                    tr.getCell(c).font = { bold: true };
                }
                for (let c = 11; c <= 15; c++) tr.getCell(c).numFmt = '0.00';
                if (tr.number !== totRow) console.warn('[preciseCostingExport] total row drift', tr.number, totRow);
                track(tr.number);
                tr.commit();
                track(blank());

                // FAB — RATE = Fab card VENDOR COST, FAB WIDTH = M_WIDTH as a number (38" → 38).
                // I = AUTO-BGT PR PC CONS. (AUTO-BGT CONSUMPTION: Kg, else Meter);
                // J = ACT-V2 PR PC CONS. (ACT-V2 CONSUMPTION: Kg, else Meter).
                // K AUTO -BGT = Fab AUTO-BGT × I; L ROUGH-V2 = Fab ACT-V2 × J; M VDR = RATE × J
                // (same rule as the OTH GRID-1 COST SUMMARY). FINAL left blank.
                // UOM follows the ACT-V2 consumption, else the AUTO-BGT one (Kg → KG, Meter → MTR).
                {
                    const fr = nextRow;
                    const widthNum = parseInt(String(a.fWidth ?? '').replace(/[^0-9.]/g, ''), 10);
                    const autoBgt = num(a.autoBgt);
                    const roughV2 = num(a.roughV2);
                    const bgtKg = num(a.roughConsumptionKg), bgtM = num(a.roughConsumptionMeter);
                    const actKg = num(a.preciseConsumptionKg), actM = num(a.preciseConsumptionMeter);
                    const autoBgtCons = bgtKg ?? bgtM;
                    const actV2Cons = actKg ?? actM;
                    const consUom = actKg != null ? 'KG' : actM != null ? 'MTR' : bgtKg != null ? 'KG' : bgtM != null ? 'MTR' : 'KG';
                    const costOf = (rate: string, consCol: string) => ({ formula: `+${rate}*${consCol}${fr}` });
                    track(addRow([
                        'FAB', 'FAB_MC', a.fabricArticleNumber || null, a.fabricArticleDescription || null, consUom, null,
                        num(a.vendorFabricRate), Number.isNaN(widthNum) ? null : widthNum, autoBgtCons, actV2Cons,
                        autoBgt != null && autoBgtCons != null ? costOf(String(autoBgt), 'I') : null,
                        roughV2 != null && actV2Cons != null ? costOf(String(roughV2), 'J') : null,
                        costOf(`G${fr}`, 'J'),
                        null,
                        { formula: `IF(N${fr}="","",N${fr}-L${fr})` }, null, null,
                    ], { fill: LIGHT_BLUE }));
                }
                if (btrimKeep.length > 0) {
                    track(blank());
                    for (const r of btrimKeep) {
                        matRow({ type: 'B TRIM', mc: r.name, artDesc: r.name, uom: 'EA', qty: 1, dash: true, k: r.k, l: r.l, m: r.m });
                    }
                }

                if (pkgKeep.length > 0) {
                    track(blank());
                    for (const r of pkgKeep) {
                        matRow({ type: 'PKG. COST', mc: r.name, artDesc: r.name, uom: 'EA', dash: true, k: r.rate, l: r.rate }, { fill: AMBER });
                    }
                }

                if (vaddKeep.length > 0) {
                    track(blank());
                    for (const r of vaddKeep) {
                        matRow({ type: 'VAL. ADD.', mc: r.name, k: r.k, l: r.l, m: r.m }, { fill: LT_GREEN });
                    }
                }

                // BODY — CMP COST row totals the process rows below it
                if (hasBody) {
                    track(blank());
                    const procFirst = cmpRow + 1;
                    const procLast = cmpRow + bodyKeep.length;
                    // Each column: SUM of the process rows when any of them has a value,
                    // else the CMP COST card total from the DB (e.g. only total_act_pr_val saved).
                    const cmpCol = (col: string, key: 'k' | 'l' | 'm' | 'f') =>
                        bodyKeep.some((r) => r[key] != null)
                            ? { formula: `SUM(${col}${procFirst}:${col}${procLast})` }
                            : { value: bodyTotals[key] };
                    const cJ = cmpCol('K', 'k'), cK = cmpCol('L', 'l'), cL = cmpCol('M', 'm'), cM = cmpCol('N', 'f');
                    const cmpN = matRow({
                        type: 'BODY', mc: 'CMP COST', artNo: a.bodyArticle || null, artDesc: a.bodyArticleDescription || null, uom: 'EA',
                        kFormula: cJ.formula, k: cJ.value,
                        lFormula: cK.formula, l: cK.value,
                        mFormula: cL.formula, m: cL.value,
                        nFormula: cM.formula, n: cM.value,
                    }, { fill: PURPLE, bold: true });
                    if (cmpN !== cmpRow) console.warn('[preciseCostingExport] cmp row drift', cmpN, cmpRow);
                    for (const r of bodyKeep) {
                        matRow({ type: 'BODY', mc: r.name, k: r.k, l: r.l, m: r.m, n: r.f }, { fill: PURPLE });
                    }
                }
                // A set parent's summary points at its parts' rows by this height.
                if (nextRow !== blockStart + blockHeight(a, false)) {
                    console.warn('[preciseCostingExport] block height drift', a.id, nextRow - blockStart, blockHeight(a, false));
                }
            }

            await ws.commit();
            await wb.commit();
            return;
        } catch (err) {
            console.error('[preciseCostingExport] stream error', err);
            if (!res.headersSent) return res.status(500).json({ error: 'Failed to generate precise costing report' });
            return res.end();
        }
    }


    // Summary Costing export — "360 REQUIRE AUTO MODIFY" format: one compact block per
    // FG article (title, header, AFTER 10% MARGIN, TOTAL, then FAB / BODY / B TRIM /
    // PKG. COST / VAL.ADD). AUTO-V2 / ROUGH-V2 / PR COST come from the article's
    // saved costing cards; VDR PR PC COST from their vendor totals. Columns B..K,
    // styled like the template (Calibri 8, thin borders, same fills and widths).
    static async summaryCostingExport(req: Request, res: Response) {
        const CMP_PROCESSES = ['cutting', 'stitching', 'ironing', 'finishing'];
        const PKG_FIELDS = ['boppNetPrice', 'ctnNetPrice', 'barcodeNetPrice', 'kimbleNetPrice', 'taftaNetPrice', 'threadNetPrice'];

        let rows: any[];
        try {
            const select: Record<string, true> = {
                id: true, comboRole: true, comboParentId: true, comboChildOrder: true,
                sapArticleId: true, articleNumber: true, articleDescription: true, majorCategory: true,
                mrp: true, rate: true, vendorName: true, autoBgt: true, vendorFabricRate: true,
                preciseConsumptionKg: true, preciseConsumptionMeter: true,
                totalBgtPrVal: true, totalActPrVal: true, totalVendorPrVal: true, bodyArticle: true,
                bTrimType: true, bTrimTotalAutoBgt: true, bTrimTotalRoughV2: true, bTrimTotalVdrCost: true,
                vaddTotalAutoBgt: true, vaddTotalRoughV2: true, vaddTotalVendorCost: true,
            };
            select.pkgCostType = true;
            for (const f of PKG_FIELDS) select[f] = true;
            for (const p of CMP_PROCESSES) { select[`${p}BgtPrVal`] = true; select[`${p}ActPrVal`] = true; }
            rows = await prisma.extractionResultFlat.findMany({
                where: ApproverController.buildExportWhere(req),
                orderBy: { approvedAt: { sort: 'desc', nulls: 'last' } },
                select: select as any,
            });
        } catch (err) {
            console.error('[summaryCostingExport] DB error', err);
            return res.status(500).json({ error: 'Failed to generate summary costing report' });
        }
        rows = groupSetParts(rows);

        // CMP COST presets, exactly as the card fills its empty PR VALs:
        //   BGT ← precise_body_article_consumption by body article (SAM × rate), else
        //         rough_cmp_cost_master by major category. ACT is never preset (saved values only).
        const bgtPresetByMc = new Map<string, Record<string, number | null>>();
        const bgtPresetByBody = new Map<string, Record<string, number | null>>();
        try {           
            const n = (v: any) => (v != null ? Number(v) : null);
            const [roughRows, preciseRows] = await Promise.all([
                prisma.roughCmpCostMaster.findMany({
                    select: { majCat: true, cuttingVal: true, stitchingSam: true, stitchingVal: true, ironingSam: true, ironingVal: true, finishingSam: true, finishingVal: true },
                }),
                prisma.preciseBodyArticleConsumption.findMany({
                    select: { microBodyArticleNumber: true, cuttingValue: true, stitchingSam: true, samVal: true, ironingSam: true, finishingSam: true },
                }),
            ]);
            for (const r of roughRows) {
                const key = String(r.majCat ?? '').trim().toUpperCase();
                // The card ignores a master row with no cutting value and no SAMs.
                if (!key || bgtPresetByMc.has(key) || (!n(r.cuttingVal) && !n(r.stitchingSam) && !n(r.ironingSam) && !n(r.finishingSam))) continue;
                bgtPresetByMc.set(key, { cutting: n(r.cuttingVal), stitching: n(r.stitchingVal), ironing: n(r.ironingVal), finishing: n(r.finishingVal) });
            }
            for (const r of preciseRows) {
                const key = String(r.microBodyArticleNumber ?? '').trim().toUpperCase();
                if (!key || bgtPresetByBody.has(key)) continue;
                const st = n(r.stitchingSam) ?? 0, sv = n(r.samVal) ?? 0, ir = n(r.ironingSam) ?? 0, fin = n(r.finishingSam) ?? 0;
                bgtPresetByBody.set(key, {
                    cutting: n(r.cuttingValue),
                    stitching: st && sv ? Number((st * sv).toFixed(4)) : null,
                    ironing: ir ? Number((ir * 2.5).toFixed(4)) : null,
                    finishing: fin ? Number((fin * 3).toFixed(4)) : null,
                });
            }
        } catch (err) {
            console.error('[summaryCostingExport] CMP preset load failed — using saved values only', err);
        }
        const parentArticleNo = new Map(rows.filter((a) => a.comboRole === 'PARENT').map((a) => [a.id, a.sapArticleId || a.articleNumber || '']));

        try {
            const ExcelJS = (await import('exceljs')).default;
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename="Summary_Costing_${new Date().toISOString().slice(0, 10)}.xlsx"`);

            const wb: any = new (ExcelJS as any).stream.xlsx.WorkbookWriter({ stream: res, useStyles: true, useSharedStrings: true });
            const ws: any = wb.addWorksheet('Sheet1');
            // Template widths: C 17, D/G/I 11.57, J 19; the rest default. E = AUTO-BGT PR PC CONS.,
            // F = ACT-V2 PR PC CONS. (added 2026-11-19, later columns moved one right).
            ws.columns = [
                {}, {}, { width: 17 }, { width: 11.5703125 }, { width: 13 }, { width: 13 },
                { width: 11.5703125 }, {}, { width: 11.5703125 }, { width: 19 }, {}, {},
            ];

            const YELLOW = 'FFFFF2CC';
            const BLUE = 'FFD6E4F0';
            const PURPLE = 'FFE8DAEF';
            const NA = 'FFFFC000'; // sheet legend: orange = not applicable
            const thin = { style: 'thin' };
            const BOX = { left: thin, right: thin, top: thin, bottom: thin };
            const num = (v: any): number | null => (v == null || v === '' || Number.isNaN(Number(v)) ? null : Number(v));
            const sum = (vals: any[]): number | null => {
                const n = vals.map(num).filter((x): x is number => x != null);
                return n.length ? Math.round(n.reduce((s, x) => s + x, 0) * 10000) / 10000 : null;
            };
            const fx = (formula: string) => ({ formula });
            const cmpTotal = (a: any, stage: 'Bgt' | 'Act', preset?: Record<string, number | null>): number | null => {
                const saved = CMP_PROCESSES.map((p) => num(a[`${p}${stage}PrVal`]));
                const savedSum = sum(saved);
                const savedTotal = num(a[`total${stage}PrVal`]);
                if (savedTotal != null && (savedSum == null || Math.abs(savedTotal - savedSum) > 0.00005)) return savedTotal;
                return sum(CMP_PROCESSES.map((p, i) => saved[i] ?? preset?.[p] ?? null));
            };
            type CellStyle = { fill?: string; bold?: boolean; border?: any; size?: number } | null;

            // Writes columns B..L (vals[0] = B) and returns the row number. A column whose
            // style is null keeps Excel's default font, as in the template.
            let rowNo = 0;
            const put = (vals: any[], style?: (col: string) => CellStyle): number => {
                const row = ws.addRow([null, ...vals]);
                rowNo = row.number;
                for (let i = 0; i < 11; i++) {
                    const col = String.fromCharCode(66 + i); // B..L
                    const st = style?.(col);
                    if (!st) continue;
                    const cell = row.getCell(i + 2);
                    cell.font = { name: 'Calibri', size: st.size ?? 8, bold: !!st.bold };
                    if (st.fill) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: st.fill } };
                    if (st.border) cell.border = st.border;
                }
                row.commit();
                return rowNo;
            };

            // As in the template, the first block starts on row 5.
            for (let i = 0; i < 4; i++) put([]);

            const header = (c: string): CellStyle =>
                c === 'B' ? {} : { fill: YELLOW, bold: true, border: c === 'L' ? { left: thin, right: thin } : BOX };
            const summary = (c: string): CellStyle =>
                c === 'B' ? {} : c === 'L' ? { size: 11 } : { fill: YELLOW, bold: true, border: BOX };
            // Cost rows: C carries the row colour, D..F too on FAB (orange "na" on the
            // other rows), G..K are plain bordered cells, L is free.
            const line = (fill?: string, bold?: boolean, deFill = NA) => (c: string): CellStyle =>
                c === 'B' ? {} : c === 'L' ? null : c === 'C' ? { fill, bold, border: BOX }
                    : 'DEF'.includes(c) ? { fill: deFill, bold, border: BOX } : { border: BOX };
            // Cell sources follow the sheet's own notes (360 REQUIRE AUTO MODIFY.xlsx).
            // FINAL and DIFF are left for the user to fill in.
            let serial = 0;
            for (const a of rows) {
                serial++;
                const artNo = a.sapArticleId || a.articleNumber || '';
                const role = a.comboRole === 'PARENT' ? 'WHOLE SET'
                    : a.comboRole === 'CHILD' ? `PART ${a.comboChildOrder ?? ''} OF SET ${parentArticleNo.get(a.comboParentId) ?? ''}`.replace(/\s+/g, ' ').trim()
                        : '';
                const title = [artNo, a.articleDescription, a.majorCategory, a.vendorName,
                    num(a.mrp) != null ? `MRP ${num(a.mrp)}` : null, role || null].filter(Boolean).join('  |  ');

                const titleR = rowNo + 1;
                const totalR = titleR + 3, fabR = titleR + 4, vaddR = titleR + 8;

                put([serial, title], (c) => ('BCDE'.includes(c) ? {} : null));
                put([null, 'MRP', 'BGT FAB PER UOM', 'AUTO-BGT PR PC CONS.', 'ACT-V2 PR PC CONS.', 'AUTO -V2', 'ROUGH-V2', 'VEND PR COST', 'VDR PR PC COST', 'FINAL', 'DIFF'], header);
                const margin = (c: string) => fx(`+${c}${totalR}*110/100`);
                put([null, 'AFTER 10% MARGIN', null, null, null, margin('G'), margin('H'), margin('I'), margin('J'), null, null], summary);
                const sub = (c: string) => fx(`+SUBTOTAL(9,${c}${fabR}:${c}${vaddR})`);
                // I (VEND PR COST) — "display - pr cost": the PR COST on the article's thumbnail card (its rate).
                put([null, 'TOTAL', null, null, null, sub('G'), sub('H'), num(a.rate), sub('J'), null, null], summary);

                // FAB — same rule as the OTH GRID-1 COST SUMMARY / Precise Costing export:
                // D: Fab card AUTO-BGT rate; E: AUTO-BGT PR PC CONS. (AUTO-BGT CONSUMPTION, Kg else Meter);
                // F: ACT-V2 PR PC CONS. (ACT-V2 CONSUMPTION, Kg else Meter);
                // G (AUTO -V2) = E×D; H (ROUGH-V2) = Fab card ACT-V2 × F; J (VDR PR PC COST) = VENDOR rate × F.
                const bgtCons = num(a.roughConsumptionKg) ?? num(a.roughConsumptionMeter);
                const actCons = num(a.preciseConsumptionKg) ?? num(a.preciseConsumptionMeter);
                const fabRate = num(a.autoBgt);
                const actRate = num(a.roughV2);
                const vdrRate = num(a.vendorFabricRate);
                put([null, 'FAB', fabRate, bgtCons, actCons,
                    fabRate != null && bgtCons != null ? fx(`+E${fabR}*D${fabR}`) : null,
                    actRate != null && actCons != null ? fx(`+${actRate}*F${fabR}`) : null, null,
                    vdrRate != null && actCons != null ? fx(`+F${fabR}*${vdrRate}`) : null, null], line(BLUE, false, BLUE));
                // BODY — the CMP COST card's TOTAL row: BGT total cost → AUTO-V2, ACT total cost → ROUGH-V2.
                const bgtPreset = bgtPresetByBody.get(String(a.bodyArticle ?? '').trim().toUpperCase())
                    ?? bgtPresetByMc.get(String(a.majorCategory ?? '').trim().toUpperCase());
                put([null, 'BODY', null, null, null, cmpTotal(a, 'Bgt', bgtPreset), cmpTotal(a, 'Act', undefined), null, num(a.totalVendorPrVal), null], line(PURPLE, true));
                // B TRIM — the card's TOTAL row, only when a tab (BT-01 / BT-02) has been saved:
                // TOTAL AUTO-BGT → AUTO-V2, TOTAL ROUGH-V2 → ROUGH-V2.
                const bt = a.bTrimType ? a : {};
                put([null, 'B TRIM', null, null, null, num(bt.bTrimTotalAutoBgt), num(bt.bTrimTotalRoughV2), null, num(bt.bTrimTotalVdrCost), null], line());
                // PKG. COST — the card's TOTAL NET RATE, only when a tab (PKG-1 / PKG-2) has been
                // saved; an unsaved card only shows default rates. Same value in AUTO-V2 and ROUGH-V2.
                const pkg = a.pkgCostType ? sum(PKG_FIELDS.map((f) => a[f])) : null;
                put([null, 'PKG. COST', null, null, null, pkg, pkg, null, null, null], line(YELLOW));
                // VAL.ADD — the V. ADD card's saved TOTAL row (written by its Save button):
                // TOTAL AUTO-BGT → AUTO-V2, TOTAL ROUGH-V2 → ROUGH-V2.
                put([null, 'VAL.ADD', null, null, null, num(a.vaddTotalAutoBgt), num(a.vaddTotalRoughV2), null, num(a.vaddTotalVendorCost), null], line());
                if (rowNo !== vaddR) console.warn('[summaryCostingExport] block drift', a.id, rowNo, vaddR);
                put([]);
            }

            await ws.commit();
            await wb.commit();
            return;
        } catch (err) {
            console.error('[summaryCostingExport] stream error', err);
            if (!res.headersSent) return res.status(500).json({ error: 'Failed to generate summary costing report' });
            return res.end();
        }
    }

    // Fetch a single item by id — used by the detail page on direct URL access
    static async getById(req: Request, res: Response) {
        try {
            const { id } = req.params;
            const item = await prisma.extractionResultFlat.findUnique({
                where: { id },
                select: {
                    id: true, imageUrl: true, oldImageUrl: true, backImageUrl: true, imageUncPath: true,
                    articleNumber: true, division: true, subDivision: true, majorCategory: true,
                    vendorName: true, vendorCode: true, designNumber: true, pptNumber: true,
                    referenceArticleNumber: true, referenceArticleDescription: true,
                    approvalStatus: true, sapSyncStatus: true, sapSyncMessage: true, displayError: true, sapArticleId: true,
                    createdAt: true, updatedAt: true, userName: true, source: true,
                    rate: true, mrp: true, colour: true,
                    fabricMainMvgr: true, pattern: true, fit: true, neck: true, neckDetails: true,
                    sleeve: true, sleeveFold: true, mSet: true, length: true, collar: true, collarStyle: true,
                    placket: true, bottomFold: true, frontOpenStyle: true, pocketType: true,
                    noOfPocket: true, extraPocket: true, composition: true, gsm: true, weight: true,
                    finish: true, shade: true, lycra: true, yarn1: true, yarn2: true, weave: true,
                    macroMvgr: true, mainMvgr: true, mFab2: true, fabDiv: true, fabVdr: true,
                    fCount: true, fConstruction: true, fOunce: true, fWidth: true, wash: true,
                    drawcord: true, dcShape: true, button: true, btnColour: true,
                    zipper: true, zipColour: true, fatherBelt: true, childBelt: true,
                    printType: true, printStyle: true, printPlacement: true,
                    patches: true, patchesType: true, embroidery: true, embroideryType: true,
                    embPlacement: true, htrfType: true, htrfStyle: true,
                    ageGroup: true, bigSizeBaseMajCat: true, bigSizeSizes: true, mNoOfSize: true, mNoOfClr: true, articleFashionType: true, articleDimension: true,
                    mcCode: true, impAtrbt2: true, buyingType: true, segment: true, season: true,
                    hsnTaxCode: true, articleDescription: true, fashionGrid: true,
                    year: true,
                    bodyArticle: true, bodyArticleDescription: true,
                    fabricArticleNumber: true, fabricArticleDescription: true,
                    attrArticleNums: true, mvgrBrandVendor: true,
                    isGeneric: true,
                    approvedBy: true, approvedAt: true,
                    autoBgt: true, roughV2: true, vendorFabricRate: true, finalCost: true,
                    roughRatio: true, roughConsumptionKg: true, roughConsumptionMeter: true,
                    preciseRatio: true, preciseConsumptionKg: true, preciseConsumptionMeter: true,
                    cuttingBgtPrVal: true, cuttingActPrVal: true, cuttingVendorPrVal: true, cuttingFinalPrVal: true,
                    aiCmpCostCutting: true, aiCmpCostStitching: true, aiCmpCostIroning: true, aiCmpCostFinishing: true,
                    fgAiAttributes: true,
                    stitchingBgtPrVal: true, stitchingActPrVal: true, stitchingVendorPrVal: true, stitchingFinalPrVal: true,
                    ironingBgtPrVal: true, ironingActPrVal: true, ironingVendorPrVal: true, ironingFinalPrVal: true,
                    finishingBgtPrVal: true, finishingActPrVal: true, finishingVendorPrVal: true, finishingFinalPrVal: true, totalBgtPrVal: true, totalActPrVal: true, totalVendorPrVal: true, totalFinalPrVal: true,
                    bTrimType: true, bTrimTotalAutoBgt: true, bTrimTotalRoughV2: true, bTrimTotalVdrCost: true, bTrimTotalFinalCost: true,
                    mBtnAutoBgt: true, mBtnRoughV2: true, mBtnVdrCost: true, mBtnFinalCost: true,
                    dcAutoBgt: true, dcRoughV2: true, dcVdrCost: true, dcFinalCost: true,
                    zipAutoBgt: true, zipRoughV2: true, zipVdrCost: true, zipFinalCost: true,
                    patchAutoBgt: true, patchRoughV2: true, patchVdrCost: true, patchFinalCost: true,
                    hTrfAutoBgt: true, hTrfRoughV2: true, hTrfVdrCost: true, hTrfFinalCost: true,
                    elasticAutoBgt: true, elasticRoughV2: true, elasticVdrCost: true, elasticFinalCost: true,
                    fusingAutoBgt: true, fusingRoughV2: true, fusingVdrCost: true, fusingFinalCost: true,
                    badgeAutoBgt: true, badgeRoughV2: true, badgeVdrCost: true, badgeFinalCost: true,
                    rivetAutoBgt: true, rivetRoughV2: true, rivetVdrCost: true, rivetFinalCost: true,
                    tapeAutoBgt: true, tapeRoughV2: true, tapeVdrCost: true, tapeFinalCost: true,
                    otherAutoBgt: true, otherRoughV2: true, otherVdrCost: true, otherFinalCost: true,
                    adjusterAutoBgt: true, adjusterRoughV2: true, adjusterVdrCost: true, adjusterFinalCost: true,
                    brotchAutoBgt: true, brotchRoughV2: true, brotchVdrCost: true, brotchFinalCost: true,
                    buckleAutoBgt: true, buckleRoughV2: true, buckleVdrCost: true, buckleFinalCost: true,
                    eyeletsAutoBgt: true, eyeletsRoughV2: true, eyeletsVdrCost: true, eyeletsFinalCost: true,
                    hangingDRingAutoBgt: true, hangingDRingRoughV2: true, hangingDRingVdrCost: true, hangingDRingFinalCost: true,
                    hookAutoBgt: true, hookRoughV2: true, hookVdrCost: true, hookFinalCost: true,
                    labelAutoBgt: true, labelRoughV2: true, labelVdrCost: true, labelFinalCost: true,
                    laceAutoBgt: true, laceRoughV2: true, laceVdrCost: true, laceFinalCost: true,
                    pockettingFabricAutoBgt: true, pockettingFabricRoughV2: true, pockettingFabricVdrCost: true, pockettingFabricFinalCost: true,
                    pockettingReadymadeAutoBgt: true, pockettingReadymadeRoughV2: true, pockettingReadymadeVdrCost: true, pockettingReadymadeFinalCost: true,
                    santaAutoBgt: true, santaRoughV2: true, santaVdrCost: true, santaFinalCost: true,
                    stopperAutoBgt: true, stopperRoughV2: true, stopperVdrCost: true, stopperFinalCost: true,
                    tagAutoBgt: true, tagRoughV2: true, tagVdrCost: true, tagFinalCost: true,
                    tasselsAutoBgt: true, tasselsRoughV2: true, tasselsVdrCost: true, tasselsFinalCost: true,
                    collarAutoBgt: true, collarRoughV2: true, collarVdrCost: true, collarFinalCost: true, aopAutoBgt: true, aopRoughV2: true, aopVdrCost: true, aopFinalCost: true, ribAutoBgt: true, ribRoughV2: true, ribVdrCost: true, ribFinalCost: true, btCollarType: true, btCollarStyle: true, btCollarClr: true, collarRate: true, collarQty: true, btAopType: true, btAopStyle: true, btAopClr: true, aopRate: true, aopQty: true, btRibType: true, btRibStyle: true, btRibClr: true, ribRate: true, ribQty: true,
                    mBtnRate: true, mBtnQty: true, dcRate: true, dcQty: true, zipRate: true, zipQty: true, patchRate: true, patchQty: true, hTrfRate: true, hTrfQty: true, elasticRate: true, elasticQty: true, fusingRate: true, fusingQty: true, badgeRate: true, badgeQty: true, rivetRate: true, rivetQty: true, tapeRate: true, tapeQty: true, otherRate: true, otherQty: true, adjusterRate: true, adjusterQty: true, brotchRate: true, brotchQty: true, buckleRate: true, buckleQty: true, eyeletsRate: true, eyeletsQty: true, hangingDRingRate: true, hangingDRingQty: true, hookRate: true, hookQty: true, labelRate: true, labelQty: true, laceRate: true, laceQty: true, pockettingFabricRate: true, pockettingFabricQty: true, pockettingReadymadeRate: true, pockettingReadymadeQty: true, santaRate: true, santaQty: true, stopperRate: true, stopperQty: true, tagRate: true, tagQty: true, tasselsRate: true, tasselsQty: true,
                    printAutoBgt: true, printRoughV2: true, printVendorCost: true, printFinalCost: true,
                    embAutoBgt: true, embRoughV2: true, embVendorCost: true, embFinalCost: true,
                    washingAutoBgt: true, washingRoughV2: true, washingVendorCost: true, washingFinalCost: true,
                    vaddTotalAutoBgt: true, vaddTotalRoughV2: true, vaddTotalVendorCost: true, vaddTotalFinalCost: true,
                    vaddPrintJson: true, vaddEmpJson: true,
                    pkgCostType: true, boppNetPrice: true, ctnNetPrice: true, barcodeNetPrice: true,
                    kimbleNetPrice: true, taftaNetPrice: true, threadNetPrice: true,
                    mcDescription: true,
                    approver: { select: { name: true, email: true } },
                    comboRole: true, comboParentId: true, comboChildOrder: true,
                },
            });
            if (!item) return res.status(404).json({ error: 'Item not found' });
            return res.json(item);
        } catch (error) {
            console.error('Error fetching item by id:', error);
            return res.status(500).json({ error: 'Failed to fetch item' });
        }
    }

    // Delete a variant (only PENDING variants may be deleted)
    static async deleteItem(req: Request, res: Response) {
        try {
            const { id } = req.params;

            // Check fg_variants_article_data first (variants added via Add Color)
            const fgVariant = await prisma.fgVariantArticleData.findUnique({
                where: { id },
                select: { approvalStatus: true },
            });

            if (fgVariant) {
                if (fgVariant.approvalStatus !== ApprovalStatus.PENDING) {
                    return res.status(400).json({ error: 'Only PENDING variants can be deleted' });
                }
                await prisma.fgVariantArticleData.delete({ where: { id } });
                ApproverController.itemsCache.clear();
                ApproverController.countCache.clear();
                return res.json({ success: true });
            }

            // Fall back to extraction_results_flat (original extraction variants)
            const item = await prisma.extractionResultFlat.findUnique({
                where: { id },
                select: { approvalStatus: true },
            });
            if (!item) return res.status(404).json({ error: 'Variant not found' });

            if (item.approvalStatus !== ApprovalStatus.PENDING) {
                return res.status(400).json({ error: 'Only PENDING variants can be deleted' });
            }

            await prisma.extractionResultFlat.delete({ where: { id } });

            ApproverController.itemsCache.clear();
            ApproverController.countCache.clear();

            return res.json({ success: true });
        } catch (error) {
            console.error('Error deleting variant:', error);
            return res.status(500).json({ error: 'Failed to delete variant' });
        }
    }

    // Record per-field change history into history_fg_article (fire-and-forget safe).
    private static async recordFgArticleHistory(
        articleId: string,
        user: any,
        changes: Record<string, any>,
        oldRow: Record<string, any>
    ): Promise<void> {
        const inserts: Array<{ fieldName: string; oldValue: string | null; newValue: string | null }> = [];
        for (const [field, newVal] of Object.entries(changes)) {
            if (HISTORY_EXCLUDED_FIELDS.has(field)) continue;
            const dbCol = camelToSnake(field);
            const oldVal = oldRow[dbCol];
            const oldStr = oldVal == null ? null : String(oldVal);
            const newStr = newVal == null ? null : String(newVal);
            if (oldStr !== newStr) {
                inserts.push({ fieldName: field, oldValue: oldStr, newValue: newStr });
            }
        }
        if (inserts.length === 0) return;
        const userId: number | null = user?.id ?? null;
        const userName: string | null = user?.name ?? null;
        for (const { fieldName, oldValue, newValue } of inserts) {
            await prisma.$executeRaw`
                INSERT INTO history_fg_article (article_id, changed_by_id, changed_by_name, field_name, old_value, new_value)
                VALUES (${articleId}, ${userId}, ${userName}, ${fieldName}, ${oldValue}, ${newValue})
            `;
        }
    }

    // GET /approver/items/:id/history — returns change log for a single FG article
    static async getFgArticleHistory(req: Request, res: Response) {
        const { id } = req.params;
        try {
            // stage: BEFORE = while a new article (before approval/creation),
            // AFTER = once created (approved_at), e.g. Created-page modifications.
            const history = await prisma.$queryRaw<any[]>`
                SELECT h.id, h.article_id, h.changed_by_id, h.changed_by_name,
                       h.changed_at, h.field_name, h.old_value, h.new_value,
                       CASE WHEN f.approved_at IS NOT NULL AND h.changed_at >= f.approved_at
                            THEN 'AFTER' ELSE 'BEFORE' END AS stage
                FROM history_fg_article h
                LEFT JOIN extraction_results_flat f ON f.id = h.article_id
                WHERE h.article_id = ${id}
                ORDER BY h.changed_at DESC
                LIMIT 500
            `;
            return res.json(history);
        } catch (err: any) {
            return res.status(500).json({ error: err?.message ?? 'Failed to fetch history' });
        }
    }

    // Update item details (Edit)
    static async updateItem(req: Request, res: Response) {
        ApproverController.itemsCache.clear();
        ApproverController.countCache.clear();
        try {
            const { id } = req.params;
            const rawData = req.body;

            // Whitelist allowed fields to prevent overwriting metadata
            // and sanitize types (shared with modifyItem via ITEM_UPDATE_ALLOWED_FIELDS)
            const data: any = {};

            for (const field of ITEM_UPDATE_ALLOWED_FIELDS) {
                if (rawData[field] !== undefined) {
                    let value = rawData[field];

                    // Handle numeric/decimal fields (rate, mrp)
                    if (field === 'rate' || field === 'mrp') {
                        if (value === '' || value === null || value === undefined) {
                            value = null;
                        } else {
                            value = parseNumericValue(value);
                        }
                    } else if (field === 'weight') {
                        value = ApproverController.extractNumericWeight(value);
                    } else if (VADD_JSON_FIELDS.has(field)) {
                        value = parseVaddJson(value);
                    } else if (value === '') {
                        // Convert empty strings to null for optional text fields
                        // Actually extractionResultFlat fields are mostly nullable strings, so '' might be okay or null preference.
                        // Let's stick to null for empty strings to be cleaner
                        value = null;
                    }

                    if (field === 'vendorCode') {
                        if (!hasVendorCode(value)) {
                            return res.status(400).json({
                                error: 'Vendor Code is required and must be exactly 6 digits.'
                            });
                        }
                        if (!isValidVendorCode(value)) {
                            return res.status(400).json({
                                error: 'Vendor Code is required and must be exactly 6 digits.'
                            });
                        }
                        value = normalizeVendorCode(value);
                    }

                    data[field] = value;
                }
            }

            // Validate majorCategory — use major_category_details table as source of truth.
            if (data.majorCategory !== undefined && data.majorCategory !== null) {
                const majorCategoryText = String(data.majorCategory).trim();
                if (majorCategoryText) {
                    const mcDetails = await prisma.majorCategoryDetails.findFirst({
                        where: { mcDes: { equals: majorCategoryText, mode: 'insensitive' }, mcStatus: 'ACT' },
                        select: { mcCode: true, hsnCode: true },
                    });
                    if (mcDetails) {
                        data.mcCode = mcDetails.mcCode || null;
                        data.hsnTaxCode = mcDetails.hsnCode || null;
                    } else {
                        return res.status(400).json({
                            error: `Invalid majorCategory '${majorCategoryText}'. Please use values from mc code list (mc des).`
                        });
                    }
                }
            } else if (data.majorCategory !== undefined) {
                // majorCategory explicitly set to null/empty — clear derived fields
                data.mcCode = null;
                data.hsnTaxCode = null;
            } else if (data.mcCode !== undefined) {
                data.hsnTaxCode = (await getHsnCodeByMcCode(data.mcCode)) || null;
            }

            // Snapshot full row for history comparison (before the update)
            const oldRowSnap = await prisma.$queryRawUnsafe<any[]>(
                `SELECT * FROM extraction_results_flat WHERE id = $1`, id
            );
            const oldRow: Record<string, any> = oldRowSnap[0] ?? {};

            // RBAC: Check access for Approvers & Validate Status
            const existingItem = await prisma.extractionResultFlat.findUnique({
                where: { id },
                select: {
                    id: true,
                    approvalStatus: true,
                    rate: true,
                    division: true,
                    subDivision: true,
                    majorCategory: true,
                    mrp: true,
                    // Article description fields (47-field sequence)
                    fabDiv: true,
                    yarn1: true,
                    mainMvgr: true,
                    fabricMainMvgr: true,
                    weave: true,
                    mFab2: true,
                    fCount: true,
                    gsm: true,
                    fOunce: true,
                    fConstruction: true,
                    finish: true,
                    fWidth: true,
                    lycra: true,
                    neck: true,
                    neckDetails: true,
                    collar: true,
                    collarStyle: true,
                    sleeve: true,
                    sleeveFold: true, mSet: true,
                    placket: true,
                    childBelt: true,
                    bottomFold: true,
                    pocketType: true,
                    noOfPocket: true,
                    extraPocket: true,
                    length: true,
                    fit: true,
                    pattern: true,
                    drawcord: true,
                    dcShape: true,
                    zipper: true,
                    zipColour: true,
                    button: true,
                    btnColour: true,
                    patchesType: true,
                    patches: true,
                    htrfStyle: true,
                    htrfType: true,
                    printPlacement: true,
                    printStyle: true,
                    printType: true,
                    embroidery: true,
                    embroideryType: true,
                    embPlacement: true,
                    wash: true,
                    ageGroup: true, bigSizeBaseMajCat: true, bigSizeSizes: true, mNoOfSize: true, mNoOfClr: true,
                    impAtrbt2: true, buyingType: true,
                    // Other fields used for logic/display
                    macroMvgr: true,
                    fatherBelt: true,
                    yarn2: true,
                    composition: true,
                    shade: true,
                    weight: true,
                    frontOpenStyle: true,
                    vendorCode: true,
                    season: true,
                    year: true,
                    isGeneric: true,
                    comboRole: true,
                    comboParentId: true,
                }
            });

            if (!existingItem) {
                return res.status(404).json({ error: 'Item not found' });
            }

            // Combo/set parent: costs + attributes are derived from its children
            // (recomputeComboParent) — ignore direct edits to them.
            const isComboParent = existingItem.comboRole === 'PARENT';
            if (isComboParent) {
                for (const k of Object.keys(data)) {
                    if (COMBO_PARENT_DERIVED_FIELDS.has(k)) delete data[k];
                }
            }

            // Prevent updating approved items, EXCEPT:
            // - fabricArticleDescription + vendorFabricRate: internal fields pre-saved before
            //   fabric article creation in modify mode; not part of SAP attribute sync
            const APPROVED_ITEM_ALLOWED_FIELDS = new Set(['fabricArticleDescription', 'vendorFabricRate', 'fabricArticleNumber']);
            const isAllowedUpdate = Object.keys(data).every((k) => APPROVED_ITEM_ALLOWED_FIELDS.has(k));
            if (existingItem.approvalStatus === 'APPROVED' && !isAllowedUpdate) {
                return res.status(403).json({ error: 'Cannot update an approved item. It is locked for SAP sync.' });
            }

            const role = String(req.user?.role || '');

            if (role === 'APPROVER' || role === 'CATEGORY_HEAD' || role === 'CREATOR' || role === 'SUB_DIVISION_HEAD') {
                const existingDivision = ApproverController.normalizeText(existingItem.division);
                const existingSubDivision = ApproverController.normalizeText(existingItem.subDivision);
                const userDivisionVariants = ApproverController.getDivisionVariants(req.user?.division);
                const userSubDivisionVariants = ApproverController.getSubDivisionVariants(req.user?.subDivision);

                if (userDivisionVariants.length > 0 && !userDivisionVariants.includes(existingDivision)) {
                    return res.status(403).json({ error: 'Access denied: Division mismatch' });
                }
                // Allow update when article has no subDivision yet (null/empty) — same as list query logic
                if ((role === 'APPROVER' || role === 'CREATOR' || role === 'SUB_DIVISION_HEAD') && userSubDivisionVariants.length > 0 && existingSubDivision && !userSubDivisionVariants.includes(existingSubDivision)) {
                    return res.status(403).json({ error: 'Access denied: Sub-Division mismatch' });
                }
            }

            const toComparableNumber = (value: unknown): number | null => {
                const parsed = parseNumericValue(value);
                return parsed === null ? null : Number(parsed.toFixed(2));
            };

            const incomingRate = data.rate !== undefined ? toComparableNumber(data.rate) : null;
            const existingRate = toComparableNumber(existingItem.rate);
            const rateActuallyChanged = data.rate !== undefined && incomingRate !== existingRate;

            // MRP is manually set by the user — no auto-derivation from rate.

            const finalMajorCategory = (data.majorCategory !== undefined ? data.majorCategory : existingItem.majorCategory) as string | null;
            const finalMrp = data.mrp !== undefined ? data.mrp : existingItem.mrp;

            // Major category change on a generic with colour variants: the sizes belong
            // to the old category, so the variants are rebuilt after the update (same
            // colours, new category's sizes). Blocked when a variant is already in SAP,
            // or when the new category has no sizes (the colours would be lost).
            const oldMajCat = String(existingItem.majorCategory ?? '').trim().toUpperCase();
            const newMajCat = String(finalMajorCategory ?? '').trim().toUpperCase();
            let rebuildSizes: string[] | null = null;
            if (existingItem.isGeneric && data.majorCategory !== undefined && newMajCat !== oldMajCat) {
                const variants = await prisma.fgVariantArticleData.findMany({
                    where: { genericArticleId: id },
                    select: { variantArticleNumber: true, sapSyncStatus: true },
                });
                if (variants.length > 0) {
                    const inSap = variants.filter((v) => v.variantArticleNumber || v.sapSyncStatus === 'SYNCED').length;
                    if (inSap > 0) {
                        return res.status(409).json({
                            error: `Can't change Major Category: ${inSap} size variant(s) of this article are already in SAP.`,
                        });
                    }
                    const sizes = newMajCat ? await getSizesForMajCat(newMajCat) : [];
                    if (sizes.length === 0) {
                        return res.status(422).json({
                            error: `Can't change Major Category: no active sizes for '${finalMajorCategory ?? ''}' in the Size Master, so the colour variants can't be re-created.`,
                        });
                    }
                    rebuildSizes = sizes;
                }
            }

            // Do not force-overwrite user-edited season/year on every save.
            // Only auto-fill defaults when BOTH are absent in payload and missing in DB.
            if (data.year === undefined && data.season === undefined) {
                const currentSeason = ApproverController.getCurrentSeasonConfig();
                if (!existingItem.year || String(existingItem.year).trim() === '') {
                    data.year = currentSeason.yearFull;
                }
                if (!existingItem.season || String(existingItem.season).trim() === '') {
                    data.season = currentSeason.seasonCode;
                }
            }

            // Article Description: merge ordered attribute values with '-' separator,
            // max 40 chars, starting from yarn1 and skipping empty values.
            // collar is only included when it is visible in the article card for this major category.
            const descriptionSource: any = {};
            for (const field of ARTICLE_DESCRIPTION_SOURCE_FIELDS) {
                descriptionSource[field] = data[field] !== undefined ? data[field] : (existingItem as any)[field];
            }
            const majCatForDescCheck = data.majorCategory ?? (existingItem as any).majorCategory;
            if (!isComboParent) {
                data.articleDescription = buildArticleDescription(descriptionSource, 40, {
                    excludeFields: await getExcludedDescriptionFields(majCatForDescCheck) as any,
                });
            }

            let updated = await prisma.extractionResultFlat.update({
                where: { id },
                data
            });

            // Combo/set: a child edit re-derives its parent's summed costs and
            // mirrored (Top) attributes; a parent edit (e.g. major category) too.
            const comboParentToRecompute = existingItem.comboRole === 'CHILD' ? existingItem.comboParentId : isComboParent ? id : null;
            if (comboParentToRecompute) {
                await recomputeComboParent(comboParentToRecompute);
                if (isComboParent) updated = (await prisma.extractionResultFlat.findUnique({ where: { id } }))!;
            }

            // Record per-field history (fire-and-forget)
            void ApproverController.recordFgArticleHistory(id, req.user, data, oldRow)
                .catch((err: any) => console.error('[fgArticleHistory] record failed:', err?.message));

            // creator_user: editors on the New article page. Approved rows only take
            // internal saves here (Created page), so they don't count.
            if (existingItem.approvalStatus !== 'APPROVED') {
                void ApproverController.recordArticleEditor(id, 'creator_user', req.user);
            }

            // NOTE: We intentionally update ONLY this edited row. The correct
            // mcCode/hsnTaxCode for the new majorCategory are already applied to
            // this row above (data.mcCode / data.hsnTaxCode) and saved via the
            // single-row update. We do NOT propagate to every other article in
            // the category — that previously re-stamped the whole category (incl.
            // approved/SAP-synced rows) and bumped their updated_at en masse.

            if (rebuildSizes) {
                try {
                    const { colors, created } = await rebuildVariantsForMajCat(updated, rebuildSizes);
                    console.log(`[MajCatChange] ${id}: ${oldMajCat} → ${newMajCat}, rebuilt ${created} variants for ${colors.join(', ')}`);
                } catch (err: any) {
                    console.error('[MajCatChange] variant rebuild failed:', err?.message);
                }
            }

            // If this is a generic article being updated, sync changes to variants (fire-and-forget)
            if (existingItem.isGeneric) {
                void syncGenericToVariants(existingItem.id, data).catch((err: any) => console.error('[syncGenericToVariants] failed:', err?.message));
            }

            return res.json(updated);
        } catch (error) {
            console.error('Error updating item:', error);
            return res.status(500).json({ error: 'Failed to update item' });
        }
    }

    // Modify an already-created (SAP-synced) article.
    //
    // Flow: build the SAP `Changes` payload from the edited fields → call the
    // SAP patch-bulk API → ONLY if SAP applies them successfully, persist the
    // same fields to our local DB. If SAP rejects, the DB is left untouched and
    // the SAP error is returned so the user can fix the value and retry.
    //
    // Unlike updateItem, this is allowed on APPROVED articles (that is the whole
    // point — Created Articles are APPROVED + SAP-synced).
    // Validate changes against National Grid without touching SAP or the DB.
    // Returns 200 { valid: true } or 422 { error, details }.
    static async validateModify(req: Request, res: Response) {
        try {
            const changes = req.body?.changes;
            if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
                return res.status(400).json({ error: 'changes object is required' });
            }

            // Vendor change (EXTWG): admin only, and the code must be in the vendor master.
            if (changes.vendorCode != null && String(changes.vendorCode).trim() !== '') {
                if (String(req.user?.role || '') !== 'ADMIN') {
                    return res.status(403).json({ error: 'Only an admin can change the vendor of a created article.' });
                }
                if (!isValidVendorCode(changes.vendorCode)) {
                    return res.status(400).json({ error: 'Vendor Code must be exactly 6 digits.' });
                }
                const code = normalizeVendorCode(changes.vendorCode) ?? '';
                const vendor = await prisma.masterVendorDetail.findUnique({ where: { vendorCode: code }, select: { vendorCode: true, purchasingBlocked: true } });
                if (!vendor) {
                    return res.status(400).json({ error: `Vendor code ${code} was not found in the vendor master.` });
                }
                if (vendor.purchasingBlocked === true) {
                    return res.status(400).json({ error: `Vendor code ${code} is blocked for purchasing.` });
                }
            }

            // An earlier Modify of this article timed out and is still waiting for SAP:
            // sending again would redo the same SAP work (and the VK12 prices).
            const waiting = await prisma.fgModifyPending.findFirst({ where: { flatId: req.params.id, status: 'PENDING' } });
            if (waiting) {
                const at = new Date(waiting.createdAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
                return res.status(409).json({ error: `SAP is still processing an earlier change to this article (sent at ${at}). Wait until it is confirmed — up to 30 minutes.` });
            }

            // RATE / MRP / SEGMENT on a created article: ADMIN + APPROVER only (2026-11-30).
            if (['rate', 'mrp', 'segment'].some((f) => changes[f] !== undefined)
                && !['ADMIN', 'APPROVER'].includes(String(req.user?.role || ''))) {
                return res.status(403).json({ error: 'Only an admin or approver can change RATE / MRP / SEGMENT of a created article.' });
            }
            if (changes.segment !== undefined && !['E', 'V', 'P', 'SP'].includes(String(changes.segment ?? '').trim())) {
                return res.status(400).json({ error: 'SEGMENT must be E, V, P or SP.' });
            }
            for (const f of ['rate', 'mrp']) {
                if (changes[f] === undefined) continue;
                const n = parseNumericValue(changes[f]);
                if (n == null || !(Number(n) > 0)) {
                    return res.status(400).json({ error: `${f === 'rate' ? 'RATE / COST' : 'MRP'} must be a number greater than 0.` });
                }
            }

            // GRC lock (2026-12-01): no MRP / vendor change once goods are received for the
            // generic or any variant. SAP EKBE is checked here, right before the page calls the RFC.
            const lock = await ApproverController.grcBlockForChanges(req.params.id, changes);
            if (lock.error) return res.status(409).json({ error: lock.error, grcLocked: true });

            // Build SAP key → value map (mirrors modifyItem logic)
            const attrMap: Record<string, string | null | undefined> = {};
            for (const [field, value] of Object.entries(changes)) {
                const sapKey = FLAT_TO_SAP_KEY[field];
                if (sapKey) attrMap[sapKey] = value == null ? null : String(value);
            }

            const gridResult = await validateAgainstNationalGrid(prisma, attrMap);
            if (!gridResult.valid) {
                return res.status(422).json({
                    error: 'One or more attribute values are not allowed per the National Grid.',
                    details: gridResult.errors,
                });
            }
            // sapAlready: SAP already holds these values — the page leaves them out of V69.
            return res.json({ valid: true, sapAlready: lock.mrpAlreadyInSap ? ['FREE_CHAR'] : [] });
        } catch (err: any) {
            return res.status(500).json({ error: err?.message ?? 'Validation error' });
        }
    }

    // creator_user (New page) / modify_user (Created page): each distinct editor
    // {name, email} appended once, in first-edit order. Atomic, so parallel saves
    // can't drop or duplicate an entry. Never throws.
    static async recordArticleEditor(id: string, column: 'creator_user' | 'modify_user', user: any): Promise<void> {
        const email = String(user?.email ?? '').trim().toLowerCase();
        if (!email) return;
        const name = String(user?.name ?? '').trim();
        const col = Prisma.raw(column);
        try {
            await prisma.$executeRaw`
                UPDATE extraction_results_flat
                SET ${col} = COALESCE(${col}, '[]'::jsonb)
                    || jsonb_build_array(jsonb_build_object('name', ${name}::text, 'email', ${email}::text))
                WHERE id = ${id}
                  AND NOT COALESCE(${col}, '[]'::jsonb) @> jsonb_build_array(jsonb_build_object('email', ${email}::text))
            `;
        } catch (err: any) {
            console.error(`[${column}] record failed:`, err?.message);
        }
    }

    static async modifyItem(req: Request, res: Response) {
        ApproverController.itemsCache.clear();
        ApproverController.countCache.clear();
        try {
            const { id } = req.params;
            const changes = req.body?.changes;
            const skipSap: boolean = req.body?.skipSap === true;

            if (!changes || typeof changes !== 'object' || Array.isArray(changes) || Object.keys(changes).length === 0) {
                return res.status(400).json({ error: 'No changes provided' });
            }

            // Created-article identity/price fields are LOCKED — they are set at
            // creation time and must never change on modify (neither in SAP nor in
            // the local DB). Silently ignore any attempt to edit them.
            // Exception: ADMIN users may change the vendor code (sent to SAP as
            // EXTWG); the vendor name then follows from the vendor master.
            const isAdmin = String(req.user?.role || '') === 'ADMIN';
            const MODIFY_LOCKED_FIELDS = new Set<string>([
                ...(isAdmin ? [] : ['vendorCode', 'vendorName']), // EXTWG — admin only
                // ADMIN + APPROVER (2026-11-30): RATE → NORMT, MRP → FREE_CHAR (SAP also
                // updates the VK12 VKP0 price of the generic + variants), SEGMENT → PLGTP.
                ...(['ADMIN', 'APPROVER'].includes(String(req.user?.role || '')) ? [] : ['mrp', 'rate', 'segment']),
                'colour',        // colour
                'designNumber',  // design / DSG_NO
                'division',      // division (MENS/LADIES/…)
                'subDivision',   // sub-division / SUB_DIV
                'majorCategory', // major category
            ]);

            // Whitelist + coerce the incoming fields (mirrors updateItem).
            const data: any = {};
            for (const field of ITEM_UPDATE_ALLOWED_FIELDS) {
                if (MODIFY_LOCKED_FIELDS.has(field)) continue;
                if (changes[field] === undefined) continue;
                let value = changes[field];
                if (field === 'rate' || field === 'mrp') {
                    value = value === '' || value === null || value === undefined ? null : parseNumericValue(value);
                } else if (field === 'weight') {
                    value = ApproverController.extractNumericWeight(value);
                } else if (field === 'vendorCode') {
                    if (!hasVendorCode(value) || !isValidVendorCode(value)) {
                        return res.status(400).json({ error: 'Vendor Code is required and must be exactly 6 digits.' });
                    }
                    value = normalizeVendorCode(value);
                } else if (VADD_JSON_FIELDS.has(field)) {
                    value = parseVaddJson(value);
                } else if (value === '') {
                    value = null;
                }
                data[field] = value;
            }

            // Vendor name always follows the vendor code (from the vendor master) —
            // never accepted on its own.
            delete data.vendorName;

            if (Object.keys(data).length === 0) {
                return res.status(400).json({ error: 'No valid fields to modify' });
            }

            // Load the FULL article record: every SAP-mapped field is needed so
            // the modify payload can carry all of them (not just the diff), plus
            // the description-source fields and a few control fields.
            const existingItem = await prisma.extractionResultFlat.findUnique({
                where: { id },
                select: {
                    id: true,
                    sapArticleId: true,
                    approvalStatus: true,
                    division: true,
                    subDivision: true,
                    majorCategory: true,
                    mrp: true,
                    isGeneric: true,
                    ...Object.fromEntries(FLAT_TO_RFC.map((m) => [m.flat, true])),
                    vaddPrintJson: true, vaddEmpJson: true,
                    ...Object.fromEntries(ARTICLE_DESCRIPTION_SOURCE_FIELDS.map((f) => [f, true])),
                } as any,
            });

            if (!existingItem) {
                return res.status(404).json({ error: 'Item not found' });
            }

            // RBAC: same division / sub-division scoping as updateItem.
            const role = String(req.user?.role || '');
            if (role === 'APPROVER' || role === 'CATEGORY_HEAD' || role === 'CREATOR' || role === 'SUB_DIVISION_HEAD') {
                const existingDivision = ApproverController.normalizeText((existingItem as any).division);
                const existingSubDivision = ApproverController.normalizeText((existingItem as any).subDivision);
                const userDivisionVariants = ApproverController.getDivisionVariants(req.user?.division);
                const userSubDivisionVariants = ApproverController.getSubDivisionVariants(req.user?.subDivision);
                if (userDivisionVariants.length > 0 && !userDivisionVariants.includes(existingDivision)) {
                    return res.status(403).json({ error: 'Access denied: Division mismatch' });
                }
                if ((role === 'APPROVER' || role === 'CREATOR' || role === 'SUB_DIVISION_HEAD') && userSubDivisionVariants.length > 0 && existingSubDivision && !userSubDivisionVariants.includes(existingSubDivision)) {
                    return res.status(403).json({ error: 'Access denied: Sub-Division mismatch' });
                }
            }

            const matnr = (existingItem as any).sapArticleId ? String((existingItem as any).sapArticleId).trim() : '';
            if (!matnr) {
                return res.status(400).json({ error: 'This article has no SAP article number yet, so it cannot be modified in SAP.' });
            }

            // Admin vendor change: the code must exist in the vendor master; its name
            // is saved with it. Unchanged codes are dropped from the update.
            let vendorCodeChanged = false;
            if (data.vendorCode !== undefined) {
                if (data.vendorCode === normalizeVendorCode((existingItem as any).vendorCode)) {
                    delete data.vendorCode;
                } else {
                    const vendor = await prisma.masterVendorDetail.findUnique({
                        where: { vendorCode: data.vendorCode },
                        select: { vendorName: true, purchasingBlocked: true },
                    });
                    if (!vendor?.vendorName) {
                        return res.status(400).json({ error: `Vendor code ${data.vendorCode} was not found in the vendor master.` });
                    }
                    if (vendor.purchasingBlocked === true) {
                        return res.status(400).json({ error: `Vendor code ${data.vendorCode} is blocked for purchasing.` });
                    }
                    data.vendorName = vendor.vendorName;
                    vendorCodeChanged = true;
                }
                if (Object.keys(data).length === 0) {
                    return res.status(400).json({ error: 'No valid fields to modify' });
                }
            }

            // ── National Grid validation: reject if any submitted attribute value is not in grid ──
            {
                // Map camelCase data keys → SAP attribute names for grid lookup
                const attrMap: Record<string, string | null | undefined> = {};
                for (const [field, value] of Object.entries(data)) {
                    const sapKey = FLAT_TO_SAP_KEY[field];
                    if (sapKey) attrMap[sapKey] = value == null ? null : String(value);
                }
                const gridResult = await validateAgainstNationalGrid(prisma, attrMap);
                if (!gridResult.valid) {
                    return res.status(422).json({
                        error: 'One or more attribute values are not allowed per the National Grid.',
                        details: gridResult.errors,
                    });
                }
            }

            let sapResult: { applied: number; message: string } = { applied: 0, message: 'Skipped (RFC proxy already applied)' };

            if (!skipSap) {
                // ── Build the FULL Changes payload from the merged record. ──
                const mergedItem = { ...(existingItem as any), ...data };
                const sapChanges = await buildModifyChangesPayload(mergedItem);

                for (const k of ['HSN_CODE', 'SUB_DIV', 'MC_CD', 'SEASON', 'PRICE_BAND_CATEGORY', 'FASHION_GRADE', 'PURCH_PRICE', 'NET_WEIGHT', 'VENDOR', 'MRP', 'DSG_NO', 'ARTICLE_DES1']) {
                    delete (sapChanges as any)[k];
                }
                // Vendor code on an existing article is the EXTWG attribute in SAP.
                if (vendorCodeChanged) sapChanges.EXTWG = String(data.vendorCode);
                // Admin price change (2026-11-30): MARA keys of the patch FM.
                const priceChanged = (f: string) =>
                    data[f] !== undefined && String(data[f] ?? '') !== String((existingItem as any)[f] ?? '');
                if (priceChanged('rate')) sapChanges.NORMT = data.rate == null ? '' : String(data.rate);
                if (priceChanged('mrp')) sapChanges.FREE_CHAR = data.mrp == null ? '' : String(data.mrp);
                if (priceChanged('segment')) sapChanges.PLGTP = data.segment == null ? '' : String(data.segment);

                // GRC lock — same check as validateModify (2026-12-01).
                const lock = await ApproverController.grcBlockForChanges(id, changes);
                if (lock.error) return res.status(409).json({ error: lock.error, grcLocked: true });
                if (lock.mrpAlreadyInSap) delete sapChanges.FREE_CHAR; // never resend an MRP SAP already has

                // ── Call SAP FIRST. Only persist locally on success. ──
                const result = await patchArticleAttributes(matnr, sapChanges);
                if (!result.ok) {
                    return res.status(502).json({ error: result.message || 'SAP modification failed', sap: result.raw });
                }
                sapResult = { applied: result.applied, message: result.message };
            }

            // Rebuild article description from the merged attribute values.
            const descriptionSource: any = {};
            for (const field of ARTICLE_DESCRIPTION_SOURCE_FIELDS) {
                descriptionSource[field] = data[field] !== undefined ? data[field] : (existingItem as any)[field];
            }
            const majCatForDescCheck = data.majorCategory ?? (existingItem as any).majorCategory;
            data.articleDescription = buildArticleDescription(descriptionSource, 40, {
                excludeFields: await getExcludedDescriptionFields(majCatForDescCheck) as any,
            });

            // Snapshot the full row before the update — history compares every changed
            // field (costs too, not just the SAP-mapped ones selected above).
            const oldRowSnap = await prisma.$queryRawUnsafe<any[]>(
                `SELECT * FROM extraction_results_flat WHERE id = $1`, id
            );
            const oldRow: Record<string, any> = oldRowSnap[0] ?? {};
            // V. ADD JSON columns compare as JSON text (DbNull → null)
            const asText = (field: string, v: unknown) =>
                v == null || v === Prisma.DbNull ? null : VADD_JSON_FIELDS.has(field) ? JSON.stringify(v) : String(v);
            const valueChanged = Object.entries(data).some(
                ([field, newVal]) => field !== 'articleDescription' && asText(field, oldRow[camelToSnake(field)]) !== asText(field, newVal),
            );

            const updated = await prisma.extractionResultFlat.update({ where: { id }, data });

            // Change history: same history_fg_article table as the New page (the
            // History button). modify_logs is no longer written.
            void ApproverController.recordFgArticleHistory(id, req.user, data, oldRow)
                .catch((err: any) => console.error('[fgArticleHistory] modify record failed:', err?.message));

            // modify_user: editors on the Created page (only when a value really changed)
            if (valueChanged) {
                void ApproverController.recordArticleEditor(id, 'modify_user', req.user);
            }

            // Keep variants in sync for generic articles (fire-and-forget)
            if ((existingItem as any).isGeneric) {
                void syncGenericToVariants((existingItem as any).id, data).catch((err: any) => console.error('[syncGenericToVariants] modify failed:', err?.message));
            }

            return res.json({ ...updated, sapModify: sapResult });
        } catch (error) {
            console.error('Error modifying item:', error);
            return res.status(500).json({ error: 'Failed to modify item' });
        }
    }

    // ─── Combo/Set articles (Kurti Set, Baba Suit, ...) ──────────────────────────
    // SRM sends each piece (Baba Suit, Top, Lower) as its own row; comboLinkService
    // links them by presentation + design number. Children are real articles
    // with their own major category, created in SAP after the parent (their old
    // article / BISMT is set to the parent's number, setLinkService); the parent's
    // costs are the sum of its children and its attributes mirror the Top child
    // (recomputeComboParent). Submitting goes through approveItems on the parent.

    // GET /combo-articles/:parentId — parent row + its ordered children.
    static getComboArticle = async (req: Request, res: Response) => {
        const { parentId } = req.params;
        const existing = await prisma.extractionResultFlat.findUnique({ where: { id: parentId }, select: { id: true } });
        if (!existing) return res.status(404).json({ error: 'Parent article not found' });

        // Lazily link sets imported before linking existed.
        await linkComboGroupForRow(parentId);
        // Re-derive the set from its parts on every open: a part can change outside the
        // part tab's save (e.g. its fabric / body article created, costing filled elsewhere).
        await recomputeComboParent(parentId);

        const parent = await prisma.extractionResultFlat.findUnique({ where: { id: parentId } });
        const children = await prisma.extractionResultFlat.findMany({
            where: { comboParentId: parentId, comboRole: 'CHILD' },
            orderBy: { comboChildOrder: 'asc' },
        });
        return res.json({ parent, children, primaryChildId: children[0]?.id ?? null });
    };

    // GET /big-size-pair/:id — the Base / Big Size pair this article belongs to (2026-12-10).
    // The Big Size copy carries big_size_id = base id; works from either side.
    // { base, big } — big is null when no Big Size article exists (page shows no tabs).
    static getBigSizePair = async (req: Request, res: Response) => {
        const { id } = req.params;
        const row = await prisma.extractionResultFlat.findUnique({ where: { id } });
        if (!row) return res.status(404).json({ error: 'Article not found' });
        const base = row.bigSizeId ? await prisma.extractionResultFlat.findUnique({ where: { id: row.bigSizeId } }) : row;
        // Up to 2 copies per base (price groups, 2026-12-15). Sorted here, not in SQL, so the
        // big_size_id index is still used.
        let bigs = base ? await prisma.extractionResultFlat.findMany({ where: { bigSizeId: base.id } }) : (row.bigSizeId ? [row] : []);
        bigs.sort((a, b) => +new Date(a.createdAt as any) - +new Date(b.createdAt as any));
        // Once the base is created in SAP, record its generic article number on the Big copies.
        const baseGeneric = (base?.articleNumber || base?.sapArticleId || '').trim();
        if (baseGeneric) {
            bigs = await Promise.all(bigs.map((b) => b.bigSizeGenericArticle === baseGeneric ? b
                : prisma.extractionResultFlat.update({ where: { id: b.id }, data: { bigSizeGenericArticle: baseGeneric } })));
        }
        // `big` (the first copy) is kept for older callers.
        return res.json({ base: base ?? null, bigs, big: bigs[0] ?? null });
    };

    // DELETE /big-size/:id — remove a PENDING Big Size copy (and the colours added on it),
    // e.g. made with the wrong cost or by mistake. The base article is not touched (2026-12-10).
    static deleteBigSizeCopy = async (req: Request, res: Response) => {
        const { id } = req.params;
        const row = await prisma.extractionResultFlat.findUnique({
            where: { id },
            select: { id: true, bigSizeId: true, approvalStatus: true, sapSyncStatus: true, articleNumber: true, majorCategory: true },
        });
        if (!row) return res.status(404).json({ error: 'Article not found' });
        if (!row.bigSizeId) return res.status(400).json({ error: 'Only a Big Size article can be deleted here.' });
        if (row.approvalStatus !== 'PENDING' || row.articleNumber || row.sapSyncStatus === 'SYNCED') {
            return res.status(400).json({ error: 'This Big Size article has already been submitted and cannot be deleted.' });
        }
        await prisma.$transaction([
            prisma.fgVariantArticleData.deleteMany({ where: { genericArticleId: id } }),
            prisma.extractionResultFlat.delete({ where: { id } }),
        ]);
        ApproverController.itemsCache.clear();
        ApproverController.countCache.clear();
        // @ts-ignore - userId added by auth middleware
        console.log(`[BigSize] Deleted Big Size copy id=${id} (${row.majorCategory ?? ''}) of base ${row.bigSizeId} by user ${req.user?.id ?? '?'}`);
        return res.json({ success: true, baseId: row.bigSizeId });
    };

    // POST /combo-articles/:parentId/children — add a missing piece by hand
    // (fallback for when SRM didn't send one), cloning context from the parent.
    static addComboChild = async (req: Request, res: Response) => {
        const { parentId } = req.params;
        const parent = await prisma.extractionResultFlat.findUnique({ where: { id: parentId } });
        if (!parent) return res.status(404).json({ error: 'Parent article not found' });
        if (!(await getSetMcIndex()).isSetCategory(parent.majorCategory)) {
            return res.status(400).json({ error: `Major category "${parent.majorCategory ?? ''}" is not an active set category in the Set MC Master.` });
        }
        if (parent.approvalStatus !== 'PENDING') {
            return res.status(400).json({ error: 'This combo article has already been submitted — cannot add more children.' });
        }

        const existingCount = await prisma.extractionResultFlat.count({ where: { comboParentId: parentId, comboRole: 'CHILD' } });

        if (parent.comboRole !== 'PARENT') {
            await prisma.extractionResultFlat.update({ where: { id: parentId }, data: { comboRole: 'PARENT' } });
        }

        const child = await prisma.extractionResultFlat.create({
            data: {
                comboRole: 'CHILD',
                comboParentId: parentId,
                comboChildOrder: existingCount + 1,
                presentationsType: parent.presentationsType,
                source: parent.source,
                pptNumber: parent.pptNumber,
                vendorName: parent.vendorName,
                vendorCode: parent.vendorCode,
                division: parent.division,
                subDivision: parent.subDivision,
                designNumber: parent.designNumber,
                season: parent.season,
                year: parent.year,
                imageUrl: parent.imageUrl,
                sourceImageUrl: parent.sourceImageUrl ?? parent.imageUrl,
                isGeneric: true,
                isOldArticle: false,
                approvalStatus: 'PENDING',
                sapSyncStatus: 'NOT_SYNCED',
                userName: parent.userName,
            },
        });
        ApproverController.itemsCache.clear();
        return res.status(201).json(child);
    };

    // DELETE /combo-articles/children/:childId — remove a manually-added piece.
    // Pieces that came from SRM can't be deleted here.
    static deleteComboChild = async (req: Request, res: Response) => {
        const { childId } = req.params;
        const child = await prisma.extractionResultFlat.findUnique({ where: { id: childId } });
        if (!child || child.comboRole !== 'CHILD') return res.status(404).json({ error: 'Child article not found' });
        if (child.srmUniqueId || child.srmOriginalDesignNumber) {
            return res.status(400).json({ error: 'This part came from SRM and cannot be removed.' });
        }
        if (child.approvalStatus !== 'PENDING') {
            return res.status(400).json({ error: 'This part has already been submitted and cannot be removed.' });
        }

        await prisma.extractionResultFlat.delete({ where: { id: childId } });
        if (child.comboParentId) await recomputeComboParent(child.comboParentId);
        ApproverController.itemsCache.clear();
        return res.json({ success: true });
    };

    static async approveItems(req: Request, res: Response) {
        ApproverController.itemsCache.clear();
        ApproverController.countCache.clear();
        try {
            const { ids: requestedIds } = req.body; // Array of UUIDs
            if (!Array.isArray(requestedIds) || requestedIds.length === 0) {
                return res.status(400).json({ error: 'No items selected' });
            }

            // @ts-ignore - Assuming userId is added to req by auth middleware
            const userId = req.user?.id;

            // Combo/set articles are submitted as a whole: a selected child maps to
            // its parent, and a parent brings all its children along. The parent is
            // created in SAP first; runApprovalSyncTick holds each child until its
            // parent is SYNCED, then links the child to it (setLinkService).
            const ids: string[] = [...requestedIds];
            {
                const comboRows = await prisma.extractionResultFlat.findMany({
                    where: { id: { in: requestedIds }, comboRole: { in: ['PARENT', 'CHILD'] } },
                    select: { id: true, comboRole: true, comboParentId: true },
                });
                const parentIds = new Set<string>();
                for (const r of comboRows) {
                    if (r.comboRole === 'PARENT') parentIds.add(r.id);
                    else if (r.comboParentId) parentIds.add(r.comboParentId);
                }
                // A set is created in SAP under the S- MCs of the Set MC Master: the
                // parent under its set MC, each part under its S- MC within that set.
                // Every set is checked before anything is approved.
                const setIndex = await getSetMcIndex();
                const setProblemList: string[] = [];
                const setMcWrites: { id: string; mcCode: string; hsnCode: string | null }[] = [];
                for (const parentId of parentIds) {
                    const parent = await prisma.extractionResultFlat.findUnique({
                        where: { id: parentId },
                        select: { majorCategory: true, designNumber: true, approvalStatus: true },
                    });
                    const children = await prisma.extractionResultFlat.findMany({
                        where: { comboParentId: parentId, comboRole: 'CHILD' },
                        select: { id: true, majorCategory: true, designNumber: true },
                    });
                    if (children.length === 0) {
                        return res.status(422).json({ error: 'COMBO_WITHOUT_CHILDREN', detail: 'This set article has no parts linked yet.' });
                    }
                    if (parent?.approvalStatus === 'PENDING') {
                        const problems = setProblems(
                            setIndex,
                            parent.majorCategory,
                            children.map((c) => ({ label: c.designNumber || c.majorCategory || c.id, majorCategory: c.majorCategory })),
                        );
                        // Parts keep their normal maj cat MC unless SET_PARTS_USE_SET_MC; any
                        // part category may be in any set, but it must have an ACT MC to be created.
                        const partMcs: { id: string; mc: { mcCode: string; hsnCode: string | null } }[] = [];
                        for (const c of children) {
                            const partMc = SET_PARTS_USE_SET_MC
                                ? setIndex.partMc(parent.majorCategory, c.majorCategory)
                                : await normalMcForCategory(c.majorCategory);
                            if (partMc) partMcs.push({ id: c.id, mc: partMc });
                            else if (!SET_PARTS_USE_SET_MC) {
                                problems.push(`${c.designNumber || c.majorCategory || c.id}: ${c.majorCategory || '(no category)'} has no active MC code in the major category master.`);
                            }
                        }
                        if (problems.length > 0) {
                            setProblemList.push(...problems.map((p) => `${parent.designNumber || parentId}: ${p}`));
                        } else {
                            const setMc = setIndex.parentMc(parent.majorCategory)!;
                            setMcWrites.push({ id: parentId, mcCode: setMc.mcCode, hsnCode: setMc.hsnCode });
                            for (const { id, mc } of partMcs) setMcWrites.push({ id, mcCode: mc.mcCode, hsnCode: mc.hsnCode });
                        }
                    }
                    await recomputeComboParent(parentId);
                    for (const id of [parentId, ...children.map((c) => c.id)]) {
                        if (!ids.includes(id)) ids.push(id);
                    }
                }
                if (setProblemList.length > 0) {
                    return res.status(422).json({ error: 'SET_MC_MISSING', detail: setProblemList.join('; '), problems: setProblemList });
                }
                // Show the S- MC on the article itself (the SAP payload derives it again).
                for (const w of setMcWrites) {
                    await prisma.extractionResultFlat.update({ where: { id: w.id }, data: { mcCode: w.mcCode, hsnTaxCode: w.hsnCode } });
                }
            }

            // Big Size pair (2026-12-10): like a set, the base and its Big Size copy are submitted
            // together — selecting either one brings the other along while it is still PENDING.
            {
                const pairRows = await prisma.extractionResultFlat.findMany({
                    where: { OR: [{ id: { in: [...ids] }, bigSizeId: { not: null } }, { bigSizeId: { in: [...ids] } }] },
                    select: { id: true, bigSizeId: true, approvalStatus: true },
                });
                const extra = new Set<string>();
                for (const r of pairRows) {
                    if (r.approvalStatus === 'PENDING') extra.add(r.id);     // Big copy of a selected base
                    if (r.bigSizeId) extra.add(r.bigSizeId);                 // base of a selected Big copy
                }
                // The other Big copy of the same base (base may already be APPROVED — copies made
                // later from the Created page, 2026-12-15).
                const bases = [...new Set(pairRows.filter((r) => r.bigSizeId && ids.includes(r.id)).map((r) => r.bigSizeId as string))];
                if (bases.length) {
                    const siblings = await prisma.extractionResultFlat.findMany({
                        where: { bigSizeId: { in: bases } },
                        select: { id: true },
                    });
                    for (const r of siblings) extra.add(r.id);
                }
                if (extra.size) {
                    const pending = await prisma.extractionResultFlat.findMany({
                        where: { id: { in: [...extra] }, approvalStatus: 'PENDING' },
                        select: { id: true },
                    });
                    for (const r of pending) if (!ids.includes(r.id)) ids.push(r.id);
                }
            }

            // Purchasing-blocked vendor (v2srm flag) → nothing is approved.
            {
                const { blockedVendorSubmitMessage } = await import('../services/vendorBlockedSyncService');
                const rows = await prisma.extractionResultFlat.findMany({
                    where: { id: { in: ids } },
                    select: { id: true, vendorCode: true, designNumber: true },
                });
                const msg = await blockedVendorSubmitMessage(rows);
                if (msg) return res.status(422).json({ error: 'VENDOR_BLOCKED', detail: msg });
            }

            // Sizes added to / removed from the Size Master since the colours were made (2026-12-23):
            // correct them first, then submit. A failure stops the submit — wrong sizes must not reach SAP.
            const sizeSync = await syncVariantSizesWithMaster(ids);

            // ── Auto-generate color variants from the BOM colour ──────────────────
            // On "Save & Submit" the approver approves directly; before approval we
            // create one variant per Major-Category size for each generic's BOM
            // colour (idempotent — addColorVariants skips combos that already
            // exist, e.g. those added manually via "Add Color"). If a generic has a
            // colour but its Major Category has no sizes configured, block with a
            // clear message since no variants could be created.
            const genericsToVariant = await prisma.extractionResultFlat.findMany({
                // Set parents and set parts both get colour × size variants (each from its own category's sizes).
                where: { id: { in: ids }, isGeneric: true },
                select: { id: true, colour: true, majorCategory: true, articleNumber: true },
            });
            for (const g of genericsToVariant) {
                if (!g.colour || !g.colour.trim()) continue; // no colour → approve generic as-is
                const sizes = await getSizesForMajCat(g.majorCategory || '');
                if (sizes.length === 0) {
                    const label = g.articleNumber || g.id;
                    return res.status(422).json({
                        error: 'NO_SIZES_FOR_CATEGORY',
                        detail: `No sizes are configured for "${g.majorCategory ?? ''}" (article ${label}). Add them in the Size Master before submitting.`,
                    });
                }
                await addColorVariants(g.id, g.colour.trim());
            }

            const whereClause: any = {
                id: { in: ids },
                approvalStatus: 'PENDING',
            };

            // RBAC: Enforce scope by role
            ApproverController.applyApproverScope(whereClause, req.user);

            // Lightweight pre-approval fill: only fix missing mcCode/hsnTaxCode on the exact rows being approved
            const rowsToFix = await prisma.extractionResultFlat.findMany({
                where: { ...whereClause, mcCode: null, majorCategory: { not: null } },
                select: { id: true, majorCategory: true }
            });
            for (const row of rowsToFix) {
                const mcRow = await prisma.majorCategoryDetails.findFirst({
                    where: { mcDes: { equals: (row.majorCategory || '').trim(), mode: 'insensitive' }, mcStatus: 'ACT' },
                    select: { mcCode: true, hsnCode: true },
                });
                if (mcRow?.mcCode) {
                    void prisma.extractionResultFlat.update({
                        where: { id: row.id },
                        data: { mcCode: mcRow.mcCode, hsnTaxCode: mcRow.hsnCode || null }
                    }).catch((err: any) => console.error('[pre-approval mcCode fix] update failed:', err?.message));
                }
            }

            // Approve the generics and QUEUE them for background SAP sync
            // (sapSyncStatus = PENDING). The SAP RFC runs in the background worker
            // (runApprovalSyncTick) so this request returns instantly.
            const result = await prisma.extractionResultFlat.updateMany({
                where: whereClause,
                data: {
                    approvalStatus: 'APPROVED',
                    approvedBy: userId ? Number(userId) : null,
                    approvedAt: new Date(),
                    sapSyncStatus: SapSyncStatus.PENDING,
                }
            });

            // Approve their variants too (also queued for SAP sync).
            const approvedGenericIds = (await prisma.extractionResultFlat.findMany({
                where: { id: { in: ids }, isGeneric: true, approvalStatus: 'APPROVED' },
                select: { id: true },
            })).map((r) => r.id);
            if (approvedGenericIds.length > 0) {
                // Variants live in fg_variants_article_data
                await prisma.fgVariantArticleData.updateMany({
                    where: { genericArticleId: { in: approvedGenericIds }, approvalStatus: 'PENDING' },
                    data: {
                        approvalStatus: 'APPROVED',
                        approvedBy: userId ? Number(userId) : null,
                        approvedAt: new Date(),
                        sapSyncStatus: SapSyncStatus.PENDING,
                    },
                });
            }

            // Clear any stale sync lease left over from a previous attempt so the
            // worker can claim this article immediately on (re-)approval. Without
            // this, a re-submit after a failed sync stays stuck PENDING until the
            // old lease expires. (sap_lock_until is maintained via raw SQL.)
            await prisma.$executeRawUnsafe(
                'UPDATE public.extraction_results_flat SET sap_lock_until = NULL WHERE id = ANY($1::text[])',
                ids,
            );

            ApproverController.itemsCache.clear();
            ApproverController.countCache.clear();

            // Dev aid: log the exact ZMM_ART_CREATION_RFC payload that WOULD be sent
            // for each approved generic — WITHOUT calling SAP. Fire-and-forget so it
            // never delays the 202. Lets you inspect the payload locally even when the
            // background sync worker isn't running (ENABLE_CRON=false).
            if (approvedGenericIds.length > 0) {
                prisma.extractionResultFlat.findMany({
                    where: { id: { in: approvedGenericIds } },
                    select: { id: true, majorCategory: true, comboRole: true, comboParentId: true, ...Object.fromEntries(FLAT_TO_RFC.map((m) => [m.flat, true])) } as any,
                })
                    .then((rows) => previewRfcPayloads(rows as any))
                    .catch((e: any) => console.error('[ZMM_RFC preview] failed:', e?.message));
            }

            // 202 Accepted — approved and queued; the worker performs the SAP sync.
            return res.status(202).json({
                message: 'Approved and queued for SAP creation',
                count: result.count,
                queued: result.count,
                sizeSync,
            });
        } catch (error) {
            console.error('Error approving items:', error);
            return res.status(500).json({ error: 'Failed to approve items' });
        }
    }

    // In-process guard so the approval-sync worker never overlaps itself.
    private static _approvalSyncRunning = false;
    // Watchdog for the flag above (2026-12-14): a batch that never returns is abandoned
    // after APPROVAL_SYNC_MAX_TICK_MS so the queue keeps moving.
    private static _approvalSyncStartedAt: number | null = null;
    private static _approvalSyncRunId = 0;
    private static _approvalSyncIds: string[] = [];
    private static readonly APPROVAL_SYNC_MAX_TICK_MS = parseInt(process.env.APPROVAL_SYNC_MAX_TICK_MS || String(20 * 60_000),      10);

    // ── Background variant creation (2026-11-25) ─────────────────────────────
    // Generic ids whose variants are queued or being created in this process.
    private static _variantJobs = new Set<string>();
    private static _variantJobsRunning = 0;
    private static _variantJobQueue: Array<() => Promise<void>> = [];
    // Generics whose variants are created at the same time. Variants of ONE generic
    // stay strictly sequential (shared SAP material lock).
    private static readonly VARIANT_JOB_CONCURRENCY = parseInt(process.env.SAP_RFC_CONCURRENCY || '7', 10);

    /** Queue SAP creation of one created generic's variants. Returns at once. */
    static queueVariantSync(genericId: string, genericSapNo: string | undefined, generic: any): void {
        if (ApproverController._variantJobs.has(genericId)) return;
        ApproverController._variantJobs.add(genericId);
        ApproverController._variantJobQueue.push(async () => {
            try {
                await ApproverController.syncVariantsOfGeneric(genericId, genericSapNo, generic);
            } finally {
                ApproverController._variantJobs.delete(genericId);
            }
        });
        ApproverController.pumpVariantJobs();
    }

    private static pumpVariantJobs(): void {
        while (ApproverController._variantJobsRunning < ApproverController.VARIANT_JOB_CONCURRENCY
            && ApproverController._variantJobQueue.length > 0) {
            const job = ApproverController._variantJobQueue.shift()!;
            ApproverController._variantJobsRunning++;
            job()
                .catch((err: any) => console.error('[VARIANT_RFC] job error:', err?.message))
                .finally(() => {
                    ApproverController._variantJobsRunning--;
                    ApproverController.pumpVariantJobs();
                });
        }
    }

    /** Variant jobs still queued or running in this process (for logs / shutdown). */
    static variantJobsPending(): number {
        return ApproverController._variantJobs.size + ApproverController._queuedJobsRunning;
    }

    // ── GRC lock for MRP / vendor (2026-12-01) ───────────────────────────────
    /**
     * Returns the block message when `changes` really change MRP or vendor and SAP has a
     * goods receipt (EKBE VGABE 1) for the generic or a variant; else null. If SAP can't be
     * read the change is blocked too (fail closed) — the lock must not be skipped silently.
     */
    /**
     * MRP / vendor change rules on FG Created (2026-12-01 GRC, 2026-12-09 PO Wise rule):
     *  - MRP already the same in SAP (MARA.FREE_CHAR) → not a change; `mrpAlreadyInSap`
     *    tells the caller to leave FREE_CHAR out (every V69 MRP write adds a VKP0 set).
     *  - New vendor: must be in SAP LFA1 and not a blocked account group (ZFCC fabric).
     *  - Then GRC (SAP EKBE + v2srm), stock, open Pre-PO, open SAP PO block it — the same
     *    v2srm po_mod_article_lock PO Wise uses. Fail closed.
     */
    static async grcBlockForChanges(flatId: string, changes: Record<string, unknown>): Promise<{ error: string | null; mrpAlreadyInSap: boolean }> {
        const ok = { error: null, mrpAlreadyInSap: false };
        const touches = ['mrp', 'vendorCode', 'vendorName'].filter((f) => changes[f] !== undefined);
        if (touches.length === 0) return ok;
        const item = await prisma.extractionResultFlat.findUnique({
            where: { id: flatId },
            select: { mrp: true, vendorCode: true, vendorName: true, sapArticleId: true, articleNumber: true },
        });
        const art = item?.sapArticleId || item?.articleNumber;
        if (!item || !art) return ok;
        const norm = (f: string, v: unknown) => {
            if (v == null || v === '') return '';
            if (f === 'mrp') { const n = Number(String(v).replace(/,/g, '')); return Number.isFinite(n) ? String(n) : String(v).trim(); }
            if (f === 'vendorCode') return String(v).trim().replace(/^0+/, '');
            return String(v).trim().toUpperCase();
        };
        const changed = new Set(touches.filter((f) => norm(f, changes[f]) !== norm(f, (item as any)[f])));
        if (changed.size === 0) return ok;

        let mrpAlreadyInSap = false;
        try {
            if (changed.has('mrp')) {
                const sapMrp = await sapMrpOf(String(art));
                if (sapMrp != null && String(sapMrp) === norm('mrp', changes.mrp)) {
                    mrpAlreadyInSap = true;
                    changed.delete('mrp');
                }
            }
            if (changed.has('vendorCode') && String(changes.vendorCode ?? '').trim() !== '') {
                const group = await vendorAccountGroup(String(changes.vendorCode));
                if (!group) return { error: `Vendor ${norm('vendorCode', changes.vendorCode)} was not found in SAP.`, mrpAlreadyInSap };
                if (FG_BLOCKED_VENDOR_GROUPS.includes(group.toUpperCase())) {
                    return { error: `Vendor ${norm('vendorCode', changes.vendorCode)} is in account group ${group}, which an apparel article cannot take.`, mrpAlreadyInSap };
                }
            }
        } catch (err: any) {
            console.error(`[MODIFY_LOCK] SAP read failed for ${art}:`, err?.message);
            return { error: 'Could not read SAP right now, so MRP / vendor cannot be changed. Try again in a minute.', mrpAlreadyInSap };
        }
        if (changed.size === 0) return { error: null, mrpAlreadyInSap };
        return { error: await modifyLockBeforeSap(String(art), 'MRP and vendor'), mrpAlreadyInSap };
    }

    /** GET /approver/items/:id/grc — lock state for greying out (v2srm po_mod_article_lock). */
    static async getGrcLock(req: Request, res: Response) {
        const item = await prisma.extractionResultFlat.findUnique({ where: { id: req.params.id }, select: { sapArticleId: true, articleNumber: true } });
        const art = item?.sapArticleId || item?.articleNumber;
        if (!art) return res.json({ locked: false });
        try {
            const srm = await articleLockFromSrm(String(art));
            const msg = modifyLockMessage(String(art), null, srm, 'MRP and vendor');
            return res.json(msg ? { locked: true, date: srm.grc_date, message: msg } : { locked: false });
        } catch (err: any) {
            // Greying out is only a hint — the check before saving is the real lock.
            console.warn(`[MODIFY_LOCK] v2srm read failed for ${art}:`, err?.message);
            return res.json({ locked: false, unknown: true });
        }
    }

    // ── Modify pending check (2026-12-01) ────────────────────────────────────
    // The patch FM can outlive Cloudflare's 100 s (524) while SAP still finishes.
    // The page then parks the change here; runModifyPendingTick reads SAP after
    // 10 min, every 5 min, up to 30 min, and saves to the DB once SAP has it.
    private static readonly MODIFY_PENDING_FIRST_CHECK_MS = 10 * 60_000;
    private static readonly MODIFY_PENDING_EVERY_MS = 5 * 60_000;
    private static readonly MODIFY_PENDING_GIVE_UP_MS = 30 * 60_000;
    private static _modifyPendingRunning = false;

    /** POST /approver/items/:id/modify-pending — park a timed-out Modify. */
    static async createModifyPending(req: Request, res: Response) {
        const { id } = req.params;
        const changes = req.body?.changes;
        const sapChanges = parseIvChanges(String(req.body?.ivChanges ?? ''));
        if (!changes || typeof changes !== 'object' || Array.isArray(changes) || Object.keys(changes).length === 0) {
            return res.status(400).json({ error: 'changes object is required' });
        }
        if (Object.keys(sapChanges).length === 0) return res.status(400).json({ error: 'ivChanges is required' });
        if (['rate', 'mrp', 'segment'].some((f) => changes[f] !== undefined)
            && !['ADMIN', 'APPROVER'].includes(String(req.user?.role || ''))) {
            return res.status(403).json({ error: 'Only an admin or approver can change RATE / MRP / SEGMENT of a created article.' });
        }
        const item = await prisma.extractionResultFlat.findUnique({ where: { id }, select: { articleNumber: true, sapArticleId: true } });
        const articleNumber = item?.sapArticleId || item?.articleNumber;
        if (!articleNumber) return res.status(404).json({ error: 'Article not found or has no SAP number' });
        const open = await prisma.fgModifyPending.findFirst({ where: { flatId: id, status: 'PENDING' } });
        if (open) return res.status(409).json({ error: 'A change for this article is already waiting for SAP.', pending: open });

        const u = req.user;
        const row = await prisma.fgModifyPending.create({
            data: {
                flatId: id,
                articleNumber: String(articleNumber),
                env: 'prod', // the page calls the proxy with env=prod
                changes,
                sapChanges,
                createdBy: u?.id ?? null,
                createdByUser: u ? { id: u.id, email: u.email, name: u.name, role: u.role, division: u.division ?? null, subDivision: u.subDivision ?? null } : Prisma.DbNull,
                message: 'SAP is still processing. Checking after 10 minutes.',
            },
        });
        console.log(`[MODIFY_PENDING] ${articleNumber}: parked ${Object.keys(sapChanges).join(',')} by ${u?.email ?? 'unknown'}`);
        return res.status(202).json(row);
    }

    /** GET /approver/items/:id/modify-pending — latest check for this article (last 2 days). */
    static async getModifyPending(req: Request, res: Response) {
        const row = await prisma.fgModifyPending.findFirst({
            where: { flatId: req.params.id, createdAt: { gte: new Date(Date.now() - 2 * 86_400_000) } },
            orderBy: { createdAt: 'desc' },
        });
        return res.json({ data: row });
    }

    /** GET /approver/modify-pending/notifications — finished checks of this user, each returned once (bell). */
    static async takeModifyPendingNotifications(req: Request, res: Response) {
        const userId = req.user?.id;
        if (!userId) return res.json({ data: [] });
        const rows = await prisma.fgModifyPending.findMany({
            where: { createdBy: userId, status: { in: ['DONE', 'FAILED'] }, notifiedAt: null },
            orderBy: { resolvedAt: 'asc' },
            take: 20,
        });
        if (rows.length > 0) {
            await prisma.fgModifyPending.updateMany({ where: { id: { in: rows.map((r) => r.id) } }, data: { notifiedAt: new Date() } });
        }
        return res.json({ data: rows });
    }

    static async runModifyPendingTick(): Promise<void> {
        if (ApproverController._modifyPendingRunning) return;
        ApproverController._modifyPendingRunning = true;
        try {
            const now = Date.now();
            const due = await prisma.fgModifyPending.findMany({
                where: {
                    status: 'PENDING',
                    createdAt: { lte: new Date(now - ApproverController.MODIFY_PENDING_FIRST_CHECK_MS) },
                    OR: [
                        { checkedAt: null },
                        // small slack so a 5-min tick never just misses the 5-min mark
                        { checkedAt: { lte: new Date(now - ApproverController.MODIFY_PENDING_EVERY_MS + 30_000) } },
                    ],
                },
                orderBy: { createdAt: 'asc' },
                take: 20,
            });
            for (const row of due) {
                await ApproverController.checkOneModifyPending(row).catch((err: any) =>
                    console.error(`[MODIFY_PENDING] ${row.articleNumber} check error:`, err?.message));
            }
        } finally {
            ApproverController._modifyPendingRunning = false;
        }
    }

    private static async checkOneModifyPending(row: any): Promise<void> {
        const giveUp = Date.now() - new Date(row.createdAt).getTime() >= ApproverController.MODIFY_PENDING_GIVE_UP_MS;
        let check: Awaited<ReturnType<typeof checkSapHasChanges>> | null = null;
        let readError: string | null = null;
        try {
            check = await checkSapHasChanges(row.articleNumber, row.sapChanges as Record<string, string>, row.env);
        } catch (err: any) {
            readError = err?.message ?? 'SAP read failed';
        }

        const base = { attempts: { increment: 1 }, checkedAt: new Date() };
        if (check?.match) {
            // SAP has it — save to the DB exactly like the page would have (History,
            // modify_user, description, variants) by running modifyItem with skipSap.
            const out: { code: number; body: any } = { code: 200, body: null };
            const fakeRes: any = {
                status(c: number) { out.code = c; return this; },
                json(b: any) { out.body = b; return this; },
            };
            // GM rows (2026-12-08) carry _articleType 'GM' in changes → save to gm_article_data.
            const { _articleType, ...rowChanges } = (row.changes ?? {}) as Record<string, unknown>;
            const fakeReq: any = { params: { id: row.flatId }, body: { changes: rowChanges, skipSap: true }, user: row.createdByUser ?? undefined };
            if (_articleType === 'GM') await ApproverController.modifyGmArticle(fakeReq, fakeRes);
            else await ApproverController.modifyItem(fakeReq, fakeRes);
            const ok = out.code < 300;
            await prisma.fgModifyPending.update({
                where: { id: row.id },
                data: {
                    ...base,
                    status: ok ? 'DONE' : 'FAILED',
                    resolvedAt: new Date(),
                    message: ok
                        ? 'Confirmed in SAP and saved.'
                        : `SAP has the change, but saving to our database failed: ${out.body?.error ?? out.code}`,
                },
            });
            console.log(`[MODIFY_PENDING] ${row.articleNumber}: SAP confirmed → DB ${ok ? 'saved' : 'save FAILED'}`);
            return;
        }

        if (giveUp) {
            const diff = check?.mismatches.map((m) => `${m.key}: SAP ${m.actual || '(blank)'}, sent ${m.expected || '(blank)'}`).join('; ');
            await prisma.fgModifyPending.update({
                where: { id: row.id },
                data: {
                    ...base,
                    status: 'FAILED',
                    resolvedAt: new Date(),
                    message: readError
                        ? `Could not read SAP to confirm (${readError}). Check the article in SAP, then Modify again.`
                        : `SAP did not apply this change (${diff}). Check in SAP, then Modify again.`,
                },
            });
            console.warn(`[MODIFY_PENDING] ${row.articleNumber}: gave up after 30 min`);
            return;
        }

        await prisma.fgModifyPending.update({
            where: { id: row.id },
            data: { ...base, message: readError ? `SAP read failed, will retry: ${readError}` : 'SAP does not show the change yet. Checking again in 5 minutes.' },
        });
    }

    // ── Quiet-window variant queue (2026-11-30) ──────────────────────────────
    // Variants of older articles asked for during 15:00–19:00 IST are saved as
    // sap_sync_status = 'QUEUED' (see retryVariants). This worker sends them after
    // the window. The queue lives in the DB, so a restart loses nothing.
    private static _queuedTickRunning = false;
    private static _queuedJobsRunning = 0;
    // Fewer generics at once than the approval worker, so SAP isn't flooded at 19:00.
    private static readonly QUEUED_VARIANT_CONCURRENCY = parseInt(process.env.SAP_QUEUED_VARIANT_CONCURRENCY || '2', 10);
    // Variants per generic per turn; the window is re-checked before every variant.
    private static readonly QUEUED_VARIANT_CHUNK = parseInt(process.env.SAP_QUEUED_VARIANT_CHUNK || '10', 10);
    // A variant left 'SENDING' this long was cut off by a restart.
    private static readonly QUEUED_SENDING_STALE_MS = 15 * 60_000;

    static async runQueuedVariantTick(): Promise<void> {
        if (ApproverController._queuedTickRunning) return;
        ApproverController._queuedTickRunning = true;
        try {
            // 1. Restart recovery. SAP may or may not have created a variant that was
            // being sent when the backend stopped, so it is NOT sent again blindly:
            // it becomes FAILED with a note, and Retry is a person's decision.
            const stale = await prisma.fgVariantArticleData.updateMany({
                where: {
                    sapSyncStatus: 'SENDING',
                    variantArticleNumber: null,
                    updatedAt: { lt: new Date(Date.now() - ApproverController.QUEUED_SENDING_STALE_MS) },
                    ...(ApproverController._variantJobs.size > 0
                        ? { genericArticleId: { notIn: Array.from(ApproverController._variantJobs) } }
                        : {}),
                },
                data: {
                    sapSyncStatus: 'FAILED',
                    sapSyncMessage: 'Interrupted while sending to SAP (backend restarted). Check in SAP whether this variant exists before Retry.',
                },
            });
            if (stale.count > 0) console.warn(`[VARIANT_QUEUE] ${stale.count} interrupted variant(s) marked FAILED`);

            // 2. Hold everything during the window.
            if (isInQuietWindow()) return;

            const free = ApproverController.QUEUED_VARIANT_CONCURRENCY - ApproverController._queuedJobsRunning;
            if (free <= 0) return;

            // 3. Oldest-queued generics first, skipping any already busy in this process.
            const groups = await prisma.fgVariantArticleData.groupBy({
                by: ['genericArticleId'],
                where: { sapSyncStatus: 'QUEUED', variantArticleNumber: null },
                _min: { updatedAt: true },
                orderBy: { _min: { updatedAt: 'asc' } },
                take: free + ApproverController._variantJobs.size + 5,
            });
            const picks = groups
                .map((g) => g.genericArticleId)
                .filter((gid): gid is string => !!gid && !ApproverController._variantJobs.has(gid))
                .slice(0, free);

            for (const gid of picks) {
                ApproverController._variantJobs.add(gid);
                ApproverController._queuedJobsRunning++;
                ApproverController.sendQueuedVariantsOfGeneric(gid)
                    .catch((err: any) => console.error(`[VARIANT_QUEUE] ${gid} job error:`, err?.message))
                    .finally(() => {
                        ApproverController._variantJobs.delete(gid);
                        ApproverController._queuedJobsRunning--;
                        ApproverController.itemsCache.clear();
                        ApproverController.countCache.clear();
                    });
            }
        } finally {
            ApproverController._queuedTickRunning = false;
        }
    }

    /** Send up to QUEUED_VARIANT_CHUNK queued variants of one generic, one by one. */
    private static async sendQueuedVariantsOfGeneric(genericId: string): Promise<void> {
        const generic = await prisma.extractionResultFlat.findUnique({ where: { id: genericId } });
        if (!generic?.sapArticleId) {
            await prisma.fgVariantArticleData.updateMany({
                where: { genericArticleId: genericId, sapSyncStatus: 'QUEUED', variantArticleNumber: null },
                data: { sapSyncStatus: 'FAILED', sapSyncMessage: 'Generic article has no SAP article number; queued variant not sent' },
            });
            return;
        }
        const genericSapNo = generic.sapArticleId;
        const genericBaseNum = String(genericSapNo).replace(/^0+/, '');

        const batch = await prisma.fgVariantArticleData.findMany({
            where: { genericArticleId: genericId, sapSyncStatus: 'QUEUED', variantArticleNumber: null },
            orderBy: { updatedAt: 'asc' },
            take: ApproverController.QUEUED_VARIANT_CHUNK,
        });
        if (batch.length === 0) return;

        const sent: any[] = [];
        const results: Awaited<ReturnType<typeof syncVariantsToSapViaRfc>> = [];
        for (const v of batch) {
            if (isInQuietWindow()) break; // window started again — the rest stay QUEUED

            // Claim it, so a restart mid-call is visible (see restart recovery).
            await prisma.fgVariantArticleData.update({ where: { id: v.id }, data: { sapSyncStatus: 'SENDING' } });

            const variant = {
                ...v,
                colour: v.variantColor,
                sapArticleId: null,
                articleNumber: null,
                isGeneric: false,
                fabricArticleNumber: null,
                fabricArticleDescription: null,
            };
            const [r] = await syncVariantsToSapViaRfc(
                new Map([[genericId, [variant as any]]]),
                new Map([[genericId, genericSapNo]]),
            );
            const result = r ?? { id: v.id, success: false, message: 'No answer from SAP' };
            sent.push(variant);
            results.push(result);

            const data: Record<string, unknown> = {
                sapSyncStatus: result.success ? 'SYNCED' : 'FAILED',
                sapSyncMessage: result.message,
            };
            if (result.sapArticleNumber) data.variantArticleNumber = result.sapArticleNumber;
            await prisma.fgVariantArticleData.update({ where: { id: v.id }, data });

            // Same image step as Retry Variants.
            if (result.success && result.sapArticleNumber && v.imageUrl) {
                try {
                    const upload = await storageService.uploadApprovedImageFromSourceUrl(
                        String(v.imageUrl), genericBaseNum, undefined, v.variantColor ?? undefined,
                    );
                    await prisma.fgVariantArticleData.update({ where: { id: v.id }, data: { imageUrl: upload.url } });
                } catch (imgErr: any) {
                    console.error(`[VARIANT_QUEUE] image upload failed for ${v.id}:`, imgErr?.message);
                }
            }
            ApproverController.itemsCache.clear();
        }

        if (sent.length > 0) {
            const ok = results.filter((x) => x.success).length;
            console.log(`[VARIANT_QUEUE] ${genericBaseNum}: ${ok}/${sent.length} queued variant(s) created`);
            void sendHandoffToPoWise(() => [buildHandoffArticle(generic, genericSapNo, sent, results)]);
        }
    }

    /**
     * Create one generic's variants in SAP, one by one. Each variant's result is
     * saved the moment SAP answers, so the page shows progress and a restart
     * keeps every variant already created.
     */
    private static async syncVariantsOfGeneric(genericId: string, genericSapNo: string | undefined, generic: any): Promise<void> {
        try {
            const fgTableVariants = await prisma.fgVariantArticleData.findMany({
                where: { genericArticleId: genericId },
                select: {
                    id: true, genericArticleId: true, variantSize: true,
                    variantColor: true, vendorCode: true,
                    rate: true, mrp: true, variantArticleNumber: true,
                    approvalStatus: true, sapSyncStatus: true, imageUrl: true,
                },
            });
            if (fgTableVariants.length === 0) return;

            const variants = fgTableVariants.map((v) => ({
                ...v,
                colour: v.variantColor,
                sapArticleId: v.variantArticleNumber ?? null,
                articleNumber: v.variantArticleNumber ?? null,
            }));
            const startedAt = Date.now();
            console.log(`[VARIANT_RFC] ${genericSapNo ?? genericId}: creating ${variants.length} variant(s) in background`);

            const genericSapArticleMap = new Map<string, string>();
            if (genericSapNo) genericSapArticleMap.set(genericId, genericSapNo);

            const results = await syncVariantsToSapViaRfc(
                new Map([[genericId, variants]]),
                genericSapArticleMap,
                async (vResult: any) => {
                    const data: any = {
                        sapSyncStatus: vResult.success ? SapSyncStatus.SYNCED : SapSyncStatus.FAILED,
                        sapSyncMessage: vResult.message,
                    };
                    if (vResult.sapArticleNumber) data.variantArticleNumber = vResult.sapArticleNumber;
                    await prisma.fgVariantArticleData.update({ where: { id: vResult.id }, data });
                    ApproverController.itemsCache.clear();
                },
            );

            const ok = results.filter((r) => r.success).length;
            console.log(`[VARIANT_RFC] ${genericSapNo ?? genericId}: ${ok}/${results.length} variant(s) created in ${Math.round((Date.now() - startedAt) / 1000)}s`);

            // Tell PO-Wise now instead of in 2-3 h via Snowflake. Fire-and-forget:
            // it never throws and never fails article creation.
            void sendHandoffToPoWise(() => [buildHandoffArticle(generic, genericSapNo, variants, results)]);
        } catch (varErr: any) {
            console.error(`[VARIANT_RFC] Variant sync failed for ${genericId} (non-fatal):`, varErr?.message);
            // Variants not answered yet → FAILED so the retry worker can pick them up.
            await prisma.fgVariantArticleData.updateMany({
                where: { genericArticleId: genericId, variantArticleNumber: null, sapSyncStatus: SapSyncStatus.PENDING },
                data: {
                    sapSyncStatus: SapSyncStatus.FAILED,
                    sapSyncMessage: `Variant RFC exception: ${varErr?.message ?? 'unknown'}`,
                },
            }).catch(() => {});
        } finally {
            ApproverController.itemsCache.clear();
            ApproverController.countCache.clear();
        }
    }

    /**
     * Background SAP sync for approved-but-unsynced articles (sapSyncStatus=PENDING).
     * On SAP failure the generic and its variants are reverted to PENDING approval
     * (so the article returns to New Articles for correction), keeping
     * sapSyncStatus=FAILED + sapSyncMessage so the UI can show why.
     */
    static async syncApprovedToSap(genericIds: string[]): Promise<{ synced: number; failed: number }> {
        const ids = genericIds;
        if (ids.length === 0) return { synced: 0, failed: 0 };
        try {
            const approvedItems = await prisma.extractionResultFlat.findMany({
                where: {
                    id: { in: ids },
                    approvalStatus: 'APPROVED'
                },
                select: {
                    id: true, articleNumber: true, majorCategory: true, division: true,
                    subDivision: true, vendorCode: true, vendorName: true, designNumber: true,
                    pptNumber: true, rate: true, mrp: true, macroMvgr: true, mainMvgr: true,
                    yarn1: true, fabricMainMvgr: true, weave: true, mFab2: true, composition: true,
                    finish: true, gsm: true, weight: true, lycra: true, shade: true, neck: true,
                    neckDetails: true, sleeve: true, length: true, collar: true, collarStyle: true,
                    placket: true, sleeveFold: true, mSet: true, bottomFold: true, frontOpenStyle: true,
                    pocketType: true, noOfPocket: true, extraPocket: true, drawcord: true,
                    dcShape: true, button: true, btnColour: true, zipper: true, zipColour: true,
                    fatherBelt: true, childBelt: true, printType: true, printStyle: true,
                    printPlacement: true, patches: true, patchesType: true, embroidery: true,
                    embroideryType: true, embPlacement: true, htrfType: true, htrfStyle: true,
                    wash: true, fit: true, pattern: true, segment: true, ageGroup: true, bigSizeBaseMajCat: true, bigSizeSizes: true, mNoOfSize: true, mNoOfClr: true,
                    articleFashionType: true, mvgrBrandVendor: true, fCount: true,
                    fConstruction: true, fOunce: true, fWidth: true, fabDiv: true, fabVdr: true, impAtrbt2: true, buyingType: true,
                    autoBgt: true, roughV2: true, vendorFabricRate: true, finalCost: true,
                    roughRatio: true, roughConsumptionKg: true, roughConsumptionMeter: true,
                    preciseRatio: true, preciseConsumptionKg: true, preciseConsumptionMeter: true,
                    cuttingBgtPrVal: true, cuttingActPrVal: true, cuttingVendorPrVal: true, cuttingFinalPrVal: true,
                    aiCmpCostCutting: true, aiCmpCostStitching: true, aiCmpCostIroning: true, aiCmpCostFinishing: true,
                    fgAiAttributes: true,
                    stitchingBgtPrVal: true, stitchingActPrVal: true, stitchingVendorPrVal: true, stitchingFinalPrVal: true,
                    ironingBgtPrVal: true, ironingActPrVal: true, ironingVendorPrVal: true, ironingFinalPrVal: true,
                    finishingBgtPrVal: true, finishingActPrVal: true, finishingVendorPrVal: true, finishingFinalPrVal: true, totalBgtPrVal: true, totalActPrVal: true, totalVendorPrVal: true, totalFinalPrVal: true,
                    bTrimType: true, bTrimTotalAutoBgt: true, bTrimTotalRoughV2: true, bTrimTotalVdrCost: true, bTrimTotalFinalCost: true,
                    mBtnAutoBgt: true, mBtnRoughV2: true, mBtnVdrCost: true, mBtnFinalCost: true,
                    dcAutoBgt: true, dcRoughV2: true, dcVdrCost: true, dcFinalCost: true,
                    zipAutoBgt: true, zipRoughV2: true, zipVdrCost: true, zipFinalCost: true,
                    patchAutoBgt: true, patchRoughV2: true, patchVdrCost: true, patchFinalCost: true,
                    hTrfAutoBgt: true, hTrfRoughV2: true, hTrfVdrCost: true, hTrfFinalCost: true,
                    elasticAutoBgt: true, elasticRoughV2: true, elasticVdrCost: true, elasticFinalCost: true,
                    fusingAutoBgt: true, fusingRoughV2: true, fusingVdrCost: true, fusingFinalCost: true,
                    badgeAutoBgt: true, badgeRoughV2: true, badgeVdrCost: true, badgeFinalCost: true,
                    rivetAutoBgt: true, rivetRoughV2: true, rivetVdrCost: true, rivetFinalCost: true,
                    tapeAutoBgt: true, tapeRoughV2: true, tapeVdrCost: true, tapeFinalCost: true,
                    otherAutoBgt: true, otherRoughV2: true, otherVdrCost: true, otherFinalCost: true,
                    adjusterAutoBgt: true, adjusterRoughV2: true, adjusterVdrCost: true, adjusterFinalCost: true,
                    brotchAutoBgt: true, brotchRoughV2: true, brotchVdrCost: true, brotchFinalCost: true,
                    buckleAutoBgt: true, buckleRoughV2: true, buckleVdrCost: true, buckleFinalCost: true,
                    eyeletsAutoBgt: true, eyeletsRoughV2: true, eyeletsVdrCost: true, eyeletsFinalCost: true,
                    hangingDRingAutoBgt: true, hangingDRingRoughV2: true, hangingDRingVdrCost: true, hangingDRingFinalCost: true,
                    hookAutoBgt: true, hookRoughV2: true, hookVdrCost: true, hookFinalCost: true,
                    labelAutoBgt: true, labelRoughV2: true, labelVdrCost: true, labelFinalCost: true,
                    laceAutoBgt: true, laceRoughV2: true, laceVdrCost: true, laceFinalCost: true,
                    pockettingFabricAutoBgt: true, pockettingFabricRoughV2: true, pockettingFabricVdrCost: true, pockettingFabricFinalCost: true,
                    pockettingReadymadeAutoBgt: true, pockettingReadymadeRoughV2: true, pockettingReadymadeVdrCost: true, pockettingReadymadeFinalCost: true,
                    santaAutoBgt: true, santaRoughV2: true, santaVdrCost: true, santaFinalCost: true,
                    stopperAutoBgt: true, stopperRoughV2: true, stopperVdrCost: true, stopperFinalCost: true,
                    tagAutoBgt: true, tagRoughV2: true, tagVdrCost: true, tagFinalCost: true,
                    tasselsAutoBgt: true, tasselsRoughV2: true, tasselsVdrCost: true, tasselsFinalCost: true,
                    collarAutoBgt: true, collarRoughV2: true, collarVdrCost: true, collarFinalCost: true, aopAutoBgt: true, aopRoughV2: true, aopVdrCost: true, aopFinalCost: true, ribAutoBgt: true, ribRoughV2: true, ribVdrCost: true, ribFinalCost: true, btCollarType: true, btCollarStyle: true, btCollarClr: true, collarRate: true, collarQty: true, btAopType: true, btAopStyle: true, btAopClr: true, aopRate: true, aopQty: true, btRibType: true, btRibStyle: true, btRibClr: true, ribRate: true, ribQty: true,
                    mBtnRate: true, mBtnQty: true, dcRate: true, dcQty: true, zipRate: true, zipQty: true, patchRate: true, patchQty: true, hTrfRate: true, hTrfQty: true, elasticRate: true, elasticQty: true, fusingRate: true, fusingQty: true, badgeRate: true, badgeQty: true, rivetRate: true, rivetQty: true, tapeRate: true, tapeQty: true, otherRate: true, otherQty: true, adjusterRate: true, adjusterQty: true, brotchRate: true, brotchQty: true, buckleRate: true, buckleQty: true, eyeletsRate: true, eyeletsQty: true, hangingDRingRate: true, hangingDRingQty: true, hookRate: true, hookQty: true, labelRate: true, labelQty: true, laceRate: true, laceQty: true, pockettingFabricRate: true, pockettingFabricQty: true, pockettingReadymadeRate: true, pockettingReadymadeQty: true, santaRate: true, santaQty: true, stopperRate: true, stopperQty: true, tagRate: true, tagQty: true, tasselsRate: true, tasselsQty: true,
                    printAutoBgt: true, printRoughV2: true, printVendorCost: true, printFinalCost: true,
                    embAutoBgt: true, embRoughV2: true, embVendorCost: true, embFinalCost: true,
                    washingAutoBgt: true, washingRoughV2: true, washingVendorCost: true, washingFinalCost: true,
                    vaddTotalAutoBgt: true, vaddTotalRoughV2: true, vaddTotalVendorCost: true, vaddTotalFinalCost: true,
                    pkgCostType: true, boppNetPrice: true, ctnNetPrice: true, barcodeNetPrice: true,
                    kimbleNetPrice: true, taftaNetPrice: true, threadNetPrice: true,
                    mcCode: true, hsnTaxCode: true, articleDescription: true, fashionGrid: true,
                    season: true, year: true, referenceArticleNumber: true,
                    referenceArticleDescription: true, imageUrl: true,
                    sapArticleId: true, isGeneric: true,
                    colour: true,
                    attrArticleNums: true, source: true, createdAt: true,
                    srmUniqueId: true,
                    // set articles: buildRfcPayload sends their S- MC (Set MC Master)
                    comboRole: true, comboParentId: true,
                    approver: { select: { name: true } },
                }
            });

            const syncResults = await syncArticlesToSapViaRfc(approvedItems);
            const approvedItemById = new Map(approvedItems.map((item) => [item.id, item]));

            // Phase 1: Persist SAP article creation/sync outcome first.
            const finalizedSyncResults = syncResults.map((syncResult: any) => ({ ...syncResult }));

            const syncUpdates = finalizedSyncResults.map((syncResult: any) => {
                const src = approvedItemById.get(syncResult.id) as { majorCategory?: string | null; mcCode?: string | null } | undefined;
                const data: any = {
                    sapSyncStatus: syncResult.success ? SapSyncStatus.SYNCED : SapSyncStatus.FAILED,
                    sapSyncMessage: syncResult.message,
                    // Plain-language reason for users (2026-12-16); null when SAP succeeded or the error is unknown.
                    displayError: syncResult.success ? null : buildSapDisplayError(syncResult.message, { majorCategory: src?.majorCategory, mcCode: src?.mcCode }),
                };

                if (syncResult.sapArticleNumber) {
                    data.sapArticleId = syncResult.sapArticleNumber;
                    data.articleNumber = syncResult.sapArticleNumber;
                }

                if (syncResult.approvedImageUrl) {
                    data.imageUrl = syncResult.approvedImageUrl;
                }

                return prisma.extractionResultFlat.update({
                    where: { id: syncResult.id },
                    data
                });
            });

            if (syncUpdates.length > 0) {
                await prisma.$transaction(syncUpdates);
            }

            // Write SAP article number back to raw_articles if the flat record came from SRM flow
            const rawArticleWritebacks = finalizedSyncResults
                .filter((r: any) => r.success && r.sapArticleNumber)
                .map((r: any) => {
                    const approvedItem = approvedItemById.get(r.id);
                    return approvedItem?.srmUniqueId
                        ? prisma.rawArticle.update({
                            where: { id: approvedItem.srmUniqueId },
                            data:  { articleNumber: r.sapArticleNumber },
                          })
                        : null;
                })
                .filter(Boolean) as any[];

            if (rawArticleWritebacks.length > 0) {
                await prisma.$transaction(rawArticleWritebacks);
                console.log(`[APPROVE] Wrote article numbers back to ${rawArticleWritebacks.length} raw_articles row(s)`);
            }

            // Set parts just created: write the set parent's article number into the
            // part's old article (BISMT) in SAP, one part at a time. A failure is kept on
            // the part and retried by the sync tick; it never undoes the part's creation.
            for (const r of finalizedSyncResults) {
                if (!r.success || !r.sapArticleNumber || approvedItemById.get(r.id)?.comboRole !== 'CHILD') continue;
                await linkSetPart(r.id).catch((err: any) => console.error(`[SetLink] ${r.id}:`, err?.message));
            }

            // Fetch all variants for successfully synced generics before Phase 2,
            // so we can upload their images immediately alongside the generic.
            // Combines variants from both extraction_results_flat and fg_variants_article_data.
            const earlySuccessIds = finalizedSyncResults
                .filter((r: any) => r.success && r.sapArticleNumber)
                .map((r: any) => r.id);
            type VariantImgRow = { id: string; genericArticleId: string | null; variantColor: string | null; colour: string | null; imageUrl: string | null; _isFgVariant?: boolean };
            const variantsForUpload: VariantImgRow[] = [];
            if (earlySuccessIds.length > 0) {
                const fgVars = await prisma.fgVariantArticleData.findMany({
                    where: { genericArticleId: { in: earlySuccessIds } },
                    select: { id: true, genericArticleId: true, variantColor: true, imageUrl: true },
                });
                variantsForUpload.push(...fgVars.map((v) => ({ ...v, colour: null, _isFgVariant: true as const })));
            }
            // Group variants by their generic's DB id
            const variantsByGenericId_img = new Map<string, VariantImgRow[]>();
            for (const v of variantsForUpload) {
                const gId = v.genericArticleId!;
                if (!variantsByGenericId_img.has(gId)) variantsByGenericId_img.set(gId, []);
                variantsByGenericId_img.get(gId)!.push(v);
            }

            // Phase 2: Upload approved image only after article creation is persisted.
            // Also upload all variant images here using generic SAP number + variant color.
            await Promise.all(finalizedSyncResults.map(async (syncResult: any) => {
                if (!syncResult.success || !syncResult.sapArticleNumber) {
                    return null;
                }

                const approvedItem = approvedItemById.get(syncResult.id);
                if (!approvedItem?.imageUrl) {
                    console.warn(`⚠️ Approved image upload skipped for ${syncResult.id}: no source imageUrl in DB`);
                    await prisma.extractionResultFlat.update({
                        where: { id: syncResult.id },
                        data: {
                            sapSyncMessage: `${syncResult.message} | Approved image upload skipped: source image URL missing`
                        }
                    });
                    return null;
                }

                const baseArticleNumber = String(syncResult.sapArticleNumber).replace(/^0+/, '');

                // Upload generic image (with watermark)
                try {

                    const labelData: WatermarkLabel = {
                        article_number: String(syncResult.sapArticleNumber),
                        presentation_no: approvedItem.pptNumber ?? null,
                        vendor_code: approvedItem.vendorCode ?? null,
                        vendor_name: approvedItem.vendorName ?? null,
                        division: approvedItem.division ?? null,
                        sub_division: approvedItem.subDivision ?? null,
                        major_category: approvedItem.majorCategory ?? null,
                        design_number: approvedItem.designNumber ?? null,
                        mc_code: approvedItem.mcCode ?? null,
                        hsn_tax_code: approvedItem.hsnTaxCode ?? null,
                        fabric: approvedItem.macroMvgr ?? null,
                        season: approvedItem.season ?? null,
                        year: approvedItem.year ?? null,
                        rate: approvedItem.rate != null ? Number(approvedItem.rate) : null,
                        mrp: approvedItem.mrp != null ? Number(approvedItem.mrp) : null,
                        approved_by: (approvedItem as any).approver?.name ?? null,
                    };

                    const approvedImageUpload = await storageService.uploadApprovedImageFromSourceUrl(
                        String(approvedItem.imageUrl),
                        String(syncResult.sapArticleNumber),
                        labelData,
                    );

                    await prisma.extractionResultFlat.update({
                        where: { id: syncResult.id },
                        data: { imageUrl: approvedImageUpload.url }
                    });
                } catch (error: any) {
                    console.error(`❌ Approved image upload failed for ${syncResult.id}:`, error?.message);
                    await prisma.extractionResultFlat.update({
                        where: { id: syncResult.id },
                        data: {
                            sapSyncMessage: `${syncResult.message} | Approved image upload failed: ${error?.message || 'unknown error'}`
                        }
                    });
                }

                // Upload variant images using generic SAP number + variant color.
                // This runs independently of variant RFC sync — we have everything needed:
                // the generic's SAP number (base) and each variant's color code.
                const variants = variantsByGenericId_img.get(syncResult.id) || [];
                const variantsToUpload = variants.filter(
                    v => v.imageUrl && !storageService.extractApprovedKeyFromUrl(v.imageUrl)
                );
                await Promise.allSettled(variantsToUpload.map(async (v) => {
                    const colorCode = v.variantColor || v.colour || undefined;
                    try {
                        const upload = await storageService.uploadApprovedImageFromSourceUrl(
                            String(v.imageUrl),
                            baseArticleNumber,
                            undefined,
                            colorCode ?? undefined,
                        );
                        if (v._isFgVariant) {
                            await prisma.fgVariantArticleData.update({ where: { id: v.id }, data: { imageUrl: upload.url } });
                        } else {
                            await prisma.extractionResultFlat.update({ where: { id: v.id }, data: { imageUrl: upload.url } });
                        }
                    } catch (imgErr: any) {
                        console.error(`❌ [VARIANT_IMG] Upload failed for ${v.id}:`, imgErr?.message);
                    }
                }));

                return null;
            }));

            const syncedCount = finalizedSyncResults.filter((r: any) => r.success).length;
            const failedCount = finalizedSyncResults.length - syncedCount;

            const failedIds = finalizedSyncResults
                .filter((r) => !r.success)
                .map((r) => r.id);

            // On SAP failure, send the article back to the approver: revert the
            // generic AND its variants to PENDING approval so it reappears in New
            // Articles for correction. sapSyncStatus stays FAILED + sapSyncMessage
            // (persisted above) so the UI can show why it failed.
            if (failedIds.length > 0) {
                // Revert to PENDING for re-work, but KEEP approvedBy/approvedAt so the
                // Failed Creations page can scope "who tried" (user-specific). The
                // generic keeps sapSyncStatus=FAILED (+message) from the persist above.
                await prisma.extractionResultFlat.updateMany({
                    where: { id: { in: failedIds } },
                    data: { approvalStatus: ApprovalStatus.PENDING },
                });
                // Revert its variants (fg_variants_article_data)
                await prisma.fgVariantArticleData.updateMany({
                    where: { genericArticleId: { in: failedIds } },
                    data: { approvalStatus: ApprovalStatus.PENDING, sapSyncStatus: SapSyncStatus.NOT_SYNCED },
                });

                // Set: a failed parent sends its parts back too — they wait for it in the
                // queue and would never be created without it.
                const failedParents = await prisma.extractionResultFlat.findMany({
                    where: { id: { in: failedIds }, comboRole: 'PARENT' },
                    select: { id: true },
                });
                for (const p of failedParents) {
                    const waiting = await prisma.extractionResultFlat.findMany({
                        where: { comboParentId: p.id, comboRole: 'CHILD', approvalStatus: 'APPROVED', sapSyncStatus: SapSyncStatus.PENDING },
                        select: { id: true },
                    });
                    if (waiting.length === 0) continue;
                    const waitingIds = waiting.map((w) => w.id);
                    await prisma.extractionResultFlat.updateMany({
                        where: { id: { in: waitingIds } },
                        data: {
                            approvalStatus: ApprovalStatus.PENDING,
                            sapSyncStatus: SapSyncStatus.FAILED,
                            sapSyncMessage: 'The set (parent) article failed in SAP — fix it and re-submit the set.',
                        },
                    });
                    await prisma.fgVariantArticleData.updateMany({
                        where: { genericArticleId: { in: waitingIds }, approvalStatus: 'APPROVED', sapSyncStatus: SapSyncStatus.PENDING },
                        data: { approvalStatus: ApprovalStatus.PENDING, sapSyncStatus: SapSyncStatus.NOT_SYNCED },
                    });
                }

                // Combo/set: a failed child sends its (still queued) parent back too,
                // so the whole set returns to New Articles and is re-submitted together.
                // (The parent is created first now, so this only applies to a parent that
                // is still waiting; a created parent stays and only the part is re-submitted.)
                const failedChildren = await prisma.extractionResultFlat.findMany({
                    where: { id: { in: failedIds }, comboRole: 'CHILD', comboParentId: { not: null } },
                    select: { comboParentId: true, majorCategory: true },
                });
                for (const c of failedChildren) {
                    await prisma.extractionResultFlat.updateMany({
                        where: { id: c.comboParentId!, approvalStatus: 'APPROVED', sapSyncStatus: SapSyncStatus.PENDING },
                        data: {
                            approvalStatus: ApprovalStatus.PENDING,
                            sapSyncStatus: SapSyncStatus.FAILED,
                            sapSyncMessage: `Set part ${c.majorCategory ?? ''} failed in SAP — fix it and re-submit the set.`,
                        },
                    });
                    await prisma.fgVariantArticleData.updateMany({
                        where: { genericArticleId: c.comboParentId!, approvalStatus: 'APPROVED', sapSyncStatus: SapSyncStatus.PENDING },
                        data: { approvalStatus: ApprovalStatus.PENDING, sapSyncStatus: SapSyncStatus.NOT_SYNCED },
                    });
                }
            }
            const successfullyApprovedIds = ids.filter((id: string) => !failedIds.includes(id));

            // ── Variant RFC sync ─────────────────────────────────────────────
            // For each successfully synced generic article, create its color/size
            // variants in SAP via ZMM_VAR_ART_CREATION_RFC — in the BACKGROUND, one
            // job per generic, so a generic with many variants (e.g. 99, ~50 s each)
            // no longer holds the approval queue: the next tick can claim new
            // generics while variants are still being created (2026-11-25).
            const genericSapArticleMap = new Map<string, string>();
            for (const syncResult of finalizedSyncResults) {
                if (syncResult.success && syncResult.sapArticleNumber) {
                    genericSapArticleMap.set(syncResult.id, syncResult.sapArticleNumber);
                }
            }
            for (const gId of successfullyApprovedIds) {
                // No SAP number → the service marks its variants FAILED ("variant skipped"), as before.
                ApproverController.queueVariantSync(gId, genericSapArticleMap.get(gId), approvedItemById.get(gId) ?? {});
            }
            // ─────────────────────────────────────────────────────────────────

            // Build failure details so the caller knows exactly what SAP rejected
            const failureDetails = finalizedSyncResults
                .filter((r: any) => !r.success)
                .map((r: any) => ({ id: r.id, message: r.message || 'SAP sync failed' }));

            void failureDetails; // per-item SAP errors are persisted on each row's sapSyncMessage
            return { synced: syncedCount, failed: failedCount };
        } catch (error: any) {
            console.error('[ApprovalSync] syncApprovedToSap error:', error?.message);
            return { synced: 0, failed: genericIds.length };
        }
    }

    /**
     * Background worker tick — claims a batch of APPROVED + PENDING(sync) generics
     * and runs their SAP creation. Multi-process safe: the claim is atomic
     * (FOR UPDATE SKIP LOCKED) with a lease (sap_lock_until) so two workers never
     * grab the same row and a crashed worker's rows are reclaimed once the lease
     * expires. Batch/lease are env-configurable.
     */
    static async runApprovalSyncTick(): Promise<{ processed: number; synced: number; failed: number }> {
        if (ApproverController._approvalSyncRunning) {
            const startedAt = ApproverController._approvalSyncStartedAt;
            if (startedAt === null || Date.now() - startedAt < ApproverController.APPROVAL_SYNC_MAX_TICK_MS) {
                return { processed: 0, synced: 0, failed: 0 };
            }
            // The previous batch never returned (2026-12-11: one hung run blocked the queue
            // for 3 days). Give up on it so the queue moves again.
            await ApproverController.abandonHungApprovalBatch();
        }
        const runId = ++ApproverController._approvalSyncRunId;
        ApproverController._approvalSyncRunning = true;
        ApproverController._approvalSyncStartedAt = Date.now();
        ApproverController._approvalSyncIds = [];
        try {
            const batchSize = parseInt(process.env.APPROVAL_SYNC_BATCH || '10', 10);
            const lockMinutes = parseInt(process.env.APPROVAL_SYNC_LOCK_MINUTES || '15', 10);
            const lockUntil = new Date(Date.now() + lockMinutes * 60_000); // computed in JS — no SQL interval fn

            const claimed = await prisma.$queryRaw<{ id: string }[]>`
                UPDATE public.extraction_results_flat
                SET sap_lock_until = ${lockUntil}
                WHERE id IN (
                    SELECT e.id FROM public.extraction_results_flat e
                    WHERE e.is_generic = true
                      AND e.approval_status::text = 'APPROVED'
                      AND e.sap_sync_status::text = 'PENDING'
                      AND (e.sap_lock_until IS NULL OR e.sap_lock_until < NOW())
                      -- Set part waits until its set parent exists in SAP: the part's old
                      -- article (BISMT) is set to the parent's number right after it is
                      -- created (setLinkService).
                      AND NOT EXISTS (
                          SELECT 1 FROM public.extraction_results_flat p
                          WHERE e.combo_role::text = 'CHILD'
                            AND p.id = e.combo_parent_id
                            AND (p.sap_sync_status::text <> 'SYNCED' OR p.sap_article_id IS NULL)
                      )
                    ORDER BY e.approved_at ASC
                    LIMIT ${batchSize}
                    FOR UPDATE SKIP LOCKED
                )
                RETURNING id
            `;
            // Set parts created earlier whose old-article link failed or never ran.
            await retryPendingSetLinks().catch((err: any) => console.error('[SetLink] retry error:', err?.message));
            if (claimed.length === 0) return { processed: 0, synced: 0, failed: 0 };
            const ids = claimed.map((c) => c.id);
            ApproverController._approvalSyncIds = ids;

            const remaining = await prisma.extractionResultFlat.count({
                where: { isGeneric: true, approvalStatus: 'APPROVED', sapSyncStatus: SapSyncStatus.PENDING },
            });

            const r = await ApproverController.syncApprovedToSap(ids);
            ApproverController.itemsCache.clear();
            ApproverController.countCache.clear();
            return { processed: ids.length, ...r };
        } catch (err: any) {
            console.error('[ApprovalSync] tick error:', err?.message);
            return { processed: 0, synced: 0, failed: 0 };
        } finally {
            // An abandoned run that returns late must not clear a newer run's flag.
            if (runId === ApproverController._approvalSyncRunId) {
                ApproverController._approvalSyncRunning = false;
                ApproverController._approvalSyncStartedAt = null;
                ApproverController._approvalSyncIds = [];
            }
        }
    }

    /**
     * The running batch is older than APPROVAL_SYNC_MAX_TICK_MS: mark its rows that are
     * still PENDING as FAILED and free the worker. They are NOT re-sent automatically —
     * SAP may have created them without answering (V-2051, 2026-12-11), so someone must
     * check SAP before using Retry SAP sync.
     */
    private static async abandonHungApprovalBatch(): Promise<void> {
        const ids = ApproverController._approvalSyncIds;
        const minutes = Math.round((Date.now() - (ApproverController._approvalSyncStartedAt ?? Date.now())) / 60_000);
        console.error(`[ApprovalSync] batch running ${minutes} min — abandoning it (${ids.length} article(s)): ${ids.join(', ')}`);
        if (ids.length > 0) {
            try {
                await prisma.extractionResultFlat.updateMany({
                    where: { id: { in: ids }, sapSyncStatus: SapSyncStatus.PENDING },
                    data: {
                        sapSyncStatus: SapSyncStatus.FAILED,
                        sapSyncMessage: `No answer from SAP after ${minutes} min. The article may already exist in SAP — check SAP before Retry SAP sync.`,
                    },
                });
                ApproverController.itemsCache.clear();
                ApproverController.countCache.clear();
            } catch (err: any) {
                console.error('[ApprovalSync] could not mark abandoned batch FAILED:', err?.message);
            }
        }
        ApproverController._approvalSyncRunning = false;
        ApproverController._approvalSyncStartedAt = null;
        ApproverController._approvalSyncIds = [];
    }


    // Re-queue FAILED generics for the background worker. Only generics never
    // created in SAP (sapArticleId IS NULL) are re-queued — never a duplicate.
    static async retrySapSync(req: Request, res: Response) {
        try {
            const { ids } = req.body;
            if (!Array.isArray(ids) || ids.length === 0) {
                return res.status(400).json({ error: 'No items selected' });
            }
            const result = await prisma.extractionResultFlat.updateMany({
                where: {
                    id: { in: ids },
                    isGeneric: true,
                    approvalStatus: 'APPROVED',
                    sapSyncStatus: SapSyncStatus.FAILED,
                    sapArticleId: null,
                },
                data: { sapSyncStatus: SapSyncStatus.PENDING },
            });
            await prisma.$executeRawUnsafe(
                'UPDATE public.extraction_results_flat SET sap_lock_until = NULL WHERE id = ANY($1::text[])',
                ids,
            );
            ApproverController.itemsCache.clear();
            ApproverController.countCache.clear();
            return res.json({ success: true, requeued: result.count });
        } catch (err: any) {
            return res.status(500).json({ error: err.message });
        }
    }

    // Reject items
    static async rejectItems(req: Request, res: Response) {
        ApproverController.itemsCache.clear();
        ApproverController.countCache.clear();
        try {
            const { ids } = req.body;
            if (!Array.isArray(ids) || ids.length === 0) {
                return res.status(400).json({ error: 'No items selected' });
            }

            // @ts-ignore
            const userId = req.user?.id;

            const whereClause: any = {
                id: { in: ids }
            };

            // RBAC: Enforce scope by role
            ApproverController.applyApproverScope(whereClause, req.user);

            const result = await prisma.extractionResultFlat.updateMany({
                where: whereClause,
                data: {
                    approvalStatus: 'REJECTED',
                    sapSyncStatus: SapSyncStatus.NOT_SYNCED,
                    sapSyncMessage: 'Rejected by approver',
                    approvedBy: userId ? Number(userId) : null,
                    approvedAt: new Date()
                }
            });

            // Auto-reject all variants of rejected generic articles
            const rejectedIds = ids;
            const variantsToReject = await prisma.fgVariantArticleData.findMany({
                where: { genericArticleId: { in: rejectedIds } },
                select: { id: true }
            });
            await prisma.fgVariantArticleData.updateMany({
                where: { genericArticleId: { in: rejectedIds } },
                data: {
                    approvalStatus: 'REJECTED',
                    sapSyncStatus: SapSyncStatus.NOT_SYNCED,
                    sapSyncMessage: 'Rejected with generic article',
                    approvedBy: userId ? Number(userId) : null,
                    approvedAt: new Date(),
                },
            });

            return res.json({
                message: 'Items rejected',
                count: result.count
            });
        } catch (error) {
            console.error('Error rejecting items:', error);
            return res.status(500).json({ error: 'Failed to reject items' });
        }
    }

    // ADMIN only: undo a reject — the article (and the variants rejected with it) go back to PENDING.
    static async revertRejectedItem(req: Request, res: Response) {
        const { id } = req.params;
        const existing = await prisma.extractionResultFlat.findUnique({
            where: { id },
            select: { approvalStatus: true },
        });
        if (!existing) return res.status(404).json({ error: 'Article not found' });
        if (existing.approvalStatus !== 'REJECTED') {
            return res.status(400).json({ error: 'Only rejected articles can be reverted' });
        }

        await ApproverController.revertToPending([id], req.user);
        return res.json({ success: true });
    }

    // ADMIN only, Rejected page "Revert selected": ids that are not REJECTED are skipped.
    static async revertRejectedItems(req: Request, res: Response) {
        const { ids } = req.body as { ids?: string[] };
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: 'No items selected' });
        }
        const rejected = await prisma.extractionResultFlat.findMany({
            where: { id: { in: ids }, approvalStatus: 'REJECTED' },
            select: { id: true },
        });
        const count = await ApproverController.revertToPending(rejected.map((r) => r.id), req.user);
        return res.json({ success: true, count, skipped: ids.length - count });
    }

    // REJECTED → PENDING for these articles and the variants rejected with them; logged in history.
    private static async revertToPending(ids: string[], user: any): Promise<number> {
        if (ids.length === 0) return 0;
        ApproverController.itemsCache.clear();
        ApproverController.countCache.clear();
        const revertData = {
            approvalStatus: 'PENDING' as const,
            sapSyncStatus: SapSyncStatus.NOT_SYNCED,
            sapSyncMessage: null,
            approvedBy: null,
            approvedAt: null,
        };
        // Together or not at all. display_error is only on the generic (no such column on variants).
        const [result] = await prisma.$transaction([
            prisma.extractionResultFlat.updateMany({
                where: { id: { in: ids }, approvalStatus: 'REJECTED' },
                data: { ...revertData, displayError: null },
            }),
            prisma.fgVariantArticleData.updateMany({
                where: { genericArticleId: { in: ids }, approvalStatus: 'REJECTED' },
                data: revertData,
            }),
        ]);
        void (async () => {
            for (const id of ids) {
                await ApproverController.recordFgArticleHistory(
                    id, user, { approvalStatus: 'PENDING' }, { approval_status: 'REJECTED' },
                );
            }
        })().catch((err) => console.error('[revertToPending] history write failed:', err));
        return result.count;
    }

    // Push generic's colour to all variants that have no variantColor set
    static async syncColorToVariants(req: Request, res: Response) {
        try {
            const { id } = req.params;
            const generic = await prisma.extractionResultFlat.findUnique({
                where: { id },
                select: { id: true, colour: true, isGeneric: true }
            });
            if (!generic?.isGeneric) return res.status(400).json({ error: 'Not a generic article' });
            if (!generic.colour) return res.json({ message: 'Generic has no colour to sync', count: 0 });

            const result = await prisma.fgVariantArticleData.updateMany({
                where: { genericArticleId: id, variantColor: null },
                data: { variantColor: generic.colour }
            });
            return res.json({ message: `Synced colour to ${result.count} variants`, count: result.count });
        } catch (err: any) {
            return res.status(500).json({ error: err.message });
        }
    }

    // Get all variants for a generic article — from fg_variants_article_data only
    // (the old extraction_results_flat variants were copied there with the same ids).
    static async getVariants(req: Request, res: Response) {
        try {
            const { id } = req.params;

            // Pending article: match the sizes to the Size Master first. Never blocks the read.
            const [sizeSync] = await syncVariantSizesWithMaster([id], { skipDuringRebuild: true })
                .catch((e: any) => { console.error(`[VariantSizeSync] ${id} failed:`, e?.message); return []; });

            const fgVariants = await prisma.fgVariantArticleData.findMany({
                where: { genericArticleId: id },
                orderBy: [{ variantColor: 'asc' }, { variantSize: 'asc' }],
                take: 5000,
            });

            // Map fg_variants_article_data rows to the same shape extractionResultFlat uses
            const mappedFgVariants = fgVariants.map((v) => ({
                ...v,
                isGeneric: false,
                colour: v.variantColor,
                size: v.variantSize,
                sapArticleId: v.variantArticleNumber ?? null,
                articleNumber: v.variantArticleNumber ?? null,
            }));

            const combined = mappedFgVariants;
            combined.sort((a, b) => {
                const ca = (a.variantColor ?? '').localeCompare(b.variantColor ?? '');
                return ca !== 0 ? ca : (a.variantSize ?? '').localeCompare(b.variantSize ?? '');
            });

            return res.json({ data: combined, sizeSync: sizeSync ?? null });
        } catch (err: any) {
            return res.status(500).json({ error: err.message });
        }
    }

    // Retry SAP sync for FAILED / NOT_SYNCED / PENDING variants of a generic article.
    // Also retroactively uploads images for SYNCED variants whose image is not yet in article-master.
    static async retryVariants(req: Request, res: Response) {
        try {
            const { id } = req.params;

            // 1. Load the generic article
            const generic = await prisma.extractionResultFlat.findUnique({ where: { id } });
            if (!generic || !generic.isGeneric) {
                return res.status(404).json({ error: 'Generic article not found' });
            }
            if (!generic.sapArticleId) {
                return res.status(400).json({ error: 'Generic article has no SAP article number. Approve the generic first.' });
            }
            // Variants of this generic are already being created (background job after
            // approval, or another retry). Sending them again at the same time would hit
            // SAP's article lock and could overwrite saved results (2026-11-25).
            if (ApproverController._variantJobs.has(id)) {
                const [done, total] = await Promise.all([
                    prisma.fgVariantArticleData.count({ where: { genericArticleId: id, variantArticleNumber: { not: null } } }),
                    prisma.fgVariantArticleData.count({ where: { genericArticleId: id } }),
                ]);
                return res.status(409).json({
                    error: `Variants are being created in SAP right now (${done} of ${total} done). Wait until it finishes, then retry only if some failed.`,
                });
            }

            // Human-readable base number: strip leading zeros from generic SAP ID
            // e.g. "0000001110143051" → "1110143051"
            const genericBaseNum = String(generic.sapArticleId).replace(/^0+/, '');

            // 2. Retroactive image upload — runs ALWAYS, even if no variants need SAP sync.
            //    Fixes SYNCED variants whose imageUrl still points to the main bucket.
            const allSyncedFgVariants = await prisma.fgVariantArticleData.findMany({
                where: {
                    genericArticleId: id,
                    sapSyncStatus: 'SYNCED',
                    variantArticleNumber: { not: null },
                },
                select: { id: true, imageUrl: true, variantColor: true }
            });
            const allSyncedVariants = allSyncedFgVariants.map(v => ({ ...v, colour: null as string | null }));
            const needsRetroUpload = allSyncedVariants.filter(
                (v) => v.imageUrl && !storageService.extractApprovedKeyFromUrl(v.imageUrl)
            );
            const fgSyncedIdSet = new Set(allSyncedFgVariants.map(v => v.id));
            if (needsRetroUpload.length > 0) {
                await Promise.allSettled(needsRetroUpload.map(async (v) => {
                    const colorCode = v.variantColor || v.colour || undefined;
                    try {
                        const upload = await storageService.uploadApprovedImageFromSourceUrl(
                            String(v.imageUrl),
                            genericBaseNum,
                            undefined,
                            colorCode ?? undefined,
                        );
                        const updateData = { imageUrl: upload.url };
                        if (fgSyncedIdSet.has(v.id)) {
                            await prisma.fgVariantArticleData.update({ where: { id: v.id }, data: updateData });
                        } else {
                            await prisma.extractionResultFlat.update({ where: { id: v.id }, data: updateData });
                        }
                    } catch (imgErr: any) {
                        console.error(`❌ [RETRY_VARIANTS] Retroactive upload failed for ${v.id}:`, imgErr?.message);
                    }
                }));
            }

            // 2b. Match the sizes to the Size Master before sending (2026-12-23): sizes added since
            //     are created too, sizes no longer active are dropped. An error stops the retry.
            const sizeSync = await syncVariantSizesWithMaster([id], { forRetry: true });
            const activeSizes = await activeSizesToMatch(generic);
            // Removed sizes still here (SAP may already have them) are kept but never sent again.
            const isRemovedSize = (v: { variantSize: string | null }) =>
                !!activeSizes && !!v.variantSize?.trim() && !activeSizes.has(v.variantSize.trim().toUpperCase());

            // 3. Find variants that need (re)syncing to SAP
            const unsentVariants = await prisma.fgVariantArticleData.findMany({
                where: {
                    genericArticleId: id,
                    variantArticleNumber: null,
                    sapSyncStatus: { in: ['FAILED', 'NOT_SYNCED', 'PENDING', 'SYNCED', 'QUEUED'] }
                }
            });
            const fgVariantsRaw = unsentVariants.filter((v) => !isRemovedSize(v));
            const notSentSizes = [...new Set(unsentVariants.filter(isRemovedSize).map((v) => v.variantSize!.trim()))];

            // Normalize fgVariants to match the extractionResultFlat shape expected by syncVariantsToSapViaRfc
            const fgVariantIdSet = new Set(fgVariantsRaw.map(v => v.id));
            const fgVariantsNormalized = fgVariantsRaw.map(v => ({
                ...v,
                colour: v.variantColor,
                sapArticleId: v.variantArticleNumber ?? null,
                articleNumber: v.variantArticleNumber ?? null,
                isGeneric: false,
                fabricArticleNumber: null,
                fabricArticleDescription: null,
            }));

            // Auto-approve PENDING variants
            const pendingFgVariants = (await prisma.fgVariantArticleData.findMany({
                where: { genericArticleId: id, approvalStatus: 'PENDING' }
            })).filter((v) => !isRemovedSize(v));

            if (pendingFgVariants.length > 0) {
                const userId = (req as any).user?.id;
                await prisma.fgVariantArticleData.updateMany({
                    where: { id: { in: pendingFgVariants.map(v => v.id) } },
                    data: {
                        approvalStatus: 'APPROVED',
                        approvedBy: userId ? Number(userId) : null,
                        approvedAt: new Date(),
                        sapSyncStatus: 'NOT_SYNCED'
                    }
                });
            }

            const pendingFgNormalized = pendingFgVariants
                .filter(p => !fgVariantIdSet.has(p.id))
                .map(v => ({
                    ...v,
                    colour: v.variantColor,
                    sapArticleId: v.variantArticleNumber ?? null,
                    articleNumber: v.variantArticleNumber ?? null,
                    isGeneric: false,
                    fabricArticleNumber: null,
                    fabricArticleDescription: null,
                }));

            const allToSync = [
                ...fgVariantsNormalized,
                ...pendingFgNormalized,
            ];

            if (allToSync.length === 0) {
                return res.json({
                    message: needsRetroUpload.length > 0
                        ? `No SAP sync needed; uploaded ${needsRetroUpload.length} missing variant image(s) to article-master`
                        : 'No variants need SAP sync',
                    synced: 0,
                    failed: 0,
                    sizeSync, notSentSizes,
                });
            }

            // SAP quiet window (2026-11-30): 15:00–19:00 IST, variants of OLDER articles
            // (main article created in SAP before today) lock every store. Queue them;
            // runQueuedVariantTick sends them after the window. Nothing is dropped.
            if (isInQuietWindow() && isOlderArticle(generic.approvedAt)) {
                const queueIds = allToSync.map((v: any) => v.id);
                await prisma.fgVariantArticleData.updateMany({
                    where: { id: { in: queueIds }, variantArticleNumber: null },
                    data: { sapSyncStatus: 'QUEUED', sapSyncMessage: quietQueueMessage() },
                });
                ApproverController.itemsCache.clear();
                const { from, to } = getQuietHours();
                console.log(`[RETRY_VARIANTS] generic=${id} queued ${queueIds.length} variant(s) (quiet window ${from}:00–${to}:00 IST)`);
                return res.status(202).json({
                    message: `${queueIds.length} variant(s) queued. Older articles are sent to SAP after ${String(to).padStart(2, '0')}:00 IST (SAP rule ${String(from).padStart(2, '0')}:00–${String(to).padStart(2, '0')}:00).`,
                    queued: queueIds.length,
                    synced: 0,
                    failed: 0,
                    sizeSync, notSentSizes,
                });
            }

            // Track which ids came from fg_variant_article_data for correct update routing
            const allFgVariantIds = new Set([
                ...fgVariantsRaw.map(v => v.id),
                ...pendingFgVariants.map(v => v.id),
            ]);

            // 4. Build maps for syncVariantsToSapViaRfc
            const variantsByGenericId = new Map([[id, allToSync]]);
            const genericSapArticleMap = new Map([[id, generic.sapArticleId]]);

            // 5. Call the existing RFC function. The generic is marked busy meanwhile so a
            // second retry click (or tab) gets the 409 above instead of a parallel run.
            if (ApproverController._variantJobs.has(id)) {
                return res.status(409).json({ error: 'Variants are being created in SAP right now. Wait until it finishes.' });
            }
            ApproverController._variantJobs.add(id);
            let results: Awaited<ReturnType<typeof syncVariantsToSapViaRfc>>;
            try {
                results = await syncVariantsToSapViaRfc(variantsByGenericId, genericSapArticleMap);
            } finally {
                ApproverController._variantJobs.delete(id);
            }

            // 6. Persist results back to DB — route to correct table
            await Promise.allSettled(results.map(r => {
                const isFgVariant = allFgVariantIds.has(r.id);
                const data: Record<string, unknown> = {
                    sapSyncStatus: r.success ? SapSyncStatus.SYNCED : SapSyncStatus.FAILED,
                    sapSyncMessage: r.message
                };
                if (r.sapArticleNumber) {
                    if (isFgVariant) {
                        data.variantArticleNumber = r.sapArticleNumber;
                    } else {
                        data.sapArticleId = r.sapArticleNumber;
                        data.articleNumber = r.sapArticleNumber;
                    }
                }
                if (!isFgVariant) {
                    if (r.success && r.fabricArticleNumber) data.fabricArticleNumber = r.fabricArticleNumber;
                    if (r.success && r.fabricArticleDescription) data.fabricArticleDescription = r.fabricArticleDescription;
                }
                return isFgVariant
                    ? prisma.fgVariantArticleData.update({ where: { id: r.id }, data })
                    : prisma.extractionResultFlat.update({ where: { id: r.id }, data });
            }));

            // Tell PO-Wise now instead of in 2-3 h via Snowflake (fire-and-forget, never throws).
            void sendHandoffToPoWise(() => [buildHandoffArticle(generic, generic.sapArticleId, allToSync, results)]);

            // 7. Upload images for newly synced variants
            const variantById = new Map(allToSync.map((v: any) => [v.id, v]));
            await Promise.allSettled(
                results
                    .filter((r: any) => r.success && r.sapArticleNumber)
                    .map(async (r: any) => {
                        const variant = variantById.get(r.id);
                        if (!variant?.imageUrl) {
                            console.warn(`⚠️ [RETRY_VARIANTS] Image upload skipped for ${r.id}: no imageUrl`);
                            return;
                        }
                        const colorCode = variant.variantColor || variant.colour || undefined;
                        try {
                            const upload = await storageService.uploadApprovedImageFromSourceUrl(
                                String(variant.imageUrl),
                                genericBaseNum,
                                undefined,
                                colorCode ?? undefined,
                            );
                            const isFg = allFgVariantIds.has(r.id);
                            if (isFg) {
                                await prisma.fgVariantArticleData.update({ where: { id: r.id }, data: { imageUrl: upload.url } });
                            } else {
                                await prisma.extractionResultFlat.update({ where: { id: r.id }, data: { imageUrl: upload.url } });
                            }
                        } catch (imgErr: any) {
                            console.error(`❌ [RETRY_VARIANTS] Variant image upload failed for ${r.id}:`, imgErr?.message);
                        }
                    })
            );

            const synced = results.filter(r => r.success).length;
            const failed = results.filter(r => !r.success).length;

            console.log(`[RETRY_VARIANTS] generic=${id} synced=${synced} failed=${failed}`);
            return res.json({
                message: `Retry complete: ${synced} synced, ${failed} failed`,
                synced,
                failed,
                sizeSync, notSentSizes,
                results: results.map(r => ({ id: r.id, success: r.success, message: r.message, sapArticleNumber: r.sapArticleNumber }))
            });
        } catch (err: any) {
            console.error('[RETRY_VARIANTS] Error:', err.message);
            return res.status(500).json({ error: err.message });
        }
    }

    // Duplicate an existing article — creates a new PENDING copy with the supplied design number
    static async duplicateItem(req: Request, res: Response) {
        try {
            const { id } = req.params;
            const { designNumber: designNumberRaw, imageUrl: newImageUrlRaw, bigSize, majorCategory: bigMajCatRaw, rate: bigRateRaw, mrp: bigMrpRaw, keepLinks } = req.body as {
                designNumber?: string; imageUrl?: string;
                // Big Size copy (FG New page, MENS / LADIES, 2026-12-09): same design, a second
                // generic under another major category with its own cost. Everything else copies.
                bigSize?: boolean; majorCategory?: string; rate?: number | string; mrp?: number | string;
                // Save & Submit flow (2026-12-14): the copy is submitted right away with its base,
                // so it keeps the base colour(s) and Body / Fabric Article links, and gets the
                // base's colours as variants with the Big size major category's sizes.
                keepLinks?: boolean;
                // Price groups (2026-12-15): this copy covers only these Big sizes (max 2 copies per base).
                sizes?: string[];
            };
            const reqSizes = Array.isArray(req.body?.sizes)
                ? [...new Set((req.body.sizes as unknown[]).map((s) => String(s ?? '').trim()).filter(Boolean))]
                : [];
            let designNumber = designNumberRaw;
            let bigOverrides: {
                majorCategory: string; subDivision: string | null; mcCode: string | null;
                rate: Prisma.Decimal; mrp: Prisma.Decimal; segment: string | null; colour: string | null;
                bigSizeId: string; bigSizeGenericArticle: string | null; bigSizeBaseMajCat: string; bigSizeSizes: string | null;
                fabricArticleNumber: string | null; fabricArticleDescription: string | null; bodyArticle: string | null; bodyArticleDescription: string | null;
            } | null = null;
            let bigColours: { colour: string; imageUrl: string | null }[] = [];
            if (bigSize) {
                const src = await prisma.extractionResultFlat.findUnique({
                    where: { id: req.params.id },
                    select: {
                        id: true, division: true, approvalStatus: true, designNumber: true, majorCategory: true, segment: true, articleNumber: true, sapArticleId: true,
                        rate: true, mrp: true, colour: true, fabricArticleNumber: true, fabricArticleDescription: true, bodyArticle: true, bodyArticleDescription: true,
                    },
                });
                if (!src) return res.status(404).json({ error: 'Article not found' });
                const div = (src.division ?? '').trim().toUpperCase();
                if (div !== 'MENS' && div !== 'LADIES') {
                    return res.status(400).json({ error: 'Big Size copy is only for Mens and Ladies articles.' });
                }
                // From the New page (PENDING) or, when Big Size was declined there, later from the
                // Created page (APPROVED, 2026-12-15). Rejected articles never.
                const fromCreated = src.approvalStatus === 'APPROVED';
                if (src.approvalStatus !== 'PENDING' && !fromCreated) {
                    return res.status(400).json({ error: 'Big Size copy can only be made from a New or Created article.' });
                }
                // Big size major category is fixed: "B-" + the article's own major category (2026-12-10).
                const srcMajCat = (src.majorCategory ?? '').trim();
                if (!srcMajCat) return res.status(400).json({ error: 'This article has no major category.' });
                if (/^B-/i.test(srcMajCat)) {
                    return res.status(400).json({ error: 'This article is already a Big size article.' });
                }
                // Up to 2 Big Size copies per base (one per price group), each with its own sizes
                // (2026-12-15). A copy without sizes covers every size, so nothing can join it.
                const existingBigs = await prisma.extractionResultFlat.findMany({
                    where: { bigSizeId: src.id },
                    select: { id: true, majorCategory: true, bigSizeSizes: true },
                });
                const fullCopy = existingBigs.find((b) => !parseBigSizeSizes(b.bigSizeSizes));
                if (existingBigs.length >= 2 || fullCopy || (existingBigs.length > 0 && reqSizes.length === 0)) {
                    const e = fullCopy ?? existingBigs[0];
                    return res.status(409).json({ error: `This article already has its Big Size article${existingBigs.length > 1 ? 's' : ''} (${e?.majorCategory ?? 'B-'}).`, existingId: e?.id });
                }
                const takenSizes = new Set(existingBigs.flatMap((b) => [...(parseBigSizeSizes(b.bigSizeSizes) ?? [])]));
                const clash = reqSizes.filter((s) => takenSizes.has(s.toUpperCase()));
                if (clash.length) {
                    return res.status(400).json({ error: `Size ${clash.join(', ')} is already in the other Big Size article.` });
                }
                const majCat = `B-${srcMajCat}`;
                if (bigMajCatRaw && String(bigMajCatRaw).trim().toUpperCase() !== majCat.toUpperCase()) {
                    return res.status(400).json({ error: `Big size major category must be ${majCat}.` });
                }
                const rateNum = Number(bigRateRaw);
                if (!Number.isFinite(rateNum) || rateNum <= 0) return res.status(400).json({ error: 'Cost is required and must be more than 0.' });
                // Same FG MRP rule as OTH GRID-1: markdown (MRP − cost) ÷ MRP must be 15%–50%.
                const mrpNum = Number(bigMrpRaw);
                if (!Number.isFinite(mrpNum) || mrpNum <= 0) return res.status(400).json({ error: 'MRP is required and must be more than 0.' });
                // A Big size can't be cheaper than its base article (2026-12-15).
                const baseRate = Number(src.rate ?? 0); const baseMrp = Number(src.mrp ?? 0);
                if (baseRate > 0 && rateNum < baseRate - 1e-9) return res.status(400).json({ error: `Cost can't be below the base article's cost ₹${baseRate}.` });
                if (baseMrp > 0 && mrpNum < baseMrp - 1e-9) return res.status(400).json({ error: `MRP can't be below the base article's MRP ₹${baseMrp}.` });
                const markdown = ((mrpNum - rateNum) / mrpNum) * 100;
                if (markdown < 15 - 1e-9 || markdown > 50 + 1e-9) {
                    return res.status(400).json({ error: `MRP must give a 15%–50% markdown on the cost (now ${markdown.toFixed(1)}%).` });
                }
                const mc = await prisma.majorCategoryDetails.findFirst({
                    where: { majCat: { equals: majCat, mode: 'insensitive' }, div: { equals: div, mode: 'insensitive' } },
                    select: { majCat: true, subDiv: true, mcCode: true, mcStatus: true },
                });
                if (!mc) return res.status(400).json({ error: `First add the Big size major category ${majCat} to the Major Category master.` });
                if ((mc.mcStatus ?? '').trim().toUpperCase() !== 'ACT') {
                    return res.status(400).json({ error: `Big size major category ${majCat} is inactive. Activate it in the Major Category master first.` });
                }
                const newMajCat = (mc.majCat ?? majCat).trim();
                if (keepLinks || fromCreated || reqSizes.length) {
                    // The copy's variants use the Big size major category's sizes — none, no copy.
                    const bigSizes = await getSizesForMajCat(newMajCat);
                    if (bigSizes.length === 0) {
                        return res.status(400).json({ error: `No sizes are set for ${newMajCat} in the Size Master. Add them first, then Save & Submit.` });
                    }
                    const active = new Set(bigSizes.map((s) => s.trim().toUpperCase()));
                    const unknown = reqSizes.filter((s) => !active.has(s.toUpperCase()));
                    if (unknown.length) {
                        return res.status(400).json({ error: `Size ${unknown.join(', ')} is not an active size of ${newMajCat}.` });
                    }
                }
                // A Created base is done: its copy always keeps colours, links and variants.
                const keep = !!keepLinks || fromCreated;
                if (keep) {
                    // Base colours: the BOM colour plus every colour added on the base (with its photo).
                    const baseVariants = await prisma.fgVariantArticleData.findMany({
                        where: { genericArticleId: src.id },
                        select: { variantColor: true, imageUrl: true },
                        orderBy: { createdAt: 'asc' },
                    });
                    const seen = new Set<string>();
                    const push = (c: string | null | undefined, img: string | null) => {
                        const v = (c ?? '').trim();
                        if (!v || seen.has(v.toUpperCase())) return;
                        seen.add(v.toUpperCase());
                        bigColours.push({ colour: v, imageUrl: img });
                    };
                    push(src.colour, null);
                    for (const v of baseVariants) push(v.variantColor, v.imageUrl ?? null);
                }
                // Segment comes from the BASE major category's Segment Master range for this MRP
                // (maj_cat_segment has no B- rows); falls back to the source article's segment (2026-12-10).
                const segRows = await prisma.$queryRaw<{ segment_type: string }[]>`
                    SELECT segment_type FROM maj_cat_segment
                    WHERE UPPER(TRIM(major_category)) = ${srcMajCat.toUpperCase()}
                      AND ${mrpNum} >= "min" AND ${mrpNum} <= "max"
                    ORDER BY "min" LIMIT 1`;
                bigOverrides = {
                    majorCategory: newMajCat,
                    subDivision: mc.subDiv?.trim() || null,
                    mcCode: mc.mcCode != null ? String(mc.mcCode).trim() : null,
                    rate: new Prisma.Decimal(rateNum.toFixed(2)),
                    mrp: new Prisma.Decimal(mrpNum.toFixed(2)),
                    segment: segRows[0]?.segment_type ?? (src.segment?.trim() || null),
                    // Header button: base colour starts empty — colours are added again on the copy.
                    // Save & Submit flow: keeps the base colour (variants are made below).
                    colour: keep ? (src.colour?.trim() || null) : null,
                    // Tag the copy with its base (Normal) article.
                    bigSizeId: src.id,
                    bigSizeGenericArticle: (src.articleNumber || src.sapArticleId || '').trim() || null,
                    // Segment Master + mandatory grid use the base major category (no B- rows there).
                    bigSizeBaseMajCat: srcMajCat,
                    // Price group sizes (null = all sizes of the B- major category).
                    bigSizeSizes: reqSizes.length ? reqSizes.join(',') : null,
                    // Header button: linked Fabric / Body article numbers stay on the base only (2026-12-10).
                    // Save & Submit flow: the copy keeps them so both can be submitted at once (2026-12-14).
                    fabricArticleNumber: keep ? (src.fabricArticleNumber ?? null) : null,
                    fabricArticleDescription: keep ? (src.fabricArticleDescription ?? null) : null,
                    bodyArticle: keep ? (src.bodyArticle ?? null) : null,
                    bodyArticleDescription: keep ? (src.bodyArticleDescription ?? null) : null,
                };
                designNumber = designNumber?.trim() || src.designNumber || '';
            }
            if (!designNumber || !designNumber.trim()) {
                return res.status(400).json({ error: 'Design Number is required to duplicate an article.' });
            }
            // Optional new photo for the copy (uploaded first via POST /approver/upload-image?purpose=duplicate
            // to the primary R2 bucket). Only accept URLs from our own public R2 base.
            const newImageUrl = typeof newImageUrlRaw === 'string' ? newImageUrlRaw.trim() : '';
            if (newImageUrl) {
                const base = (process.env.R2_PUBLIC_URL_BASE || '').trim().replace(/\/+$/, '');
                if (!/^https:\/\//i.test(newImageUrl) || (base && !newImageUrl.startsWith(base))) {
                    return res.status(400).json({ error: 'The uploaded image URL is not valid. Please upload the image again.' });
                }
            }
            const source = await prisma.extractionResultFlat.findUnique({ where: { id } });
            if (!source) return res.status(404).json({ error: 'Article not found' });

            // No extraction job for the copy: it was not produced by an AI run, so job_id stays
            // NULL (like SRM imports) and the AI cost/token fields are cleared — a fake job
            // used to count the original's Gemini cost again in the stats.
            // Strip identity / status fields — copy everything else
            const {
                id: _id,
                jobId: _jobId,
                createdAt: _createdAt,
                updatedAt: _updatedAt,
                imageUncPath: _imageUncPath,
                approvalStatus: _approvalStatus,
                approvedBy: _approvedBy,
                approvedAt: _approvedAt,
                sapSyncStatus: _sapSyncStatus,
                sapArticleId: _sapArticleId,
                sapSyncMessage: _sapSyncMessage, displayError: _displayError,
                articleNumber: _articleNumber,
                fabricArticleNumber: _fabricArticleNumber,
                fabricArticleDescription: _fabricArticleDescription,
                imageExtractionRawData: _imageExtractionRawData,
                ...rest
            } = source;

            const { randomUUID } = await import('crypto');
            const newId = randomUUID();

            // Created-page KIDS duplicate: the source's image_url is the watermarked approved
            // copy, so start from the clean source_image_url — the copy is watermarked once on
            // its own approval. Falls back to image_url when no clean copy is recorded.
            const fromCreatedKids = source.approvalStatus === 'APPROVED'
                && (source.division ?? '').toUpperCase() === 'KIDS';
            const copyImageUrl = fromCreatedKids
                ? (source.sourceImageUrl || source.imageUrl)
                : source.imageUrl;

            // A new uploaded photo replaces both image_url and the clean source_image_url (it is
            // un-watermarked); the back photo of the original no longer matches, so drop it.
            const newRecord = await prisma.extractionResultFlat.create({
                data: {
                    ...rest,
                    imageUrl: newImageUrl || copyImageUrl,
                    sourceImageUrl: newImageUrl
                        ? newImageUrl
                        : fromCreatedKids ? (source.sourceImageUrl || null) : (rest.sourceImageUrl ?? source.imageUrl),
                    ...(newImageUrl ? { backImageUrl: null } : {}),
                    vaddPrintJson: rest.vaddPrintJson ?? Prisma.DbNull,
                    vaddEmpJson: rest.vaddEmpJson ?? Prisma.DbNull,
                    fgAiAttributes: rest.fgAiAttributes ?? Prisma.DbNull,
                    creatorUser: Prisma.DbNull, modifyUser: Prisma.DbNull, // a copy starts with no editors
                    id: newId,
                    jobId: null,
                    inputTokens: null,
                    outputTokens: null,
                    totalTokens: null,
                    apiCost: null,
                    processingTimeMs: null,
                    aiModel: null,
                    avgConfidence: null,
                    totalAttributes: null,
                    extractedCount: null,
                    imageUncPath: null,
                    approvalStatus: 'PENDING',
                    approvedBy: null,
                    approvedAt: null,
                    sapSyncStatus: 'NOT_SYNCED',
                    sapArticleId: null,
                    sapSyncMessage: null,
                    displayError: null,
                    articleNumber: null,
                    fabricArticleNumber: null,
                    fabricArticleDescription: null,
                    designNumber: designNumber.trim(),
                    // A plain duplicate is not linked to any Big Size pair.
                    bigSizeId: null,
                    bigSizeGenericArticle: null,
                    bigSizeBaseMajCat: null,
                    bigSizeSizes: null,
                    ...(bigOverrides ?? {}),
                    // Created-page source (already in SAP): the copy is a brand-new article,
                    // so drop everything tied to the original's SAP life — only attributes carry over.
                    ...(source.approvalStatus === 'APPROVED' ? {
                        bodyArticle: null,
                        attrArticleNums: null,
                        oldImageUrl: null,
                        isOldArticle: false,
                        setLinkStatus: null,
                        srmUniqueId: null,
                        srmOriginalDesignNumber: null,
                    } : {}),
                    // A manual duplicate has no pending AI extraction — mark it COMPLETED
                    // so it isn't hidden by the 30-minute SRM extraction gate (which only
                    // holds back source=SRM rows still in SRM_IMPORT) and isn't re-processed
                    // (and overwritten) by the SRM raw-extraction cron.
                    extractionStatus: 'COMPLETED',
                    imageExtractionRawData: _imageExtractionRawData ?? Prisma.DbNull,
                },
            });

            // Save & Submit flow: the base's colours as variants with the Big size sizes.
            let bigVariants = 0;
            for (const c of bigColours) {
                try {
                    bigVariants += await addColorVariants(newId, c.colour, undefined, c.imageUrl ?? undefined);
                } catch (e: any) {
                    console.error(`[Duplicate] Big Size colour ${c.colour} failed:`, e?.message);
                }
            }
            if (bigColours.length) {
                ApproverController.itemsCache.clear();
                ApproverController.countCache.clear();
            }

            console.log(`[Duplicate] Created ${bigOverrides ? `Big Size copy (${bigOverrides.majorCategory}${bigColours.length ? `, ${bigVariants} variants` : ''})` : 'duplicate'} id=${newId} from source id=${id}`);
            return res.json({ success: true, id: newRecord.id, variants: bigVariants });
        } catch (err: any) {
            console.error('[Duplicate] Error:', err.message);
            return res.status(500).json({ error: err.message });
        }
    }

    // Add color variants to an existing generic article.
    // Body: { colors|color, sizes?, colorImages? } — when `sizes` is provided
    // (manual mode) only those sizes are created; otherwise all of the MC's active
    // sizes (auto mode). `colorImages` maps each color code → uploaded image URL;
    // that image is applied to every size of that color.
    static async addColor(req: Request, res: Response) {
        try {
            const { id } = req.params;
            const { color, colors, sizes, sizesByColor, colorImages } = req.body;
            // Accept either colors[] (new) or color string (legacy)
            const colorList: string[] = Array.isArray(colors)
                ? colors.map((c: string) => c.trim().toUpperCase()).filter(Boolean)
                : color?.trim()
                ? [color.trim().toUpperCase()]
                : [];

            if (colorList.length === 0) return res.status(400).json({ error: 'At least one color is required' });

            // Per-color image map (keys upper-cased to match colorList). Each color
            // must have an image — the UI uploads one before submitting.
            const imageByColor: Record<string, string> = {};
            if (colorImages && typeof colorImages === 'object') {
                for (const [k, v] of Object.entries(colorImages)) {
                    if (typeof v === 'string' && v.trim()) imageByColor[k.trim().toUpperCase()] = v.trim();
                }
            }
            const missingImg = colorList.filter((c) => !imageByColor[c]);
            if (missingImg.length > 0) {
                return res.status(422).json({
                    error: 'IMAGE_REQUIRED',
                    detail: `An image is required for each color. Missing: ${missingImg.join(', ')}.`,
                });
            }

            // Manual mode: validate requested sizes against the Major Category's
            // allowed sizes (maj_cat_sizes). Reject the whole request on any invalid size.
            // `sizesByColor` ({ COLOR: [sizes] }) picks sizes per color and wins over
            // the global `sizes` list for that color.
            const perColorSizes: Record<string, string[]> = {};
            if (sizesByColor && typeof sizesByColor === 'object') {
                for (const [k, v] of Object.entries(sizesByColor)) {
                    if (!Array.isArray(v)) continue;
                    const list = v.map((s) => String(s).trim()).filter(Boolean);
                    if (list.length > 0) perColorSizes[k.trim().toUpperCase()] = list;
                }
            }
            const requestedSizes = [
                ...(Array.isArray(sizes) ? sizes.map((s: string) => String(s).trim()).filter(Boolean) : []),
                ...Object.values(perColorSizes).flat(),
            ];
            let sizesOverride: string[] | undefined;
            if (requestedSizes.length > 0) {
                const generic = await prisma.extractionResultFlat.findUnique({
                    where: { id }, select: { majorCategory: true },
                });
                const allowed = await getSizesForMajCat(generic?.majorCategory || '');
                const allowedUpper = new Set(allowed.map((s) => s.trim().toUpperCase()));
                const invalid = [...new Set(requestedSizes.filter((s) => !allowedUpper.has(s.toUpperCase())))];
                if (invalid.length > 0) {
                    return res.status(422).json({
                        error: 'INVALID_SIZE_FOR_CATEGORY',
                        detail: `Size(s) not allowed for category '${generic?.majorCategory ?? ''}': ${invalid.join(', ')}.`,
                    });
                }
                if (Array.isArray(sizes) && sizes.length > 0) {
                    sizesOverride = sizes.map((s: string) => String(s).trim()).filter(Boolean);
                }
            }

            let totalCreated = 0;
            for (const c of colorList) {
                totalCreated += await addColorVariants(id, c, perColorSizes[c] ?? sizesOverride, imageByColor[c]);
            }
            return res.json({ message: `Created ${totalCreated} color variants`, count: totalCreated });
        } catch (err: any) {
            return res.status(500).json({ error: err.message });
        }
    }

    // Auto-create variants for a color without requiring an image upload.
    // Falls back to the generic article's own image (same as the approve flow).
    // Idempotent: returns count=0 if all size+color combos already exist.
    static async ensureColorVariants(req: Request, res: Response) {
        try {
            const { id } = req.params;
            const { color } = req.body;
            const colorStr = typeof color === 'string' ? color.trim() : '';
            if (!colorStr) return res.status(400).json({ error: 'color is required' });

            const count = await addColorVariants(id, colorStr);
            return res.json({ count, alreadyExists: count === 0 });
        } catch (err: any) {
            return res.status(500).json({ error: err.message });
        }
    }

    // Upload a single image (used by the Add Color flow for per-color images).
    // Receives a multipart file field `image`; stores it in R2 and returns its URL.
    static async uploadImage(req: Request, res: Response) {
        try {
            const file = (req as any).file as { buffer: Buffer; originalname: string; mimetype: string } | undefined;
            if (!file) return res.status(400).json({ error: 'No image file provided' });
            // ?purpose=duplicate → photo for a Duplicate copy; default folder is the Add Color one.
            const folder = req.query.purpose === 'duplicate' ? 'duplicate-images' : 'variant-colors';
            const result = await storageService.uploadFile(
                file.buffer,
                file.originalname || 'color.jpg',
                file.mimetype || 'image/jpeg',
                folder,
            );
            return res.json({ url: result.url });
        } catch (err: any) {
            console.error('[uploadImage] Error:', err.message);
            return res.status(500).json({ error: 'Failed to upload image' });
        }
    }

    // GET /api/approver/sizes-for-majcat/:majCat
    // Returns active sizes array for the given major category (from maj_cat_sizes table)
    // FAB card: M_FAB_MAIN_MVGR_1 is filled from the chosen M_FAB_MAIN_MVGR_2 via
    // m_fabric_main_mvgr_mapping. data = null when the MVGR-2 has no mapping row.
    static async getFabricMainMvgr1(req: Request, res: Response) {
        try {
            const mvgr2 = String(req.params.mvgr2 ?? '').trim().toUpperCase();
            if (!mvgr2) return res.status(400).json({ error: 'mvgr2 is required' });
            const rows = await prisma.$queryRaw<{ mvgr1: string; mvgr1_full_form: string | null; mvgr2_full_form: string | null }[]>`
                SELECT mvgr1, mvgr1_full_form, mvgr2_full_form
                FROM m_fabric_main_mvgr_mapping
                WHERE UPPER(TRIM(mvgr2)) = ${mvgr2}
                LIMIT 1
            `;
            const r = rows[0];
            return res.json({
                data: r ? { mvgr1: r.mvgr1, mvgr1FullForm: r.mvgr1_full_form, mvgr2, mvgr2FullForm: r.mvgr2_full_form } : null,
            });
        } catch (err: any) {
            return res.status(500).json({ error: err.message });
        }
    }

    static async getSizesForMajCat(req: Request, res: Response) {
        const { majCat } = req.params;
        let sizes = await getSizesForMajCat(majCat || '');
        // ?articleId= of a Big Size copy → only its price group's sizes (2026-12-15).
        const articleId = typeof req.query.articleId === 'string' ? req.query.articleId : '';
        if (articleId) {
            const a = await prisma.extractionResultFlat.findUnique({ where: { id: articleId }, select: { bigSizeSizes: true } });
            const only = parseBigSizeSizes(a?.bigSizeSizes);
            if (only) sizes = sizes.filter((s) => only.has(s.trim().toUpperCase()));
        }
        return res.json({ majCat, sizes, count: sizes.length });
    }

    // GET /api/approver/colors
    // Color list for the "Add Color Variants" dropdown, from the color_master table.
    //   code   = sap_create_old (stored on the variant as its colour)
    //   name   = child_color (display name)
    //   father = father_color (family, for optional grouping)
    static async getColorMaster(_req: Request, res: Response) {
        try {
            const rows = await prisma.$queryRaw<{ code: string; name: string; father: string | null }[]>`
                SELECT sap_create_old AS code, child_color AS name, father_color AS father
                FROM color_master
                WHERE sap_create_old IS NOT NULL AND TRIM(sap_create_old) <> ''
                  AND child_color    IS NOT NULL AND TRIM(child_color)    <> ''
                ORDER BY father_color, child_color
            `;
            const colors = rows.map(r => ({
                code: String(r.code).trim(),
                name: String(r.name).trim(),
                father: r.father ? String(r.father).trim() : null,
            }));
            return res.json({ colors, count: colors.length });
        } catch (error) {
            console.error('Error fetching color master:', error);
            return res.status(500).json({ error: 'Failed to fetch colors' });
        }
    }

    // ── FG Created tab: replace image (vendors starting "V2 S") ──────────────
    // Live image = `<article>.jpg` in the approved (article-master) bucket and
    // image_url; the image it replaced is kept as `<article>_OLD.jpg` and
    // old_image_url. Only the FIRST replace writes _OLD, so it always stays the
    // photo the article was created with.
    static readonly IMAGE_REPLACE_VENDOR_PREFIX = 'V2 S';

    static canReplaceImage(vendorName: string | null | undefined): boolean {
        return String(vendorName ?? '').trim().toUpperCase().startsWith(ApproverController.IMAGE_REPLACE_VENDOR_PREFIX);
    }

    static async replaceImage(req: Request, res: Response) {
        const file = (req as any).file as { buffer: Buffer; mimetype: string } | undefined;
        if (!file?.buffer?.length) return res.status(400).json({ error: 'No image file provided' });
        const record = await prisma.extractionResultFlat.findUnique({
            where: { id: req.params.id },
            include: { approver: { select: { name: true } } },
        });
        if (!record) return res.status(404).json({ error: 'Article not found' });
        if (record.approvalStatus !== 'APPROVED' || record.sapSyncStatus !== 'SYNCED') {
            return res.status(409).json({ error: 'Only created articles can change their image' });
        }
        if (!ApproverController.canReplaceImage(record.vendorName)) {
            return res.status(403).json({ error: `Image replace is only allowed for vendors starting with "${ApproverController.IMAGE_REPLACE_VENDOR_PREFIX}"` });
        }
        const key = record.imageUrl ? storageService.approvedKeyFromAnyUrl(record.imageUrl) : null;
        if (!key) return res.status(409).json({ error: 'This article has no stored image to replace' });
        if ((await storageService.approvedObjectVersion(key)) === null) {
            return res.status(409).json({ error: `Current image ${key} was not found in storage` });
        }

        const labelData: WatermarkLabel = {
            article_number: String(record.articleNumber ?? key.replace(/\.[^.]+$/, '')),
            presentation_no: record.pptNumber ?? null,
            vendor_code: record.vendorCode ?? null,
            vendor_name: record.vendorName ?? null,
            division: record.division ?? null,
            sub_division: record.subDivision ?? null,
            major_category: record.majorCategory ?? null,
            design_number: record.designNumber ?? null,
            mc_code: record.mcCode ?? null,
            hsn_tax_code: record.hsnTaxCode ?? null,
            fabric: record.macroMvgr ?? null,
            season: record.season ?? null,
            year: record.year ?? null,
            rate: record.rate != null ? Number(record.rate) : null,
            mrp: record.mrp != null ? Number(record.mrp) : null,
            approved_by: record.approver?.name ?? null,
        };

        let oldCreated = false;
        try {
            ({ oldCreated } = await storageService.replaceApprovedImage(key, file.buffer, labelData));
        } catch (err: any) {
            console.error(`[replaceImage] ${key}:`, err?.message);
            return res.status(500).json({ error: 'Failed to replace image' });
        }

        // image_url gets a ?v= stamp so every page (and the r2.dev CDN) shows the new file.
        const oldKey = storageService.oldKeyFor(key);
        const now = Date.now();
        const imageUrl = await storageService.approvedViewUrl(key, now, record.imageUrl);
        const oldImageUrl = oldCreated || !record.oldImageUrl
            ? (await storageService.approvedViewUrl(oldKey, now, record.imageUrl)).split('?v=')[0]
            : record.oldImageUrl;
        await prisma.extractionResultFlat.update({ where: { id: record.id }, data: { imageUrl, oldImageUrl } });
        ApproverController.itemsCache.clear();
        ApproverController.countCache.clear();
        console.log(`[replaceImage] ${key} replaced by ${(req as any).user?.email ?? 'unknown'}${oldCreated ? ' (previous kept as _OLD)' : ''}`);
        return res.json({ imageUrl, oldImageUrl });
    }

    // Refresh image URL for a flat record — fixes expired signed URLs
    static async getImageUrl(req: Request, res: Response) {
        try {
            const { id } = req.params;

            const record = await prisma.extractionResultFlat.findUnique({
                where: { id },
                select: { imageUrl: true }
            });

            if (!record?.imageUrl) {
                return res.status(404).json({ error: 'No image found for this record' });
            }

            const storedUrl = record.imageUrl;

            const publicBase = (process.env.R2_PUBLIC_URL_BASE || '').replace(/\/$/, '');
            const approvedBase = (process.env.APPROVED_R2_PUBLIC_URL_BASE || '').replace(/\/$/, '');

            // If the URL is from the approved (article-master) bucket, always generate
            // a fresh signed URL — the public URL may not be accessible if the bucket
            // does not have public access enabled in Cloudflare.
            if (approvedBase && storedUrl.startsWith(approvedBase + '/')) {
                const approvedKey = storageService.extractApprovedKeyFromUrl(storedUrl);
                if (approvedKey) {
                    const signedUrl = await storageService.getApprovedSignedUrl(approvedKey, 3600);
                    return res.json({ url: signedUrl });
                }
                // Key extraction failed — return as-is
                return res.json({ url: storedUrl });
            }

            // If it's a primary bucket public URL, return it as-is (bucket is public)
            if (publicBase && storedUrl.startsWith(publicBase + '/')) {
                return res.json({ url: storedUrl });
            }

            // Public R2 CDN URLs (hostname starts with "pub-" and ends with ".r2.dev") never
            // expire — they are served from Cloudflare's public CDN. Return as-is with no
            // key extraction, no signing, and no DB update.
            try {
                const { hostname } = new URL(storedUrl);
                if (hostname.startsWith('pub-') && hostname.endsWith('.r2.dev')) {
                    return res.json({ url: storedUrl });
                }
            } catch { /* malformed URL — fall through */ }

            // If the URL is not from any R2 domain (e.g. Supabase, external CDN), return as-is.
            // Never rewrite or persist a replacement — that would corrupt non-R2 URLs permanently.
            const isR2Url = storedUrl.includes('.r2.cloudflarestorage.com') ||
                storedUrl.includes('.r2.dev/') ||
                (publicBase && storedUrl.startsWith(publicBase)) ||
                (approvedBase && storedUrl.startsWith(approvedBase));
            if (!isR2Url) {
                return res.json({ url: storedUrl });
            }

            // Extract the object key from a signed URL (works for signed R2 URLs)
            let key: string | null = null;
            try {
                const parsed = new URL(storedUrl);
                // Signed URL path: /<bucket>/<key> or just /<key>
                let pathname = parsed.pathname.startsWith('/') ? parsed.pathname.slice(1) : parsed.pathname;
                const bucket = process.env.R2_BUCKET_NAME || '';
                if (bucket && pathname.startsWith(bucket + '/')) {
                    pathname = pathname.slice(bucket.length + 1);
                }
                key = pathname || null;
            } catch {
                key = null;
            }

            if (!key) {
                // Can't reconstruct — return whatever is stored
                return res.json({ url: storedUrl });
            }

            // Build a fresh public URL if base is configured, else generate a new signed URL
            let freshUrl: string;
            if (publicBase) {
                freshUrl = `${publicBase}/${key}`;
            } else {
                freshUrl = await storageService.getSignedUrl(key, 604800);
            }

            // Persist the fresh URL so future loads are instant
            await prisma.extractionResultFlat.update({
                where: { id },
                data: { imageUrl: freshUrl }
            });

            return res.json({ url: freshUrl });
        } catch (error) {
            console.error('Error refreshing image URL:', error);
            return res.status(500).json({ error: 'Failed to refresh image URL' });
        }
    }

    /**
     * GET /api/approver/vendor-search?q=<query>[&by=code]
     * Returns up to 15 vendor records matching the typed name (case-insensitive),
     * or with by=code, vendors whose code starts with the typed digits.
     * Requires at least 2 characters to avoid returning the full 8k list.
     */
    static async vendorSearch(req: Request, res: Response) {
        const q = String(req.query.q ?? '').trim();
        const byCode = req.query.by === 'code';
        if (q.length < 2) {
            return res.json({ success: true, data: [] });
        }

        // Purchasing-blocked vendors (v2srm flag, set by the vendor master sync 11:00/15:00 IST) are never offered —
        // FG, Fabric and GM pages all pick vendors from here. NULL = not synced yet → shown.
        const notBlocked = { OR: [{ purchasingBlocked: false }, { purchasingBlocked: null }] };
        const results = await prisma.masterVendorDetail.findMany({
            where: byCode
                ? { vendorCode: { startsWith: q.replace(/^0+/, '') || q }, ...notBlocked }
                : { vendorName: { contains: q, mode: 'insensitive' }, ...notBlocked },
            select: {
                vendorCode: true,
                vendorName: true,
                vendorCity: true,
            },
            orderBy: byCode ? { vendorCode: 'asc' } : { vendorName: 'asc' },
            take: 15,
        });

        return res.json({ success: true, data: results });
    }

    /**
     * Returns the cascading Division → Sub-Division → Major Category hierarchy
     * built from the fabric_article_master table (active rows only).
     * Used by the Fabric Article edit form and dashboard filters.
     */
    static async getFabricGridValues(_req: Request, res: Response) {
        const rows = await prisma.fabricMajCatGridValue.findMany({
            orderBy: [{ characteristic: 'asc' }, { id: 'asc' }],
            select: { characteristic: true, code: true, fullForm: true },
        });

        // Map DB characteristic names → frontend Excel attr names (SCHEMA_KEY_TO_EXCEL_ATTR values)
        const DB_TO_EXCEL: Record<string, string> = {
            'FAB_MAIN_MVGR-1': 'M_FAB_MAIN_MVGR_1',
            'FAB-MAIN-MVGR-2': 'M_FAB_MAIN_MVGR_2',
            'WEAVE-01':        'M_WEAVE_01',
            'WEAVE 02':        'M_WEAVE_02',
        };

        const grouped: Record<string, { code: string; fullForm: string }[]> = {};
        for (const row of rows) {
            const key = DB_TO_EXCEL[row.characteristic] ?? row.characteristic;
            if (!grouped[key]) grouped[key] = [];
            grouped[key].push({ code: row.code, fullForm: row.fullForm });
        }

        return res.json({ data: grouped });
    }

    static async getNationalGridValues(_req: Request, res: Response) {
        const rows = await prisma.nationalGridMaster.findMany({
            where: { isActive: true },
            orderBy: [{ attributeName: 'asc' }, { id: 'asc' }],
            select: { attributeName: true, code: true, fullForm: true },
        });

        // Map DB attribute_name → frontend Excel attr names where they differ
        const DB_TO_EXCEL: Record<string, string> = {
            'FAB_MAIN_MVGR-1': 'M_FAB_MAIN_MVGR_1',
            'FAB-MAIN-MVGR-2': 'M_FAB_MAIN_MVGR_2',
            'WEAVE-01':        'M_WEAVE_01',
            'WEAVE 02':        'M_WEAVE_02',
            'BODY STYLE':      'M_BODY_STYLE',
            'M_NO_OF_POCKET':  'M_NO_OF_POCKET',
        };

        const grouped: Record<string, { code: string; fullForm: string }[]> = {};
        for (const row of rows) {
            const key = DB_TO_EXCEL[row.attributeName] ?? row.attributeName;
            if (!grouped[key]) grouped[key] = [];
            grouped[key].push({ code: row.code, fullForm: row.fullForm ?? row.code });
        }

        return res.json({ data: grouped });
    }

    static async getFabricArticleMasterHierarchy(_req: Request, res: Response) {
        const rows = await prisma.fabricArticleMaster.findMany({
            where: { status: 'ACT' },
            select: { div: true, subDiv: true, majCat: true, mcDes: true },
            orderBy: [{ div: 'asc' }, { subDiv: 'asc' }, { majCat: 'asc' }, { mcDes: 'asc' }],
        });

        const divSet = new Set<string>();
        const subDivsByDiv: Record<string, string[]> = {};
        const majCatsBySubDiv: Record<string, string[]> = {};
        const mcDesByMajCat: Record<string, string[]> = {};

        for (const row of rows) {
            divSet.add(row.div);

            if (!subDivsByDiv[row.div]) subDivsByDiv[row.div] = [];
            if (!subDivsByDiv[row.div].includes(row.subDiv)) subDivsByDiv[row.div].push(row.subDiv);

            if (!majCatsBySubDiv[row.subDiv]) majCatsBySubDiv[row.subDiv] = [];
            if (!majCatsBySubDiv[row.subDiv].includes(row.majCat)) majCatsBySubDiv[row.subDiv].push(row.majCat);

            if (!mcDesByMajCat[row.majCat]) mcDesByMajCat[row.majCat] = [];
            if (!mcDesByMajCat[row.majCat].includes(row.mcDes)) mcDesByMajCat[row.majCat].push(row.mcDes);
        }

        return res.json({
            divisions: Array.from(divSet),
            subDivsByDiv,
            majCatsBySubDiv,
            mcDesByMajCat,
        });
    }

    static async getGMHierarchy(req: Request, res: Response) {
        const rows = await prisma.$queryRaw<{ div: string; sub_div: string; maj_cat_nm: string; maj_cat_desc: string | null }[]>`
            SELECT DISTINCT div, sub_div, maj_cat_nm, maj_cat_desc
            FROM gm_major_category_details
            WHERE div IS NOT NULL AND sub_div IS NOT NULL AND maj_cat_nm IS NOT NULL
              AND mj_status = 'ACT'
            ORDER BY div, sub_div, maj_cat_nm
        `;

        // Scope: GM users (GM roles, or approvers with the GM Article type) only see their sub-divisions
        const reqUser = req.user as any;
        const isGMScoped = ApproverController.isGmSubDivScoped(reqUser) && reqUser?.subDivision;
        const allowedSubDivs: Set<string> | null = isGMScoped
            ? new Set(
                String(reqUser.subDivision)
                    .split(',')
                    .map((s: string) => s.trim().toUpperCase())
                    .filter(Boolean),
              )
            : null;

        const divSet = new Set<string>();
        const subDivsByDiv: Record<string, string[]> = {};
        const majCatsBySubDiv: Record<string, string[]> = {};
        const mcDesByMajCat: Record<string, string[]> = {};

        for (const row of rows) {
            if (!row.div || !row.sub_div || !row.maj_cat_nm) continue;
            if (allowedSubDivs && !allowedSubDivs.has(row.sub_div.toUpperCase())) continue;
            divSet.add(row.div);
            if (!subDivsByDiv[row.div]) subDivsByDiv[row.div] = [];
            if (!subDivsByDiv[row.div].includes(row.sub_div)) subDivsByDiv[row.div].push(row.sub_div);
            if (!majCatsBySubDiv[row.sub_div]) majCatsBySubDiv[row.sub_div] = [];
            if (!majCatsBySubDiv[row.sub_div].includes(row.maj_cat_nm)) majCatsBySubDiv[row.sub_div].push(row.maj_cat_nm);
            if (row.maj_cat_desc) {
                if (!mcDesByMajCat[row.maj_cat_nm]) mcDesByMajCat[row.maj_cat_nm] = [];
                if (!mcDesByMajCat[row.maj_cat_nm].includes(row.maj_cat_desc)) mcDesByMajCat[row.maj_cat_nm].push(row.maj_cat_desc);
            }
        }

        return res.json({
            divisions: Array.from(divSet),
            subDivsByDiv,
            majCatsBySubDiv,
            mcDesByMajCat,
        });
    }

    static async getGMAttributes(req: Request, res: Response) {
        const majorCategory = String(req.query.majorCategory ?? '').trim();
        if (!majorCategory) return res.json({ familyCodes: [] });
        const rows = await prisma.$queryRaw<{ family_code: string; family_name: string }[]>`
            SELECT DISTINCT family_code, family_name
            FROM gm_major_category_details
            WHERE maj_cat_nm = ${majorCategory} AND mj_status = 'ACT' AND status = 'ACT'
              AND family_code IS NOT NULL AND family_code <> ''
            ORDER BY family_code
        `;
        return res.json({
            familyCodes: rows.map((r) => r.family_code),
            familyAttrs: rows.map((r) => ({ code: r.family_code, name: r.family_name ?? r.family_code })),
        });
    }

    static async getGMGridValues(req: Request, res: Response) {
        const majorCategory = String(req.query.majorCategory ?? '').trim();
        if (!majorCategory) return res.json({ data: [] });
        const rows = await prisma.$queryRaw<{
            family_code: string;
            family_name: string | null;
            mandatory: string | null;
            grid_val: string | null;
        }[]>`
            SELECT family_code, family_name, mandatory, grid_val
            FROM gm_major_category_grid_values
            WHERE maj_cat_nm = ${majorCategory} AND status = 'ACT'
              AND family_code IS NOT NULL AND family_code <> ''
            ORDER BY family_code, grid_val
        `;
        // Group by family_code
        const grouped = new Map<string, { familyName: string; mandatory: boolean; values: string[] }>();
        for (const row of rows) {
            if (!row.family_code) continue;
            if (!grouped.has(row.family_code)) {
                grouped.set(row.family_code, {
                    familyName: row.family_name ?? row.family_code,
                    mandatory: (row.mandatory ?? '').toUpperCase() === 'MAND',
                    values: [],
                });
            }
            if (row.grid_val && row.grid_val.trim()) {
                grouped.get(row.family_code)!.values.push(row.grid_val.trim());
            }
        }
        const data = Array.from(grouped.entries()).map(([familyCode, entry]) => ({
            familyCode,
            familyName: entry.familyName,
            mandatory: entry.mandatory,
            values: entry.values,
        }));
        return res.json({ data });
    }

    // ─── GM Article Data (gm_article_data) ───────────────────────────────────────

    private static buildGmArticleDataWhere(query: Record<string, string>) {
        const { pathType = 'new', division, subDivision, majorCategory, search, startDate, endDate } = query;
        const where: any = {};

        if (pathType === 'new') {
            where.approvalStatus = 'PENDING';
        } else if (pathType === 'rejected') {
            where.approvalStatus = 'REJECTED';
        } else if (pathType === 'created') {
            where.approvalStatus = 'APPROVED';
        } else if (pathType === 'failed') {
            where.sapSyncStatus = 'FAILED';
        }

        if (division && division !== 'ALL') where.division = { contains: division, mode: 'insensitive' };
        if (subDivision && subDivision !== 'ALL') where.subDivision = { equals: subDivision, mode: 'insensitive' };
        if (majorCategory) where.majorCategory = { equals: majorCategory, mode: 'insensitive' };

        const ss = String(query.sapSyncStatus || '').trim().toUpperCase();
        if (['SYNCED', 'PENDING', 'FAILED', 'NOT_SYNCED'].includes(ss)) where.sapSyncStatus = ss;

        const dateField = pathType === 'created' ? 'approvedAt' : 'createdAt';
        if (startDate || endDate) {
            where[dateField] = {};
            if (startDate) where[dateField].gte = new Date(startDate);
            if (endDate)   where[dateField].lte = new Date(endDate);
        }

        if (search) {
            where.OR = [
                { gmArticleNumber:      { contains: search, mode: 'insensitive' } },
                { gmArticleDescription: { contains: search, mode: 'insensitive' } },
                { vendorName:           { contains: search, mode: 'insensitive' } },
                { vendorCode:           { contains: search, mode: 'insensitive' } },
                { designNumber:         { contains: search, mode: 'insensitive' } },
                { majorCategory:        { contains: search, mode: 'insensitive' } },
                { pptNumber:            { contains: search, mode: 'insensitive' } }, // presentation no. (PRES-xxxxx), 2026-12-09
            ];
        }

        return { where };
    }

    private static GM_ARTICLE_DATA_SELECT = {
        id: true,
        gmArticleNumber: true, gmArticleDescription: true, gmArticleType: true,
        division: true, subDivision: true, majorCategory: true, mcDescription: true,
        vendorName: true, vendorCode: true, designNumber: true, pptNumber: true,
        approvalStatus: true, approvedAt: true, approvedBy: true,
        sapSyncStatus: true, sapSyncMessage: true,
        imageUrl: true, backImageUrl: true, source: true, userName: true,
        rate: true, mrp: true, roughV2: true, vdrCost: true, finalCost: true,
        segment: true, articleFashionType: true, buyingType: true, flatId: true,
        isDuplicate: true, createdAt: true, updatedAt: true,
        // GM attribute columns
        gmAgeGrade: true, gmApplicator: true, gmBaseType: true, gmBatteryType: true,
        gmBpaFree: true, gmBpcForm: true, gmBrand: true, gmBrandType: true,
        gmCapacityMl: true, gmCareInstruction: true, gmCertification: true,
        gmClosureType: true, gmCoating: true, gmColourFamily: true, gmColourShade: true,
        gmCompartmentCount: true, gmComposition: true, gmCosmeticFinish: true,
        gmDiameterCm: true, gmDimStandard: true, gmDishwasherSafe: true,
        gmFoldable: true, gmFoodContactSafe: true, gmFragranceConc: true,
        gmFragranceFamily: true, gmFreeFrom: true, gmFwHeelHtCm: true,
        gmFwHeelType: true, gmFwSize: true, gmFwSole: true, gmFwToe: true,
        gmFwUpper: true, gmGsm: true, gmHeatRetentionHr: true, gmHeightCm: true,
        gmInsulationType: true, gmKeyIngredient: true, gmLeakProof: true,
        gmLengthCm: true, gmLicence: true, gmLidType: true, gmLifestage: true,
        gmLiningMaterial: true, gmManufacturer: true, gmMaterial: true,
        gmMaterialGroup: true, gmMaterialSecondary: true, gmMicrowaveSafe: true,
        gmMountType: true, gmNetContent: true, gmNetContentUom: true,
        gmNetWeightG: true, gmPackQty: true, gmPattern: true, gmPlayPattern: true,
        gmPlayerCount: true, gmPowerSource: true, gmPriceTier: true,
        gmPrintTheme: true, gmSeason: true, gmSellUom: true, gmSetContents: true,
        gmShelfLifeMonths: true, gmSkinType: true, gmSpf: true, gmSport: true,
        gmStrapType: true, gmSurfaceFinish: true, gmTextileFabric: true,
        gmThreadCount: true, gmUsageOccasion: true, gmVoltageV: true,
        gmWarrantyMonths: true, gmWattageW: true, gmWeave: true,
        gmWheelCount: true, gmWidthCm: true, gmYarn: true,
    } as const;

    private static gmArticleDataRowToItem(r: any) {
        return {
            id:                      r.id,
            isGeneric:               true,
            imageUrl:                r.imageUrl ?? null,
            backImageUrl:            r.backImageUrl ?? null,
            articleNumber:           r.gmArticleNumber ?? null,
            fabricArticleNumber:     r.gmArticleNumber ?? null,
            fabricArticleDescription: r.gmArticleDescription ?? null,
            division:                r.division ?? null,
            subDivision:             r.subDivision ?? null,
            majorCategory:           r.majorCategory ?? null,
            mcCode:                  null,
            mcDescription:           r.mcDescription ?? null,
            vendorName:              r.vendorName ?? null,
            vendorCode:              r.vendorCode ?? null,
            designNumber:            r.designNumber ?? null,
            pptNumber:               r.pptNumber ?? null,
            approvalStatus:          (r.approvalStatus ?? 'PENDING') as 'PENDING' | 'APPROVED' | 'REJECTED',
            approvedAt:              r.approvedAt?.toISOString() ?? null,
            approvedBy:              r.approvedBy ?? null,
            sapSyncStatus:           (r.sapSyncStatus ?? 'NOT_SYNCED') as any,
            sapSyncMessage:          r.sapSyncMessage ?? null,
            displayError:            r.sapSyncStatus === 'FAILED' ? buildSapDisplayError(r.sapSyncMessage, { majorCategory: r.majorCategory }) : null,
            userName:                r.userName ?? null,
            createdAt:               r.createdAt.toISOString(),
            updatedAt:               r.updatedAt.toISOString(),
            source:                  r.source ?? null,
            mrp:                     r.mrp != null ? Number(r.mrp) : null,
            rate:                    r.rate != null ? Number(r.rate) : null,
            roughV2:                 r.roughV2 != null ? Number(r.roughV2) : null,
            vdrCost:                 r.vdrCost != null ? Number(r.vdrCost) : null,
            finalCost:               r.finalCost != null ? Number(r.finalCost) : null,
            segment:                 r.segment ?? null,
            articleFashionType:      r.articleFashionType ?? null,
            buyingType:              r.buyingType ?? null,
            flatId:                  r.flatId ?? null,
            isDuplicate:             r.isDuplicate ?? false,
            // GM attribute fields — keyed by family_code (uppercase) so frontend can use attr.code directly
            GM_AGE_GRADE: r.gmAgeGrade ?? null, GM_APPLICATOR: r.gmApplicator ?? null,
            GM_BASE_TYPE: r.gmBaseType ?? null, GM_BATTERY_TYPE: r.gmBatteryType ?? null,
            GM_BPA_FREE: r.gmBpaFree ?? null, GM_BPC_FORM: r.gmBpcForm ?? null,
            GM_BRAND: r.gmBrand ?? null, GM_BRAND_TYPE: r.gmBrandType ?? null,
            GM_CAPACITY_ML: r.gmCapacityMl ?? null, GM_CARE_INSTRUCTION: r.gmCareInstruction ?? null,
            GM_CERTIFICATION: r.gmCertification ?? null, GM_CLOSURE_TYPE: r.gmClosureType ?? null,
            GM_COATING: r.gmCoating ?? null, GM_COLOUR_FAMILY: r.gmColourFamily ?? null,
            GM_COLOUR_SHADE: r.gmColourShade ?? null, GM_COMPARTMENT_COUNT: r.gmCompartmentCount ?? null,
            GM_COMPOSITION: r.gmComposition ?? null, GM_COSMETIC_FINISH: r.gmCosmeticFinish ?? null,
            GM_DIAMETER_CM: r.gmDiameterCm ?? null, GM_DIM_STANDARD: r.gmDimStandard ?? null,
            GM_DISHWASHER_SAFE: r.gmDishwasherSafe ?? null, GM_FOLDABLE: r.gmFoldable ?? null,
            GM_FOOD_CONTACT_SAFE: r.gmFoodContactSafe ?? null, GM_FRAGRANCE_CONC: r.gmFragranceConc ?? null,
            GM_FRAGRANCE_FAMILY: r.gmFragranceFamily ?? null, GM_FREE_FROM: r.gmFreeFrom ?? null,
            GM_FW_HEEL_HT_CM: r.gmFwHeelHtCm ?? null, GM_FW_HEEL_TYPE: r.gmFwHeelType ?? null,
            GM_FW_SIZE: r.gmFwSize ?? null, GM_FW_SOLE: r.gmFwSole ?? null,
            GM_FW_TOE: r.gmFwToe ?? null, GM_FW_UPPER: r.gmFwUpper ?? null,
            GM_GSM: r.gmGsm ?? null, GM_HEAT_RETENTION_HR: r.gmHeatRetentionHr ?? null,
            GM_HEIGHT_CM: r.gmHeightCm ?? null, GM_INSULATION_TYPE: r.gmInsulationType ?? null,
            GM_KEY_INGREDIENT: r.gmKeyIngredient ?? null, GM_LEAK_PROOF: r.gmLeakProof ?? null,
            GM_LENGTH_CM: r.gmLengthCm ?? null, GM_LICENCE: r.gmLicence ?? null,
            GM_LID_TYPE: r.gmLidType ?? null, GM_LIFESTAGE: r.gmLifestage ?? null,
            GM_LINING_MATERIAL: r.gmLiningMaterial ?? null, GM_MANUFACTURER: r.gmManufacturer ?? null,
            GM_MATERIAL: r.gmMaterial ?? null, GM_MATERIAL_GROUP: r.gmMaterialGroup ?? null,
            GM_MATERIAL_SECONDARY: r.gmMaterialSecondary ?? null, GM_MICROWAVE_SAFE: r.gmMicrowaveSafe ?? null,
            GM_MOUNT_TYPE: r.gmMountType ?? null, GM_NET_CONTENT: r.gmNetContent ?? null,
            GM_NET_CONTENT_UOM: r.gmNetContentUom ?? null, GM_NET_WEIGHT_G: r.gmNetWeightG ?? null,
            GM_PACK_QTY: r.gmPackQty ?? null, GM_PATTERN: r.gmPattern ?? null,
            GM_PLAY_PATTERN: r.gmPlayPattern ?? null, GM_PLAYER_COUNT: r.gmPlayerCount ?? null,
            GM_POWER_SOURCE: r.gmPowerSource ?? null, GM_PRICE_TIER: r.gmPriceTier ?? null,
            GM_PRINT_THEME: r.gmPrintTheme ?? null, GM_SEASON: r.gmSeason ?? null,
            GM_SELL_UOM: r.gmSellUom ?? null, GM_SET_CONTENTS: r.gmSetContents ?? null,
            GM_SHELF_LIFE_MONTHS: r.gmShelfLifeMonths ?? null, GM_SKIN_TYPE: r.gmSkinType ?? null,
            GM_SPF: r.gmSpf ?? null, GM_SPORT: r.gmSport ?? null,
            GM_STRAP_TYPE: r.gmStrapType ?? null, GM_SURFACE_FINISH: r.gmSurfaceFinish ?? null,
            GM_TEXTILE_FABRIC: r.gmTextileFabric ?? null, GM_THREAD_COUNT: r.gmThreadCount ?? null,
            GM_USAGE_OCCASION: r.gmUsageOccasion ?? null, GM_VOLTAGE_V: r.gmVoltageV ?? null,
            GM_WARRANTY_MONTHS: r.gmWarrantyMonths ?? null, GM_WATTAGE_W: r.gmWattageW ?? null,
            GM_WEAVE: r.gmWeave ?? null, GM_WHEEL_COUNT: r.gmWheelCount ?? null,
            GM_WIDTH_CM: r.gmWidthCm ?? null, GM_YARN: r.gmYarn ?? null,
        };
    }

    static getGmArticleItems = async (req: Request, res: Response) => {
        const query = req.query as Record<string, string>;
        const page = parseInt(query.page || '1', 10);
        const take = parseInt(query.limit || '50', 10);
        const skip = (page - 1) * take;
        const pathType = query.pathType || 'new';
        const { where } = ApproverController.buildGmArticleDataWhere(query);
        ApproverController.applyGmSubDivScope(where, req.user);
        const orderBy = pathType === 'created'
            ? ({ approvedAt: { sort: 'desc', nulls: 'last' } } as const)
            : ({ createdAt: 'desc' } as const);
        const select = ApproverController.GM_ARTICLE_DATA_SELECT;
        const { rows, total } = ApproverController.isCardGroupBy(query.groupBy)
            ? await ApproverController.findGroupedPage(prisma.gmArticleData, {
                where, select, skip, take, groupBy: query.groupBy,
                dateField: pathType === 'created' ? 'approvedAt' : 'createdAt',
            })
            : await Promise.all([
                prisma.gmArticleData.findMany({ where, skip, take, orderBy, select }),
                prisma.gmArticleData.count({ where }),
            ]).then(([rows, total]) => ({ rows, total }));
        const data = rows.map((r) => ApproverController.gmArticleDataRowToItem(r));
        return res.json({ data, meta: { total, page, limit: take } });
    };

    // Enforce GM user scope: restrict to their assigned sub-divisions.
    private static applyGmSubDivScope(where: any, reqUser: any) {
        if (!ApproverController.isGmSubDivScoped(reqUser) || !reqUser?.subDivision) return;
        const allowedSubDivs = String(reqUser.subDivision)
            .split(',')
            .map((s: string) => s.trim())
            .filter(Boolean);
        if (allowedSubDivs.length > 0 && !where.subDivision) {
            where.AND = [
                ...(Array.isArray(where.AND) ? where.AND : []),
                { subDivision: { in: allowedSubDivs } },
            ];
        }
    }

    // GET /api/approver/gm-articles/export-all — every gm_article_data row matching the list
    // filters (no paging) for the GM Excel download. `ids=a,b` scopes to ticked cards.
    // `withVariants=1` puts each generic's SAP-created variants (gm_variants_article_data)
    // right after it; a variant row inherits the generic's attributes, like the FG export.
    static exportGmArticles = async (req: Request, res: Response) => {
        const query = req.query as Record<string, string>;
        const pathType = query.pathType || 'new';
        const { where } = ApproverController.buildGmArticleDataWhere(query);
        ApproverController.applyGmSubDivScope(where, req.user);
        const idList = String(query.ids || '').split(',').map((s) => s.trim()).filter(Boolean);
        if (idList.length > 0) where.id = { in: idList };

        const rows = await prisma.gmArticleData.findMany({
            where,
            orderBy: pathType === 'created'
                ? ({ approvedAt: { sort: 'desc', nulls: 'last' } } as const)
                : ({ createdAt: 'desc' } as const),
            select: ApproverController.GM_ARTICLE_DATA_SELECT,
        });

        const approverIds = [...new Set(rows.map((r) => r.approvedBy).filter((v): v is number => v != null))];
        const approverNames = new Map(
            (approverIds.length > 0
                ? await prisma.user.findMany({ where: { id: { in: approverIds } }, select: { id: true, name: true } })
                : []
            ).map((u) => [u.id, u.name]),
        );
        const generics = rows.map((r) => ({
            ...ApproverController.gmArticleDataRowToItem(r),
            approvedByName: r.approvedBy != null ? approverNames.get(r.approvedBy) ?? null : null,
            _rowType: 'Generic',
            _parentArticleNumber: '',
        }));

        if (query.withVariants !== '1') return res.json({ data: generics });

        // SAP-created variants only (own article number), chunked to bound the IN clause.
        const variantsByGeneric = new Map<string, any[]>();
        const ids = generics.map((g) => g.id);
        for (let i = 0; i < ids.length; i += 1000) {
            const vs = await prisma.gmVariantArticleData.findMany({
                where: {
                    genericArticleId: { in: ids.slice(i, i + 1000) },
                    variantArticleNumber: { not: null },
                    NOT: { variantArticleNumber: '' },
                },
                orderBy: [{ variantColor: 'asc' }, { variantSize: 'asc' }],
            });
            for (const v of vs) {
                const key = v.genericArticleId as string;
                if (!variantsByGeneric.has(key)) variantsByGeneric.set(key, []);
                variantsByGeneric.get(key)!.push(v);
            }
        }

        const data: any[] = [];
        for (const g of generics) {
            data.push(g);
            for (const v of variantsByGeneric.get(g.id) || []) {
                data.push({
                    ...g,
                    id: v.id,
                    articleNumber: v.variantArticleNumber,
                    variantColor: v.variantColor ?? null,
                    variantSize: v.variantSize ?? null,
                    rate: v.rate != null ? Number(v.rate) : g.rate,
                    mrp: v.mrp != null ? Number(v.mrp) : g.mrp,
                    approvalStatus: v.approvalStatus,
                    sapSyncStatus: v.sapSyncStatus,
                    approvedAt: v.approvedAt?.toISOString() ?? g.approvedAt,
                    createdAt: v.createdAt.toISOString(),
                    _rowType: 'Variant',
                    _parentArticleNumber: g.articleNumber || '',
                });
            }
        }
        return res.json({ data, meta: { total: data.length, generics: generics.length } });
    };

    static getGmArticleById = async (req: Request, res: Response) => {
        const { id } = req.params;
        const row = await prisma.gmArticleData.findUnique({ where: { id } });
        if (!row) return res.status(404).json({ error: 'Item not found' });
        return res.json(ApproverController.gmArticleDataRowToItem(row));
    };

    // ── GM variants (gm_variants_article_data: one row per size × color) ──────

    // Valid sizes for a GM major category, from gm_size_master (ACT and T-ACT rows).
    private static async gmSizesForMajCat(majCat: string): Promise<string[]> {
        if (!majCat.trim()) return [];
        // Raw query: gm_size_master is read the same way in gmSizeMasterController.
        const rows = await prisma.$queryRaw<{ size: string }[]>`
            SELECT size FROM public.gm_size_master
            WHERE UPPER(TRIM(maj_cat)) = UPPER(${majCat.trim()})
            ORDER BY id ASC`;
        const seen = new Set<string>();
        return rows
            .map((r) => r.size.trim())
            .filter((s) => s && !seen.has(s.toUpperCase()) && seen.add(s.toUpperCase()));
    }

    // GET /api/approver/gm-sizes-for-majcat/:majCat
    static getGmSizesForMajCat = async (req: Request, res: Response) => {
        const sizes = await ApproverController.gmSizesForMajCat(req.params.majCat || '');
        return res.json({ majCat: req.params.majCat, sizes, count: sizes.length });
    };

    private static gmVariantRowToItem(r: any) {
        return { ...ApproverController.fabricVariantRowToItem(r), variantSize: r.variantSize ?? null };
    }

    // GET /api/approver/gm-articles/:genericId/variants
    static getGmArticleVariants = async (req: Request, res: Response) => {
        const rows = await prisma.gmVariantArticleData.findMany({
            where: { genericArticleId: req.params.genericId },
            orderBy: [{ variantColor: 'asc' }, { createdAt: 'asc' }],
        });
        return res.json({ data: rows.map((r) => ApproverController.gmVariantRowToItem(r)) });
    };

    // POST /api/approver/gm-articles/:genericId/variants
    // Body: { colors: string[], sizesByColor: { COLOR: string[] }, colorImages: { COLOR: url } }
    // Creates one row per color × size; existing (size, color) pairs are skipped.
    static addGmArticleVariants = async (req: Request, res: Response) => {
        const { genericId } = req.params;
        const { colors, sizesByColor, colorImages } = req.body as {
            colors?: string[];
            sizesByColor?: Record<string, string[]>;
            colorImages?: Record<string, string>;
        };
        const colorList = Array.isArray(colors) ? colors.map((c) => String(c).trim()).filter(Boolean) : [];
        if (colorList.length === 0) return res.status(400).json({ error: 'colors array is required' });

        const parent = await prisma.gmArticleData.findUnique({ where: { id: genericId } });
        if (!parent) return res.status(404).json({ error: 'GM article not found' });

        const allowed = await ApproverController.gmSizesForMajCat(parent.majorCategory || '');
        if (allowed.length === 0) {
            return res.status(422).json({
                error: 'NO_SIZES_FOR_CATEGORY',
                detail: `No sizes are defined for '${parent.majorCategory ?? ''}' in the GM Size Master.`,
            });
        }
        const allowedByUpper = new Map(allowed.map((s) => [s.toUpperCase(), s]));

        const imageByColor: Record<string, string> = {};
        for (const [k, v] of Object.entries(colorImages ?? {})) {
            if (typeof v === 'string' && v.trim()) imageByColor[k.trim().toUpperCase()] = v.trim();
        }
        const missingImg = colorList.filter((c) => !imageByColor[c.toUpperCase()]);
        if (missingImg.length > 0) {
            return res.status(422).json({ error: 'IMAGE_REQUIRED', detail: `An image is required for each color. Missing: ${missingImg.join(', ')}.` });
        }

        // Per-color sizes (default: every allowed size); reject unknown sizes.
        const plan: { color: string; sizes: string[] }[] = [];
        const invalid = new Set<string>();
        for (const color of colorList) {
            const requested = sizesByColor?.[color] ?? sizesByColor?.[color.toUpperCase()];
            const list = Array.isArray(requested) && requested.length > 0 ? requested : allowed;
            const sizes: string[] = [];
            for (const raw of list) {
                const s = allowedByUpper.get(String(raw).trim().toUpperCase());
                if (s) sizes.push(s);
                else invalid.add(String(raw).trim());
            }
            plan.push({ color, sizes: [...new Set(sizes)] });
        }
        if (invalid.size > 0) {
            return res.status(422).json({
                error: 'INVALID_SIZE_FOR_CATEGORY',
                detail: `Size(s) not allowed for '${parent.majorCategory ?? ''}': ${[...invalid].join(', ')}.`,
            });
        }

        const existing = await prisma.gmVariantArticleData.findMany({
            where: { genericArticleId: genericId },
            select: { variantColor: true, variantSize: true },
        });
        const existingPairs = new Set(
            existing.map((e) => `${(e.variantSize ?? '').toUpperCase()}||${(e.variantColor ?? '').toUpperCase()}`),
        );

        const toCreate = plan.flatMap(({ color, sizes }) =>
            sizes
                .filter((size) => !existingPairs.has(`${size.toUpperCase()}||${color.toUpperCase()}`))
                .map((size) => ({ color, size })),
        );
        if (toCreate.length === 0) return res.status(409).json({ error: 'All selected size × color variants already exist' });

        const rows = await prisma.$transaction(
            toCreate.map(({ color, size }) =>
                prisma.gmVariantArticleData.create({
                    data: {
                        genericArticleId:     genericId,
                        genericArticleNumber: parent.gmArticleNumber ?? null,
                        variantColor:         color,
                        variantSize:          size,
                        division:             parent.division ?? null,
                        subDivision:          parent.subDivision ?? null,
                        majorCategory:        parent.majorCategory ?? null,
                        mcDescription:        parent.mcDescription ?? null,
                        vendorName:           parent.vendorName ?? null,
                        vendorCode:           parent.vendorCode ?? null,
                        designNumber:         parent.designNumber ?? null,
                        mrp:                  parent.mrp ?? null,
                        rate:                 parent.rate ?? null,
                        imageUrl:             imageByColor[color.toUpperCase()] ?? parent.imageUrl ?? null,
                        userName:             parent.userName ?? null,
                    },
                }),
            ),
        );
        return res.status(201).json({ count: rows.length, created: rows.map((r) => ApproverController.gmVariantRowToItem(r)) });
    };

    // DELETE /api/approver/gm-article-variant/:id — not allowed once approved.
    static deleteGmArticleVariant = async (req: Request, res: Response) => {
        const existing = await prisma.gmVariantArticleData.findUnique({ where: { id: req.params.id } });
        if (!existing) return res.status(404).json({ error: 'Variant not found' });
        if (existing.approvalStatus === 'APPROVED') return res.status(403).json({ error: 'Cannot delete an approved variant' });
        await prisma.gmVariantArticleData.delete({ where: { id: req.params.id } });
        return res.json({ success: true });
    };

    // Returns ordered description format rows for a given GM major category.
    // maj_cat_nm (e.g. "ST_STATIONARY_SET") is resolved to its archetype_nm
    // ("Stationery") via gm_major_category_details before querying the format table.
    static getGmDescriptionFormat = async (req: Request, res: Response) => {
        const majorCategory = String(req.query.majorCategory ?? '').trim();
        if (!majorCategory) return res.json({ format: [] });

        // Resolve maj_cat_nm → archetype_nm.
        // Use $queryRawUnsafe to avoid pgbouncer parameter-type inference issues;
        // inputs are sanitized to alphanumeric + safe punctuation before interpolation.
        const safeMajCat = majorCategory.replace(/'/g, "''");
        const archetypeRows = await prisma.$queryRawUnsafe<{ archetype_nm: string }[]>(
            `SELECT DISTINCT archetype_nm
             FROM public.gm_major_category_details
             WHERE LOWER(maj_cat_nm) = LOWER('${safeMajCat}')
             LIMIT 1`,
        );
        const archetypeNm = archetypeRows[0]?.archetype_nm ?? majorCategory;
        const safeArchetype = archetypeNm.replace(/'/g, "''");

        const rows = await prisma.$queryRawUnsafe<{ family_code: string; family_name: string; desc_seq: string }[]>(
            `SELECT family_code, family_name, desc_seq
             FROM public.gm_article_description_formate
             WHERE LOWER(archetype_nm) = LOWER('${safeArchetype}')
               AND desc_seq <> '-'
             ORDER BY CAST(desc_seq AS INTEGER)`,
        );

        return res.json({
            format: rows.map(r => ({
                familyCode: r.family_code,
                familyName: r.family_name,
                descSeq:    r.desc_seq,
            })),
        });
    };

    // Allowed client-side keys → Prisma field names for gm_article_data updates
    private static GM_ARTICLE_UPDATE_FIELDS: Record<string, string> = {
        division: 'division', subDivision: 'subDivision', majorCategory: 'majorCategory',
        mcDescription: 'mcDescription', vendorName: 'vendorName', vendorCode: 'vendorCode',
        designNumber: 'designNumber', pptNumber: 'pptNumber',
        mrp: 'mrp', rate: 'rate', segment: 'segment', articleFashionType: 'articleFashionType', buyingType: 'buyingType',
        roughV2: 'roughV2', vdrCost: 'vdrCost', finalCost: 'finalCost',
        imageUrl: 'imageUrl', source: 'source', userName: 'userName',
        gmArticleNumber: 'gmArticleNumber', gmArticleDescription: 'gmArticleDescription',
        fabricArticleDescription: 'gmArticleDescription',  // frontend field alias
        // All 79 GM attribute fields — client sends uppercase family_code, maps to Prisma camelCase
        GM_AGE_GRADE: 'gmAgeGrade', GM_APPLICATOR: 'gmApplicator', GM_BASE_TYPE: 'gmBaseType',
        GM_BATTERY_TYPE: 'gmBatteryType', GM_BPA_FREE: 'gmBpaFree', GM_BPC_FORM: 'gmBpcForm',
        GM_BRAND: 'gmBrand', GM_BRAND_TYPE: 'gmBrandType', GM_CAPACITY_ML: 'gmCapacityMl',
        GM_CARE_INSTRUCTION: 'gmCareInstruction', GM_CERTIFICATION: 'gmCertification',
        GM_CLOSURE_TYPE: 'gmClosureType', GM_COATING: 'gmCoating', GM_COLOUR_FAMILY: 'gmColourFamily',
        GM_COLOUR_SHADE: 'gmColourShade', GM_COMPARTMENT_COUNT: 'gmCompartmentCount',
        GM_COMPOSITION: 'gmComposition', GM_COSMETIC_FINISH: 'gmCosmeticFinish',
        GM_DIAMETER_CM: 'gmDiameterCm', GM_DIM_STANDARD: 'gmDimStandard',
        GM_DISHWASHER_SAFE: 'gmDishwasherSafe', GM_FOLDABLE: 'gmFoldable',
        GM_FOOD_CONTACT_SAFE: 'gmFoodContactSafe', GM_FRAGRANCE_CONC: 'gmFragranceConc',
        GM_FRAGRANCE_FAMILY: 'gmFragranceFamily', GM_FREE_FROM: 'gmFreeFrom',
        GM_FW_HEEL_HT_CM: 'gmFwHeelHtCm', GM_FW_HEEL_TYPE: 'gmFwHeelType', GM_FW_SIZE: 'gmFwSize',
        GM_FW_SOLE: 'gmFwSole', GM_FW_TOE: 'gmFwToe', GM_FW_UPPER: 'gmFwUpper',
        GM_GSM: 'gmGsm', GM_HEAT_RETENTION_HR: 'gmHeatRetentionHr', GM_HEIGHT_CM: 'gmHeightCm',
        GM_INSULATION_TYPE: 'gmInsulationType', GM_KEY_INGREDIENT: 'gmKeyIngredient',
        GM_LEAK_PROOF: 'gmLeakProof', GM_LENGTH_CM: 'gmLengthCm', GM_LICENCE: 'gmLicence',
        GM_LID_TYPE: 'gmLidType', GM_LIFESTAGE: 'gmLifestage', GM_LINING_MATERIAL: 'gmLiningMaterial',
        GM_MANUFACTURER: 'gmManufacturer', GM_MATERIAL: 'gmMaterial',
        GM_MATERIAL_GROUP: 'gmMaterialGroup', GM_MATERIAL_SECONDARY: 'gmMaterialSecondary',
        GM_MICROWAVE_SAFE: 'gmMicrowaveSafe', GM_MOUNT_TYPE: 'gmMountType',
        GM_NET_CONTENT: 'gmNetContent', GM_NET_CONTENT_UOM: 'gmNetContentUom',
        GM_NET_WEIGHT_G: 'gmNetWeightG', GM_PACK_QTY: 'gmPackQty', GM_PATTERN: 'gmPattern',
        GM_PLAY_PATTERN: 'gmPlayPattern', GM_PLAYER_COUNT: 'gmPlayerCount',
        GM_POWER_SOURCE: 'gmPowerSource', GM_PRICE_TIER: 'gmPriceTier',
        GM_PRINT_THEME: 'gmPrintTheme', GM_SEASON: 'gmSeason', GM_SELL_UOM: 'gmSellUom',
        GM_SET_CONTENTS: 'gmSetContents', GM_SHELF_LIFE_MONTHS: 'gmShelfLifeMonths',
        GM_SKIN_TYPE: 'gmSkinType', GM_SPF: 'gmSpf', GM_SPORT: 'gmSport',
        GM_STRAP_TYPE: 'gmStrapType', GM_SURFACE_FINISH: 'gmSurfaceFinish',
        GM_TEXTILE_FABRIC: 'gmTextileFabric', GM_THREAD_COUNT: 'gmThreadCount',
        GM_USAGE_OCCASION: 'gmUsageOccasion', GM_VOLTAGE_V: 'gmVoltageV',
        GM_WARRANTY_MONTHS: 'gmWarrantyMonths', GM_WATTAGE_W: 'gmWattageW',
        GM_WEAVE: 'gmWeave', GM_WHEEL_COUNT: 'gmWheelCount', GM_WIDTH_CM: 'gmWidthCm',
        GM_YARN: 'gmYarn',
    };

    static rejectGmArticles = async (req: Request, res: Response) => {
        const { ids } = req.body as { ids?: string[] };
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: 'No items selected' });
        }
        const result = await prisma.gmArticleData.updateMany({
            where: { id: { in: ids } },
            data: {
                approvalStatus: 'REJECTED',
                sapSyncStatus: 'NOT_SYNCED',
                sapSyncMessage: 'Rejected by approver',
                approvedAt: new Date(),
            },
        });
        return res.json({ success: true, rejected: result.count });
    };

    // ADMIN only, GM Rejected page: REJECTED → PENDING (back to GM New Articles), like FG revert.
    // Works for one id (POST /gm-articles/:id/revert) or many ({ ids }). Non-REJECTED ids are skipped.
    static revertGmRejected = async (req: Request, res: Response) => {
        const ids: string[] = req.params.id ? [req.params.id] : ((req.body as { ids?: string[] })?.ids ?? []);
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: 'No items selected' });
        }
        const revertData = {
            approvalStatus: 'PENDING',
            sapSyncStatus: 'NOT_SYNCED',
            sapSyncMessage: null,
            approvedBy: null,
            approvedAt: null,
        };
        const rejected = await prisma.gmArticleData.findMany({
            where: { id: { in: ids }, approvalStatus: 'REJECTED' },
            select: { id: true },
        });
        const result = await prisma.gmArticleData.updateMany({
            where: { id: { in: ids }, approvalStatus: 'REJECTED' },
            data: revertData,
        });
        void Promise.all(rejected.map(({ id }) => recordArticleHistory(
            'GM', id, req.user, ['approvalStatus'], { approvalStatus: 'REJECTED' }, { approvalStatus: 'PENDING' },
        )));
        if (req.params.id && result.count === 0) {
            return res.status(400).json({ error: 'Only rejected articles can be reverted' });
        }
        // Any variants that were rejected too go back with the generic.
        await prisma.gmVariantArticleData.updateMany({
            where: { genericArticleId: { in: ids }, approvalStatus: 'REJECTED' },
            data: revertData,
        });
        return res.json({ success: true, count: result.count, skipped: ids.length - result.count });
    };

    // GET /approver/gm-articles/:id/history and /approver/fabric-article-data/:id/history (2026-12-24)
    static getGmArticleHistory = async (req: Request, res: Response) =>
        res.json(await getArticleHistory('GM', req.params.id));

    static getFabricArticleHistory = async (req: Request, res: Response) =>
        res.json(await getArticleHistory('FABRIC', req.params.id));

    static updateGmArticleData = async (req: Request, res: Response) => {
        const { id } = req.params;
        const body = req.body as Record<string, unknown>;

        const existing = await prisma.gmArticleData.findUnique({ where: { id } });
        if (!existing) return res.status(404).json({ error: 'Item not found' });

        if (existing.approvalStatus === 'APPROVED') {
            return res.status(403).json({ error: 'Cannot update an approved GM article. It is locked.' });
        }

        const data: Record<string, unknown> = {};
        for (const [clientKey, value] of Object.entries(body)) {
            const dbKey = ApproverController.GM_ARTICLE_UPDATE_FIELDS[clientKey];
            if (!dbKey) continue;
            // Decimal columns: an empty string can't be stored, so it clears the value.
            const isDecimal = ['rate', 'mrp', 'roughV2', 'vdrCost', 'finalCost'].includes(dbKey);
            data[dbKey] = value === undefined || (isDecimal && value === '') ? null : value;
        }
        // A duplicate keeps the division / sub-division / major category of its source (2026-12-22).
        if (existing.isDuplicate) {
            const changed = (['division', 'subDivision', 'majorCategory'] as const)
                .some((f) => f in data && (data[f] ?? '') !== (existing[f] ?? ''));
            if (changed) {
                return res.status(400).json({ error: 'This is a duplicate article. Its division, sub-division and major category cannot be changed.' });
            }
        }
        if (Object.keys(data).length === 0) {
            return res.json(ApproverController.gmArticleDataRowToItem(existing));
        }
        const row = await prisma.gmArticleData.update({ where: { id }, data });
        void recordArticleHistory('GM', id, req.user, Object.keys(data), existing, row);
        return res.json(ApproverController.gmArticleDataRowToItem(row));
    };

    // POST /api/approver/gm-articles/:id/duplicate — GM New page "Duplicate" (2026-12-22).
    // Body: { designNumber, imageUrl? }. PENDING source only, any GM division. Same rules as the
    // FG KIDS duplicate: attributes, vendor and cost copy over; variants and SAP fields don't.
    static duplicateGmArticle = async (req: Request, res: Response) => {
        const designNumber = String(req.body?.designNumber ?? '').trim();
        if (!designNumber) return res.status(400).json({ error: 'Design Number is required to duplicate an article.' });
        if (designNumber.length > 100) return res.status(400).json({ error: 'Design Number can have at most 100 characters.' });

        // Optional new photo, uploaded first via /approver/upload-image — only our own R2 URLs.
        const newImageUrl = typeof req.body?.imageUrl === 'string' ? req.body.imageUrl.trim() : '';
        if (newImageUrl) {
            const base = (process.env.R2_PUBLIC_URL_BASE || '').trim().replace(/\/+$/, '');
            if (!/^https:\/\//i.test(newImageUrl) || (base && !newImageUrl.startsWith(base))) {
                return res.status(400).json({ error: 'The uploaded image URL is not valid. Please upload the image again.' });
            }
        }

        const where: any = { id: req.params.id };
        ApproverController.applyGmSubDivScope(where, req.user);
        const source = await prisma.gmArticleData.findFirst({ where });
        if (!source) return res.status(404).json({ error: 'Article not found' });
        if (source.approvalStatus !== 'PENDING') {
            return res.status(400).json({ error: 'Only a New (pending) article can be duplicated.' });
        }
        // These are locked on the copy, so an empty one could never be filled there.
        const missing = [
            !source.division?.trim() && 'Division',
            !source.subDivision?.trim() && 'Sub-division',
            !source.majorCategory?.trim() && 'Major category',
        ].filter(Boolean);
        if (missing.length > 0) {
            return res.status(400).json({ error: `Fill ${missing.join(', ')} first. They can't be changed on the copy.` });
        }

        const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = source;
        const copy = await prisma.gmArticleData.create({
            data: {
                ...rest,
                designNumber,
                isDuplicate: true,
                // The old back photo doesn't match a new front photo.
                ...(newImageUrl ? { imageUrl: newImageUrl, backImageUrl: null } : {}),
                gmArticleNumber: null,
                flatId: null,
                approvalStatus: 'PENDING',
                approvedAt: null,
                approvedBy: null,
                sapSyncStatus: 'NOT_SYNCED',
                sapSyncMessage: null,
            },
        });
        console.log(`[GmDuplicate] ${copy.id} created from ${source.id}`);
        return res.json({ success: true, id: copy.id });
    };

    // ── GM Created page "Modify" (2026-12-08) ────────────────────────────────
    // Same flow as FG: the page validates here, patches SAP with Z_ART_PATCH_RFC_V69
    // (GM_* characteristics, FASHGRD, NORMT = rate, FREE_CHAR = MRP + VK12, PLGTP =
    // segment), then saves the DB with /gm-articles/:id/modify. A 524 is parked in
    // fg_modify_pending (changes carry _articleType 'GM') and confirmed from SAP later.
    // Vendor, division, sub-division, major category, design number stay locked.
    private static readonly GM_PRICE_ROLES = ['ADMIN', 'APPROVER', 'GM_APPROVER'];

    /** Client keys a GM Modify may save. Price keys need GM_PRICE_ROLES. */
    private static gmModifyKey(clientKey: string): boolean {
        if (/^GM_[A-Z0-9_]+$/.test(clientKey)) return !!ApproverController.GM_ARTICLE_UPDATE_FIELDS[clientKey];
        return ['articleFashionType', 'buyingType', 'rate', 'mrp', 'segment', 'fabricArticleDescription', 'gmArticleDescription'].includes(clientKey);
    }

    /** Shared checks for validate + save. Returns { code, body } to send, or null when fine. */
    private static async gmModifyBlock(
        existing: any, changes: Record<string, unknown>, role: string, opts: { grc: boolean; sapAlready?: string[] },
    ): Promise<{ code: number; body: any } | null> {
        if (existing.approvalStatus !== 'APPROVED' || !existing.gmArticleNumber) {
            return { code: 400, body: { error: 'Only created (approved) GM articles with an article number can be modified.' } };
        }
        const priceKeys = ['rate', 'mrp', 'segment'].filter((f) => changes[f] !== undefined);
        if (priceKeys.length > 0 && !ApproverController.GM_PRICE_ROLES.includes(role)) {
            return { code: 403, body: { error: 'Only an admin, approver or GM approver can change RATE / MRP / SEGMENT of a created GM article.' } };
        }
        if (changes.segment !== undefined && changes.segment !== null && String(changes.segment).trim() !== ''
            && !['E', 'V', 'P', 'SP'].includes(String(changes.segment).trim())) {
            return { code: 400, body: { error: 'SEGMENT must be E, V, P or SP.' } };
        }
        for (const f of ['rate', 'mrp']) {
            if (changes[f] === undefined) continue;
            const n = parseNumericValue(changes[f]);
            if (n == null || !(Number(n) > 0)) {
                return { code: 400, body: { error: `${f === 'rate' ? 'COST / RATE' : 'MRP'} must be a number greater than 0.` } };
            }
        }
        const waiting = await prisma.fgModifyPending.findFirst({ where: { flatId: existing.id, status: 'PENDING' } });
        if (waiting) {
            const at = new Date(waiting.createdAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' });
            return { code: 409, body: { error: `SAP is still processing an earlier change to this article (sent at ${at}). Wait until it is confirmed — up to 30 minutes.` } };
        }
        // RATE / MRP lock (2026-12-01 GRC, 2026-12-09 PO Wise rule): an MRP SAP already has is
        // not a change (FREE_CHAR left out — each write adds a VKP0 set); otherwise GRC (SAP
        // EKBE + v2srm), stock, open Pre-PO, open SAP PO block it. Read right before the page
        // calls the RFC; fail closed.
        if (opts.grc) {
            const art = String(existing.gmArticleNumber);
            const num = (v: unknown) => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : NaN; };
            const changed = ['rate', 'mrp'].filter((f) => changes[f] !== undefined && num(changes[f]) !== num(existing[f]));
            if (changed.includes('mrp')) {
                try {
                    const sapMrp = await sapMrpOf(art);
                    if (sapMrp != null && sapMrp === num(changes.mrp)) {
                        opts.sapAlready?.push('FREE_CHAR');
                        changed.splice(changed.indexOf('mrp'), 1);
                    }
                } catch (err: any) {
                    console.error(`[MODIFY_LOCK] SAP MRP read failed for GM ${art}:`, err?.message);
                    return { code: 409, body: { error: 'Could not read SAP right now, so COST / MRP cannot be changed. Try again in a minute.' } };
                }
            }
            if (changed.length > 0) {
                const msg = await modifyLockBeforeSap(art, 'Cost and MRP');
                if (msg) return { code: 409, body: { error: msg, grcLocked: true } };
            }
        }
        return null;
    }

    /** POST /approver/gm-articles/:id/validate-modify — run before the page calls SAP. */
    static validateGmModify = async (req: Request, res: Response) => {
        const changes = req.body?.changes;
        if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
            return res.status(400).json({ error: 'changes object is required' });
        }
        const existing = await prisma.gmArticleData.findUnique({ where: { id: req.params.id } });
        if (!existing) return res.status(404).json({ error: 'Item not found' });
        const sapAlready: string[] = [];
        const block = await ApproverController.gmModifyBlock(existing, changes, String(req.user?.role || ''), { grc: true, sapAlready });
        if (block) return res.status(block.code).json(block.body);

        // GM grid: a value typed for a family that has grid values must be one of them.
        const majCat = String(existing.majorCategory ?? '').trim();
        const attrChanges = Object.entries(changes as Record<string, unknown>)
            .filter(([k, v]) => /^GM_/.test(k) && v != null && String(v).trim() !== '');
        if (majCat && attrChanges.length > 0) {
            const rows = await prisma.$queryRaw<{ family_code: string; grid_val: string | null }[]>`
                SELECT family_code, grid_val FROM public.gm_major_category_grid_values
                WHERE UPPER(TRIM(maj_cat_nm)) = UPPER(${majCat}) AND COALESCE(status, 'ACT') = 'ACT'`;
            const allowed = new Map<string, Set<string>>();
            for (const r of rows) {
                const v = String(r.grid_val ?? '').trim().toUpperCase();
                if (!v) continue;
                if (!allowed.has(r.family_code)) allowed.set(r.family_code, new Set());
                allowed.get(r.family_code)!.add(v);
            }
            const details = attrChanges
                .filter(([k, v]) => allowed.has(k) && !allowed.get(k)!.has(String(v).trim().toUpperCase()))
                .map(([k, v]) => ({ field: k, message: `${k} = "${String(v)}" is not in the GM grid for ${majCat}` }));
            if (details.length > 0) {
                return res.status(422).json({ error: 'One or more attribute values are not allowed per the GM grid.', details });
            }
        }
        // sapAlready: SAP already holds these values — the page leaves them out of V69.
        return res.json({ valid: true, sapAlready });
    };

    /** POST /approver/gm-articles/:id/modify — DB save after SAP was patched (or confirmed). */
    static modifyGmArticle = async (req: Request, res: Response) => {
        const { id } = req.params;
        const changes = req.body?.changes as Record<string, unknown> | undefined;
        if (!changes || typeof changes !== 'object' || Array.isArray(changes) || Object.keys(changes).length === 0) {
            return res.status(400).json({ error: 'No changes provided' });
        }
        const existing = await prisma.gmArticleData.findUnique({ where: { id } });
        if (!existing) return res.status(404).json({ error: 'Item not found' });
        // No pending / GRC re-check here: SAP is already patched when this runs
        // (also called by the modify-pending worker once SAP confirmed).
        if (existing.approvalStatus !== 'APPROVED' || !existing.gmArticleNumber) {
            return res.status(400).json({ error: 'Only created (approved) GM articles with an article number can be modified.' });
        }
        const role = String(req.user?.role || '');
        const data: Record<string, unknown> = {};
        for (const [clientKey, value] of Object.entries(changes)) {
            if (!ApproverController.gmModifyKey(clientKey)) continue; // vendor, division, … stay locked
            if (['rate', 'mrp', 'segment'].includes(clientKey) && !ApproverController.GM_PRICE_ROLES.includes(role)) {
                return res.status(403).json({ error: 'Only an admin, approver or GM approver can change RATE / MRP / SEGMENT of a created GM article.' });
            }
            const dbKey = ApproverController.GM_ARTICLE_UPDATE_FIELDS[clientKey];
            if (!dbKey) continue;
            if (clientKey === 'rate' || clientKey === 'mrp') {
                data[dbKey] = value === '' || value == null ? null : parseNumericValue(value);
            } else {
                data[dbKey] = value === undefined || value === '' ? null : String(value);
            }
        }
        if (Object.keys(data).length === 0) {
            return res.status(400).json({ error: 'Only GM attributes, fashion type, buying type, cost, MRP and segment can be modified on a created GM article.' });
        }
        const row = await prisma.gmArticleData.update({ where: { id }, data });
        void recordArticleHistory('GM', id, req.user, Object.keys(data), existing, row);
        // Variants carry the generic's price (SAP's FREE_CHAR already rewrote their VK12).
        const variantPrice: Record<string, unknown> = {};
        if (data.rate !== undefined) variantPrice.rate = data.rate;
        if (data.mrp !== undefined) variantPrice.mrp = data.mrp;
        if (Object.keys(variantPrice).length > 0) {
            await prisma.gmVariantArticleData.updateMany({ where: { genericArticleId: id }, data: variantPrice })
                .catch((err: any) => console.error('[gm-modify] variant price sync failed:', err?.message));
        }
        console.log(`[gm-modify] ${existing.gmArticleNumber} by ${req.user?.email ?? '?'}: ${Object.keys(data).join(', ')}`);
        return res.json(ApproverController.gmArticleDataRowToItem(row));
    };

    /** POST /approver/gm-articles/:id/modify-pending — park a timed-out GM Modify. */
    static createGmModifyPending = async (req: Request, res: Response) => {
        const { id } = req.params;
        const changes = req.body?.changes;
        const sapChanges = parseIvChanges(String(req.body?.ivChanges ?? ''));
        if (!changes || typeof changes !== 'object' || Array.isArray(changes) || Object.keys(changes).length === 0) {
            return res.status(400).json({ error: 'changes object is required' });
        }
        if (Object.keys(sapChanges).length === 0) return res.status(400).json({ error: 'ivChanges is required' });
        if (['rate', 'mrp', 'segment'].some((f) => changes[f] !== undefined)
            && !ApproverController.GM_PRICE_ROLES.includes(String(req.user?.role || ''))) {
            return res.status(403).json({ error: 'Only an admin, approver or GM approver can change RATE / MRP / SEGMENT of a created GM article.' });
        }
        const item = await prisma.gmArticleData.findUnique({ where: { id }, select: { gmArticleNumber: true } });
        if (!item?.gmArticleNumber) return res.status(404).json({ error: 'Article not found or has no SAP number' });
        const open = await prisma.fgModifyPending.findFirst({ where: { flatId: id, status: 'PENDING' } });
        if (open) return res.status(409).json({ error: 'A change for this article is already waiting for SAP.', pending: open });
        const u = req.user;
        const row = await prisma.fgModifyPending.create({
            data: {
                flatId: id,
                articleNumber: String(item.gmArticleNumber),
                env: 'prod',
                changes: { ...changes, _articleType: 'GM' },
                sapChanges,
                createdBy: u?.id ?? null,
                createdByUser: u ? { id: u.id, email: u.email, name: u.name, role: u.role, division: u.division ?? null, subDivision: u.subDivision ?? null } : Prisma.DbNull,
                message: 'SAP is still processing. Checking after 10 minutes.',
            },
        });
        console.log(`[MODIFY_PENDING] GM ${item.gmArticleNumber}: parked ${Object.keys(sapChanges).join(',')} by ${u?.email ?? 'unknown'}`);
        return res.status(202).json(row);
    };

    /** GET /approver/gm-articles/:id/grc — fast GRC state from v2srm article_last_grc (greying out only). */
    static getGmGrcLock = async (req: Request, res: Response) => {
        const item = await prisma.gmArticleData.findUnique({ where: { id: req.params.id }, select: { gmArticleNumber: true } });
        const art = item?.gmArticleNumber;
        if (!art) return res.json({ locked: false });
        try {
            const srm = await articleLockFromSrm(String(art));
            const msg = modifyLockMessage(String(art), null, srm, 'Cost and MRP');
            return res.json(msg ? { locked: true, date: srm.grc_date, message: msg } : { locked: false });
        } catch (err: any) {
            console.warn(`[MODIFY_LOCK] v2srm read failed for GM ${art}:`, err?.message);
            return res.json({ locked: false, unknown: true });
        }
    };

    // FAB card attribute → precise_fabric_article_data column, for ?byAttrs=1 searches.
    private static readonly FABRIC_ATTR_COLUMNS = [
        'mFabDiv', 'mYarn', 'mFabMainMvgr1', 'mFabMainMvgr2', 'mConstruction', 'mOunz', 'mWidth',
        'mWeave01', 'mWeave02', 'mCount', 'mComposition', 'mFinish', 'mGsm', 'mLycra',
    ] as const;

    static async searchFabricArticleData(req: Request, res: Response) {
        const q = String(req.query.q ?? '').trim();
        // byAttrs=1: rows whose columns exactly equal every FAB card value sent. A param sent
        // empty (card row shown but blank) matches only a NULL / '' column; params not sent are ignored.
        const byAttrs = req.query.byAttrs === '1';
        const attrConds: Record<string, unknown>[] = [];
        if (byAttrs) {
            let anyValue = false;
            for (const col of ApproverController.FABRIC_ATTR_COLUMNS) {
                if (req.query[col] === undefined) continue;
                const v = String(req.query[col] ?? '').trim();
                if (v) {
                    anyValue = true;
                    attrConds.push({ [col]: { equals: v, mode: 'insensitive' } });
                } else {
                    attrConds.push({ OR: [{ [col]: null }, { [col]: '' }] });
                }
            }
            if (!anyValue) return res.json({ results: [], attributeFallbackRate: null });
        } else if (!q) {
            return res.json({ results: [], attributeFallbackRate: null });
        }

        // fabVdr = the FG card's M_FAB_VDR. NON-NOMINATED and STYLE-NOMINATED (2026-12-18) search the Fabric Article › FG Created
        // rows (fabric_article_type 'FG'); NOMINATED or not sent searches the Fabric Article › Created
        // rows ('Fabric Article' from SRM + 'UPLOADER'). Always APPROVED only.
        const fabVdr = String(req.query.fabVdr ?? '').trim().toUpperCase();
        const fgFabricList = fabVdr === 'NON-NOMINATED' || fabVdr === 'STYLE-NOMINATED';
        const typeFilter = fgFabricList
            ? 'FG'
            : { in: ['Fabric Article', 'UPLOADER'] };
        const fabSelect = {
            fabricArticleNumber: true,
            fabricArticleDescription: true,
            fabricRate: true,
            mFabDiv: true,
            mYarn: true,
            mFabMainMvgr1: true,
            mFabMainMvgr2: true,
            mConstruction: true,
            mOunz: true,
            mWidth: true,
            mWeave01: true,
            mWeave02: true,
            mCount: true,
            mComposition: true,
            mFinish: true,
            mGsm: true,
            mLycra: true,
            fabricArticleType: true,
        } as const;

        // exactNo=1: the FG card's typed FABRIC ARTICLE NO. (Enter) — that exact number, APPROVED,
        // from any fabric list (a number is unique; the M_FAB_VDR list only orders the matches),
        // so the whole FAB grid fills just like picking it from the dropdown (2026-12-17).
        if (req.query.exactNo === '1' && q) {
            const rows = await prisma.fabricArticleData.findMany({
                where: { fabricArticleNumber: q, approvalStatus: 'APPROVED' },
                select: fabSelect,
                orderBy: { updatedAt: 'desc' },
                take: 10,
            });
            const preferred = fgFabricList ? ['FG'] : ['Fabric Article', 'UPLOADER'];
            rows.sort((a, b) => Number(!preferred.includes(String(a.fabricArticleType)))
                              - Number(!preferred.includes(String(b.fabricArticleType))));
            return res.json({
                results: rows.slice(0, 1).map(({ fabricArticleType: _t, ...r }) => ({
                    ...r,
                    fabricArticleNumber: r.fabricArticleNumber ? String(r.fabricArticleNumber) : null,
                    fabricRate: r.fabricRate ? Number(r.fabricRate) : null,
                })),
                attributeFallbackRate: null,
            });
        }

        const descResults = await prisma.fabricArticleData.findMany({
            where: {
                fabricArticleType: typeFilter,
                approvalStatus: 'APPROVED',
                ...(byAttrs ? { AND: attrConds } : {
                    OR: [
                        { fabricArticleDescription: { contains: q, mode: 'insensitive' } },
                        ...(/^\d+$/.test(q) ? [{ fabricArticleNumber: { startsWith: q } }] : []),
                    ],
                }),
            },
            select: fabSelect,
            take: 15,
            orderBy: { fabricArticleNumber: 'asc' },
        });

        const results = descResults.map(({ fabricArticleType: _t, ...r }) => ({
            ...r,
            fabricArticleNumber: r.fabricArticleNumber ? String(r.fabricArticleNumber) : null,
            fabricRate: r.fabricRate ? Number(r.fabricRate) : null,
        }));

        if (results.length > 0 || byAttrs) return res.json({ results, attributeFallbackRate: null });

        // Attribute-based fallback — exact match on 8 fabric attributes
        const mFabDiv      = String(req.query.mFabDiv      ?? '').trim() || undefined;
        const mYarn        = String(req.query.mYarn        ?? '').trim() || undefined;
        const mFabMainMvgr1 = String(req.query.mFabMainMvgr1 ?? '').trim() || undefined;
        const mConstruction = String(req.query.mConstruction ?? '').trim() || undefined;
        const mWidth       = String(req.query.mWidth       ?? '').trim() || undefined;
        const mWeave01     = String(req.query.mWeave01     ?? '').trim() || undefined;
        const mComposition = String(req.query.mComposition ?? '').trim() || undefined;
        const mLycra       = String(req.query.mLycra       ?? '').trim() || undefined;

        const attrWhere: Record<string, unknown> = {};
        if (mFabDiv)       attrWhere.mFabDiv       = mFabDiv;
        if (mYarn)         attrWhere.mYarn          = mYarn;
        if (mFabMainMvgr1) attrWhere.mFabMainMvgr1  = mFabMainMvgr1;
        if (mConstruction) attrWhere.mConstruction  = mConstruction;
        if (mWidth)        attrWhere.mWidth         = mWidth;
        if (mWeave01)      attrWhere.mWeave01       = mWeave01;
        if (mComposition)  attrWhere.mComposition   = mComposition;
        if (mLycra)        attrWhere.mLycra         = mLycra;

        let attributeFallbackRate: number | null = null;
        if (Object.keys(attrWhere).length > 0) {
            const attrMatches = await prisma.preciseFabricArticleData.findMany({
                where: attrWhere,
                select: { fabricRate: true },
                orderBy: { fabricRate: 'asc' },
                take: 1,
            });
            if (attrMatches.length > 0 && attrMatches[0].fabricRate != null) {
                attributeFallbackRate = Number(attrMatches[0].fabricRate);
            }
        }

        return res.json({ results: [], attributeFallbackRate });
    }

    // FG FAB card: fabric vendor + vendor design number for a FABRIC ARTICLE NO. (2026-12-17).
    // Same rule as the DB trigger that stores them on the FG (public.resolve_fabric_vendor, see
    // prisma/migrations/20261217_flat_fabric_vendor.sql), so the card shows what gets saved.
    // GET /approver/fabric-vendor?fabricArticleNumber=&fabVdr=&vendorName=&vendorCode=
    static async getFabricVendor(req: Request, res: Response) {
        const p = (k: string) => {
            const v = String(req.query[k] ?? '').trim();
            return v ? v.slice(0, 200) : null;
        };
        try {
            const rows = await prisma.$queryRawUnsafe<{ vendor_name: string | null; vendor_code: string | null; design_no: string | null; source: string }[]>(
                `select vendor_name, vendor_code, design_no, source from public.resolve_fabric_vendor($1, $2, $3, $4)`,
                p('fabricArticleNumber'), p('fabVdr'), p('vendorName'), p('vendorCode'));
            const r = rows[0];
            return res.json({
                vendorName: r?.vendor_name ?? null,
                vendorCode: r?.vendor_code ?? null,
                designNo:   r?.design_no ?? null,
                source:     r?.source ?? 'none',
            });
        } catch (err: any) {
            // Function not created yet (migration not applied): the card just shows "—".
            if (/resolve_fabric_vendor/.test(String(err?.message))) {
                return res.json({ vendorName: null, vendorCode: null, designNo: null, source: 'unavailable' });
            }
            return res.status(500).json({ error: err?.message ?? 'Fabric vendor lookup failed' });
        }
    }

    // Rough-V2 rate lookup — exact match on 5 fabric attributes in precise_fabric_article_data,
    // returns the lowest fabric_rate among matches (or null if no match).
    static async getRoughV2Rate(req: Request, res: Response) {
        const mYarn        = String(req.query.mYarn        ?? '').trim() || undefined;
        const mFabDiv      = String(req.query.mFabDiv      ?? '').trim() || undefined;
        const mFabMainMvgr1 = String(req.query.mFabMainMvgr1 ?? '').trim() || undefined;
        const mWeave01     = String(req.query.mWeave01     ?? '').trim() || undefined;
        const mLycra       = String(req.query.mLycra       ?? '').trim() || undefined;

        const where: Record<string, unknown> = {};
        if (mYarn)         where.mYarn         = mYarn;
        if (mFabDiv)       where.mFabDiv       = mFabDiv;
        if (mFabMainMvgr1) where.mFabMainMvgr1 = mFabMainMvgr1;
        if (mWeave01)      where.mWeave01      = mWeave01;
        if (mLycra)        where.mLycra        = mLycra;

        if (Object.keys(where).length === 0) return res.json({ rate: null });

        const match = await prisma.preciseFabricArticleData.findFirst({
            where,
            select: { fabricRate: true },
            orderBy: { fabricRate: 'asc' },
        });

        const rate = match?.fabricRate != null ? Number(match.fabricRate) : null;
        return res.json({ rate });
    }

    // Body Article No. search (Body & Construction card) — backed by body_article_data,
    // the admin-managed master table (see Admin.tsx "Body Article Data" upload card).
    // Partial queries return up to 10 matches; an exact Body Article Number match (if any)
    // is always included, even if it would otherwise fall outside the top 10.
    // Scoped to the current article's major category when ?majorCategory= is passed — the
    // detail page already knows it (shown in "Category" under Article Information), so results
    // never leak body articles belonging to a different major category.
    static async searchBodyArticleData(req: Request, res: Response) {
        const q = String(req.query.q ?? '').trim();
        if (!q) return res.json({ results: [] });
        const majorCategory = String(req.query.majorCategory ?? '').trim();

        type BodyRow = {
            body_article_number: string | null;
            body_article_description: string | null;
            m_collar_type: string | null; m_collar_style: string | null;
            m_neck_type: string | null; m_neck_style: string | null;
            m_placket: string | null; m_blt_type: string | null; m_blt_style: string | null;
            m_sleeves_main_style: string | null; m_sleeve_fold: string | null; m_btm_fold: string | null;
            m_no_of_pocket: string | null; m_pocket: string | null; m_extra_pocket: string | null;
            m_fit: string | null; m_body_style: string | null; m_length: string | null; m_set: string | null;
            cmtp_cost: string | null; cmp_cost: string | null; fab_cons: string | null; width: string | null;
        };

        const mcFilter = majorCategory
            ? Prisma.sql`AND TRIM(LOWER(b.major_category)) = TRIM(LOWER(${majorCategory}))`
            : Prisma.empty;

        const rows = await prisma.$queryRaw<BodyRow[]>`
            SELECT DISTINCT ON (b.body_article_number)
                b.body_article_number,
                b.body_article_description,
                b.m_collar_type, b.m_collar_style,
                b.m_neck_type, b.m_neck_style,
                b.m_placket, b.m_blt_type, b.m_blt_style,
                b.m_sleeves_main_style, b.m_sleeve_fold, b.m_btm_fold,
                b.m_no_of_pocket, b.m_pocket, b.m_extra_pocket,
                b.m_fit, b.m_body_style, b.m_length, b.m_set,
                b.cmtp_cost::text, b.cmp_cost::text, b.fab_cons::text, b.width::text
            FROM body_article_data b
            WHERE b.body_article_number IS NOT NULL
              AND TRIM(b.body_article_number) <> ''
              AND (
                LOWER(b.body_article_number) LIKE LOWER(${'%' + q + '%'})
                OR LOWER(COALESCE(b.body_article_description, '')) LIKE LOWER(${'%' + q + '%'})
              )
              ${mcFilter}
            ORDER BY b.body_article_number
            LIMIT 10
        `;

        const results = rows.map((r) => ({
            bodyArticleNumber:      r.body_article_number,
            bodyArticleDescription: r.body_article_description,
            mCollarType:  r.m_collar_type,  mCollarStyle: r.m_collar_style,
            mNeckType:    r.m_neck_type,    mNeckStyle:   r.m_neck_style,
            mPlacket:     r.m_placket,      mBltType:     r.m_blt_type,     mBltStyle: r.m_blt_style,
            mSleevesMainStyle: r.m_sleeves_main_style, mSleeveFold: r.m_sleeve_fold, mBtmFold: r.m_btm_fold,
            mNoOfPocket:  r.m_no_of_pocket, mPocket:      r.m_pocket,       mExtraPocket: r.m_extra_pocket,
            mFit:         r.m_fit,          mBodyStyle:   r.m_body_style,   mLength: r.m_length, mSet: r.m_set,
            width:        r.width      != null ? Number(r.width)      : null,
        }));

        return res.json({ results });
    }

    // Returns the fabric consumption for a given major category + fabric width from
    // precise_body_article_consumption. Width columns are named width15, width66, etc.
    // Uses the width's own column; if that is empty (or the width has no column), the nearest
    // EARLIER (narrower) column with a value — 48 → 46 → 44 … — and only if none, the nearest later one.
    static getPreciseConsumptionByWidth = async (req: Request, res: Response) => {
        const majorCategory          = String(req.query.majorCategory          ?? '').trim();
        const fabWidthRaw            = String(req.query.fabWidth               ?? '').trim().replace(/"/g, '');
        const microBodyArticleNumber = String(req.query.microBodyArticleNumber ?? '').trim();
        if (!majorCategory || !fabWidthRaw) return res.json({ consumption: null });
        const fabWidthNum = Math.round(parseFloat(fabWidthRaw));
        if (isNaN(fabWidthNum)) return res.json({ consumption: null });

        const where: Record<string, unknown> = {
            majorCategory: { equals: majorCategory, mode: 'insensitive' },
        };
        if (microBodyArticleNumber) {
            where['microBodyArticleNumber'] = { equals: microBodyArticleNumber, mode: 'insensitive' };
        }
        const row = await prisma.preciseBodyArticleConsumption.findFirst({ where } as any);
        if (!row) return res.json({ consumption: null });

        // Width columns in ascending order.
        const WIDTHS = [
            15, 16, 17, 18, 19, 42, 43, 44, 46, 48, 50,
            53, 54, 55, 56, 57, 58, 59, 60, 61, 62, 63, 64, 65, 66, 67, 68,
            69, 70, 71, 72, 73, 74, 76, 78, 82, 92, 94, 96,
        ];
        const valueAt = (w: number): number | null => {
            const v = row[`width${w}` as keyof typeof row];
            return v != null ? Number(v) : null;
        };
        // exact=1 (Rough Consumption card): the width's own column only — the caller falls back
        // to body_fabric_consumption when it's empty.
        if (String(req.query.exact ?? '') === '1') {
            const v = WIDTHS.includes(fabWidthNum) ? valueAt(fabWidthNum) : null;
            return res.json({ consumption: v, widthUsed: v != null ? fabWidthNum : null });
        }
        // Own column, then earlier (narrower) columns, nearest first.
        for (const w of WIDTHS.filter((w) => w <= fabWidthNum).reverse()) {
            const v = valueAt(w);
            if (v != null) return res.json({ consumption: v, widthUsed: w });
        }
        // Nothing at or below this width — nearest later column instead.
        for (const w of WIDTHS.filter((w) => w > fabWidthNum)) {
            const v = valueAt(w);
            if (v != null) return res.json({ consumption: v, widthUsed: w });
        }
        return res.json({ consumption: null });
    };

    // basic_trim_master lookup — returns bt_1 / bt_2 for a given attribute_name + type combination.
    // Used by the B TRIM card to auto-fill AUTO-BGT and ROUGH-V2 when a spec value is selected.
    // Without `type`, returns every type for the attribute in one call: { found, rows: [{ type, bt1, bt2 }] }
    // (used for the OTHER ACC rows, attribute "OTHER BASIC TRIM").
    static getBasicTrimMasterLookup = async (req: Request, res: Response) => {
        const attributeName = String(req.query.attributeName ?? '').trim();
        const type          = String(req.query.type          ?? '').trim();
        if (attributeName && !type) {
            const rows = await prisma.$queryRaw<{ type: string; bt_1: string | null; bt_2: string | null }[]>`
                SELECT type, bt_1, bt_2
                FROM basic_trim_master
                WHERE TRIM(LOWER(attribute_name)) = TRIM(LOWER(${attributeName}))
                ORDER BY type
            `;
            return res.json({
                found: rows.length > 0,
                rows: rows.map((r) => ({
                    type: r.type,
                    bt1: r.bt_1 != null ? Number(r.bt_1) : null,
                    bt2: r.bt_2 != null ? Number(r.bt_2) : null,
                })),
            });
        }
        if (!attributeName || !type) return res.json({ found: false, bt1: null, bt2: null });

        const row = await prisma.$queryRaw<{ bt_1: string | null; bt_2: string | null }[]>`
            SELECT bt_1, bt_2
            FROM basic_trim_master
            WHERE TRIM(LOWER(attribute_name)) = TRIM(LOWER(${attributeName}))
              AND TRIM(LOWER(type))           = TRIM(LOWER(${type}))
            LIMIT 1
        `;

        if (!row.length) return res.json({ found: false, bt1: null, bt2: null });
        return res.json({
            found: true,
            bt1: row[0].bt_1 != null ? Number(row[0].bt_1) : null,
            bt2: row[0].bt_2 != null ? Number(row[0].bt_2) : null,
        });
    };

    // CMP cost data for a body article — returns SAM/cost fields from precise_body_article_consumption
    // by microBodyArticleNumber for use in the CMP COST card ACT column auto-fill.
    static getPreciseBodyArticleCmpData = async (req: Request, res: Response) => {
        const microBodyArticleNumber = String(req.query.microBodyArticleNumber ?? '').trim();
        if (!microBodyArticleNumber) return res.status(400).json({ error: 'microBodyArticleNumber required' });

        const row = await prisma.preciseBodyArticleConsumption.findFirst({
            where: { microBodyArticleNumber: { equals: microBodyArticleNumber, mode: 'insensitive' } } as any,
            select: { cuttingValue: true, stitchingSam: true, samVal: true, ironingSam: true, finishingSam: true },
        });

        if (!row) return res.json({ found: false });

        return res.json({
            found: true,
            cuttingValue:  row.cuttingValue  != null ? Number(row.cuttingValue)  : null,
            stitchingSam:  row.stitchingSam  != null ? Number(row.stitchingSam)  : null,
            samVal:        row.samVal        != null ? Number(row.samVal)        : null,
            ironingSam:    row.ironingSam    != null ? Number(row.ironingSam)    : null,
            finishingSam:  row.finishingSam  != null ? Number(row.finishingSam)  : null,
        });
    };

    // Smart body article search — filters precise_body_article_consumption by major category
    // and active grid attributes from body_article_description_formate, returns matching rows.
    static async searchPreciseBodyArticle(req: Request, res: Response) {
        const majorCategory = String(req.query.majorCategory ?? '').trim();
        if (!majorCategory) return res.json({ results: [] });

        const ATTR_COLS = [
            'm_neck_type', 'm_neck_style', 'm_collar_type', 'm_collar_style',
            'm_placket', 'm_blt_type', 'm_blt_style',
            'm_sleeves_main_style', 'm_sleeve_fold', 'm_btm_fold',
            'm_pocket', 'm_no_of_pocket', 'm_extra_pocket',
            'm_fit', 'body_style', 'm_length',
        ];

        const activeRows = await prisma.$queryRaw<{ attributes_maj_cat: string }[]>`
            SELECT attributes_maj_cat FROM body_article_description_formate
            WHERE TRIM(LOWER(fg_maj_cat)) = TRIM(LOWER(${majorCategory}))
              AND fr_grid_status = 'ACT'
        `;
        const activeAttrs = new Set(activeRows.map((r) => r.attributes_maj_cat.toLowerCase().trim()));

        // Optional text filter on article number (used by NO. field smart search)
        const q = String(req.query.q ?? '').trim();

        // Attribute columns come back too, so picking a result also fills the BODY card (2026-12-01).
        let sql = `SELECT DISTINCT ON (micro_body_article_number) macro_body_description, micro_body_article_number,
                   ${ATTR_COLS.join(', ')}
                   FROM precise_body_article_consumption
                   WHERE TRIM(LOWER(major_category)) = TRIM(LOWER($1))`;
        const params: (string)[] = [majorCategory];
        let idx = 2;

        if (q) {
            sql += ` AND LOWER(COALESCE(micro_body_article_number, '')) LIKE LOWER($${idx})`;
            params.push(`%${q}%`);
            idx++;
        }

        for (const col of ATTR_COLS) {
            if (!activeAttrs.has(col)) continue;
            const val = String(req.query[col] ?? '').trim();
            if (!val) continue;
            // '-' = the article has no value for this attribute → match rows where it's empty too.
            if (/^-+$/.test(val)) {
                sql += ` AND TRIM(COALESCE(${col}, '')) IN ('', '-')`;
                continue;
            }
            sql += ` AND TRIM(LOWER(COALESCE(${col}, ''))) = TRIM(LOWER($${idx}))`;
            params.push(val);
            idx++;
        }

        // DISTINCT ON requires the distinct column first in ORDER BY
        sql += ' ORDER BY micro_body_article_number, macro_body_description LIMIT 50';

        const rows = await prisma.$queryRawUnsafe<Array<{
            macro_body_description: string | null;
            micro_body_article_number: string | null;
        } & Record<string, string | null>>>(sql, ...params);

        return res.json({
            results: rows.map((r) => ({
                macroBodyDescription:   r.macro_body_description,
                microBodyArticleNumber: r.micro_body_article_number,
                // keyed by column name (m_collar_type, body_style …); null = no value
                attributes: Object.fromEntries(ATTR_COLS.map((c) => [c, r[c] ?? null])),
            })),
        });
    }

    static getBodyFabricConsumption = async (req: Request, res: Response) => {
        const majorCategory = String(req.query.majorCategory ?? '').trim();
        if (!majorCategory) return res.json([]);
        const rows = await prisma.bodyFabricConsumption.findMany({
            where: { majorCategory: { equals: majorCategory, mode: 'insensitive' } },
            select: { fabWidth: true, fabConsumption: true },
            orderBy: { fabWidth: 'asc' },
        });
        return res.json(rows.map((r) => ({
            fabWidth:       r.fabWidth       != null ? Number(r.fabWidth)       : null,
            fabConsumption: r.fabConsumption != null ? Number(r.fabConsumption) : null,
        })));
    };

    // Returns fab_consumption for a specific major_category + fab_width combination.
    // fab_width is matched by rounding the queried value to 2 decimal places.
    static getBodyFabricConsumptionByWidth = async (req: Request, res: Response) => {
        const majorCategory = String(req.query.majorCategory ?? '').trim();
        const fabWidthRaw   = String(req.query.fabWidth   ?? '').trim().replace(/"/g, '');
        if (!majorCategory || !fabWidthRaw) return res.json({ fabConsumption: null });
        const fabWidthNum = parseFloat(fabWidthRaw);
        if (isNaN(fabWidthNum)) return res.json({ fabConsumption: null });
        const row = await prisma.bodyFabricConsumption.findFirst({
            where: {
                majorCategory: { equals: majorCategory, mode: 'insensitive' },
                fabWidth:      { equals: fabWidthNum },
            },
            select: { fabConsumption: true },
        });
        return res.json({ fabConsumption: row?.fabConsumption != null ? Number(row.fabConsumption) : null });
    };

    // Returns GSM for a major category from body_fabric_consumption (gsm is
    // stored once per major category, duplicated across its fab_width rows —
    // any non-null match is the value). Used to auto-fill Fabric Article
    // Data's GSM field on the New FG Article page.
    static getFabricGsmByMajorCategory = async (req: Request, res: Response) => {
        const majorCategory = String(req.query.majorCategory ?? '').trim();
        if (!majorCategory) return res.json({ gsm: null });
        const row = await prisma.bodyFabricConsumption.findFirst({
            where: { majorCategory: { equals: majorCategory, mode: 'insensitive' }, gsm: { not: null } },
            select: { gsm: true },
        });
        return res.json({ gsm: row?.gsm != null ? Number(row.gsm) : null });
    };

    // Returns cmp_cost for a major category from rough_cmp_cost_master
    static getRoughCmpCost = async (req: Request, res: Response) => {
        const majorCategory = String(req.query.majorCategory ?? '').trim();
        if (!majorCategory) return res.json({ cmpCost: null });
        const row = await prisma.roughCmpCostMaster.findFirst({
            where: { majCat: { equals: majorCategory, mode: 'insensitive' } },
            select: {
                cmpCost: true,
                cuttingSam: true, cuttingVal: true,
                stitchingSam: true, stitchingVal: true,
                ironingSam: true, ironingVal: true,
                finishingSam: true, finishingVal: true,
            },
        });
        if (!row) return res.json({ cmpCost: null });
        const n = (v: any) => (v != null ? Number(v) : null);
        return res.json({
            cmpCost:      n(row.cmpCost),
            cuttingSam:   n(row.cuttingSam),
            cuttingVal:   n(row.cuttingVal),
            stitchingSam: n(row.stitchingSam),
            stitchingVal: n(row.stitchingVal),
            ironingSam:   n(row.ironingSam),
            ironingVal:   n(row.ironingVal),
            finishingSam: n(row.finishingSam),
            finishingVal: n(row.finishingVal),
        });
    };

    static getBodyArticleItems = async (req: Request, res: Response) => {
        const {
            page = '1', limit = '50',
            status, division, subDivision, majorCategory,
            search, startDate, endDate, groupBy,
        } = req.query as Record<string, string>;

        const skip = (parseInt(page, 10) - 1) * parseInt(limit, 10);
        const take = parseInt(limit, 10);

        const where: any = { bodyArticleType: 'FG' };

        // BODY_APPROVER only sees articles the creator has confirmed (fg_creator_approved = 'APPROVED')
        const requestingUserRole = (req as any).user?.role as string | undefined;
        if (requestingUserRole === 'BODY_APPROVER') {
            where.fgCreatorApproved = 'APPROVED';
        }

        if (status && status !== 'ALL') {
            const statuses = status.split(',').map((s: string) => s.trim()).filter(Boolean);
            where.approvalStatus = statuses.length === 1 ? statuses[0] : { in: statuses };
        }
        if (division && division !== 'ALL') where.division = { contains: division, mode: 'insensitive' };
        if (subDivision && subDivision !== 'ALL') where.subDivision = { equals: subDivision, mode: 'insensitive' };
        if (majorCategory) where.majorCategory = { equals: majorCategory, mode: 'insensitive' };
        if (startDate || endDate) {
            where.createdAt = {};
            if (startDate) where.createdAt.gte = new Date(startDate);
            if (endDate)   where.createdAt.lte = new Date(endDate);
        }
        if (search) {
            where.OR = [
                { articleNumber:          { contains: search, mode: 'insensitive' } },
                { designNumber:           { contains: search, mode: 'insensitive' } },
                { bodyArticleNumber:      { contains: search, mode: 'insensitive' } },
                { bodyArticleDescription: { contains: search, mode: 'insensitive' } },
                { vendorName:             { contains: search, mode: 'insensitive' } },
                { vendorCode:             { contains: search, mode: 'insensitive' } },
                { majorCategory:          { contains: search, mode: 'insensitive' } },
            ];
        }

        const select = {
                id: true, articleNumber: true, division: true, subDivision: true,
                majorCategory: true, mcCode: true, vendorName: true, vendorCode: true,
                designNumber: true,
                season: true, year: true, hsnTaxCode: true, imageUrl: true,
                approvalStatus: true, fgCreatorApproved: true, approvedAt: true, approvedBy: true,
                sapSyncStatus: true, sapSyncMessage: true,
                userName: true, createdAt: true, updatedAt: true,
                bodyArticleType: true,
                mCollarType: true, mCollarStyle: true, mNeckType: true, mNeckStyle: true,
                mPlacket: true, mBltType: true, mBltStyle: true,
                mSleevesMainStyle: true, mSleeveFold: true, mBtmFold: true,
                mNoOfPocket: true, mPocket: true, mExtraPocket: true,
                mFit: true, mBodyStyle: true, mLength: true, mSet: true,
                bodyArticleNumber: true, bodyArticleDescription: true,
                width: true, roughCmpCost: true,
                bodyConsumptionType: true, gsm: true, ratio: true, consumptionKg: true, consumptionMeter: true,
                preciseWidth: true, preciseGsm: true, preciseRatio: true, preciseConsumptionKg: true, preciseConsumptionMeter: true,
        };
        const { rows, total } = ApproverController.isCardGroupBy(groupBy)
            ? await ApproverController.findGroupedPage(prisma.bodyArticleData, { where, select, skip, take, groupBy, dateField: 'createdAt' })
            : await Promise.all([
                prisma.bodyArticleData.findMany({ where, skip, take, orderBy: { createdAt: 'desc' }, select }),
                prisma.bodyArticleData.count({ where }),
            ]).then(([rows, total]) => ({ rows, total }));

        const data = rows.map((r) => ({
            id:                       r.id,
            imageUrl:                 r.imageUrl ?? null,
            articleNumber:            r.articleNumber ?? null,
            division:                 r.division ?? null,
            subDivision:              r.subDivision ?? null,
            majorCategory:            r.majorCategory ?? null,
            mcCode:                   r.mcCode ?? null,
            vendorName:               r.vendorName ?? null,
            vendorCode:               r.vendorCode ?? null,
            season:                   r.season ?? null,
            year:                     r.year ?? null,
            hsnTaxCode:               r.hsnTaxCode ?? null,
            approvalStatus:           r.approvalStatus as 'PENDING' | 'APPROVED' | 'REJECTED',
            fgCreatorApproved:        r.fgCreatorApproved ?? 'PENDING',
            approvedAt:               r.approvedAt?.toISOString() ?? null,
            sapSyncStatus:            (r.sapSyncStatus ?? 'NOT_SYNCED') as any,
            sapSyncMessage:           r.sapSyncMessage ?? null,
            sapArticleId:             null,
            userName:                 r.userName ?? null,
            createdAt:                r.createdAt.toISOString(),
            updatedAt:                r.updatedAt.toISOString(),
            bodyArticleType:          r.bodyArticleType ?? null,
            // Body & Construction fields
            collar:                   r.mCollarType ?? null,
            collarStyle:              r.mCollarStyle ?? null,
            neck:                     r.mNeckType ?? null,
            neckDetails:              r.mNeckStyle ?? null,
            placket:                  r.mPlacket ?? null,
            fatherBelt:               r.mBltType ?? null,
            childBelt:                r.mBltStyle ?? null,
            sleeve:                   r.mSleevesMainStyle ?? null,
            sleeveFold:               r.mSleeveFold ?? null,
            bottomFold:               r.mBtmFold ?? null,
            noOfPocket:               r.mNoOfPocket ?? null,
            pocketType:               r.mPocket ?? null,
            extraPocket:              r.mExtraPocket ?? null,
            fit:                      r.mFit ?? null,
            pattern:                  r.mBodyStyle ?? null,
            length:                   r.mLength ?? null,
            mSet:                     r.mSet ?? null,
            bodyArticle:              r.bodyArticleNumber ?? null,
            bodyArticleDescription:   r.bodyArticleDescription ?? null,
            designNumber:             r.designNumber ?? null,
            bodyWidth:                r.width    != null ? Number(r.width)    : null,
            roughCmpCost:             r.roughCmpCost     != null ? Number(r.roughCmpCost)     : null,
            bodyConsumptionType:      r.bodyConsumptionType ?? null,
            gsm:                      r.gsm              != null ? Number(r.gsm)              : null,
            ratio:                    r.ratio            != null ? Number(r.ratio)            : null,
            consumptionKg:            r.consumptionKg    != null ? Number(r.consumptionKg)    : null,
            consumptionMeter:         r.consumptionMeter    != null ? Number(r.consumptionMeter)    : null,
            preciseWidth:             r.preciseWidth        != null ? Number(r.preciseWidth)        : null,
            preciseGsm:               r.preciseGsm          != null ? Number(r.preciseGsm)          : null,
            preciseRatio:             r.preciseRatio        != null ? Number(r.preciseRatio)        : null,
            preciseConsumptionKg:     r.preciseConsumptionKg    != null ? Number(r.preciseConsumptionKg)    : null,
            preciseConsumptionMeter:  r.preciseConsumptionMeter != null ? Number(r.preciseConsumptionMeter) : null,
            // Fields not in body_article_data — nulled out
            cuttingBgtPrVal: null, cuttingActPrVal: null, cuttingVendorPrVal: null, cuttingFinalPrVal: null,
            stitchingBgtPrVal: null, stitchingActPrVal: null, stitchingVendorPrVal: null, stitchingFinalPrVal: null,
            ironingBgtPrVal: null, ironingActPrVal: null, ironingVendorPrVal: null, ironingFinalPrVal: null,
            finishingBgtPrVal: null, finishingActPrVal: null, finishingVendorPrVal: null, finishingFinalPrVal: null, totalBgtPrVal: null, totalActPrVal: null, totalVendorPrVal: null, totalFinalPrVal: null,
            bTrimType: null,
            mBtnAutoBgt: null, mBtnRoughV2: null, mBtnVdrCost: null, mBtnFinalCost: null, bTrimTotalAutoBgt: null, bTrimTotalRoughV2: null, bTrimTotalVdrCost: null, bTrimTotalFinalCost: null,
            dcAutoBgt: null, dcRoughV2: null, dcVdrCost: null, dcFinalCost: null,
            zipAutoBgt: null, zipRoughV2: null, zipVdrCost: null, zipFinalCost: null,
            patchAutoBgt: null, patchRoughV2: null, patchVdrCost: null, patchFinalCost: null,
            hTrfAutoBgt: null, hTrfRoughV2: null, hTrfVdrCost: null, hTrfFinalCost: null,
            elasticAutoBgt: null, elasticRoughV2: null, elasticVdrCost: null, elasticFinalCost: null,
            fusingAutoBgt: null, fusingRoughV2: null, fusingVdrCost: null, fusingFinalCost: null,
            badgeAutoBgt: null, badgeRoughV2: null, badgeVdrCost: null, badgeFinalCost: null,
            rivetAutoBgt: null, rivetRoughV2: null, rivetVdrCost: null, rivetFinalCost: null,
            tapeAutoBgt: null, tapeRoughV2: null, tapeVdrCost: null, tapeFinalCost: null,
            otherAutoBgt: null, otherRoughV2: null, otherVdrCost: null, otherFinalCost: null,
            adjusterAutoBgt: null, adjusterRoughV2: null, adjusterVdrCost: null, adjusterFinalCost: null,
            brotchAutoBgt: null, brotchRoughV2: null, brotchVdrCost: null, brotchFinalCost: null,
            buckleAutoBgt: null, buckleRoughV2: null, buckleVdrCost: null, buckleFinalCost: null,
            eyeletsAutoBgt: null, eyeletsRoughV2: null, eyeletsVdrCost: null, eyeletsFinalCost: null,
            hangingDRingAutoBgt: null, hangingDRingRoughV2: null, hangingDRingVdrCost: null, hangingDRingFinalCost: null,
            hookAutoBgt: null, hookRoughV2: null, hookVdrCost: null, hookFinalCost: null,
            labelAutoBgt: null, labelRoughV2: null, labelVdrCost: null, labelFinalCost: null,
            laceAutoBgt: null, laceRoughV2: null, laceVdrCost: null, laceFinalCost: null,
            pockettingFabricAutoBgt: null, pockettingFabricRoughV2: null, pockettingFabricVdrCost: null, pockettingFabricFinalCost: null,
            pockettingReadymadeAutoBgt: null, pockettingReadymadeRoughV2: null, pockettingReadymadeVdrCost: null, pockettingReadymadeFinalCost: null,
            santaAutoBgt: null, santaRoughV2: null, santaVdrCost: null, santaFinalCost: null,
            stopperAutoBgt: null, stopperRoughV2: null, stopperVdrCost: null, stopperFinalCost: null,
            tagAutoBgt: null, tagRoughV2: null, tagVdrCost: null, tagFinalCost: null,
            tasselsAutoBgt: null, tasselsRoughV2: null, tasselsVdrCost: null, tasselsFinalCost: null,
            collarAutoBgt: null, collarRoughV2: null, collarVdrCost: null, collarFinalCost: null, aopAutoBgt: null, aopRoughV2: null, aopVdrCost: null, aopFinalCost: null, ribAutoBgt: null, ribRoughV2: null, ribVdrCost: null, ribFinalCost: null, btCollarType: null, btCollarStyle: null, btCollarClr: null, collarRate: null, collarQty: null, btAopType: null, btAopStyle: null, btAopClr: null, aopRate: null, aopQty: null, btRibType: null, btRibStyle: null, btRibClr: null, ribRate: null, ribQty: null,
            mBtnRate: null, mBtnQty: null, dcRate: null, dcQty: null, zipRate: null, zipQty: null, patchRate: null, patchQty: null, hTrfRate: null, hTrfQty: null, elasticRate: null, elasticQty: null, fusingRate: null, fusingQty: null, badgeRate: null, badgeQty: null, rivetRate: null, rivetQty: null, tapeRate: null, tapeQty: null, otherRate: null, otherQty: null, adjusterRate: null, adjusterQty: null, brotchRate: null, brotchQty: null, buckleRate: null, buckleQty: null, eyeletsRate: null, eyeletsQty: null, hangingDRingRate: null, hangingDRingQty: null, hookRate: null, hookQty: null, labelRate: null, labelQty: null, laceRate: null, laceQty: null, pockettingFabricRate: null, pockettingFabricQty: null, pockettingReadymadeRate: null, pockettingReadymadeQty: null, santaRate: null, santaQty: null, stopperRate: null, stopperQty: null, tagRate: null, tagQty: null, tasselsRate: null, tasselsQty: null,
            printAutoBgt: null, printRoughV2: null, printVendorCost: null, printFinalCost: null,
            embAutoBgt: null, embRoughV2: null, embVendorCost: null, embFinalCost: null,
            washingAutoBgt: null, washingRoughV2: null, washingVendorCost: null, washingFinalCost: null,
            vaddTotalAutoBgt: null, vaddTotalRoughV2: null, vaddTotalVendorCost: null, vaddTotalFinalCost: null,
            pkgCostType: null, boppNetPrice: null, ctnNetPrice: null, barcodeNetPrice: null,
            kimbleNetPrice: null, taftaNetPrice: null, threadNetPrice: null,
            pptNumber: null, source: null, rate: null, mrp: null,
            colour: null, fabricMainMvgr: null, composition: null,
            wash: null, referenceArticleNumber: null, referenceArticleDescription: null,
            fabricArticleNumber: null, fabricArticleDescription: null, mcDescription: null,
            segment: null, articleDescription: null, fashionGrid: null,
            yarn1: null, yarn2: null, weave: null, macroMvgr: null, mainMvgr: null,
            mFab2: null, finish: null, shade: null, weight: null, lycra: null,
        }));

        return res.json({ data, meta: { total, page: parseInt(page, 10), limit: take } });
    };

    // Map ApproverItem camelCase field names → body_article_data Prisma field names
    private static readonly BODY_FIELD_MAP: Record<string, string> = {
        collar:               'mCollarType',
        collarStyle:          'mCollarStyle',
        neck:                 'mNeckType',
        neckDetails:          'mNeckStyle',
        placket:              'mPlacket',
        fatherBelt:           'mBltType',
        childBelt:            'mBltStyle',
        sleeve:               'mSleevesMainStyle',
        sleeveFold:           'mSleeveFold',
        mSet:                 'mSet',
        bottomFold:           'mBtmFold',
        noOfPocket:           'mNoOfPocket',
        pocketType:           'mPocket',
        extraPocket:          'mExtraPocket',
        fit:                  'mFit',
        pattern:              'mBodyStyle',
        length:               'mLength',
        bodyArticle:          'bodyArticleNumber',
        bodyArticleDescription: 'bodyArticleDescription',
        fWidth:               'width',
        width:                'width',
        roughCmpCost:         'roughCmpCost',
        bodyConsumptionType:     'bodyConsumptionType',
        gsm:                     'gsm',
        ratio:                   'ratio',
        consumptionKg:           'consumptionKg',
        consumptionMeter:        'consumptionMeter',
        preciseWidth:            'preciseWidth',
        preciseGsm:              'preciseGsm',
        preciseRatio:            'preciseRatio',
        preciseConsumptionKg:    'preciseConsumptionKg',
        preciseConsumptionMeter: 'preciseConsumptionMeter',
        vendorCode:           'vendorCode',
        vendorName:           'vendorName',
        majorCategory:        'majorCategory',
        mcCode:               'mcCode',
        division:             'division',
        subDivision:          'subDivision',
        season:               'season',
        year:                 'year',
        hsnTaxCode:           'hsnTaxCode',
        designNumber:         'designNumber',
    };

    private static bodyRowToApproverItem(r: any) {
        return {
            id: r.id,
            imageUrl: r.imageUrl ?? null,
            articleNumber: r.articleNumber ?? null,
            division: r.division ?? null,
            subDivision: r.subDivision ?? null,
            majorCategory: r.majorCategory ?? null,
            mcCode: r.mcCode ?? null,
            vendorName: r.vendorName ?? null,
            vendorCode: r.vendorCode ?? null,
            designNumber: r.designNumber ?? null,
            season: r.season ?? null,
            year: r.year ?? null,
            hsnTaxCode: r.hsnTaxCode ?? null,
            approvalStatus: r.approvalStatus,
            fgCreatorApproved: r.fgCreatorApproved ?? 'PENDING',
            approvedAt: r.approvedAt?.toISOString() ?? null,
            sapSyncStatus: r.sapSyncStatus ?? 'NOT_SYNCED',
            sapSyncMessage: r.sapSyncMessage ?? null,
            sapArticleId: null,
            userName: r.userName ?? null,
            createdAt: r.createdAt?.toISOString?.() ?? r.createdAt,
            updatedAt: r.updatedAt?.toISOString?.() ?? r.updatedAt,
            bodyArticleType: r.bodyArticleType ?? null,
            collar: r.mCollarType ?? null,
            collarStyle: r.mCollarStyle ?? null,
            neck: r.mNeckType ?? null,
            neckDetails: r.mNeckStyle ?? null,
            placket: r.mPlacket ?? null,
            fatherBelt: r.mBltType ?? null,
            childBelt: r.mBltStyle ?? null,
            sleeve: r.mSleevesMainStyle ?? null,
            sleeveFold: r.mSleeveFold ?? null,
            bottomFold: r.mBtmFold ?? null,
            noOfPocket: r.mNoOfPocket ?? null,
            pocketType: r.mPocket ?? null,
            extraPocket: r.mExtraPocket ?? null,
            fit: r.mFit ?? null,
            pattern: r.mBodyStyle ?? null,
            length: r.mLength ?? null,
            mSet: r.mSet ?? null,
            bodyArticle: r.bodyArticleNumber ?? null,
            bodyArticleDescription: r.bodyArticleDescription ?? null,
            fWidth: r.width ?? null,
            width: r.width ?? null,
            roughCmpCost:        r.roughCmpCost ?? null,
            bodyConsumptionType: r.bodyConsumptionType ?? null,
            gsm:                 r.gsm ?? null,
            ratio:               r.ratio ?? null,
            consumptionKg:       r.consumptionKg ?? null,
            consumptionMeter:        r.consumptionMeter ?? null,
            preciseWidth:            r.preciseWidth ?? null,
            preciseGsm:              r.preciseGsm ?? null,
            preciseRatio:            r.preciseRatio ?? null,
            preciseConsumptionKg:    r.preciseConsumptionKg ?? null,
            preciseConsumptionMeter: r.preciseConsumptionMeter ?? null,
            pptNumber: null, source: null, rate: null, mrp: null,
            colour: null, fabricMainMvgr: null, composition: null,
            wash: null, referenceArticleNumber: null, referenceArticleDescription: null,
            fabricArticleNumber: null, fabricArticleDescription: null, mcDescription: null,
            segment: null, articleDescription: null, fashionGrid: null,
            yarn1: null, yarn2: null, weave: null, macroMvgr: null, mainMvgr: null,
            mFab2: null, finish: null, shade: null, weight: null, lycra: null,
        };
    }

    /**
     * Per-major-category basic trim cost from basic_trim_cost_master. Uses the workbook's own
     * "BASIC & TRIMS COST" column, falling back to packaging + thread (the same formula) for the
     * rows where that cell was left blank in the workbook.
     */
    private static async lookupBasicTrimCosts(majorCategories: (string | null | undefined)[]): Promise<Map<string, number>> {
        const keys = [...new Set(
            majorCategories.map((m) => (m ?? '').trim().toUpperCase()).filter(Boolean),
        )];
        if (keys.length === 0) return new Map();

        const rows = await prisma.$queryRaw<{ maj_cat: string; cost: string | null }[]>`
            SELECT UPPER(TRIM(maj_cat)) AS maj_cat,
                   COALESCE(basic_trims_cost, packaging_total + thread_cost)::text AS cost
            FROM basic_trim_cost_master
            WHERE UPPER(TRIM(maj_cat)) IN (${Prisma.join(keys)})
        `;
        return new Map(
            rows.filter((r) => r.cost != null).map((r) => [r.maj_cat, Number(r.cost)]),
        );
    }

    static getBodyArticleById = async (req: Request, res: Response) => {
        const { id } = req.params;
        const row = await prisma.bodyArticleData.findUnique({ where: { id } });
        if (!row) return res.status(404).json({ error: 'Item not found' });
        const item = ApproverController.bodyRowToApproverItem(row);
        return res.json(item);
    };

    static updateBodyArticle = async (req: Request, res: Response) => {
        const { id } = req.params;
        const body = req.body as Record<string, unknown>;

        const data: Record<string, unknown> = {};
        for (const [clientKey, value] of Object.entries(body)) {
            const dbKey = ApproverController.BODY_FIELD_MAP[clientKey];
            if (dbKey) data[dbKey] = value === undefined ? null : value;
        }
        if (Object.keys(data).length === 0) {
            const row = await prisma.bodyArticleData.findUnique({ where: { id } });
            if (!row) return res.status(404).json({ error: 'Item not found' });
            const item = ApproverController.bodyRowToApproverItem(row);
            return res.json(item);
        }

        // If bodyArticleNumber is being set, check it isn't already owned by a different row
        if (data.bodyArticleNumber) {
            const conflict = await prisma.bodyArticleData.findFirst({
                where: { bodyArticleNumber: data.bodyArticleNumber as string, NOT: { id } },
                select: { id: true, bodyArticleDescription: true },
            });
            if (conflict) {
                return res.status(409).json({
                    error: `Body Article Number ${data.bodyArticleNumber} is already assigned to another record.`,
                });
            }
        }

        try {
            const row = await prisma.bodyArticleData.update({ where: { id }, data });
            const item = ApproverController.bodyRowToApproverItem(row);
            return res.json(item);
        } catch (err: any) {
            if (err?.code === 'P2002' && err?.meta?.target?.includes('body_article_number')) {
                return res.status(409).json({
                    error: `Body Article Number ${data.bodyArticleNumber} is already assigned to another record.`,
                });
            }
            throw err;
        }
    };

    static creatorConfirmBodyArticle = async (req: Request, res: Response) => {
        const { id } = req.params;
        const row = await prisma.bodyArticleData.findUnique({ where: { id } });
        if (!row) return res.status(404).json({ error: 'Item not found' });
        if (row.fgCreatorApproved === 'APPROVED') {
            return res.json(ApproverController.bodyRowToApproverItem(row));
        }
        const updated = await prisma.bodyArticleData.update({
            where: { id },
            data: { fgCreatorApproved: 'APPROVED' },
        });
        return res.json(ApproverController.bodyRowToApproverItem(updated));
    };

    static deleteBodyArticles = async (req: Request, res: Response) => {
        const { ids } = req.body as { ids?: string[] };
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: 'ids array is required' });
        }
        const { count } = await prisma.bodyArticleData.deleteMany({ where: { id: { in: ids } } });
        return res.json({ deleted: count });
    };

    static submitBodyArticles = async (req: Request, res: Response) => {
        const { ids } = req.body as { ids?: string[] };
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: 'ids array is required' });
        }
        const { submitBodyArticles } = await import('../services/zmmBodyArtCreationService');
        const result = await submitBodyArticles(ids);
        const allOk = result.results.every(r => r.success);
        return res.status(allOk ? 200 : 207).json(result);
    };

    static submitFabricArticleData = async (req: Request, res: Response) => {
        const { ids } = req.body as { ids?: string[] };
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: 'ids array is required' });
        }
        // Purchasing-blocked vendor (v2srm flag) → nothing is submitted.
        {
            const { blockedVendorSubmitMessage } = await import('../services/vendorBlockedSyncService');
            const rows = await prisma.fabricArticleData.findMany({
                where: { id: { in: ids } },
                select: { id: true, vendorCode: true, designNumber: true },
            });
            const msg = await blockedVendorSubmitMessage(rows);
            if (msg) return res.status(422).json({ error: 'VENDOR_BLOCKED', detail: msg });
        }
        const { submitFabricArticles } = await import('../services/zmmFabArtCreationService');
        // Fabric Article New page: duplicate = same description AND same design number.
        const result = await submitFabricArticles(ids, req.user?.id, { matchDesignNumber: true });
        const allOk = result.results.every(r => r.success);
        return res.status(allOk ? 200 : 207).json(result);
    };

    // ─── Fabric Article Data list (type=FG) ──────────────────────────────────────
    // pathType=new  → all non-APPROVED articles
    // pathType=created → approval_status=APPROVED (SAP-created articles)

    /** Roles whose sub-divisions limit what they see when they carry a GM / Fabric article type. */
    private static readonly ARTICLE_TYPE_SCOPED_ROLES = new Set(['APPROVER', 'SUB_DIVISION_HEAD', 'CREATOR']);

    /** GM roles, or a scoped role that has the GM Article type, see only their GM sub-divisions. */
    private static isGmSubDivScoped(user: any): boolean {
        const role = String(user?.role ?? '');
        if (role === 'GM_APPROVER' || role === 'GM_CREATOR') return true;
        return ApproverController.ARTICLE_TYPE_SCOPED_ROLES.has(role) && typesInclude(user?.articleTypes, 'GM');
    }

    private static fabricMasterCache: { at: number; divBySubDiv: Map<string, string> } | null = null;

    /** sub_div (upper-case) → div from fabric_article_master, cached for 5 minutes. */
    private static async getFabricMasterDivBySubDiv(): Promise<Map<string, string>> {
        const cached = ApproverController.fabricMasterCache;
        if (cached && Date.now() - cached.at < 5 * 60 * 1000) return cached.divBySubDiv;
        const rows = await prisma.$queryRaw<{ sub_div: string; div: string }[]>`
            SELECT DISTINCT sub_div, div FROM fabric_article_master
            WHERE sub_div IS NOT NULL AND sub_div <> '' AND div IS NOT NULL AND div <> ''
        `;
        const divBySubDiv = new Map(rows.map((r) => [r.sub_div.trim().toUpperCase(), r.div.trim()]));
        ApproverController.fabricMasterCache = { at: Date.now(), divBySubDiv };
        return divBySubDiv;
    }

    /**
     * Fabric Article scope for a scoped role that has the Fabric Article type: only the
     * divisions (Denim/Knits/Woven) of their picked fabric sub-divisions, and within them
     * their sub-divisions. Fabric rows store division as "K" / "Knits" / "KNITS", so the
     * division matches on its first letter; sub-division codes that aren't in the fabric
     * master (SRM's K_Lower, W_Upper…) and empty ones pass, like FG lets empty ones through.
     * Users with no article types, or without Fabric, are left as today.
     */
    private static async applyFabricUserScope(where: any, user: any): Promise<void> {
        const role = String(user?.role ?? '');
        if (!ApproverController.ARTICLE_TYPE_SCOPED_ROLES.has(role)) return;
        if (!typesInclude(user?.articleTypes, 'FABRIC')) return;
        const divBySubDiv = await ApproverController.getFabricMasterDivBySubDiv();
        const userCodes = String(user?.subDivision ?? '')
            .split(',')
            .map((s: string) => s.trim().toUpperCase())
            .filter((c: string) => divBySubDiv.has(c));
        const letters = Array.from(new Set(userCodes.map((c: string) => divBySubDiv.get(c)!.charAt(0).toUpperCase())));
        // Fabric picked but no fabric sub-division → nothing to show.
        if (userCodes.length === 0) {
            where.AND = [...(Array.isArray(where.AND) ? where.AND : []), { id: { in: [] } }];
            return;
        }
        const masterCodes = Array.from(divBySubDiv.keys());
        where.AND = [
            ...(Array.isArray(where.AND) ? where.AND : []),
            { OR: letters.map((l) => ({ division: { startsWith: l, mode: 'insensitive' } })) },
            {
                OR: [
                    { subDivision: { in: userCodes, mode: 'insensitive' } },
                    { subDivision: null },
                    { subDivision: '' },
                    { NOT: { subDivision: { in: masterCodes, mode: 'insensitive' } } },
                ],
            },
        ];
    }

    private static buildFabricArticleDataWhere(query: Record<string, string>) {
        const { pathType = 'new', status, division, subDivision, majorCategory, search, startDate, endDate, source } = query;

        // SRM mode: query fabric_article_data by source='SRM'
        // FG mode (default): query by fabricArticleType='FG'
        // UPLOADER mode (Fabric Article › Created "Uploader" toggle): the fabric master rows
        // copied from precise_fabric_article_data (fabric_article_type = 'UPLOADER').
        const isSrmMode = source === 'SRM';
        const where: any = source === 'UPLOADER' ? { fabricArticleType: 'UPLOADER' }
            : isSrmMode ? { source: 'SRM' } : { fabricArticleType: 'FG' };

        if (pathType === 'new') {
            where.approvalStatus = 'PENDING';
        } else if (pathType === 'rejected') {
            where.approvalStatus = 'REJECTED';
        } else if (pathType === 'created') {
            where.approvalStatus = 'APPROVED';
        } else if (pathType === 'failed') {
            where.sapSyncStatus = 'FAILED';
        } else {
            if (status && status !== 'ALL') {
                const statuses = status.split(',').map((s: string) => s.trim()).filter(Boolean).filter(s => s !== 'APPROVED');
                where.approvalStatus = statuses.length === 1 ? statuses[0] : { in: statuses };
            } else {
                where.approvalStatus = { not: 'APPROVED' };
            }
        }

        if (division && division !== 'ALL') where.division = { contains: division, mode: 'insensitive' };
        if (subDivision && subDivision !== 'ALL') where.subDivision = { equals: subDivision, mode: 'insensitive' };
        if (majorCategory) where.majorCategory = { equals: majorCategory, mode: 'insensitive' };

        const sapSyncStatus = String(query.sapSyncStatus || '').trim().toUpperCase();
        if (['SYNCED', 'PENDING', 'FAILED', 'NOT_SYNCED'].includes(sapSyncStatus)) {
            where.sapSyncStatus = sapSyncStatus;
        }

        const dateField = pathType === 'created' ? 'approvedAt' : 'createdAt';
        if (startDate || endDate) {
            where[dateField] = {};
            if (startDate) where[dateField].gte = new Date(startDate);
            if (endDate)   where[dateField].lte = new Date(endDate);
        }

        if (search) {
            where.OR = [
                { fabricArticleNumber:      { contains: search, mode: 'insensitive' } },
                { fabricArticleDescription: { contains: search, mode: 'insensitive' } },
                { vendorName:              { contains: search, mode: 'insensitive' } },
                { vendorCode:              { contains: search, mode: 'insensitive' } },
                { designNumber:            { contains: search, mode: 'insensitive' } },
                { majorCategory:           { contains: search, mode: 'insensitive' } },
            ];
        }

        return { where, dateField };
    }

    private static FABRIC_ARTICLE_DATA_SELECT = {
        id: true,
        fabricArticleNumber: true, fabricArticleDescription: true,
        fabricArticleType: true,
        division: true, subDivision: true, majorCategory: true,
        vendorName: true, vendorCode: true,
        approvalStatus: true, approvedAt: true,
        sapSyncStatus: true, sapSyncMessage: true,
        imageUrl: true, backImageUrl: true, userName: true,
        createdAt: true, updatedAt: true,
        mFabDiv: true, mYarn: true, mFabMainMvgr1: true, mFabMainMvgr2: true,
        mConstruction: true, mOunz: true, mWidth: true, mWeave02: true,
        mCount: true, mWeave01: true, mComposition: true, mFinish: true,
        mGsm: true, mLycra: true, uom: true, fabricRate: true, v2FabricRate: true, valueAddCost: true, articleFashionType: true, buyingType: true,
        designNumber: true, pptNumber: true, mcDescription: true, source: true,
        rate: true, segment: true, fabricAiAttributes: true,
    } as const;

    // users.name per approved_by id — the "Approved By" Excel column (All + Export selected).
    private static async fabricApproverNames(rows: Array<{ approvedBy?: number | null }>): Promise<Map<number, string>> {
        const ids = [...new Set(rows.map((r) => r.approvedBy).filter((v): v is number => v != null))];
        if (ids.length === 0) return new Map();
        const users = await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } });
        return new Map(users.map((u) => [u.id, u.name]));
    }

    static getFabricArticleDataItems = async (req: Request, res: Response) => {
        const query = req.query as Record<string, string>;
        const page = parseInt(query.page || '1', 10);
        const take = parseInt(query.limit || '50', 10);
        const skip = (page - 1) * take;
        const pathType = query.pathType || 'new';

        const { where } = ApproverController.buildFabricArticleDataWhere(query);
        await ApproverController.applyFabricUserScope(where, req.user);

        const orderBy = pathType === 'created'
            ? ({ approvedAt: { sort: 'desc', nulls: 'last' } } as const)
            : ({ createdAt: 'desc' } as const);
        const select = { ...ApproverController.FABRIC_ARTICLE_DATA_SELECT, approvedBy: true } as const;

        const { rows, total } = ApproverController.isCardGroupBy(query.groupBy)
            ? await ApproverController.findGroupedPage(prisma.fabricArticleData, {
                where, select, skip, take, groupBy: query.groupBy,
                dateField: pathType === 'created' ? 'approvedAt' : 'createdAt',
            })
            : await Promise.all([
                prisma.fabricArticleData.findMany({ where, skip, take, orderBy, select }),
                prisma.fabricArticleData.count({ where }),
            ]).then(([rows, total]) => ({ rows, total }));

        const approverNames = await ApproverController.fabricApproverNames(rows as Array<{ approvedBy?: number | null }>);
        const data = rows.map((r: any) => ({
            ...ApproverController.fabricArticleDataRowToItem(r),
            approvedByName: r.approvedBy != null ? approverNames.get(r.approvedBy) ?? null : null,
        }));
        return res.json({ data, meta: { total, page, limit: take } });
    };

    static getFabricArticleDataExportAll = async (req: Request, res: Response) => {
        const query = req.query as Record<string, string>;
        const pathType = query.pathType || 'new';
        const { where } = ApproverController.buildFabricArticleDataWhere(query);
        await ApproverController.applyFabricUserScope(where, req.user);

        const orderBy = pathType === 'created'
            ? ({ approvedAt: { sort: 'desc', nulls: 'last' } } as const)
            : ({ createdAt: 'desc' } as const);

        const rows = await prisma.fabricArticleData.findMany({
            where, orderBy, select: { ...ApproverController.FABRIC_ARTICLE_DATA_SELECT, approvedBy: true },
        });
        // "Approved By" column in the Excel download: approver's name from users.
        const approverNames = await ApproverController.fabricApproverNames(rows);
        const data = rows.map((r) => ({
            ...ApproverController.fabricArticleDataRowToItem(r),
            approvedByName: r.approvedBy != null ? approverNames.get(r.approvedBy) ?? null : null,
        }));
        if (query.withVariants !== '1') return res.json({ data });

        // "With variants" (Created tab, 2026-12-16): each generic row is followed by its colour
        // variants from fabric_variants_article_data (linked by generic_article_id = fabric_article_data.id).
        const ids = rows.map((r) => String(r.id));
        const variants: Awaited<ReturnType<typeof prisma.fabricVariantArticleData.findMany>> = [];
        for (let i = 0; i < ids.length; i += 5000) {
            variants.push(...await prisma.fabricVariantArticleData.findMany({
                where: { genericArticleId: { in: ids.slice(i, i + 5000) } },
                orderBy: [{ createdAt: 'asc' }],
            }));
        }
        const byGeneric = new Map<string, typeof variants>();
        for (const v of variants) {
            const k = v.genericArticleId ?? '';
            if (!byGeneric.has(k)) byGeneric.set(k, []);
            byGeneric.get(k)!.push(v);
        }
        const out: Record<string, unknown>[] = [];
        for (const g of data as Record<string, any>[]) {
            const genericNo = g.fabricArticleNumber ?? null;
            out.push({ ...g, _rowType: 'GENERIC', _parentArticleNumber: '', sapArticleId: genericNo });
            for (const v of byGeneric.get(String(g.id)) ?? []) {
                out.push({
                    ...g,
                    _rowType: 'VARIANT',
                    _parentArticleNumber: genericNo ?? v.genericArticleNumber ?? '',
                    variantColor: v.variantColor ?? null,
                    variantSize: null, // fabric variants are colour-only
                    sapArticleId: v.variantArticleNumber ?? null,
                    sapSyncStatus: v.sapSyncStatus ?? g.sapSyncStatus,
                    imageUrl: v.imageUrl || g.imageUrl,
                    createdAt: v.createdAt ?? g.createdAt,
                });
            }
        }
        return res.json({ data: out, variantCount: variants.length });
    };

    static getFabricArticleDataById = async (req: Request, res: Response) => {
        const { id } = req.params;
        const row = await prisma.fabricArticleData.findUnique({ where: { id } });
        if (!row) return res.status(404).json({ error: 'Item not found' });
        return res.json(ApproverController.fabricArticleDataRowToItem(row));
    };

    // Delete FG-type fabric_article_data rows (called on Reject in FG New Articles page)
    // POST /fabric-article-data/reject — Reject on the Fabric Article tab (2026-12-28). It used to post
    // to /approver/reject, which only updates extraction_results_flat, so nothing was rejected.
    // PENDING rows inside the user's fabric scope only; their pending colours are rejected too.
    static rejectFabricArticles = async (req: Request, res: Response) => {
        const { ids } = req.body as { ids?: string[] };
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: 'No items selected' });
        }
        const where: any = { id: { in: ids }, approvalStatus: 'PENDING' };
        await ApproverController.applyFabricUserScope(where, req.user);
        const pendingIds = (await prisma.fabricArticleData.findMany({ where, select: { id: true } })).map((r) => r.id);
        if (pendingIds.length === 0) {
            return res.status(400).json({ error: 'Only pending fabric articles can be rejected. Refresh the page and try again.' });
        }
        const userId = Number(req.user?.id);
        const data = {
            approvalStatus: 'REJECTED',
            sapSyncStatus: 'NOT_SYNCED',
            sapSyncMessage: 'Rejected by approver',
            approvedBy: Number.isFinite(userId) ? userId : null,
            approvedAt: new Date(),
        };
        const [result] = await prisma.$transaction([
            prisma.fabricArticleData.updateMany({ where: { id: { in: pendingIds }, approvalStatus: 'PENDING' }, data }),
            prisma.fabricVariantArticleData.updateMany({
                where: { genericArticleId: { in: pendingIds }, approvalStatus: 'PENDING' },
                data: { ...data, sapSyncMessage: 'Rejected with generic article' },
            }),
        ]);
        void Promise.all(pendingIds.map((id) => recordArticleHistory(
            'FABRIC', id, req.user, ['approvalStatus'], { approvalStatus: 'PENDING' }, { approvalStatus: 'REJECTED' },
        )));
        return res.json({ success: true, rejected: result.count, skipped: ids.length - result.count });
    };

    // ADMIN only, Fabric Rejected page: REJECTED → PENDING (back to Fabric New Articles), like FG / GM.
    // One id (POST /fabric-article-data/:id/revert) or many ({ ids }). Non-REJECTED ids are skipped.
    static revertFabricRejected = async (req: Request, res: Response) => {
        const ids: string[] = req.params.id ? [req.params.id] : ((req.body as { ids?: string[] })?.ids ?? []);
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: 'No items selected' });
        }
        const rejectedIds = (await prisma.fabricArticleData.findMany({
            where: { id: { in: ids }, approvalStatus: 'REJECTED' }, select: { id: true },
        })).map((r) => r.id);
        if (rejectedIds.length === 0) {
            return res.status(400).json({ error: 'Only rejected articles can be reverted' });
        }
        const data = { approvalStatus: 'PENDING', sapSyncStatus: 'NOT_SYNCED', sapSyncMessage: null, approvedBy: null, approvedAt: null };
        const [result] = await prisma.$transaction([
            prisma.fabricArticleData.updateMany({ where: { id: { in: rejectedIds }, approvalStatus: 'REJECTED' }, data }),
            // Colours that were rejected with the generic go back with it.
            prisma.fabricVariantArticleData.updateMany({
                where: { genericArticleId: { in: rejectedIds }, approvalStatus: 'REJECTED' }, data,
            }),
        ]);
        void Promise.all(rejectedIds.map((id) => recordArticleHistory(
            'FABRIC', id, req.user, ['approvalStatus'], { approvalStatus: 'REJECTED' }, { approvalStatus: 'PENDING' },
        )));
        return res.json({ success: true, count: result.count, skipped: ids.length - result.count });
    };

    static deleteFGFabricArticles = async (req: Request, res: Response) => {
        const { ids } = req.body as { ids?: string[] };
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: 'ids array is required' });
        }
        const result = await prisma.fabricArticleData.deleteMany({
            where: { id: { in: ids }, fabricArticleType: 'FG' },
        });
        return res.json({ success: true, deleted: result.count });
    };

    // Client field → DB column mapping for fabric_article_data
    private static FABRIC_ARTICLE_DATA_FIELD_MAP: Record<string, string> = {
        division:                 'division',
        subDivision:              'subDivision',
        majorCategory:            'majorCategory',
        mcDescription:            'mcDescription',
        vendorName:               'vendorName',
        vendorCode:               'vendorCode',
        designNumber:             'designNumber',
        fabricArticleNumber:      'fabricArticleNumber',
        fabricArticleDescription: 'fabricArticleDescription',
        fabricRate:               'fabricRate',
        v2FabricRate:             'v2FabricRate',
        valueAddCost:             'valueAddCost',
        articleFashionType:       'articleFashionType',
        buyingType:               'buyingType',
        mrp:                      'rate',
        segment:                  'segment',
        // Fabric construction fields
        fabDiv:        'mFabDiv',
        yarn1:         'mYarn',
        mainMvgr:      'mFabMainMvgr1',
        fabricMainMvgr:'mFabMainMvgr2',
        fConstruction: 'mConstruction',
        fOunce:        'mOunz',
        fWidth:        'mWidth',
        mFab2:         'mWeave02',
        fCount:        'mCount',
        weave:         'mWeave01',
        composition:   'mComposition',
        finish:        'mFinish',
        gsm:           'mGsm',
        lycra:         'mLycra',
        uom:           'uom',
    };

    static updateFabricArticleData = async (req: Request, res: Response) => {
        const { id } = req.params;
        const body = req.body as Record<string, unknown>;

        const existing = await prisma.fabricArticleData.findUnique({ where: { id } });
        if (!existing) return res.status(404).json({ error: 'Item not found' });

        // APPROVED articles are locked — only allow updating fields that don't affect SAP sync.
        const APPROVED_ALLOWED: Set<string> = new Set(['fabricArticleDescription', 'vendorFabricRate', 'fabricArticleNumber', 'imageUrl']);
        if (existing.approvalStatus === 'APPROVED') {
            const incoming = Object.keys(body).filter(k => ApproverController.FABRIC_ARTICLE_DATA_FIELD_MAP[k]);
            const blocked = incoming.filter(k => !APPROVED_ALLOWED.has(k));
            if (blocked.length > 0) {
                return res.status(403).json({ error: 'Cannot update an approved item. It is locked for SAP sync.' });
            }
        }

        const data: Record<string, unknown> = {};
        for (const [clientKey, value] of Object.entries(body)) {
            const dbKey = ApproverController.FABRIC_ARTICLE_DATA_FIELD_MAP[clientKey];
            if (dbKey) data[dbKey] = value === undefined ? null : value;
        }
        if ('uom' in data) {
            const uom = String(data.uom ?? '').trim().toUpperCase();
            if (uom && !['YD', 'KG', 'M'].includes(uom)) {
                return res.status(400).json({ error: 'UOM must be YD, KG or M.' });
            }
            data.uom = uom || null;
        }
        if (Object.keys(data).length === 0) {
            return res.json(ApproverController.fabricArticleDataRowToItem(existing));
        }
        const row = await prisma.fabricArticleData.update({ where: { id }, data });
        void recordArticleHistory('FABRIC', id, req.user, Object.keys(data), existing, row);
        return res.json(ApproverController.fabricArticleDataRowToItem(row));
    };

    // Fabric Created page "Modify": the page has already patched SAP (FAB
    // characteristics only, via the RFC proxy); this saves the same changes to
    // fabric_article_data. Unlike PUT /fabric-article-data/:id it is allowed on
    // APPROVED rows, but only for the 15 FAB attributes + the description built
    // from them — everything else on a created fabric article stays locked.
    private static FABRIC_MODIFY_FIELDS = new Set<string>([
        'fabDiv', 'yarn1', 'mainMvgr', 'fabricMainMvgr', 'fabVdr', 'weave', 'mFab2',
        'fCount', 'gsm', 'fOunce', 'fConstruction', 'composition', 'finish', 'fWidth', 'lycra',
        'fabricArticleDescription', 'articleFashionType',
    ]);

    static modifyFabricArticleData = async (req: Request, res: Response) => {
        const { id } = req.params;
        const changes = req.body?.changes;
        if (!changes || typeof changes !== 'object' || Array.isArray(changes)) {
            return res.status(400).json({ error: 'changes object is required' });
        }

        const existing = await prisma.fabricArticleData.findUnique({ where: { id } });
        if (!existing) return res.status(404).json({ error: 'Item not found' });
        if (existing.approvalStatus !== 'APPROVED' || !existing.fabricArticleNumber) {
            return res.status(400).json({ error: 'Only created (approved) fabric articles with an article number can be modified.' });
        }

        const data: Record<string, unknown> = {};
        for (const [clientKey, value] of Object.entries(changes as Record<string, unknown>)) {
            if (!ApproverController.FABRIC_MODIFY_FIELDS.has(clientKey)) continue;
            // FG Created rows (type 'FG'): FAB only — fashion type isn't sent to SAP there.
            if (existing.fabricArticleType === 'FG' && clientKey === 'articleFashionType') continue;
            const dbKey = ApproverController.FABRIC_ARTICLE_DATA_FIELD_MAP[clientKey];
            if (!dbKey) continue;
            data[dbKey] = value === undefined || value === '' ? null : String(value);
        }
        if (Object.keys(data).length === 0) {
            return res.status(400).json({ error: 'Only FAB attributes and Article Fashion Type can be modified on a created fabric article.' });
        }

        const row = await prisma.fabricArticleData.update({ where: { id }, data });
        void recordArticleHistory('FABRIC', id, req.user, Object.keys(data), existing, row);
        console.log(`[fabric-modify] ${existing.fabricArticleNumber} by ${req.user?.email ?? '?'}: ${Object.keys(data).join(', ')}`);
        return res.json(ApproverController.fabricArticleDataRowToItem(row));
    };

    private static fabricVariantRowToItem(r: any) {
        return {
            id:                  r.id,
            genericArticleId:    r.genericArticleId ?? null,
            genericArticleNumber:r.genericArticleNumber ?? null,
            variantColor:        r.variantColor ?? null,
            variantArticleNumber:r.variantArticleNumber ?? null,
            division:            r.division ?? null,
            subDivision:         r.subDivision ?? null,
            majorCategory:       r.majorCategory ?? null,
            mcDescription:       r.mcDescription ?? null,
            vendorName:          r.vendorName ?? null,
            vendorCode:          r.vendorCode ?? null,
            designNumber:        r.designNumber ?? null,
            mrp:                 r.mrp != null ? Number(r.mrp) : null,
            rate:                r.rate != null ? Number(r.rate) : null,
            approvalStatus:      r.approvalStatus ?? 'PENDING',
            approvedAt:          r.approvedAt?.toISOString() ?? null,
            sapSyncStatus:       r.sapSyncStatus ?? 'NOT_SYNCED',
            sapSyncMessage:      r.sapSyncMessage ?? null,
            imageUrl:            r.imageUrl ?? null,
            userName:            r.userName ?? null,
            createdAt:           r.createdAt.toISOString(),
            updatedAt:           r.updatedAt.toISOString(),
        };
    }

    static getFabricArticleVariants = async (req: Request, res: Response) => {
        const { genericId } = req.params;
        const rows = await prisma.fabricVariantArticleData.findMany({
            where: { genericArticleId: genericId },
            orderBy: { createdAt: 'asc' },
        });
        return res.json({ data: rows.map((r) => ApproverController.fabricVariantRowToItem(r)) });
    };

    static addFabricArticleVariants = async (req: Request, res: Response) => {
        const { genericId } = req.params;
        const { colors } = req.body as { colors?: string[] };

        if (!Array.isArray(colors) || colors.length === 0) {
            return res.status(400).json({ error: 'colors array is required' });
        }

        const parent = await prisma.fabricArticleData.findUnique({ where: { id: genericId } });
        if (!parent) return res.status(404).json({ error: 'Generic article not found' });

        const existing = await prisma.fabricVariantArticleData.findMany({
            where: { genericArticleId: genericId },
            select: { variantColor: true },
        });
        const existingColors = new Set(existing.map((e) => (e.variantColor ?? '').toUpperCase()));

        const toCreate = colors.filter((c) => !existingColors.has(c.toUpperCase()));
        if (toCreate.length === 0) return res.status(409).json({ error: 'All selected colors already exist' });

        const rows = await prisma.$transaction(
            toCreate.map((color) =>
                prisma.fabricVariantArticleData.create({
                    data: {
                        genericArticleId:     genericId,
                        genericArticleNumber: parent.fabricArticleNumber ?? null,
                        variantColor:         color,
                        division:             parent.division ?? null,
                        subDivision:          parent.subDivision ?? null,
                        majorCategory:        parent.majorCategory ?? null,
                        mcDescription:        parent.mcDescription ?? null,
                        vendorName:           parent.vendorName ?? null,
                        vendorCode:           parent.vendorCode ?? null,
                        designNumber:         parent.designNumber ?? null,
                        // Fabric: rate = parent's rate (sent to SAP as NET_PRICE and MRP); mrp stays empty in the DB.
                        rate:                 parent.rate ?? null,
                        // Fabric colours have no photo of their own: always the generic's (2026-12-28).
                        imageUrl:             parent.imageUrl ?? null,
                        userName:             parent.userName ?? null,
                    },
                })
            )
        );

        return res.status(201).json({ count: rows.length, created: rows.map((r) => ApproverController.fabricVariantRowToItem(r)) });
    };

    static updateFabricArticleVariant = async (req: Request, res: Response) => {
        const { id } = req.params;
        const body = req.body as Record<string, unknown>;

        const existing = await prisma.fabricVariantArticleData.findUnique({ where: { id } });
        if (!existing) return res.status(404).json({ error: 'Variant not found' });

        const ALLOWED_KEYS = new Set(['vendorName', 'vendorCode', 'mrp', 'rate', 'variantColor', 'imageUrl']);
        const data: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(body)) {
            if (!ALLOWED_KEYS.has(k)) continue;
            if (k === 'mrp' || k === 'rate') {
                data[k] = v !== '' && v != null ? Number(v) : null;
            } else {
                data[k] = v || null;
            }
        }

        if (Object.keys(data).length === 0) return res.json(ApproverController.fabricVariantRowToItem(existing));
        const row = await prisma.fabricVariantArticleData.update({ where: { id }, data });
        return res.json(ApproverController.fabricVariantRowToItem(row));
    };

    static retryFabricArticleVariants = async (req: Request, res: Response) => {
        const { genericId } = req.params;
        const parent = await prisma.fabricArticleData.findUnique({ where: { id: genericId } });
        if (!parent) return res.status(404).json({ error: 'Generic article not found' });
        if (!parent.fabricArticleNumber) {
            return res.status(400).json({ error: 'Parent fabric article has not been submitted to SAP yet' });
        }
        const { submitFabricVariants } = await import('../services/zmmFabArtCreationService');
        await submitFabricVariants(genericId, parent.fabricArticleNumber, parent);
        const variants = await prisma.fabricVariantArticleData.findMany({ where: { genericArticleId: genericId } });
        const synced = variants.filter((v) => v.sapSyncStatus === 'SYNCED').length;
        const failed = variants.filter((v) => v.sapSyncStatus === 'FAILED').length;
        return res.json({ synced, failed, message: `${synced} synced, ${failed} failed` });
    };

    static deleteFabricArticleVariant = async (req: Request, res: Response) => {
        const { id } = req.params;
        const existing = await prisma.fabricVariantArticleData.findUnique({ where: { id } });
        if (!existing) return res.status(404).json({ error: 'Variant not found' });
        if (existing.approvalStatus === 'APPROVED') {
            return res.status(403).json({ error: 'Cannot delete an approved variant' });
        }
        await prisma.fabricVariantArticleData.delete({ where: { id } });
        return res.json({ success: true });
    };

    private static fabricArticleDataRowToItem(r: any) {
        return {
            id:                       r.id,
            isGeneric:                r.source === 'SRM',
            imageUrl:                 r.imageUrl ?? null,
            backImageUrl:             r.backImageUrl ?? null,
            articleNumber:            r.fabricArticleNumber ?? null,
            fabricArticleNumber:      r.fabricArticleNumber ?? null,
            fabricArticleDescription: r.fabricArticleDescription ?? null,
            fabricArticleType:        r.fabricArticleType ?? null,
            division:                 r.division ?? null,
            subDivision:              r.subDivision ?? null,
            majorCategory:            r.majorCategory ?? null,
            mcCode:                   null,
            mcDescription:            r.mcDescription ?? null,
            vendorName:               r.vendorName ?? null,
            vendorCode:               r.vendorCode ?? null,
            approvalStatus:           (r.approvalStatus ?? 'PENDING') as 'PENDING' | 'APPROVED' | 'REJECTED',
            approvedAt:               r.approvedAt?.toISOString() ?? null,
            sapSyncStatus:            (r.sapSyncStatus ?? 'NOT_SYNCED') as any,
            sapSyncMessage:           r.sapSyncMessage ?? null,
            userName:                 r.userName ?? null,
            createdAt:                r.createdAt.toISOString(),
            updatedAt:                r.updatedAt.toISOString(),
            // Fabric construction fields
            fabDiv:      r.mFabDiv ?? null,
            yarn1:       r.mYarn ?? null,
            mainMvgr:    r.mFabMainMvgr1 ?? null,
            fabricMainMvgr: r.mFabMainMvgr2 ?? null,
            fConstruction: r.mConstruction ?? null,
            fOunce:      r.mOunz ?? null,
            fWidth:      r.mWidth ?? null,
            mFab2:       r.mWeave02 ?? null,
            fCount:      r.mCount ?? null,
            weave:       r.mWeave01 ?? null,
            composition: r.mComposition ?? null,
            finish:      r.mFinish ?? null,
            gsm:         r.mGsm ?? null,
            lycra:       r.mLycra ?? null,
            uom:         r.uom ?? null,
            designNumber:       r.designNumber ?? null,
            fabricRate:         r.fabricRate != null ? Number(r.fabricRate) : null,
            v2FabricRate:       r.v2FabricRate != null ? Number(r.v2FabricRate) : null,
            valueAddCost:       r.valueAddCost != null ? Number(r.valueAddCost) : null,
            articleFashionType: r.articleFashionType ?? null,
            buyingType: r.buyingType ?? null,
            source: r.source ?? null,
            pptNumber: r.pptNumber ?? null,
            mrp: r.rate != null ? Number(r.rate) : null,
            segment: r.segment ?? null,
            // AI extraction result {"M_FAB_DIV":"K", ...} — shown read-only next to the FAB values.
            fabricAiAttributes: r.fabricAiAttributes ?? null,
            // Fields not present in fabric_article_data — nulled out
            rate: null,
            colour: null, wash: null, shade: null, weight: null,
            referenceArticleNumber: null, referenceArticleDescription: null,
            articleDescription: null,
            fashionGrid: null,
            ageGroup: null, impAtrbt2: null,
            season: null, year: null, hsnTaxCode: null,
            collar: null, collarStyle: null, neck: null, neckDetails: null,
            placket: null, fatherBelt: null, childBelt: null,
            sleeve: null, sleeveFold: null, bottomFold: null,
            noOfPocket: null, pocketType: null, extraPocket: null,
            fit: null, pattern: null, length: null,
            bodyArticle: null, bodyArticleDescription: null,
            sapArticleId: null, approver: null,
        };
    }

    static createBodyArticleFromFG = async (req: Request, res: Response) => {
        const { ids, bodyDescriptions, attributeOverrides, submitNow } = req.body as {
            ids?: string[];
            submitNow?: boolean;
            // Per-id override for bodyArticleDescription (live computed value from frontend UI).
            bodyDescriptions?: Record<string, string | null>;
            // Per-id override for body construction attributes (unsaved localValues from Created page).
            attributeOverrides?: Record<string, {
                collar?: string | null; collarStyle?: string | null;
                neck?: string | null; neckDetails?: string | null;
                placket?: string | null; fatherBelt?: string | null; childBelt?: string | null;
                sleeve?: string | null; sleeveFold?: string | null; mSet?: string | null;
                bottomFold?: string | null; noOfPocket?: string | null;
                pocketType?: string | null; extraPocket?: string | null;
                fit?: string | null; pattern?: string | null; length?: string | null;
            }>;
        };
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: 'ids array is required' });
        }

        const rawItems = await prisma.extractionResultFlat.findMany({
            where: { id: { in: ids } },
            select: {
                id: true, articleNumber: true, designNumber: true, division: true, subDivision: true,
                majorCategory: true, mcCode: true, vendorName: true, vendorCode: true,
                season: true, year: true, hsnTaxCode: true, imageUrl: true, userName: true,
                bodyArticleDescription: true,
                collar: true, collarStyle: true, neck: true, neckDetails: true,
                placket: true, fatherBelt: true, childBelt: true,
                sleeve: true, sleeveFold: true, mSet: true,
                bottomFold: true, noOfPocket: true, pocketType: true, extraPocket: true,
                fit: true, pattern: true, length: true,
                gsm: true,
            },
        });

        if (rawItems.length === 0) {
            return res.status(404).json({ error: 'No items found for the given ids' });
        }

        // Apply frontend-supplied overrides so unsaved attribute changes on the Created page
        // (before Modify is clicked) are used instead of stale DB values.
        const items = rawItems.map((item) => {
            const attrOv = attributeOverrides?.[item.id];
            return {
                ...item,
                bodyArticleDescription: bodyDescriptions?.[item.id] !== undefined
                    ? bodyDescriptions[item.id]
                    : item.bodyArticleDescription,
                ...(attrOv ? {
                    collar:      attrOv.collar      !== undefined ? attrOv.collar      : item.collar,
                    collarStyle: attrOv.collarStyle !== undefined ? attrOv.collarStyle : item.collarStyle,
                    neck:        attrOv.neck        !== undefined ? attrOv.neck        : item.neck,
                    neckDetails: attrOv.neckDetails !== undefined ? attrOv.neckDetails : item.neckDetails,
                    placket:     attrOv.placket     !== undefined ? attrOv.placket     : item.placket,
                    fatherBelt:  attrOv.fatherBelt  !== undefined ? attrOv.fatherBelt  : item.fatherBelt,
                    childBelt:   attrOv.childBelt   !== undefined ? attrOv.childBelt   : item.childBelt,
                    sleeve:      attrOv.sleeve      !== undefined ? attrOv.sleeve      : item.sleeve,
                    sleeveFold:  attrOv.sleeveFold  !== undefined ? attrOv.sleeveFold  : item.sleeveFold,
                    mSet:        attrOv.mSet        !== undefined ? attrOv.mSet        : item.mSet,
                    bottomFold:  attrOv.bottomFold  !== undefined ? attrOv.bottomFold  : item.bottomFold,
                    noOfPocket:  attrOv.noOfPocket  !== undefined ? attrOv.noOfPocket  : item.noOfPocket,
                    pocketType:  attrOv.pocketType  !== undefined ? attrOv.pocketType  : item.pocketType,
                    extraPocket: attrOv.extraPocket !== undefined ? attrOv.extraPocket : item.extraPocket,
                    fit:         attrOv.fit         !== undefined ? attrOv.fit         : item.fit,
                    pattern:     attrOv.pattern     !== undefined ? attrOv.pattern     : item.pattern,
                    length:      attrOv.length      !== undefined ? attrOv.length      : item.length,
                } : {}),
            };
        });

        // Check 1: a body article for the same majorCategory + bodyArticleDescription already exists.
        // Only a row that carries a body article number counts as "already present" — that is the
        // number the user is told to reuse. Rows still waiting in the New Articles tab have no
        // number yet, so blocking on them told the user an article "is already Present: N/A" and
        // left them with nothing to act on; those are caught at SAP submit instead
        // (zmmBodyArtCreationService blocks a duplicate grid with the real number).
        // This flat article's own row is excluded — Check 2 below owns that case.
        for (const item of items) {
            if (item.majorCategory && item.bodyArticleDescription) {
                const descMatch = await prisma.bodyArticleData.findFirst({
                    where: {
                        majorCategory:          { equals: item.majorCategory, mode: 'insensitive' },
                        bodyArticleDescription: { equals: item.bodyArticleDescription, mode: 'insensitive' },
                        bodyArticleNumber:      { not: null },
                        // Explicit OR rather than `flatId: { not: item.id }` so master rows
                        // uploaded without a flatId still count as duplicates.
                        OR: [{ flatId: null }, { flatId: { not: item.id } }],
                    },
                    select: { bodyArticleNumber: true },
                });
                if (descMatch) {
                    // Auto-fill bodyArticle on the flat row so the FG article card shows the number
                    if (descMatch.bodyArticleNumber) {
                        await prisma.extractionResultFlat.update({
                            where: { id: item.id },
                            data: { bodyArticle: descMatch.bodyArticleNumber },
                        }).catch(() => {});
                    }
                    return res.status(409).json({
                        error: `For this ${item.majorCategory} Major Category, Body Article is already Present: ${descMatch.bodyArticleNumber}`,
                        bodyArticleNumber: descMatch.bodyArticleNumber,
                        flatId: item.id,
                    });
                }
            }
        }

        // Check 2: per-flatId logic —
        //   a) APPROVED row with the same new desc → block (true duplicate, already approved)
        //   b) PENDING or REJECTED row exists → update with new attributes (re-submission)
        //   c) no matching row → create fresh
        const existing = await prisma.bodyArticleData.findMany({
            where: { flatId: { in: ids } },
            select: { id: true, flatId: true, bodyArticleNumber: true, majorCategory: true, sapSyncStatus: true, bodyArticleDescription: true, approvalStatus: true },
        });

        // Parse a GSM value that may be a range like "100 - 120" → average 110, or a single
        // number "150" → 150. Returns 0 (stored as null) when the source is blank/missing.
        const parseGsmAverage = (raw: string | null | undefined): number | null => {
            if (!raw?.trim()) return null;
            const parts = raw.trim().split(/\s*-\s*/).map(s => parseFloat(s)).filter(n => !isNaN(n));
            if (parts.length === 0) return null;
            return Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 100) / 100;
        };

        const bodyArticleData = (item: typeof items[0]) => {
            const gsmVal = parseGsmAverage(item.gsm);
            return {
            flatId:                 item.id,
            articleNumber:          item.articleNumber,
            designNumber:           item.designNumber,
            division:               item.division,
            subDivision:            item.subDivision,
            majorCategory:          item.majorCategory,
            mcCode:                 item.mcCode,
            vendorName:             item.vendorName,
            vendorCode:             item.vendorCode,
            season:                 item.season,
            year:                   item.year,
            hsnTaxCode:             item.hsnTaxCode,
            imageUrl:               item.imageUrl,
            userName:               item.userName,
            bodyArticleType:        'FG' as const,
            bodyArticleDescription: item.bodyArticleDescription,
            mCollarType:            item.collar,
            mCollarStyle:           item.collarStyle,
            mNeckType:              item.neck,
            mNeckStyle:             item.neckDetails,
            mPlacket:               item.placket,
            mBltType:               item.fatherBelt,
            mBltStyle:              item.childBelt,
            mSleevesMainStyle:      item.sleeve,
            mSleeveFold:            item.sleeveFold,
            mSet:                   item.mSet,
            mBtmFold:               item.bottomFold,
            mNoOfPocket:            item.noOfPocket,
            mPocket:                item.pocketType,
            mExtraPocket:           item.extraPocket,
            mFit:                   item.fit,
            mBodyStyle:             item.pattern,
            mLength:                item.length,
            gsm:                    gsmVal,
            preciseGsm:             gsmVal,
            };
        };

        // Group existing rows by flatId (multiple rows per flatId are possible)
        const existingRowsByFlatId = new Map<string, typeof existing>();
        for (const ex of existing) {
            const key = ex.flatId ?? '';
            if (!existingRowsByFlatId.has(key)) existingRowsByFlatId.set(key, []);
            existingRowsByFlatId.get(key)!.push(ex);
        }

        const toUpdate: Array<{ item: typeof items[0]; existingId: string }> = [];
        const toCreate: typeof items = [];

        for (const item of items) {
            const rows = existingRowsByFlatId.get(item.id) ?? [];

            // a) Block if the new desc is already APPROVED with a body article number for this
            //    flatId — same message as Check 1 so the user knows which number to reuse.
            //    An APPROVED row with no number means the SAP submit failed (e.g. timed out);
            //    it falls through to b) and is re-submitted rather than blocked with "N/A".
            const approvedSameDesc = rows.find(
                (r) => r.approvalStatus === 'APPROVED'
                    && !!r.bodyArticleNumber
                    && (r.bodyArticleDescription ?? '').trim() === (item.bodyArticleDescription ?? '').trim()
            );
            if (approvedSameDesc) {
                await prisma.extractionResultFlat.update({
                    where: { id: item.id },
                    data: { bodyArticle: approvedSameDesc.bodyArticleNumber },
                }).catch(() => {});
                return res.status(409).json({
                    error: `For this ${approvedSameDesc.majorCategory} Major Category, Body Article is already Present: ${approvedSameDesc.bodyArticleNumber}`,
                    bodyArticleNumber: approvedSameDesc.bodyArticleNumber,
                    flatId: item.id,
                    duplicateFlatIds: [item.id],
                });
            }

            // b) Update an existing PENDING / REJECTED row, or an APPROVED row whose SAP
            //    submit never returned a number
            const pendingOrRejected = rows.find(
                (r) => r.approvalStatus === 'PENDING' || r.approvalStatus === 'REJECTED'
                    || (r.approvalStatus === 'APPROVED' && !r.bodyArticleNumber)
            );
            if (pendingOrRejected) {
                toUpdate.push({ item, existingId: pendingOrRejected.id });
            } else {
                // c) No PENDING/REJECTED row — create fresh
                toCreate.push(item);
            }
        }

        // Collect (bodyArticleDataId → flatId) so we can write back SAP numbers when submitNow=true.
        type BodyEntry = { bodyRowId: string; flatId: string };
        const toSubmitEntries: BodyEntry[] = [];

        await Promise.all([
            ...toUpdate.map(({ item, existingId }) =>
                prisma.bodyArticleData.update({
                    where: { id: existingId },
                    data: {
                        ...bodyArticleData(item),
                        approvalStatus: submitNow ? 'APPROVED' : 'PENDING',
                        sapSyncStatus:  'NOT_SYNCED',
                        sapSyncMessage: null,
                    },
                }).then(() => { toSubmitEntries.push({ bodyRowId: existingId, flatId: item.id }); })
            ),
            ...toCreate.map((item) =>
                prisma.bodyArticleData.create({
                    data: {
                        ...bodyArticleData(item),
                        ...(submitNow ? { approvalStatus: 'APPROVED' } : {}),
                    },
                }).then((row) => { toSubmitEntries.push({ bodyRowId: row.id, flatId: item.id }); })
            ),
        ]);

        if (submitNow && toSubmitEntries.length > 0) {
            const { submitBodyArticles } = await import('../services/zmmBodyArtCreationService');
            const submitResult = await submitBodyArticles(toSubmitEntries.map((e) => e.bodyRowId));

            // Write the SAP-issued body article number back to extraction_results_flat.body_article
            await Promise.all(
                submitResult.results
                    .filter((r) => r.success && r.sapArticleNumber)
                    .map(async (r) => {
                        const entry = toSubmitEntries.find((e) => e.bodyRowId === r.id);
                        if (entry?.flatId) {
                            await prisma.extractionResultFlat.update({
                                where: { id: entry.flatId },
                                data: { bodyArticle: r.sapArticleNumber },
                            });
                        }
                    }),
            );

            return res.json({ success: true, created: toSubmitEntries.length, results: submitResult.results });
        }

        return res.json({ success: true, created: toSubmitEntries.length });
    };

    // Division → fabric master lookup. K/RFD_K → KNITS_MIX (mFabDiv K),
    // W/RFD_W → WOVEN_MIX (W), DNM → DENIM_MIX (D).
    // Static fabric master mapping from FABRIC MASTER MIX VDR.XLSX
    // Key = FG article's fabDiv value. All fabric_article_data fields come from here — never from the FG article's garment division.
    private static readonly DIVISION_TO_FABRIC: Record<string, { division: string; subDivision: string; majorCategory: string; mcDes: string; mFabDiv: string }> = {
        K:     { division: 'K', subDivision: 'K_MIX', majorCategory: 'KNITS_MIX', mcDes: 'KNITS_MIX', mFabDiv: 'K'     },
        RFD_K: { division: 'K', subDivision: 'K_MIX', majorCategory: 'KNITS_MIX', mcDes: 'KNITS_MIX', mFabDiv: 'RFD_K' },
        W:     { division: 'W', subDivision: 'W_MIX', majorCategory: 'WOVEN_MIX', mcDes: 'WOVEN_MIX', mFabDiv: 'W'     },
        RFD_W: { division: 'W', subDivision: 'W_MIX', majorCategory: 'WOVEN_MIX', mcDes: 'WOVEN_MIX', mFabDiv: 'RFD_W' },
        DNM:   { division: 'D', subDivision: 'D_MIX', majorCategory: 'DENIM_MIX', mcDes: 'DENIM_MIX', mFabDiv: 'DNM'   },
    };

    static createFabricArticleFromFG = async (req: Request, res: Response) => {
        const { ids, submitNow, skipFlatUpdate, overrides } = req.body as {
            ids?: string[];
            submitNow?: boolean;
            skipFlatUpdate?: boolean;
            // Optional field overrides (extraction_results_flat field names) sent by the
            // Created-page modify flow so the fabric article is built from current UI
            // values rather than potentially-stale DB values.
            overrides?: Record<string, unknown>;
        };
        if (!Array.isArray(ids) || ids.length === 0) {
            return res.status(400).json({ error: 'ids array is required' });
        }

        // Fetch Construction & Fabric fields from the source FG article rows
        const items = await prisma.extractionResultFlat.findMany({
            where: { id: { in: ids } },
            select: {
                id: true, articleNumber: true, designNumber: true, pptNumber: true,
                majorCategory: true, division: true, subDivision: true,
                vendorName: true, vendorCode: true,
                imageUrl: true, userName: true,
                fabricArticleDescription: true,
                autoBgt: true, roughV2: true, vendorFabricRate: true, finalCost: true,
                roughRatio: true, roughConsumptionKg: true, roughConsumptionMeter: true,
                preciseRatio: true, preciseConsumptionKg: true, preciseConsumptionMeter: true,
                cuttingBgtPrVal: true, cuttingActPrVal: true, cuttingVendorPrVal: true, cuttingFinalPrVal: true,
                stitchingBgtPrVal: true, stitchingActPrVal: true, stitchingVendorPrVal: true, stitchingFinalPrVal: true,
                ironingBgtPrVal: true, ironingActPrVal: true, ironingVendorPrVal: true, ironingFinalPrVal: true,
                finishingBgtPrVal: true, finishingActPrVal: true, finishingVendorPrVal: true, finishingFinalPrVal: true, totalBgtPrVal: true, totalActPrVal: true, totalVendorPrVal: true, totalFinalPrVal: true,
                bTrimType: true, bTrimTotalAutoBgt: true, bTrimTotalRoughV2: true, bTrimTotalVdrCost: true, bTrimTotalFinalCost: true,
                mBtnAutoBgt: true, mBtnRoughV2: true, mBtnVdrCost: true, mBtnFinalCost: true,
                dcAutoBgt: true, dcRoughV2: true, dcVdrCost: true, dcFinalCost: true,
                zipAutoBgt: true, zipRoughV2: true, zipVdrCost: true, zipFinalCost: true,
                patchAutoBgt: true, patchRoughV2: true, patchVdrCost: true, patchFinalCost: true,
                hTrfAutoBgt: true, hTrfRoughV2: true, hTrfVdrCost: true, hTrfFinalCost: true,
                elasticAutoBgt: true, elasticRoughV2: true, elasticVdrCost: true, elasticFinalCost: true,
                fusingAutoBgt: true, fusingRoughV2: true, fusingVdrCost: true, fusingFinalCost: true,
                badgeAutoBgt: true, badgeRoughV2: true, badgeVdrCost: true, badgeFinalCost: true,
                rivetAutoBgt: true, rivetRoughV2: true, rivetVdrCost: true, rivetFinalCost: true,
                tapeAutoBgt: true, tapeRoughV2: true, tapeVdrCost: true, tapeFinalCost: true,
                otherAutoBgt: true, otherRoughV2: true, otherVdrCost: true, otherFinalCost: true,
                adjusterAutoBgt: true, adjusterRoughV2: true, adjusterVdrCost: true, adjusterFinalCost: true,
                brotchAutoBgt: true, brotchRoughV2: true, brotchVdrCost: true, brotchFinalCost: true,
                buckleAutoBgt: true, buckleRoughV2: true, buckleVdrCost: true, buckleFinalCost: true,
                eyeletsAutoBgt: true, eyeletsRoughV2: true, eyeletsVdrCost: true, eyeletsFinalCost: true,
                hangingDRingAutoBgt: true, hangingDRingRoughV2: true, hangingDRingVdrCost: true, hangingDRingFinalCost: true,
                hookAutoBgt: true, hookRoughV2: true, hookVdrCost: true, hookFinalCost: true,
                labelAutoBgt: true, labelRoughV2: true, labelVdrCost: true, labelFinalCost: true,
                laceAutoBgt: true, laceRoughV2: true, laceVdrCost: true, laceFinalCost: true,
                pockettingFabricAutoBgt: true, pockettingFabricRoughV2: true, pockettingFabricVdrCost: true, pockettingFabricFinalCost: true,
                pockettingReadymadeAutoBgt: true, pockettingReadymadeRoughV2: true, pockettingReadymadeVdrCost: true, pockettingReadymadeFinalCost: true,
                santaAutoBgt: true, santaRoughV2: true, santaVdrCost: true, santaFinalCost: true,
                stopperAutoBgt: true, stopperRoughV2: true, stopperVdrCost: true, stopperFinalCost: true,
                tagAutoBgt: true, tagRoughV2: true, tagVdrCost: true, tagFinalCost: true,
                tasselsAutoBgt: true, tasselsRoughV2: true, tasselsVdrCost: true, tasselsFinalCost: true,
                collarAutoBgt: true, collarRoughV2: true, collarVdrCost: true, collarFinalCost: true, aopAutoBgt: true, aopRoughV2: true, aopVdrCost: true, aopFinalCost: true, ribAutoBgt: true, ribRoughV2: true, ribVdrCost: true, ribFinalCost: true, btCollarType: true, btCollarStyle: true, btCollarClr: true, collarRate: true, collarQty: true, btAopType: true, btAopStyle: true, btAopClr: true, aopRate: true, aopQty: true, btRibType: true, btRibStyle: true, btRibClr: true, ribRate: true, ribQty: true,
                mBtnRate: true, mBtnQty: true, dcRate: true, dcQty: true, zipRate: true, zipQty: true, patchRate: true, patchQty: true, hTrfRate: true, hTrfQty: true, elasticRate: true, elasticQty: true, fusingRate: true, fusingQty: true, badgeRate: true, badgeQty: true, rivetRate: true, rivetQty: true, tapeRate: true, tapeQty: true, otherRate: true, otherQty: true, adjusterRate: true, adjusterQty: true, brotchRate: true, brotchQty: true, buckleRate: true, buckleQty: true, eyeletsRate: true, eyeletsQty: true, hangingDRingRate: true, hangingDRingQty: true, hookRate: true, hookQty: true, labelRate: true, labelQty: true, laceRate: true, laceQty: true, pockettingFabricRate: true, pockettingFabricQty: true, pockettingReadymadeRate: true, pockettingReadymadeQty: true, santaRate: true, santaQty: true, stopperRate: true, stopperQty: true, tagRate: true, tagQty: true, tasselsRate: true, tasselsQty: true,
                printAutoBgt: true, printRoughV2: true, printVendorCost: true, printFinalCost: true,
                embAutoBgt: true, embRoughV2: true, embVendorCost: true, embFinalCost: true,
                washingAutoBgt: true, washingRoughV2: true, washingVendorCost: true, washingFinalCost: true,
                vaddTotalAutoBgt: true, vaddTotalRoughV2: true, vaddTotalVendorCost: true, vaddTotalFinalCost: true,
                pkgCostType: true, boppNetPrice: true, ctnNetPrice: true, barcodeNetPrice: true,
                kimbleNetPrice: true, taftaNetPrice: true, threadNetPrice: true,
                mrp: true, segment: true,
                articleFashionType: true,
                fabDiv: true, yarn1: true,
                mainMvgr: true, fabricMainMvgr: true,
                fConstruction: true, fOunce: true, fWidth: true,
                mFab2: true, fCount: true, weave: true,
                composition: true, finish: true, gsm: true, lycra: true,
            },
        });

        if (items.length === 0) {
            return res.status(404).json({ error: 'No items found for the given ids' });
        }

        // All fabric_article_data fields come from the static DIVISION_TO_FABRIC map (Excel reference),
        // keyed by the FG article's fabDiv (K/W/D/DNM). Never use the FG garment division (MENS/WOMENS etc.).
        type FabRowEntry = { fabricRowId: string; flatId: string };
        const toSubmit: FabRowEntry[] = [];

        for (const rawItem of items) {
            // Merge UI overrides (if provided) over the DB row so the fabric article
            // is built from the current UI values, not potentially-stale DB values.
            const item = overrides ? { ...rawItem, ...overrides } : rawItem;

            const desc = item.fabricArticleDescription;
            if (!desc) continue;

            const fabDivKey = (item.fabDiv || '').trim().toUpperCase();
            const mapped = ApproverController.DIVISION_TO_FABRIC[fabDivKey];
            if (!mapped) {
                return res.status(400).json({ error: `Cannot resolve fabric master for fabDiv "${item.fabDiv}". Expected K, W, D, or DNM.` });
            }

            const fabricFields = {
                fabricArticleType:        'FG',
                vendorName:               'MIX VENDOR',
                vendorCode:               '200681',
                designNumber:             item.designNumber,
                pptNumber:                item.pptNumber,
                rate:                     item.mrp ?? null,
                // By vendor fabric rate (Fabric Segment master), not the garment's own segment (2026-12-29).
                segment:                  computeFabricSegment(item.vendorFabricRate, mapped.division),
                imageUrl:                 item.imageUrl,
                userName:                 item.userName,
                division:                 mapped.division,
                subDivision:              mapped.subDivision,
                majorCategory:            mapped.majorCategory,
                mcDescription:            mapped.mcDes,
                mFabDiv:                  mapped.mFabDiv,
                fabricArticleDescription: desc,
                articleFashionType:       'C',
                mYarn:           item.yarn1,
                mFabMainMvgr1:   item.mainMvgr,
                mFabMainMvgr2:   item.fabricMainMvgr,
                mConstruction:   item.fConstruction,
                mOunz:           item.fOunce,
                mWidth:          item.fWidth,
                mWeave02:        item.mFab2,
                mCount:          item.fCount,
                mWeave01:        item.weave,
                mComposition:    item.composition,
                mFinish:         item.finish,
                mGsm:            item.gsm,
                mLycra:          item.lycra,
                fabricRate:      item.vendorFabricRate ?? null,
            };

            // Priority 1: block if any row with same desc is already APPROVED and has a number
            const existingByDesc = await prisma.fabricArticleData.findFirst({
                where: {
                    fabricArticleDescription: { equals: desc, mode: 'insensitive' },
                    approvalStatus: 'APPROVED',
                    fabricArticleNumber: { not: null },
                },
                select: { id: true, fabricArticleNumber: true },
            });
            if (existingByDesc) {
                // Same as Create Body Article: auto-fill the existing number on the FG row so the
                // card shows it. Modify mode (skipFlatUpdate) stages it in the UI instead.
                if (!skipFlatUpdate && existingByDesc.fabricArticleNumber) {
                    await prisma.extractionResultFlat.update({
                        where: { id: item.id },
                        data: { fabricArticleNumber: existingByDesc.fabricArticleNumber },
                    }).catch(() => {});
                }
                return res.status(409).json({
                    error: `Fabric Article already created for this description. Fabric Article No: ${existingByDesc.fabricArticleNumber}`,
                    fabricArticleNumber: existingByDesc.fabricArticleNumber,
                });
            }

            // Priority 2: same flat_id, PENDING, no number → update and retry SAP
            const existingByFlatId = await prisma.fabricArticleData.findFirst({
                where: { flatId: item.id, approvalStatus: 'PENDING', fabricArticleNumber: null },
            });
            if (existingByFlatId) {
                const updatedRow = await prisma.fabricArticleData.update({
                    where: { id: existingByFlatId.id },
                    data: fabricFields,
                });
                void recordArticleHistory('FABRIC', updatedRow.id, req.user, Object.keys(fabricFields), existingByFlatId, updatedRow);
                toSubmit.push({ fabricRowId: existingByFlatId.id, flatId: item.id });
                continue;
            }

            // Priority 3: create a fresh row for this flat_id
            const newRow = await prisma.fabricArticleData.create({
                data: { flatId: item.id, ...fabricFields },
            });
            toSubmit.push({ fabricRowId: newRow.id, flatId: item.id });
        }

        if (toSubmit.length === 0) {
            return res.json({ success: true, created: 0, results: [] });
        }

        // Immediately submit to SAP and write fabricArticleNumber back to extraction_results_flat.
        // When skipFlatUpdate=true (modify-mode flow), the SAP number is returned to the
        // frontend so it can be staged as a pending change and saved only when Modify is clicked.
        if (submitNow) {
            const { submitFabricArticles } = await import('../services/zmmFabArtCreationService');
            const submitResult = await submitFabricArticles(toSubmit.map((e) => e.fabricRowId), req.user?.id);

            if (!skipFlatUpdate) {
                await Promise.all(
                    submitResult.results
                        .filter((r) => r.success && r.sapArticleNumber)
                        .map(async (r) => {
                            const entry = toSubmit.find((e) => e.fabricRowId === r.id);
                            if (entry?.flatId) {
                                await prisma.extractionResultFlat.update({
                                    where: { id: entry.flatId },
                                    data: { fabricArticleNumber: r.sapArticleNumber },
                                });
                            }
                        }),
                );
            }

            return res.json({ success: true, created: toSubmit.length, results: submitResult.results });
        }

        return res.json({ success: true, created: toSubmit.length });
    };

    static getMajorCategoryDetails = async (req: Request, res: Response) => {
        const { div, mcStatus, search } = req.query as Record<string, string>;

        const where: any = {};
        if (div && div !== 'ALL') where.div = { equals: div, mode: 'insensitive' };
        if (mcStatus && mcStatus !== 'ALL') where.mcStatus = mcStatus;
        if (search) {
            where.OR = [
                { majCat:  { contains: search, mode: 'insensitive' } },
                { mcCode:  { contains: search, mode: 'insensitive' } },
                { mcDes:   { contains: search, mode: 'insensitive' } },
                { hsnCode: { contains: search, mode: 'insensitive' } },
                { subDiv:  { contains: search, mode: 'insensitive' } },
            ];
        }

        const rows = await prisma.majorCategoryDetails.findMany({
            where,
            orderBy: [{ div: 'asc' }, { subDiv: 'asc' }, { majCat: 'asc' }],
        });

        return res.json({ data: rows, total: rows.length });
    };

    // ─── GM Article SAP Submission ───────────────────────────────────────────────

    static submitGmArticles = async (req: Request, res: Response): Promise<void> => {
        const { ids } = req.body as { ids?: string[] };
        if (!Array.isArray(ids) || ids.length === 0) {
            res.status(400).json({ error: 'ids array is required' });
            return;
        }
        // Purchasing-blocked vendor (v2srm flag) → nothing is submitted.
        {
            const { blockedVendorSubmitMessage } = await import('../services/vendorBlockedSyncService');
            const rows = await prisma.gmArticleData.findMany({
                where: { id: { in: ids } },
                select: { id: true, vendorCode: true, designNumber: true },
            });
            const msg = await blockedVendorSubmitMessage(rows);
            if (msg) {
                res.status(422).json({ error: 'VENDOR_BLOCKED', detail: msg });
                return;
            }
        }
        const { submitGmArticles } = await import('../services/zmmGMArtCreationService');
        const result = await submitGmArticles(ids, (req as any).user?.name ?? null, req.user?.id);

        // Then create their colour × size variants in SAP (ZMM_VAR_ART_CRT_V8), like FG.
        const createdIds = result.results.filter(r => r.success).map(r => r.id);
        let variants: GmVariantSyncSummary | null = null;
        if (createdIds.length > 0) {
            try {
                const userId = (req as any).user?.id;
                variants = await syncGmVariantsToSap(createdIds, userId ? Number(userId) : null);
            } catch (err: any) {
                console.error('[GM_VARIANTS] Variant sync after submit failed:', err?.message);
            }
        }

        const allOk = result.results.every(r => r.success) && (!variants || variants.failed === 0);
        // Failed rows also get the plain-language reason for the popup.
        const failedIds = result.results.filter(r => !r.success).map(r => r.id);
        const majCats = failedIds.length > 0
            ? new Map((await prisma.gmArticleData.findMany({ where: { id: { in: failedIds } }, select: { id: true, majorCategory: true } }))
                .map(r => [r.id, r.majorCategory]))
            : new Map<string, string | null>();
        const results = result.results.map(r => r.success
            ? r
            : { ...r, displayError: buildSapDisplayError(r.message, { majorCategory: majCats.get(r.id) }) });
        res.status(allOk ? 200 : 207).json({ ...result, results, variants });
    };

    // POST /api/approver/gm-articles/:genericId/retry-variants
    // Re-sends GM variants without an article number (FAILED / NOT_SYNCED / PENDING).
    static retryGmArticleVariants = async (req: Request, res: Response) => {
        const { genericId } = req.params;
        const generic = await prisma.gmArticleData.findUnique({
            where: { id: genericId },
            select: { id: true, gmArticleNumber: true },
        });
        if (!generic) return res.status(404).json({ error: 'GM article not found' });
        if (!generic.gmArticleNumber) {
            return res.status(400).json({ error: 'Generic article is not created in SAP yet — submit it first' });
        }
        const userId = (req as any).user?.id;
        const summary = await syncGmVariantsToSap([genericId], userId ? Number(userId) : null);
        const total = summary.synced + summary.failed;
        return res.json({
            message: total === 0 ? 'No variants need SAP sync' : `${summary.synced} synced, ${summary.failed} failed`,
            synced: summary.synced,
            failed: summary.failed,
        });
    };
}
