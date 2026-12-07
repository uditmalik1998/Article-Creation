/**
 * Admin > Expenses > Weave Wise MC: major category folders, WEAVE x MVGR-2
 * folders inside each, and image upload into them. See weaveWiseMcService.
 * Mounted under /api/admin (ADMIN only).
 */
import { Request, Response } from 'express';
import { randomUUID } from 'crypto';
import { storageService } from '../services/storageService';
import {
    WEAVE_WISE_SHEETS,
    MASTER_KINDS,
    normalizeCode,
    parseMasterLists,
    replaceMasters,
    readMasters,
    readStatus,
    listMajorCategories,
    listFolders,
    isKnownFolder,
    listImages,
    getImage,
    insertImage,
    deleteImageRow,
    folderName,
    imageKey,
    isMissingTable,
    type WeaveWiseImage,
} from '../services/weaveWiseMcService';

const MIGRATION_HINT =
    'Weave Wise MC tables are missing. Apply prisma/migrations/20261207_create_weave_wise_mc.sql to the database first.';

function fail(res: Response, where: string, error: any): void {
    console.error(`[WeaveWiseMC] ${where} error:`, error);
    res.status(500).json({ success: false, error: isMissingTable(error) ? MIGRATION_HINT : error?.message ?? String(error) });
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

async function withUrl(img: WeaveWiseImage) {
    return { ...img, url: await storageService.weaveWiseImageUrl(img.r2Key) };
}

/** GET /api/admin/weave-wise-mc/status */
export const getStatus = async (_req: Request, res: Response): Promise<void> => {
    try {
        res.json({ success: true, data: await readStatus() });
    } catch (error: any) {
        fail(res, 'Status', error);
    }
};

/** GET /api/admin/weave-wise-mc/masters — the three code lists (for the folder filters). */
export const getMasters = async (_req: Request, res: Response): Promise<void> => {
    try {
        res.json({ success: true, data: await readMasters() });
    } catch (error: any) {
        fail(res, 'Masters', error);
    }
};

/**
 * POST /api/admin/weave-wise-mc/masters/upload — WEAVE WISE REPORT.xlsx.
 * Reads sheets MAJ CAT MASTER, WEAVE01 and MVGR02 and replaces the masters.
 * Uploaded images are kept; a folder whose code is dropped is just not listed.
 */
export const uploadMasters = async (req: Request, res: Response): Promise<void> => {
    try {
        if (!req.file) {
            res.status(400).json({ success: false, error: 'No file uploaded. Send a .xlsx file as "file" field.' });
            return;
        }
        const ExcelJS = (await import('exceljs')).default;
        const wb = new ExcelJS.Workbook();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await wb.xlsx.load(req.file.buffer as any);

        const sheets: Record<string, unknown[]> = {};
        for (const kind of MASTER_KINDS) {
            const name = WEAVE_WISE_SHEETS[kind];
            const ws = wb.worksheets.find((w) => normalizeCode(w.name) === normalizeCode(name));
            if (!ws) continue;
            const values: unknown[] = [];
            ws.eachRow((row) => {
                row.eachCell((cell) => {
                    let v: any = cell.value;
                    if (v && typeof v === 'object' && 'result' in v) v = v.result;
                    if (v && typeof v === 'object' && 'text' in v) v = v.text;
                    if (v && typeof v === 'object' && 'richText' in v) v = v.richText.map((t: any) => t.text).join('');
                    values.push(v);
                });
            });
            sheets[name] = values;
        }

        const parsed = parseMasterLists(sheets);
        if (parsed.errors.length > 0) {
            res.status(400).json({
                success: false,
                error: `The file has ${parsed.errors.length} problem(s); nothing was saved.`,
                problems: parsed.errors.slice(0, 100),
            });
            return;
        }
        await replaceMasters(parsed.lists);

        const { MAJ_CAT, WEAVE, MVGR } = parsed.lists;
        const dupes = MASTER_KINDS.flatMap((k) => parsed.duplicates[k].map((c) => `${WEAVE_WISE_SHEETS[k]}: ${c}`));
        console.log(`[WeaveWiseMC] Masters replaced — ${MAJ_CAT.length} major categories, ${WEAVE.length} weaves, ${MVGR.length} MVGRs.`);
        res.json({
            success: true,
            message:
                `Masters saved: ${MAJ_CAT.length} major categories, ${WEAVE.length} weaves, ${MVGR.length} MVGRs ` +
                `(${(WEAVE.length * MVGR.length).toLocaleString('en-IN')} folders per major category).` +
                (dupes.length ? ` Skipped ${dupes.length} repeated code(s): ${dupes.join(', ')}.` : ''),
            data: { majorCategories: MAJ_CAT.length, weaves: WEAVE.length, mvgrs: MVGR.length, duplicates: dupes },
        });
    } catch (error: any) {
        fail(res, 'Masters upload', error);
    }
};

/** GET /api/admin/weave-wise-mc/major-categories */
export const getMajorCategories = async (_req: Request, res: Response): Promise<void> => {
    try {
        res.json({ success: true, data: await listMajorCategories() });
    } catch (error: any) {
        fail(res, 'Major categories', error);
    }
};

/** GET /api/admin/weave-wise-mc/folders?majorCategory=&search=&weave=&mvgr=&withImages=1&page=1&pageSize=120 */
export const getFolders = async (req: Request, res: Response): Promise<void> => {
    try {
        const majorCategory = normalizeCode(req.query.majorCategory);
        if (!majorCategory) {
            res.status(400).json({ success: false, error: 'majorCategory is required.' });
            return;
        }
        const pageSize = Math.min(Math.max(parseInt(str(req.query.pageSize), 10) || 120, 1), 500);
        const page = Math.max(parseInt(str(req.query.page), 10) || 1, 1);
        const result = await listFolders(majorCategory, {
            search: str(req.query.search).trim() || undefined,
            weave: normalizeCode(req.query.weave) || undefined,
            mvgr: normalizeCode(req.query.mvgr) || undefined,
            withImages: req.query.withImages === '1' || req.query.withImages === 'true',
            offset: (page - 1) * pageSize,
            limit: pageSize,
        });
        res.json({ success: true, data: { ...result, page, pageSize } });
    } catch (error: any) {
        fail(res, 'Folders', error);
    }
};

/** GET /api/admin/weave-wise-mc/images?majorCategory=&weave=&mvgr= */
export const getImages = async (req: Request, res: Response): Promise<void> => {
    try {
        const majorCategory = normalizeCode(req.query.majorCategory);
        const weave = normalizeCode(req.query.weave);
        const mvgr = normalizeCode(req.query.mvgr);
        if (!majorCategory || !weave || !mvgr) {
            res.status(400).json({ success: false, error: 'majorCategory, weave and mvgr are required.' });
            return;
        }
        const images = await listImages(majorCategory, weave, mvgr);
        res.json({ success: true, data: await Promise.all(images.map(withUrl)) });
    } catch (error: any) {
        fail(res, 'Images', error);
    }
};

/**
 * POST /api/admin/weave-wise-mc/images — multipart: majorCategory, weave,
 * mvgr, and one or more "images" files. Each file goes to R2 at
 * weave-wise-mc/<MAJ_CAT>/<WEAVE>-<MVGR>-<MAJ_CAT>/<file>, then into weave_wise_image.
 */
export const uploadImages = async (req: Request, res: Response): Promise<void> => {
    try {
        const majorCategory = normalizeCode(req.body?.majorCategory);
        const weave = normalizeCode(req.body?.weave);
        const mvgr = normalizeCode(req.body?.mvgr);
        const files = (req.files as Express.Multer.File[] | undefined) ?? [];
        if (!majorCategory || !weave || !mvgr) {
            res.status(400).json({ success: false, error: 'majorCategory, weave and mvgr are required.' });
            return;
        }
        if (files.length === 0) {
            res.status(400).json({ success: false, error: 'No images uploaded. Send them as "images" files.' });
            return;
        }
        if (!(await isKnownFolder(majorCategory, weave, mvgr))) {
            res.status(400).json({ success: false, error: `${folderName(weave, mvgr, majorCategory)} is not a folder in the Weave Wise masters.` });
            return;
        }
        const user = (req as any).user;
        const uploadedBy: string | null = user?.email || user?.name || null;

        const uploaded: (WeaveWiseImage & { url: string })[] = [];
        const failed: { fileName: string; error: string }[] = [];
        for (const file of files) {
            const key = imageKey(majorCategory, weave, mvgr, file.originalname, randomUUID().slice(0, 8));
            try {
                await storageService.putWeaveWiseImage(key, file.buffer, file.mimetype);
            } catch (err: any) {
                failed.push({ fileName: file.originalname, error: `R2 upload failed: ${err?.message ?? err}` });
                continue;
            }
            try {
                const row = await insertImage({
                    majorCategory, weave, mvgr,
                    folderName: folderName(weave, mvgr, majorCategory),
                    r2Key: key,
                    fileName: file.originalname,
                    mimeType: file.mimetype,
                    sizeBytes: file.size,
                    uploadedBy,
                });
                uploaded.push(await withUrl(row));
            } catch (err: any) {
                // Keep R2 and the table in step: drop the object we just wrote.
                await storageService.deleteWeaveWiseImage(key).catch(() => undefined);
                if (isMissingTable(err)) throw err;
                failed.push({ fileName: file.originalname, error: err?.message ?? String(err) });
            }
        }
        console.log(`[WeaveWiseMC] ${folderName(weave, mvgr, majorCategory)}: ${uploaded.length} uploaded, ${failed.length} failed.`);
        res.status(uploaded.length === 0 ? 500 : 200).json({
            success: uploaded.length > 0,
            data: { uploaded, failed },
            ...(uploaded.length === 0 ? { error: failed[0]?.error ?? 'Upload failed.' } : {}),
        });
    } catch (error: any) {
        fail(res, 'Image upload', error);
    }
};

/** DELETE /api/admin/weave-wise-mc/images/:id */
export const deleteImage = async (req: Request, res: Response): Promise<void> => {
    try {
        const id = parseInt(req.params.id, 10);
        const img = Number.isFinite(id) ? await getImage(id) : null;
        if (!img) {
            res.status(404).json({ success: false, error: 'Image not found.' });
            return;
        }
        await storageService.deleteWeaveWiseImage(img.r2Key);
        await deleteImageRow(img.id);
        console.log(`[WeaveWiseMC] Deleted ${img.r2Key}`);
        res.json({ success: true });
    } catch (error: any) {
        fail(res, 'Image delete', error);
    }
};
