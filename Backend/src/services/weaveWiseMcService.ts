/**
 * Weave Wise MC — reference photos per (major category, weave, MVGR-2).
 *
 * Masters come from "WEAVE WISE REPORT.xlsx": sheets MAJ CAT MASTER, WEAVE01
 * and MVGR02 (one code per cell). Every major category gets a folder; inside
 * it, one folder per WEAVE x MVGR-2 pair, named <WEAVE>-<MVGR>-<MAJ_CAT> (the
 * report's FOLDER NAME column, e.g. INT-PRT_ABST-M_TEES_HS).
 *
 * Folders are not stored: they are the cross product of the masters. Only the
 * images are, in the app's R2 bucket (articlecreation) under the folder
 * weave-wise-mc/<MAJ_CAT>/<folder>/<file>, and indexed in weave_wise_image. See prisma/migrations/20261207_create_weave_wise_mc.sql.
 */
import { Prisma } from '../generated/prisma';
import { prismaClient as prisma } from '../utils/prisma';

export type MasterKind = 'MAJ_CAT' | 'WEAVE' | 'MVGR';
export const MASTER_KINDS: MasterKind[] = ['MAJ_CAT', 'WEAVE', 'MVGR'];

/** Sheet names in WEAVE WISE REPORT.xlsx. */
export const WEAVE_WISE_SHEETS: Record<MasterKind, string> = {
    MAJ_CAT: 'MAJ CAT MASTER',
    WEAVE: 'WEAVE01',
    MVGR: 'MVGR02',
};

export const normalizeCode = (v: unknown): string =>
    (v == null ? '' : String(v)).trim().replace(/\s+/g, ' ').toUpperCase();

export type MasterLists = Record<MasterKind, string[]>;

/**
 * Turn each sheet's cell values into a clean code list: trimmed, upper-case,
 * first occurrence kept. A cell equal to the sheet name is a title, not a code.
 * Any error rejects the whole file.
 */
export function parseMasterLists(sheets: Partial<Record<string, unknown[]>>): {
    lists: MasterLists;
    duplicates: MasterLists;
    errors: string[];
} {
    const lists: MasterLists = { MAJ_CAT: [], WEAVE: [], MVGR: [] };
    const duplicates: MasterLists = { MAJ_CAT: [], WEAVE: [], MVGR: [] };
    const errors: string[] = [];

    for (const kind of MASTER_KINDS) {
        const sheet = WEAVE_WISE_SHEETS[kind];
        const seen = new Set<string>();
        for (const raw of sheets[sheet] ?? []) {
            const code = normalizeCode(raw);
            if (!code || code === normalizeCode(sheet)) continue;
            if (/[/\\]/.test(code)) {
                errors.push(`Sheet ${sheet}: "${code}" has a / or \\, which cannot be used in a folder name.`);
                continue;
            }
            if (code.length > 100) {
                errors.push(`Sheet ${sheet}: "${code.slice(0, 40)}..." is longer than 100 characters.`);
                continue;
            }
            if (seen.has(code)) {
                if (!duplicates[kind].includes(code)) duplicates[kind].push(code);
                continue;
            }
            seen.add(code);
            lists[kind].push(code);
        }
        if (lists[kind].length === 0) errors.push(`Sheet ${sheet} is missing or has no codes.`);
    }
    return { lists, duplicates, errors };
}

/** The report's FOLDER NAME: <WEAVE>-<MVGR>-<MAJ_CAT>. */
export const folderName = (weave: string, mvgr: string, majorCategory: string): string =>
    `${weave}-${mvgr}-${majorCategory}`;

/** A file name safe for an R2 key: no path, only [A-Za-z0-9_-], lower-case extension. */
export function safeFileName(original: string): string {
    const name = (original ?? '').split(/[/\\]/).pop() ?? '';
    const dot = name.lastIndexOf('.');
    const rawBase = dot >= 0 ? name.slice(0, dot) : name;
    const rawExt = dot >= 0 ? name.slice(dot + 1) : '';
    const base = rawBase.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'image';
    const ext = rawExt.replace(/[^A-Za-z0-9]/g, '').toLowerCase().slice(0, 10);
    return ext ? `${base}.${ext}` : base;
}

/** Top folder of every Weave Wise image in the app's R2 bucket. */
export const WEAVE_WISE_R2_PREFIX = 'weave-wise-mc';

