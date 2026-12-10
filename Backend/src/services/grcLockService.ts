/**
 * GRC lock for MRP / vendor changes on created articles (2026-12-01, same rule as the
 * Buying Portal — Shubham's mail). Once goods are received (GRC) for the generic or any
 * of its variants, MRP and vendor must not be changed from the portal; MDM does it in SAP.
 *
 * Two sources:
 *  1. v2srm `public.article_last_grc` (hourly refresh) — fast, for greying out the fields.
 *     Read with the v2srm service key (anon has no SELECT on it).
 *  2. SAP EKBE (VGABE = '1') via RFC_READ_TABLE — the authority, checked right before
 *     the RFC call so a GRC from the last hour still blocks. First hit only (ROWCOUNT 1),
 *     8 numbers per call, stop at the first row.
 */
import { callProxy } from './sapAttributePushService';

const SRM_SUPABASE_URL = 'https://pymdqnnwwxrgeolvgvgv.supabase.co';
const SAP_ENV = 'prod'; // the Created page modifies PROD
const NUMBERS_PER_CALL = 8;

export type GrcHit = { article: string; date: string | null; po: string | null; source: 'table' | 'sap' };

const pad18 = (m: string) => String(m || '').trim().padStart(18, '0');
const strip = (m: string) => String(m || '').trim().replace(/^0+/, '');

/** RFC_READ_TABLE with the WHERE split into ≤ 72-char OPTIONS lines. */
async function readTable(table: string, fields: string[], whereParts: string[], rowcount: number): Promise<string[][]> {
    const options: { TEXT: string }[] = [];
    let line = '';
    for (const part of whereParts) {
        if (line && (line + ' ' + part).length > 72) { options.push({ TEXT: line }); line = part; }
        else line = line ? `${line} ${part}` : part;
    }
    if (line) options.push({ TEXT: line });
    const res = await callProxy('RFC_READ_TABLE', {
        QUERY_TABLE: table,
        FIELDS: fields.map((f) => ({ FIELDNAME: f })),
        OPTIONS: options,
        ROWCOUNT: rowcount,
        DELIMITER: '^',
    }, SAP_ENV);
    if (!res.ok) throw new Error(`RFC_READ_TABLE ${table} HTTP ${res.status}`);
    const rows = res.body?.DATA || res.body?.data || res.body?.ET_DATA;
    if (!Array.isArray(rows)) throw new Error(`RFC_READ_TABLE ${table}: ${res.body?.EX_RETURN?.MESSAGE || res.rawText.slice(0, 200)}`);
    return rows.map((r: any) => String(r?.WA ?? r?.wa ?? '').split('^').map((c) => c.trim()));
}

