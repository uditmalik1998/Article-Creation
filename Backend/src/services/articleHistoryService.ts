import { Prisma } from '../generated/prisma';
import { prismaClient as prisma } from '../utils/prisma';

// Per-field change history of GM and Fabric articles (2026-12-24), the counterpart of
// history_fg_article: who changed which field, when, old value -> new value.
// field_name is the Prisma field of the article table (gmBrand, mYarn, rate).

export type HistoryArticleType = 'GM' | 'FABRIC';

const TABLES = {
    GM: { history: Prisma.raw('history_gm_article'), article: Prisma.raw('gm_article_data') },
    FABRIC: { history: Prisma.raw('history_fabric_article'), article: Prisma.raw('fabric_article_data') },
} as const;

// Built from other fields, so not a change of their own (same rule as FG history).
const EXCLUDED_FIELDS = new Set(['gmArticleDescription', 'fabricArticleDescription', 'mcDescription']);

type HistoryUser = { id?: number | string | null; name?: string | null } | null | undefined;

// Blank and NULL are the same to a user, so they never count as a change.
const asText = (v: unknown): string | null => (v == null || String(v) === '' ? null : String(v));

/**
 * Saves one row per field of `fields` that differs between `before` and `after`
 * (Prisma rows, so both sides have the stored format: 250.00 and "250" are equal).
 * Never throws: a history problem must not fail the save it describes.
 */
export async function recordArticleHistory(
    type: HistoryArticleType,
    articleId: string,
    user: HistoryUser,
    fields: string[],
    before: Record<string, any>,
    after: Record<string, any>,
): Promise<void> {
    try {
        const userId = user?.id != null && Number.isFinite(Number(user.id)) ? Number(user.id) : null;
        const userName = user?.name ?? null;
        const rows = fields
            .filter((field) => !EXCLUDED_FIELDS.has(field))
            .map((field) => ({ field, oldValue: asText(before[field]), newValue: asText(after[field]) }))
            .filter((r) => r.oldValue !== r.newValue)
            .map((r) => Prisma.sql`(${articleId}, ${userId}::int, ${userName}, ${r.field}, ${r.oldValue}, ${r.newValue})`);
        if (rows.length === 0) return;
        await prisma.$executeRaw`
            INSERT INTO ${TABLES[type].history} (article_id, changed_by_id, changed_by_name, field_name, old_value, new_value)
            VALUES ${Prisma.join(rows)}
        `;
    } catch (err: any) {
        console.error(`[articleHistory] ${type} ${articleId} record failed:`, err?.message);
    }
}

/**
 * Change log of one article, newest first. stage: AFTER = changed once the article was
 * created in SAP, BEFORE = while it was new. Rejecting also stamps approved_at, so the
 * article must be APPROVED for AFTER.
 */
export async function getArticleHistory(type: HistoryArticleType, articleId: string): Promise<any[]> {
    return prisma.$queryRaw<any[]>`
        SELECT h.id, h.article_id, h.changed_by_id, h.changed_by_name,
               h.changed_at, h.field_name, h.old_value, h.new_value,
               CASE WHEN a.approval_status::text = 'APPROVED' AND a.approved_at IS NOT NULL
                         AND h.changed_at >= a.approved_at
                    THEN 'AFTER' ELSE 'BEFORE' END AS stage
        FROM ${TABLES[type].history} h
        -- article ids are uuid, article_id is text
        LEFT JOIN ${TABLES[type].article} a ON a.id::text = h.article_id
        WHERE h.article_id = ${articleId}
        ORDER BY h.changed_at DESC, h.id DESC
        LIMIT 500
    `;
}
