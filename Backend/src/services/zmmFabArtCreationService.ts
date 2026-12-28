/**
 * zmmFabArtCreationService.ts
 * Calls ZMM_FAB_ART_CREATION_RFC via the SAP RFC proxy for FG New Article fabric article creation.
 * mcCode and hsnCode are resolved from major_category_details; artType from fabric_article_master.
 */

import { prismaClient as prisma } from '../utils/prisma';
import { storageService } from './storageService';

const SAP_RFC_PROXY_URL = (process.env.SAP_RFC_PROXY_URL || 'https://sap-api.v2retail.net').replace(/\/$/, '');
const SAP_RFC_KEY       = process.env.SAP_RFC_KEY || 'v2-rfc-proxy-2026';
const SAP_RFC_ENV       = process.env.SAP_RFC_PROXY_ENV || 'prod';

function str(v: unknown): string {
    if (v === null || v === undefined) return '';
    const s = String(v).trim();
    return /^-+$/.test(s) ? '' : s;
}

function padVendor(v: unknown): string {
    const s = str(v);
    if (!s) return '';
    return s.padStart(10, '0');
}

function buildImData(
    row: any,
    meta: { mcCode: string | null; hsnCode: string | null; artType: string | null },
): Record<string, string> {
    return {
        ARTICLE_NUMBER:      '',
        ARTICLE_TYPE:        str(meta.artType) || '2111',
        ARTICLE_DES:         str(row.fabricArticleDescription),
        ARTICLE_DES1:        '',
        MC_CATE:             str(meta.mcCode),
        HSN_CODE:            str(meta.hsnCode),
        VENDOR:              padVendor(row.vendorCode),
        VENDOR_ARTICLE:      str(row.fabricArticleNumber),
        MRP_CHAR_VAL:        str(row.rate), // rate also goes to the MRP characteristic (2026-12-08)
        SEASON:              '',
        YEAR:                '',
        ZUOM:                str(row.uom) || 'KG', // UOM picked on the Fabric page; FG-created rows have none. Keep the KG fallback: SAP rejects an empty unit (MARA-MEINS)
        FASHION_GRADE:       str(row.articleFashionType),
        PRICE_BAND_CATEGORY: str(row.segment), // segment — same SAP key as FG articles
        WEIGHT_NET_G:        '0',
        F_MAIN_MVGR:         '',
        F_COMPOSITION:       '',
        F_CONSTRUCTION:      '',
        F_YARN:              '',
        F_WEAVE:             '',
        F_STRETCH:           '',
        F_FINISH:            '',
        F_COUNT:             '',
        F_GSM_GLM:           '',
        F_WIDTH:             '',
        F_WIDTH_UOM:         '',
        F_WEIGHTTYPE:        '',
        M_FAB_DIV:           str(row.mFabDiv),
        M_YARN:              str(row.mYarn),
        M_FAB_MAIN_MVGR_1:   str(row.mFabMainMvgr1),
        M_FAB_MAIN_MVGR_2:   str(row.mFabMainMvgr2),
        M_WEAVE_01:          str(row.mWeave01),
        M_WEAVE_02:          str(row.mWeave02),
        M_COMPOSITION:       str(row.mComposition),
        M_CONSTRUCTION:      str(row.mConstruction),
        M_FINISH:            str(row.mFinish),
        M_COUNT:             str(row.mCount),
        M_GSM:               str(row.mGsm),
        M_OUNZ:              str(row.mOunz),
        M_WIDTH:             str(row.mWidth),
        M_LYCRA:             str(row.mLycra),
        M_UOM:               '',
        M_BASE_FAB_ART:      '',
        M_REF_FAB_ART:       '',
        A_MAIN_MVGR:         '',
        A_MVGR_02:           '',
        A_BASE_MATERIAL:     '',
        A_SHAPE:             '',
        A_BRAND:             '',
        A_SHADE:             '',
        A_FINISH_TYPE:       '',
    };
}