/** Last GRC from v2srm article_last_grc (any colour). null = no row (= no GRC on record). */
export async function grcFromTable(genericArticle: string): Promise<GrcHit | null> {
    const key = process.env.SRM_SUPABASE_SERVICE_KEY;
    if (!key) return null; // anon cannot read this table — no greying, SAP check still runs
    const art = strip(genericArticle);
    const url = `${SRM_SUPABASE_URL}/rest/v1/article_last_grc?select=generic_article_10,last_grc_date`
        + `&generic_article_10=eq.${encodeURIComponent(art)}&order=last_grc_date.desc&limit=1`;
    const res = await fetch(url, { headers: { apikey: key, Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`v2srm article_last_grc HTTP ${res.status}`);
    const rows = (await res.json()) as { generic_article_10: string; last_grc_date: string | null }[];
    return rows[0] ? { article: art, date: rows[0].last_grc_date, po: null, source: 'table' } : null;
}

/** First GRC in SAP for the generic or any variant (MARA.SATNR = generic). null = none. */
export async function grcFromSap(genericArticle: string): Promise<GrcHit | null> {
    const generic = pad18(genericArticle);
    const variants = await readTable('MARA', ['MATNR'], [`SATNR = '${generic}'`], 5000);
    const numbers = [generic, ...variants.map((r) => r[0]).filter(Boolean)];
    for (let i = 0; i < numbers.length; i += NUMBERS_PER_CALL) {
        const chunk = numbers.slice(i, i + NUMBERS_PER_CALL);
        const where = [
            ...chunk.map((m, j) => `${j === 0 ? '(' : 'OR '}MATNR = '${m}'${j === chunk.length - 1 ? ')' : ''}`),
            `AND VGABE = '1'`,
        ];
        const hit = (await readTable('EKBE', ['MATNR', 'EBELN', 'BUDAT'], where, 1))[0];
        if (hit) {
            const d = hit[2] && /^\d{8}$/.test(hit[2]) ? `${hit[2].slice(0, 4)}-${hit[2].slice(4, 6)}-${hit[2].slice(6, 8)}` : null;
            return { article: strip(hit[0]), date: d, po: hit[1] || null, source: 'sap' };
        }
    }
    return null;
}

// ── Article modify lock, shared with PO Wise (2026-12-09, Shubham's mail) ──────────
// v2srm public.po_mod_article_lock(p_article, p_root) is the same check PO Wise uses
// before an article-level MRP / vendor change: GRC, stock in hand, open Pre-PO, open
// SAP PO. service_role only (anon / authenticated have no EXECUTE).

export type SrmArticleLock = {
    article: string | null;
    locked: boolean;
    grc_date: string | null;
    stock_pcs: number;
    stock_date: string | null;
    other_pos: { pre_po: string | null; pre_po_id: string | null; sap_po: string | null }[];
    reasons: string[];
    message: string | null;
};

/** v2srm po_mod_article_lock for a generic (10-digit). Throws when it can't be read. */
export async function articleLockFromSrm(genericArticle: string): Promise<SrmArticleLock> {
    const key = process.env.SRM_SUPABASE_SERVICE_KEY;
    if (!key) throw new Error('SRM_SUPABASE_SERVICE_KEY is not set');
    const res = await fetch(`${SRM_SUPABASE_URL}/rest/v1/rpc/po_mod_article_lock`, {
        method: 'POST',
        headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_article: strip(genericArticle), p_root: null }),
        signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) throw new Error(`v2srm po_mod_article_lock HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const body = (await res.json()) as SrmArticleLock | null;
    if (!body || typeof body.locked !== 'boolean') throw new Error('v2srm po_mod_article_lock: empty answer');
    if (body.article == null) throw new Error(`Not a valid article number: ${genericArticle}`);
    return body;
}

/**
 * The first reason that blocks an MRP / vendor change, in the order of the mail:
 * 1 GRC (SAP EKBE, or v2srm), 2 stock, 3 Pre-PO, 4 SAP PO. null = change allowed.
 * `what` names the locked fields in the message ("MRP and vendor", "Cost and MRP").
 */
export function modifyLockMessage(art: string, sapGrc: GrcHit | null, srm: SrmArticleLock, what: string): string | null {
    const tail = `${what} cannot be changed here.`;
    if (sapGrc) return grcLockMessage(sapGrc, art).replace('MRP and vendor are locked.', `${what} are locked.`);
    if (srm.grc_date) {
        return `Goods are already received (GRC) for article ${strip(art)} on ${fmtDate(srm.grc_date)}. `
            + `${what} are locked. Need a change anyway? Ask MDM to raise it in SAP.`;
    }
    if (Number(srm.stock_pcs) > 0) {
        return `Stock in hand: ${srm.stock_pcs} pcs (stock as of ${fmtDate(srm.stock_date)}). ${tail} Create a new article instead.`;
    }
    const prePos = [...new Set(srm.other_pos.map((p) => p.pre_po).filter(Boolean))] as string[];
    if (prePos.length > 0) {
        return `Pre-PO created: ${prePos.join(', ')}. ${tail} Raise the change from PO Wise on that Pre-PO.`;
    }
    const sapPos = [...new Set(srm.other_pos.flatMap((p) => String(p.sap_po || '').split(/,\s*/)).filter(Boolean))];
    if (sapPos.length > 0) {
        return `PO created: ${sapPos.join(', ')}. ${tail} Change it through PO Modification in PO Wise.`;
    }
    return srm.locked ? `${srm.message || 'Article is locked in PO Wise.'}` : null;
}

/**
 * Full check right before SAP is written: SAP EKBE (catches receipts newer than the
 * v2srm refresh, STO receipts included) + v2srm lock, in parallel. Fail closed.
 */
export async function modifyLockBeforeSap(genericArticle: string, what: string): Promise<string | null> {
    try {
        const [sapGrc, srm] = await Promise.all([grcFromSap(genericArticle), articleLockFromSrm(genericArticle)]);
        return modifyLockMessage(genericArticle, sapGrc, srm, what);
    } catch (err: any) {
        console.error(`[MODIFY_LOCK] check failed for ${genericArticle}:`, err?.message);
        return `Could not check GRC / stock / Pre-PO / PO for this article right now, so ${what} cannot be changed. Try again in a minute.`;
    }
}

/** MARA.FREE_CHAR (MRP) of the generic in SAP, as a number; null when empty / not found. */
export async function sapMrpOf(genericArticle: string): Promise<number | null> {
    const rows = await readTable('MARA', ['FREE_CHAR'], [`MATNR = '${pad18(genericArticle)}'`], 1);
    const n = Number(String(rows[0]?.[0] ?? '').replace(/,/g, ''));
    return rows[0] && rows[0][0] !== '' && Number.isFinite(n) ? n : null;
}

/** LFA1.KTOKK (vendor account group). null when the vendor is not in SAP. */
export async function vendorAccountGroup(vendorCode: string): Promise<string | null> {
    const lifnr = String(vendorCode || '').trim().padStart(10, '0');
    const rows = await readTable('LFA1', ['KTOKK'], [`LIFNR = '${lifnr}'`], 1);
    return rows[0]?.[0] || null;
}

/** Account groups an apparel (FG) article must not take, e.g. ZFCC fabric vendors. */
export const FG_BLOCKED_VENDOR_GROUPS = (process.env.FG_BLOCKED_VENDOR_ACCOUNT_GROUPS || 'ZFCC')
    .split(',').map((s) => s.trim().toUpperCase()).filter(Boolean);

const fmtDate = (iso: string | null) => {
    if (!iso) return 'an earlier date';
    const d = new Date(`${iso}T00:00:00Z`);
    return isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' }).replace(/ /g, '-');
};

/** The user-facing message from the mail. */
export function grcLockMessage(hit: GrcHit, genericArticle: string): string {
    const po = hit.po ? ` against PO ${hit.po}` : '';
    return `Goods are already received (GRC) for article ${hit.article || strip(genericArticle)} on ${fmtDate(hit.date)}${po}. `
        + 'MRP and vendor are locked. Need a change anyway? Ask MDM to raise it in SAP.';
}
