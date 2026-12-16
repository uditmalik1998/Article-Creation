// Plain-language text for a FAILED SAP article (2026-12-16). The raw SAP message stays in
// sap_sync_message; this goes to extraction_results_flat.display_error and is shown first
// in the "SAP Remark" tooltip. Unknown SAP errors → null (the UI then shows the raw text).

type Ctx = { majorCategory?: string | null; mcCode?: string | null };

export function buildSapDisplayError(message: string | null | undefined, ctx: Ctx = {}): string | null {
    const msg = (message ?? '').trim();
    if (!msg) return null;
    const mc = (ctx.majorCategory ?? '').trim() || 'this major category';
    const mcWithCode = ctx.mcCode ? `${mc} (MC ${ctx.mcCode})` : mc;

    // "[E] The transferred characteristic M_FAB_DIV does not exist for the material 1123135140"
    const ch = msg.match(/characteristic\s+([A-Z0-9_\-]+)\s+does not exist/i);
    if (ch) {
        return `${ch[1].toUpperCase()} does not exist in SAP for major category ${mcWithCode}. Contact the MDM team.`;
    }
    // "[E] No entry in key field MATNR" — the MC is missing from ZMC_MASTER.
    if (/No entry in key field MATNR/i.test(msg)) {
        return `Major category ${mcWithCode} is not set up in SAP (ZMC_MASTER). Contact the MDM team.`;
    }
    // "[E] Classification was not possible"
    if (/Classification was not possible/i.test(msg)) {
        return `SAP could not classify this article under major category ${mcWithCode} — a characteristic or value is missing in its SAP class. Contact the MDM team.`;
    }
    return null;
}
