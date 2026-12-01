/**
 * FG Created "Modify" pending check (2026-12-01).
 *
 * Z_ART_PATCH_RFC_V69 can run longer than Cloudflare's 100 s, so the browser
 * gets a 524 while SAP keeps going. The change is parked in fg_modify_pending;
 * this service reads the article back from SAP (RFC_READ_TABLE — read only) and
 * tells whether SAP now holds the values we sent.
 *
 * The FM commits MARA, characteristics and VK12 together at the end, so when
 * the values are visible the whole change is done.
 */
import { callProxy } from './sapAttributePushService';

/** Patch-FM keys stored directly on MARA (everything else is a class characteristic). */
const MARA_KEYS = ['NORMT', 'FREE_CHAR', 'FASHGRD', 'PLGTP', 'EXTWG', 'BISMT'] as const;
const NUMERIC_KEYS = new Set(['NORMT', 'FREE_CHAR']);
const ALPHA_KEYS = new Set(['EXTWG', 'BISMT']); // stored with leading zeros

const padMatnr = (m: string) => String(m || '').trim().padStart(18, '0');

/** RFC_READ_TABLE with a WHERE split into ≤ 72-char OPTIONS lines (SAP limit). */
async function readTable(table: string, fields: string[], whereParts: string[], env: string, rowcount = 500): Promise<string[][]> {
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
    }, env);
    if (!res.ok) throw new Error(`RFC_READ_TABLE ${table} HTTP ${res.status}`);
    const rows = res.body?.DATA || res.body?.data || res.body?.ET_DATA;
    if (!Array.isArray(rows)) {
        const msg = res.body?.EX_RETURN?.MESSAGE || res.rawText.slice(0, 200);
        throw new Error(`RFC_READ_TABLE ${table}: ${msg}`);
    }
    return rows.map((r: any) => String(r?.WA ?? r?.wa ?? '').split('^').map((c) => c.trim()));
}

/** "K=V|K=V" (IV_CHANGES) → { K: V }. */
export function parseIvChanges(iv: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const tok of String(iv || '').split('|')) {
        if (!tok) continue;
        const i = tok.indexOf('=');
        if (i <= 0) continue;
        out[tok.slice(0, i).trim().toUpperCase()] = tok.slice(i + 1).trim();
    }
    return out;
}

function same(key: string, expected: string, actual: string | undefined): boolean {
    const e = String(expected ?? '').trim();
    const a = String(actual ?? '').trim();
    if (NUMERIC_KEYS.has(key) && e !== '' && a !== '') {
        const ne = Number(e.replace(/,/g, '')), na = Number(a.replace(/,/g, ''));
        if (Number.isFinite(ne) && Number.isFinite(na)) return ne === na;
    }
    if (ALPHA_KEYS.has(key)) return e.replace(/^0+/, '') === a.replace(/^0+/, '');
    return e.toUpperCase() === a.toUpperCase();
}

export type SapCheck = { match: boolean; mismatches: { key: string; expected: string; actual: string }[] };

/** Read the article from SAP and compare with the values that were sent. */
export async function checkSapHasChanges(articleNumber: string, sapChanges: Record<string, string>, env = 'prod'): Promise<SapCheck> {
    const matnr = padMatnr(articleNumber);
    const keys = Object.keys(sapChanges);
    const actual: Record<string, string> = {};

    // 1. MARA header fields
    const maraKeys = keys.filter((k) => (MARA_KEYS as readonly string[]).includes(k));
    if (maraKeys.length > 0) {
        const rows = await readTable('MARA', maraKeys, [`MATNR = '${matnr}'`], env, 1);
        if (rows.length === 0) throw new Error(`Article ${articleNumber} not found in SAP MARA`);
        maraKeys.forEach((k, i) => { actual[k] = rows[0][i] ?? ''; });
    }

    // 2. Characteristics: INOB (class type 026, MARA object) → AUSP, names via CABN
    const charKeys = keys.filter((k) => !(MARA_KEYS as readonly string[]).includes(k));
    if (charKeys.length > 0) {
        const inob = await readTable('INOB', ['CUOBJ'], [`OBJEK = '${matnr}'`, `AND KLART = '026'`, `AND OBTAB = 'MARA'`], env, 5);
        const cuobj = inob[0]?.[0];
        if (cuobj) {
            const cabnWhere = charKeys.map((k, i) => `${i === 0 ? '' : 'OR '}ATNAM = '${k}'`);
            const cabn = await readTable('CABN', ['ATINN', 'ATNAM'], cabnWhere, env, 200);
            const nameByAtinn = new Map(cabn.map((r) => [r[0], r[1]]));
            const ausp = await readTable('AUSP', ['ATINN', 'ATWRT'], [`OBJEK = '${cuobj}'`, `AND KLART = '026'`], env, 1000);
            for (const [atinn, atwrt] of ausp) {
                const name = nameByAtinn.get(atinn);
                if (name) actual[name] = atwrt ?? '';
            }
        }
    }

    const mismatches = keys
        .filter((k) => !same(k, sapChanges[k], actual[k]))
        .map((k) => ({ key: k, expected: sapChanges[k], actual: actual[k] ?? '' }));
    return { match: mismatches.length === 0, mismatches };
}