/** R2 key: weave-wise-mc/<MAJ_CAT>/<WEAVE>-<MVGR>-<MAJ_CAT>/<yyyymmddHHMMSS>-<id>-<file>. */
export function imageKey(majorCategory: string, weave: string, mvgr: string, originalName: string, id: string, at = new Date()): string {
    const stamp = at.toISOString().replace(/[-:T]/g, '').slice(0, 14);
    return `${WEAVE_WISE_R2_PREFIX}/${majorCategory}/${folderName(weave, mvgr, majorCategory)}/${stamp}-${id}-${safeFileName(originalName)}`;
}

/** True when the error is "table does not exist" (migration not applied yet). */
export const isMissingTable = (err: unknown): boolean =>
    /weave_wise_\w+" does not exist|42P01/.test(String((err as any)?.message ?? err));

// ─── Masters ──────────────────────────────────────────────────────────────────

export async function replaceMasters(lists: MasterLists): Promise<void> {
    const rows = MASTER_KINDS.flatMap((kind) => lists[kind].map((code, i) => ({ kind, code, sortOrder: i + 1 })));
    await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`DELETE FROM public.weave_wise_master`;
        await tx.$executeRaw`
            INSERT INTO public.weave_wise_master (kind, code, sort_order)
            SELECT v.kind, v.code, v."sortOrder"
            FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS v(kind text, code text, "sortOrder" int)`;
    });
}

export async function readMasters(): Promise<MasterLists> {
    const rows = await prisma.$queryRaw<{ kind: MasterKind; code: string }[]>`
        SELECT kind, code FROM public.weave_wise_master ORDER BY kind, sort_order, code`;
    const lists: MasterLists = { MAJ_CAT: [], WEAVE: [], MVGR: [] };
    for (const r of rows) lists[r.kind]?.push(r.code);
    return lists;
}

export async function readStatus(): Promise<{ majorCategories: number; weaves: number; mvgrs: number; images: number; foldersWithImages: number }> {
    const [m] = await prisma.$queryRaw<{ mc: bigint; w: bigint; v: bigint }[]>`
        SELECT COUNT(*) FILTER (WHERE kind = 'MAJ_CAT') AS mc,
               COUNT(*) FILTER (WHERE kind = 'WEAVE')   AS w,
               COUNT(*) FILTER (WHERE kind = 'MVGR')    AS v
        FROM public.weave_wise_master`;
    const [i] = await prisma.$queryRaw<{ images: bigint | null; folders: bigint }[]>`
        SELECT SUM(n) AS images, COUNT(*) AS folders
        FROM (SELECT COUNT(*) AS n FROM public.weave_wise_image GROUP BY major_category, weave, mvgr) f`;
    return {
        majorCategories: Number(m?.mc ?? 0),
        weaves: Number(m?.w ?? 0),
        mvgrs: Number(m?.v ?? 0),
        images: Number(i?.images ?? 0),
        foldersWithImages: Number(i?.folders ?? 0),
    };
}

// ─── Folders ──────────────────────────────────────────────────────────────────

/** Every major category with its image count and how many of its folders have images. */
export async function listMajorCategories(): Promise<{ code: string; images: number; folders: number }[]> {
    const rows = await prisma.$queryRaw<{ code: string; images: bigint | null; folders: bigint | null }[]>`
        SELECT m.code, c.images, c.folders
        FROM public.weave_wise_master m
        LEFT JOIN (
            SELECT major_category, SUM(n) AS images, COUNT(*) AS folders
            FROM (SELECT major_category, COUNT(*) AS n FROM public.weave_wise_image GROUP BY major_category, weave, mvgr) f
            GROUP BY major_category
        ) c ON c.major_category = m.code
        WHERE m.kind = 'MAJ_CAT'
        ORDER BY m.sort_order, m.code`;
    return rows.map((r) => ({ code: r.code, images: Number(r.images ?? 0), folders: Number(r.folders ?? 0) }));
}

export type FolderQuery = {
    search?: string;
    weave?: string;
    mvgr?: string;
    withImages?: boolean;
    offset: number;
    limit: number;
};

/**
 * One page of a major category's WEAVE x MVGR folders. Folders that have
 * images come first, then the sheet order of weave and MVGR.
 */
