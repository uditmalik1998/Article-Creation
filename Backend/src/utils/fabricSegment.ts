/**
 * Fabric Segment master: segment by fabric rate, per fabric division.
 * Upper limit of E, V, P; above P is SP (Woven at exactly 200 = P).
 * Same rule as computeFabricSegment in Frontend FabricArticleList.tsx — keep both in step.
 */
const LIMITS: Record<'W' | 'K' | 'D', [number, number, number]> = {
    W: [80, 125, 200],
    K: [300, 400, 500],
    D: [225, 275, 350],
};

/** `division`: K / W / D / DNM / Knits / RFD_K … — first letter after an optional RFD_. */
export function computeFabricSegment(rate: unknown, division: string | null | undefined): string | null {
    const r = parseFloat(String(rate ?? ''));
    const limits = LIMITS[String(division ?? '').trim().toUpperCase().replace(/^RFD_/, '')[0] as 'W' | 'K' | 'D'];
    if (isNaN(r) || r < 0 || !limits) return null;
    const [e, v, p] = limits;
    return r <= e ? 'E' : r <= v ? 'V' : r <= p ? 'P' : 'SP';
}
