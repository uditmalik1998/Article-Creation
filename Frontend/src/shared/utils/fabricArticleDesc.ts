// FABRIC ARTICLE DESC — one rule for the Fabric Article pages and the FG FAB card (2026-12-16).
// Order per "FABRIC ARTICLE SEQUENCE.xlsx":
//   Knits (K…):         M_FAB_DIV-M_YARN-M_WEAVE_01-M_LYCRA-M_FAB_MAIN_MVGR_2-M_WIDTH-M_GSM-M_COUNT-M_COMPOSITION
//   Woven / Denim (W, DNM, …): same, with M_OUNZ in place of M_GSM.
// Other FAB fields (M_WEAVE_02, M_CONSTRUCTION, M_FINISH, M_FAB_TYPE, MVGR_1 …) are not part of it.
export const FAB_DESC_SEQUENCE_KNITS = ['fabDiv', 'yarn1', 'weave', 'lycra', 'fabricMainMvgr', 'fWidth', 'gsm', 'fCount', 'composition'];
export const FAB_DESC_SEQUENCE_WOVEN_DENIM = ['fabDiv', 'yarn1', 'weave', 'lycra', 'fabricMainMvgr', 'fWidth', 'fOunce', 'fCount', 'composition'];

/** K / RFD_K / KNITS → Knits; anything else (W, RFD_W, DNM, …) → Woven / Denim. */
export const isKnitsFabDiv = (div: string | null | undefined): boolean => {
  const d = String(div ?? '').trim().toUpperCase();
  return d.startsWith('K') || d === 'RFD_K';
};

/**
 * Builds FABRIC ARTICLE DESC. `divValue` picks the sequence: the Fabric pages pass their
 * division (K / W / D), the FG card passes M_FAB_DIV (the FG division is MENS / LADIES …).
 */
export const buildFabricArticleDesc = (getVal: (field: string) => string | null, divValue?: string | null): string | null => {
  const sequence = isKnitsFabDiv(divValue ?? getVal('fabDiv')) ? FAB_DESC_SEQUENCE_KNITS : FAB_DESC_SEQUENCE_WOVEN_DENIM;
  const parts = sequence.map((field) => getVal(field)).filter((v): v is string => Boolean(v) && !/^-+$/.test(v as string));
  return parts.length > 0 ? parts.join('-').replace(/-{2,}/g, '-').replace(/-+$/, '') : null;
};