const SAP_RFC_PROXY_KEY = process.env.SAP_RFC_PROXY_KEY || SAP_RFC_KEY;
const SAP_SITE       = process.env.SAP_SITE        || 'DH24';
const SAP_PUR_GRP    = process.env.SAP_PUR_GRP     || '124';
const SAP_SALES_ORG  = process.env.SAP_SALES_ORG   || '1100';
const SAP_SALES_UNIT = process.env.SAP_SALES_UNIT  || 'EA';
const SAP_TAX_CODE   = process.env.SAP_TAX_CODE    || 'J2';

export async function submitFabricVariants(
    parentId: string,
    sapArticleNumber: string,
    parentRow: any,
    proxyUrl?: string,
): Promise<void> {
    const url = proxyUrl ?? `${SAP_RFC_PROXY_URL}/api/rfc/proxy?env=${SAP_RFC_ENV}`;

    // Backfill generic_article_number on any variants that have it null
    await prisma.fabricVariantArticleData.updateMany({
        where: { genericArticleId: parentId, genericArticleNumber: null },
        data: { genericArticleNumber: sapArticleNumber },
    });

    const variants = await prisma.fabricVariantArticleData.findMany({
        where: { genericArticleId: parentId, variantArticleNumber: null },
    });

    if (variants.length === 0) return;

    const now = new Date();
    const fromDate = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
    const vendor = str(parentRow.vendorCode).replace(/\D/g, '').padStart(10, '0');

    for (const variant of variants) {
        // Fabric: NET_PRICE and MRP_TYPE are the same value — the variant's rate, else its MRP,
        // else the parent's rate (variants used to be saved with rate NULL → SAP net price 0).
        // In the DB only `rate` is kept; `mrp` stays empty for fabric variants (2026-12-08).
        const price = str(variant.rate) || str(variant.mrp) || str(parentRow.rate);
        const imData = {
            GENERIC_ARTICLE: sapArticleNumber,
            VAR1CHAR1:       'V2_COLOR',
            VAR1VAL1:        str(variant.variantColor),
            VAR1CHAR2:       'V2_SIZE',
            VAR1VAL2:        'A',
            VENDOR:          vendor,
            NET_PRICE:       price,
            MRP_TYPE:        price,
            FROM_DATE:       fromDate,
            VARIANT_ARTICLE: '',
            SITE:            SAP_SITE,
            PUR_GRP:         SAP_PUR_GRP,
            SALES_ORG:       SAP_SALES_ORG,
            SALES_UNIT:      SAP_SALES_UNIT,
            TO_DATE:         '99991231',
            OLD_MAT_NO:      '',
            TAX_CODE:        SAP_TAX_CODE,
        };
        const payload = { bapiname: 'ZMM_VAR_ART_CRT_V8', IM_DATA: [imData] };

        try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 120_000);
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-RFC-Key': SAP_RFC_PROXY_KEY },
                body: JSON.stringify(payload),
                signal: ctrl.signal,
            });
            clearTimeout(timer);

            const rawText = await res.text().catch(() => '');
            let parsed: any = {};
            try { parsed = JSON.parse(rawText); } catch { /* non-JSON */ }
            if (parsed?.EV_JSON) { try { parsed = JSON.parse(parsed.EV_JSON); } catch { /* keep */ } }

            const exReturn: any[] = Array.isArray(parsed?.EX_RETURN) ? parsed.EX_RETURN : [];
            const first = exReturn[0] ?? {};
            const type = String(first?.TYPE ?? '').toUpperCase();
            const sapArt = String(first?.FIELD ?? '').trim();
            const variantMsg = String(first?.MESSAGE ?? first?.MSG ?? '').trim();
            const ok = res.ok && type === 'S' && !!sapArt;

            console.log(`[ZMM_FAB_RFC] Variant ${variant.id} color=${variant.variantColor} → ${ok ? '✅ ' + sapArt : '❌ ' + variantMsg}`);

            await prisma.fabricVariantArticleData.update({
                where: { id: variant.id },
                data: {
                    approvalStatus:      ok ? 'APPROVED' : 'PENDING',
                    sapSyncStatus:       ok ? 'SYNCED'   : 'FAILED',
                    sapSyncMessage:      variantMsg || (ok ? 'Created' : `SAP HTTP ${res.status}`),
                    variantArticleNumber:ok ? sapArt   : null,
                    approvedAt:          ok ? new Date() : undefined,
                    genericArticleNumber:sapArticleNumber,
                    // Save the price that was sent, so the row shows what SAP got.
                    ...(price ? { rate: Number(price) } : {}),
                },
            });
        } catch (err: any) {
            const errMsg = err?.message ?? 'Network error';
            console.warn(`[ZMM_FAB_RFC] Variant ${variant.id} SAP call failed: ${errMsg}`);
            await prisma.fabricVariantArticleData.update({
                where: { id: variant.id },
                data: { sapSyncStatus: 'FAILED', sapSyncMessage: errMsg, genericArticleNumber: sapArticleNumber },
            });
        }
    }
}