export async function listFolders(majorCategory: string, q: FolderQuery): Promise<{
    total: number;
    folders: { weave: string; mvgr: string; folderName: string; images: number }[];
}> {
    const where: Prisma.Sql[] = [Prisma.sql`w.kind = 'WEAVE'`, Prisma.sql`v.kind = 'MVGR'`];
    if (q.weave) where.push(Prisma.sql`w.code = ${q.weave}`);
    if (q.mvgr) where.push(Prisma.sql`v.code = ${q.mvgr}`);
    if (q.withImages) where.push(Prisma.sql`c.n IS NOT NULL`);
    if (q.search) {
        const like = `%${q.search.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
        where.push(Prisma.sql`(w.code || '-' || v.code || '-' || ${majorCategory}) ILIKE ${like}`);
    }
    const rows = await prisma.$queryRaw<{ weave: string; mvgr: string; n: bigint | null; total: bigint }[]>`
        SELECT w.code AS weave, v.code AS mvgr, c.n, COUNT(*) OVER () AS total
        FROM public.weave_wise_master w
        CROSS JOIN public.weave_wise_master v
        LEFT JOIN (
            SELECT weave, mvgr, COUNT(*) AS n
            FROM public.weave_wise_image
            WHERE major_category = ${majorCategory}
            GROUP BY weave, mvgr
        ) c ON c.weave = w.code AND c.mvgr = v.code
        WHERE ${Prisma.join(where, ' AND ')}
        ORDER BY (c.n IS NULL), w.sort_order, v.sort_order
        OFFSET ${q.offset} LIMIT ${q.limit}`;
    return {
        total: Number(rows[0]?.total ?? 0),
        folders: rows.map((r) => ({
            weave: r.weave,
            mvgr: r.mvgr,
            folderName: folderName(r.weave, r.mvgr, majorCategory),
            images: Number(r.n ?? 0),
        })),
    };
}

/** True when all three codes are in the masters. */
export async function isKnownFolder(majorCategory: string, weave: string, mvgr: string): Promise<boolean> {
    const [r] = await prisma.$queryRaw<{ n: bigint }[]>`
        SELECT COUNT(*) AS n FROM public.weave_wise_master
        WHERE (kind = 'MAJ_CAT' AND code = ${majorCategory})
           OR (kind = 'WEAVE'   AND code = ${weave})
           OR (kind = 'MVGR'    AND code = ${mvgr})`;
    return Number(r?.n ?? 0) === 3;
}

// ─── Images ───────────────────────────────────────────────────────────────────

export type WeaveWiseImage = {
    id: number;
    majorCategory: string;
    weave: string;
    mvgr: string;
    folderName: string;
    r2Key: string;
    fileName: string;
    mimeType: string | null;
    sizeBytes: number | null;
    uploadedBy: string | null;
    createdAt: Date;
};

const IMAGE_COLUMNS = Prisma.sql`
    id, major_category AS "majorCategory", weave, mvgr, folder_name AS "folderName", r2_key AS "r2Key",
    file_name AS "fileName", mime_type AS "mimeType", size_bytes AS "sizeBytes",
    uploaded_by AS "uploadedBy", created_at AS "createdAt"`;

export async function listImages(majorCategory: string, weave: string, mvgr: string): Promise<WeaveWiseImage[]> {
    return prisma.$queryRaw<WeaveWiseImage[]>`
        SELECT ${IMAGE_COLUMNS} FROM public.weave_wise_image
        WHERE major_category = ${majorCategory} AND weave = ${weave} AND mvgr = ${mvgr}
        ORDER BY created_at DESC, id DESC`;
}

export async function getImage(id: number): Promise<WeaveWiseImage | null> {
    const rows = await prisma.$queryRaw<WeaveWiseImage[]>`
        SELECT ${IMAGE_COLUMNS} FROM public.weave_wise_image WHERE id = ${id}`;
    return rows[0] ?? null;
}

export async function insertImage(img: Omit<WeaveWiseImage, 'id' | 'createdAt'>): Promise<WeaveWiseImage> {
    const rows = await prisma.$queryRaw<WeaveWiseImage[]>`
        INSERT INTO public.weave_wise_image
            (major_category, weave, mvgr, folder_name, r2_key, file_name, mime_type, size_bytes, uploaded_by)
        VALUES (${img.majorCategory}, ${img.weave}, ${img.mvgr}, ${img.folderName}, ${img.r2Key},
                ${img.fileName}, ${img.mimeType}, ${img.sizeBytes}, ${img.uploadedBy})
        RETURNING ${IMAGE_COLUMNS}`;
    return rows[0];
}

export async function deleteImageRow(id: number): Promise<void> {
    await prisma.$executeRaw`DELETE FROM public.weave_wise_image WHERE id = ${id}`;
}
