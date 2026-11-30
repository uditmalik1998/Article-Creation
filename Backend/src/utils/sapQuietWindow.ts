/**
 * SAP "quiet window" (2026-11-30).
 *
 * SAP PROD locks every store when older articles get new variants during the
 * afternoon. Between SAP_QUIET_FROM_HOUR and SAP_QUIET_TO_HOUR (IST, default
 * 15:00–19:00) variants of OLDER articles (main article created in SAP before
 * today) are queued and sent after the window. Articles created today are not
 * in any store yet, so they go straight away.
 *
 * Same hours as PO Wise (po_settings variant.quiet_from_hour / quiet_to_hour),
 * kept in our own env for now.
 */

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function hourFromEnv(name: string, fallback: number): number {
    const n = parseInt(process.env[name] ?? '', 10);
    return Number.isFinite(n) && n >= 0 && n <= 24 ? n : fallback;
}

export function getQuietHours(): { from: number; to: number } {
    return {
        from: hourFromEnv('SAP_QUIET_FROM_HOUR', 15),
        to: hourFromEnv('SAP_QUIET_TO_HOUR', 19),
    };
}

/** Shift a date so its UTC fields read as IST wall-clock time. */
function toIst(d: Date): Date {
    return new Date(d.getTime() + IST_OFFSET_MS);
}

/** True while SAP work on older articles must wait (IST). */
export function isInQuietWindow(now: Date = new Date()): boolean {
    const { from, to } = getQuietHours();
    if (from === to) return false; // window switched off
    const h = toIst(now).getUTCHours();
    return from < to ? h >= from && h < to : h >= from || h < to; // also handles windows over midnight
}

/** 'YYYY-MM-DD' of a date in IST. */
export function istDateKey(d: Date): string {
    return toIst(d).toISOString().slice(0, 10);
}

/**
 * Older article = main article created in SAP before today (IST).
 * We use the generic's approvedAt: the approval worker creates it in SAP within
 * a minute or two of approval. No date at all → treat as older (safe side).
 */
export function isOlderArticle(approvedAt: Date | null | undefined, now: Date = new Date()): boolean {
    if (!approvedAt) return true;
    return istDateKey(approvedAt) < istDateKey(now);
}

/** Text shown on queued variants. */
export function quietQueueMessage(): string {
    const { to } = getQuietHours();
    return `Queued: older article — will be created in SAP after ${String(to).padStart(2, '0')}:00 IST`;
}
