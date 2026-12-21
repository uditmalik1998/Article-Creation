// HO WAREHOUSE (Workspace, ADMIN only — 2026-12-21, design Option A).
// Photos go to the primary R2 bucket (articlecreation) under a folder per article type,
// keeping the file's own name. A file with the same name in that folder is replaced.
import { Request, Response } from 'express';
import path from 'path';
import { storageService } from '../services/storageService';

export const HO_WAREHOUSE_FOLDERS: Record<string, string> = {
    BODY: 'V2-PULSE-BODY_ARTICLE',
    FABRIC: 'V2-PULSE-FABRIC_ARTICLE',
    ACCESSORIES: 'V2-PULSE-ACCESSORIES_ARTICLE',
};

const ALLOWED_EXT = new Set(['.jpg', '.jpeg', '.png', '.webp']);

/** Base file name only (a folder pick sends "folder/sub/x.jpg"); no path tricks. */
function cleanName(raw: string): string {
    const base = path.basename(String(raw ?? '').replace(/\\/g, '/')).trim();
    return base.replace(/[\u0000-\u001f]/g, '');
}

function folderOf(type: unknown): string | null {
    return HO_WAREHOUSE_FOLDERS[String(type ?? '').trim().toUpperCase()] ?? null;
}

/** POST /api/admin/ho-warehouse/check { type, names[] } → names that already exist in the folder. */
export async function checkNames(req: Request, res: Response) {
    const folder = folderOf(req.body?.type);
    if (!folder) return res.status(400).json({ error: 'Pick Body, Fabric or Accessories Article.' });
    const names: string[] = Array.isArray(req.body?.names) ? req.body.names.map(cleanName).filter(Boolean).slice(0, 2000) : [];
    const existing: string[] = [];
    const CONC = 10;
    for (let i = 0; i < names.length; i += CONC) {
        const chunk = names.slice(i, i + CONC);
        const hits = await Promise.all(chunk.map((n) => storageService.primaryObjectExists(`${folder}/${n}`)));
        chunk.forEach((n, j) => { if (hits[j]) existing.push(n); });
    }
    return res.json({ folder, existing });
}

/** POST /api/admin/ho-warehouse/upload (multipart: type, images[]) */
export async function uploadImages(req: Request, res: Response) {
    const folder = folderOf(req.body?.type);
    if (!folder) return res.status(400).json({ error: 'Pick Body, Fabric or Accessories Article.' });
    const files = (req.files as Express.Multer.File[] | undefined) ?? [];
    if (files.length === 0) return res.status(400).json({ error: 'No images were sent.' });

    const results: { name: string; ok: boolean; key?: string; url?: string; replaced?: boolean; error?: string }[] = [];
    for (const f of files) {
        const name = cleanName(f.originalname);
        const ext = path.extname(name).toLowerCase();
        if (!name || !ALLOWED_EXT.has(ext)) {
            results.push({ name: name || f.originalname, ok: false, error: 'Only JPG, PNG or WEBP' });
            continue;
        }
        const key = `${folder}/${name}`;
        try {
            const replaced = await storageService.primaryObjectExists(key);
            const url = await storageService.uploadToPrimaryKey(key, f.buffer, f.mimetype || 'image/jpeg');
            results.push({ name, ok: true, key, url, replaced });
        } catch (e: any) {
            results.push({ name, ok: false, error: e?.message || 'Upload failed' });
        }
    }
    const user = (req as any).user;
    console.log(`[HO Warehouse] ${results.filter((r) => r.ok).length}/${files.length} uploaded to ${folder}/ by user ${user?.id ?? '?'}`);
    return res.json({ folder, results });
}