/**
 * `approvedById` = the user submitting; saved to approved_by when SAP creates the article.
 * `opts.matchDesignNumber` — Fabric Article New page only (2026-11-20): the duplicate check
 * also needs the same design number, so two designs with the same attribute description can
 * both be created. Other callers (FG "Create Fabric Article") keep the description-only check.
 */
export async function submitFabricArticles(
    ids: string[],
    approvedById?: number,
    opts: { matchDesignNumber?: boolean } = {},
): Promise<{
    results: { id: string; success: boolean; sapArticleNumber?: string; message?: string }[];
}> {
    const rows = await prisma.fabricArticleData.findMany({
        where: { id: { in: ids } },
    });

    const url = `${SAP_RFC_PROXY_URL}/api/rfc/proxy?env=${SAP_RFC_ENV}`;

    // "Approved By" line on the image watermark.
    const approverName = approvedById
        ? (await prisma.user.findUnique({ where: { id: approvedById }, select: { name: true } }))?.name ?? null
        : null;

    const results = await Promise.all(rows.map(async (row) => {
        const majCat = str(row.majorCategory);

        // Resolve mcCode, hsnCode, artType and status from fabric_article_master
        // matched by maj_cat + mc_des (mc_description stored on the fabric_article_data row)
        const mcDes = str(row.mcDescription);
        if (!mcDes) {
            const msg = `MC Description is required to submit to SAP. Please fill the MC Description field.`;
            console.warn(`[ZMM_FAB_RFC] ${msg} id=${row.id}`);
            await prisma.fabricArticleData.update({
                where: { id: row.id },
                data: { sapSyncStatus: 'FAILED', sapSyncMessage: msg },
            });
            return { id: row.id, success: false, message: msg };
        }

        const masterRow = majCat
            ? await prisma.fabricArticleMaster.findFirst({
                where: {
                    majCat: { equals: majCat, mode: 'insensitive' },
                    mcDes: { equals: mcDes, mode: 'insensitive' },
                },
                select: { mcCode: true, hsnCd: true, artType: true, status: true },
              })
            : null;

        if (!masterRow) {
            const msg = `No fabric_article_master row found for major category "${majCat}" + MC Description "${mcDes}". Cannot submit to SAP.`;
            console.warn(`[ZMM_FAB_RFC] ${msg} id=${row.id}`);
            await prisma.fabricArticleData.update({
                where: { id: row.id },
                data: { sapSyncStatus: 'FAILED', sapSyncMessage: msg },
            });
            return { id: row.id, success: false, message: msg };
        }
        if (masterRow.status !== 'ACT') {
            const msg = `Major category "${majCat}" is inactive (status: ${masterRow.status}). Cannot submit to SAP.`;
            console.warn(`[ZMM_FAB_RFC] ${msg} id=${row.id}`);
            await prisma.fabricArticleData.update({
                where: { id: row.id },
                data: { sapSyncStatus: 'FAILED', sapSyncMessage: msg },
            });
            return { id: row.id, success: false, message: msg };
        }

        // Duplicate check: same majorCategory + fabricArticleDescription already has an article number
        // Duplicate check: fabricArticleDescription is unique across all categories
        // New page (opts.matchDesignNumber): description + design number must both match.
        // A blank design number falls back to the description-only check.
        const desc = str(row.fabricArticleDescription);
        const designNo = opts.matchDesignNumber ? str(row.designNumber) : '';
        if (desc) {
            const duplicate = await prisma.fabricArticleData.findFirst({
                where: {
                    id: { not: row.id },
                    fabricArticleDescription: { equals: desc, mode: 'insensitive' },
                    fabricArticleNumber: { not: null },
                    ...(designNo ? { designNumber: { equals: designNo, mode: 'insensitive' as const } } : {}),
                },
                select: { id: true, fabricArticleNumber: true },
            });
            if (duplicate) {
                const msg = designNo
                    ? `Fabric Article already created for this description and design number ${designNo} (existing: ${duplicate.fabricArticleNumber}).`
                    : `Fabric Article already created for this description (existing: ${duplicate.fabricArticleNumber}).`;
                console.warn(`[ZMM_FAB_RFC] Duplicate blocked id=${row.id} — ${msg}`);
                await prisma.fabricArticleData.update({
                    where: { id: row.id },
                    data: { sapSyncStatus: 'FAILED', sapSyncMessage: msg },
                });
                return { id: row.id, success: false, message: msg };
            }
        }

        const imData = buildImData(row, {
            mcCode:  masterRow.mcCode,
            hsnCode: masterRow.hsnCd,
            artType: masterRow.artType,
        });
        const payload = { bapiname: 'ZMM_FAB_ART_CREATION_RFC', IM_DATA: [imData] };


        try {
            const ctrl = new AbortController();
            const timer = setTimeout(() => ctrl.abort(), 120_000);
            const res = await fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-RFC-Key': SAP_RFC_KEY },
                body: JSON.stringify(payload),
                signal: ctrl.signal,
            });
            clearTimeout(timer);

            const rawText = await res.text().catch(() => '');

            let json: any = {};
            try { json = JSON.parse(rawText); } catch { /* non-JSON */ }

            // Unwrap EV_JSON if the proxy wraps the RFC response as a JSON string
            let ev: any = json;
            if (json?.EV_JSON) {
                try { ev = JSON.parse(json.EV_JSON); } catch { ev = json; }
            }


            // ZMM_FAB_ART_CREATION_RFC returns EX_RETURN array
            // Success: EX_RETURN[0].MSG_TYP === 'S', FAB_ART = new fabric article number
            // Error:   EX_RETURN[0].MSG_TYP === 'E', MESSAGE = error text
            const exReturn: any[] = Array.isArray(ev?.EX_RETURN) ? ev.EX_RETURN : [];
            const firstRow = exReturn[0] ?? {};
            const errorRow = exReturn.find((r: any) => r.MSG_TYP === 'E' || r.MSG_TYP === 'A');

            const isSuccess = !errorRow && (firstRow.MSG_TYP === 'S') && !!firstRow.FAB_ART;
            const sapNumber = isSuccess ? String(firstRow.FAB_ART).trim() : null;
            const msg = errorRow?.MESSAGE
                || firstRow?.MESSAGE
                || (isSuccess
                    ? `${sapNumber} Created Successfully`
                    : `SAP HTTP ${res.status} — raw: ${rawText.slice(0, 400)}`);

            await prisma.fabricArticleData.update({
                where: { id: row.id },
                data: {
                    approvalStatus:       isSuccess ? 'APPROVED' : 'PENDING',
                    sapSyncStatus:        isSuccess ? 'SYNCED'   : 'FAILED',
                    sapSyncMessage:       msg,
                    fabricArticleNumber:  isSuccess ? sapNumber  : row.fabricArticleNumber,
                    approvedAt:           isSuccess ? new Date() : undefined,
                    approvedBy:           isSuccess && approvedById ? approvedById : undefined,
                },
            });

            // After parent creation, backfill generic_article_number on all child variants
            // and submit each one to SAP via ZMM_VAR_ART_CRT_V8.
            if (isSuccess && sapNumber) {
                await submitFabricVariants(row.id, sapNumber, row, url).catch((e) =>
                    console.warn(`[ZMM_FAB_RFC] Variant submission error for parent ${row.id}:`, e?.message)
                );
            }

            // After successful SAP creation, mirror the image to R2 at
            // fabric_article/<articleNumber>, stamped with the watermark label like FG,
            // and update the stored URL. A watermark failure uploads the original image.
            if (isSuccess && sapNumber && row.imageUrl) {
                try {
                    const imgRes = await fetch(row.imageUrl);
                    if (imgRes.ok) {
                        const contentType = imgRes.headers.get('content-type') || 'image/jpeg';
                        let mimeBase = contentType.split(';')[0].trim().toLowerCase();
                        let ext = mimeBase.includes('png') ? 'png'
                            : mimeBase.includes('webp') ? 'webp'
                            : mimeBase.includes('gif') ? 'gif'
                            : 'jpg';
                        let buffer: Buffer = Buffer.from(await imgRes.arrayBuffer());
                        const stamped = await storageService.watermarkImage(buffer, {
                            article_number: sapNumber,
                            presentation_no: row.pptNumber ?? null,
                            vendor_code: row.vendorCode ?? null,
                            vendor_name: row.vendorName ?? null,
                            division: row.division ?? null,
                            sub_division: row.subDivision ?? null,
                            major_category: row.majorCategory ?? null,
                            design_number: row.designNumber ?? null,
                            mc_code: masterRow.mcCode ?? null,
                            hsn_tax_code: masterRow.hsnCd ?? null,
                            rate: row.rate != null ? Number(row.rate) : null,
                            approved_by: approverName,
                        }, sapNumber);
                        if (stamped) {
                            buffer = stamped;
                            mimeBase = 'image/jpeg';
                            ext = 'jpg';
                        }
                        const key = `fabric_article/${sapNumber}.${ext}`;
                        const r2Url = await storageService.uploadToPrimaryKey(key, buffer, mimeBase);
                        await prisma.fabricArticleData.update({
                            where: { id: row.id },
                            data: { imageUrl: r2Url },
                        });
                        // Colours that use the generic's photo follow it to the stamped copy;
                        // ones with their own uploaded photo (before 2026-12-28) keep it.
                        await prisma.fabricVariantArticleData.updateMany({
                            where: { genericArticleId: row.id, imageUrl: row.imageUrl },
                            data: { imageUrl: r2Url },
                        });
                    } else {
                        console.warn(`[ZMM_FAB_RFC] Image fetch failed (${imgRes.status}) for row ${row.id} — skipping R2 upload`);
                    }
                } catch (imgErr: any) {
                    console.warn(`[ZMM_FAB_RFC] R2 image upload failed for ${row.id}: ${imgErr.message}`);
                }
            }

            return { id: row.id, success: isSuccess, sapArticleNumber: sapNumber ?? undefined, message: msg };
        } catch (err: any) {
            const msg = err?.message ?? 'Network error';
            await prisma.fabricArticleData.update({
                where: { id: row.id },
                data: { sapSyncStatus: 'FAILED', sapSyncMessage: msg },
            });
            return { id: row.id, success: false, message: msg };
        }
    }));

    return { results };
}
