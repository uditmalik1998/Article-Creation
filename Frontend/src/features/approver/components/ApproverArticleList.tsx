import { buildFabricArticleDesc } from '@/shared/utils/fabricArticleDesc';
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  FileText,
  LayoutGrid,
  Info,
  Users,
  Copy,
  Maximize2,
  Sparkles,
  ChevronUp,
  ChevronDown,
  Shirt,
  User as UserIcon,
  Hash,
  Wand2,
  Briefcase,
  DollarSign,
  Search,
  X,
  Upload,
  ChevronLeft,
  ChevronRight,
  Tag as TagIcon,
  Check,
  ArrowRight,
  Loader2,
} from 'lucide-react';
import {
  Autocomplete,
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Tag,
  Tooltip,
  type AutocompleteOption,
} from '@/shared/components/ui-tw';
import { message, notification } from '@/lib/message';
import { cn } from '@/lib/utils';
import type { ApproverItem } from '../types';
import CostingGridCard, { BTRIM_CONFIG, VADD_CONFIG, gridFields } from './CostingGridCard';
import PkgCostCard, { PKG_RATE_FIELDS } from './PkgCostCard';
import CmpCostCard, { PR_VAL_FIELD } from './CmpCostCard';
import { CARD_ACTION_BTN, CARD_THEME } from './cardTheme';

// FG cards rendered as a costing grid instead of the numbered attribute list.
const COSTING_GRID_CONFIGS: Record<string, { config: typeof BTRIM_CONFIG; fields: Set<string> }> = {
  'VA ACC.': { config: BTRIM_CONFIG, fields: gridFields(BTRIM_CONFIG) },
  'VA PRCS': { config: VADD_CONFIG, fields: gridFields(VADD_CONFIG) },
};
import {
  SCHEMA_KEY_TO_EXCEL_ATTR,
  SAP_NAME_TO_SCHEMA_KEY,
  normalizeMajorCategory,
} from '../../../data/majCatAttributeMap';
import { getMcCodeByMajorCategory } from '../../../data/majorCategoryMcCodeMap';
import {
  preloadMajCatGridFor,
  isMajCatGridLoadedFor,
  getMajCatGridEntry,
  isMajCatInGrid,
  preloadMandatoryGridFor,
  isMandatoryGridLoadedFor,
  isMandatoryGridFieldActive,
  isMajCatInMandatoryGrid,
} from '../../../services/articleConfigService';
import { getImageUrl } from '../../../shared/utils/common/helpers';
import { APP_CONFIG } from '../../../constants/app/config';
import { formatDivisionLabel } from '../../../shared/utils/ui/formatters';
import { SIMPLIFIED_HIERARCHY } from '../../extraction/components/SimplifiedCategorySelector';
import VariantSubTable from './VariantSubTable';
import { variantCreatingIds } from '../../fabric-article/variantCreationState';
import { isGsmRequiredForDiv } from '../../fabric-article/components/FabricArticleList';
import { ImagePreviewDialog } from '@/shared/components/articles/ArticleSpecCard';

// Alias so the combobox trigger can use a distinct name from the plain icon
const ChevronDownIcon = ChevronDown;
// localStorage key for the folded left panel (Option A dark rail).
const LEFT_PANEL_KEY = 'fgLeftPanelCollapsed';

// FG MRP rule (OTH GRID-1): RATE fills MRP so the markdown ((MRP − rate) ÷ MRP) is 30%,
// rounded UP to the next multiple of 25 (rate 100 → 142.86 → 150). The markdown must always
// stay between 15% and 50% — for the auto MRP and for an MRP the user types.
const round2 = (n: number) => Math.round(n * 100) / 100;
const FG_MRP_TARGET_MARKDOWN = 0.3;
const FG_MRP_STEP = 25;
const FG_MARKDOWN_MIN = 15;
const FG_MARKDOWN_MAX = 50;
const calcFgMrpFromRate = (rate: number): number => {
  // round2 first so float noise (105 / 0.7 = 150.000…03) doesn't push it up a whole step.
  const target = round2(rate / (1 - FG_MRP_TARGET_MARKDOWN));
  const minMrp = rate / (1 - FG_MARKDOWN_MIN / 100);
  const maxMrp = rate / (1 - FG_MARKDOWN_MAX / 100);
  const up = Math.ceil(target / FG_MRP_STEP) * FG_MRP_STEP;
  if (up <= maxMrp) return up;
  // Small rates: the next 25 overshoots 50% — take the lower 25 if it's still ≥ 15%,
  // else the unrounded 30% MRP (rate 1 → 1.43).
  const down = Math.floor(target / FG_MRP_STEP) * FG_MRP_STEP;
  return down > 0 && down >= minMrp ? down : target;
};
/**
 * A typed MRP snapped to the 25 grid: the next multiple up (310 → 325); if that passes 50% markdown,
 * the multiple below (if it's still ≥ 15%). When neither fits (small rates) the typed MRP is kept
 * as is and the 15–50% check decides.
 */
const snapFgMrp = (mrp: number, rate: number): number => {
  const ok = (m: number) => {
    const md = ((m - rate) / m) * 100;
    return m > 0 && md >= FG_MARKDOWN_MIN && md <= FG_MARKDOWN_MAX;
  };
  const up = Math.ceil(round2(mrp) / FG_MRP_STEP) * FG_MRP_STEP;
  if (ok(up)) return up;
  const down = Math.floor(round2(mrp) / FG_MRP_STEP) * FG_MRP_STEP;
  if (ok(down)) return down;
  return mrp;
};
/** Allowed MRP for a rate: markdown 15% (min MRP, rounded up to the paisa) to 50% (max MRP). */
const fgMrpRange = (rate: number) => ({
  min: Math.ceil((rate / (1 - FG_MARKDOWN_MIN / 100)) * 100) / 100,
  max: round2(rate / (1 - FG_MARKDOWN_MAX / 100)),
});
const fmtRs = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

// Module-level national grid cache — body article dropdown values from national_grid_master
type NationalGridValues = Record<string, { code: string; fullForm: string }[]>;
let nationalGridPromise: Promise<NationalGridValues> | null = null;

// Module-level major category cache keyed by normalised division (e.g. "MENS")
const majorCatByDivision = new Map<string, string[]>();
const majorCatPromises = new Map<string, Promise<string[]>>();
const fetchMajorCategoriesByDivision = (division: string): Promise<string[]> => {
  const div = (division || '').trim().toUpperCase() === 'MEN' ? 'MENS' : (division || '').trim().toUpperCase();
  if (majorCatByDivision.has(div)) return Promise.resolve(majorCatByDivision.get(div)!);
  if (majorCatPromises.has(div)) return majorCatPromises.get(div)!;
  const token = localStorage.getItem('authToken');
  const url = div
    ? `${APP_CONFIG.api.baseURL}/approver/major-categories?division=${encodeURIComponent(div)}`
    : `${APP_CONFIG.api.baseURL}/approver/major-categories`;
  const promise = fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
    .then((r) => r.json())
    .then((res: any) => {
      const list: string[] = Array.isArray(res?.data) ? res.data : [];
      majorCatByDivision.set(div, list);
      return list;
    })
    .catch(() => []);
  majorCatPromises.set(div, promise);
  return promise;
};
const fetchNationalGridValues = (): Promise<NationalGridValues> => {
  if (!nationalGridPromise) {
    const token = localStorage.getItem('authToken');
    nationalGridPromise = fetch(`${APP_CONFIG.api.baseURL}/approver/national-grid-values`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((r) => r.json())
      .then((res) => res?.data ?? {})
      .catch(() => ({}));
  }
  return nationalGridPromise;
};

// Module-level segment range cache (shared across card instances, keyed by UPPER major category)
type SegmentRange = { segment_type: string; min: number; max: number };
const segmentRangeCache = new Map<string, SegmentRange[]>();
// In-flight requests, so callers asking at the same moment (major category save +
// the card's MC effect) share one network call instead of each fetching.
const segmentRangeInFlight = new Map<string, Promise<SegmentRange[]>>();

const fetchSegmentRangesFor = (mc: string): Promise<SegmentRange[]> => {
  const key = (mc || '').trim().toUpperCase();
  if (!key) return Promise.resolve([]);
  if (segmentRangeCache.has(key)) return Promise.resolve(segmentRangeCache.get(key)!);
  const pending = segmentRangeInFlight.get(key);
  if (pending) return pending;
  const p = loadSegmentRanges(mc, key).finally(() => segmentRangeInFlight.delete(key));
  segmentRangeInFlight.set(key, p);
  return p;
};

const loadSegmentRanges = async (mc: string, key: string): Promise<SegmentRange[]> => {
  try {
    const token = localStorage.getItem('authToken');
    const r = await fetch(
      `${APP_CONFIG.api.baseURL}/article-config/segment-ranges?majorCategory=${encodeURIComponent(mc)}`,
      { headers: token ? { Authorization: `Bearer ${token}` } : {} },
    );
    if (r.ok) {
      const json = await r.json();
      const data: SegmentRange[] = (json.data ?? []).map((row: any) => ({
        segment_type: String(row.segment_type),
        min: Number(row.min),
        max: Number(row.max),
      }));
      segmentRangeCache.set(key, data);
      return data;
    }
  } catch { /* ignore */ }
  segmentRangeCache.set(key, []);
  return [];
};

// Identical GETs fired at the same moment (e.g. two effects reacting to one major
// category change) share one request. Not a cache — finished requests are dropped.
const getJsonInFlight = new Map<string, Promise<any>>();
const getJsonShared = (url: string): Promise<any> => {
  const pending = getJsonInFlight.get(url);
  if (pending) return pending;
  const token = localStorage.getItem('authToken');
  const p = fetch(url, { headers: { Authorization: `Bearer ${token}` } })
    .then((r) => r.json())
    .finally(() => getJsonInFlight.delete(url));
  getJsonInFlight.set(url, p);
  return p;
};

const computeSegmentFromMrp = (mrp: string | null | undefined, ranges: SegmentRange[]): string | null => {
  const m = parseFloat(String(mrp ?? ''));
  if (isNaN(m) || ranges.length === 0) return null;
  const match = ranges.find((r) => m >= r.min && m <= r.max);
  return match ? match.segment_type : null;
};

const f = (schemaKey: string) => SCHEMA_KEY_TO_EXCEL_ATTR[schemaKey] ?? schemaKey;

const SCHEMA_KEY_TO_ALL_SAP_KEYS: Record<string, string[]> = Object.entries(SAP_NAME_TO_SCHEMA_KEY).reduce(
  (acc, [sapKey, schemaKey]) => {
    if (!acc[schemaKey]) acc[schemaKey] = [];
    acc[schemaKey].push(sapKey);
    return acc;
  },
  {} as Record<string, string[]>,
);

// Schema keys that live in the BOM section only — never shown in attribute card groups
// even if they appear in the DB admin attribute list with a group assigned.
const BOM_ONLY_SCHEMA_KEYS = new Set([
  'macro_mvgr', // IMP_ATBT-1 / macroMvgr  → BOM field
  // imp_atrbt2 used to live here but main moved it to the BUSINESS group
  // (4ec4bac "fields added"). Keeping it out so it renders in BUSINESS.
]);

// Schema keys hidden from the article card entirely (display-only — the values
// are still extracted, stored, and sent to SAP). Shade & Weight were removed
// from the card on all approver pages by request.
// Card-only row labels (SCHEMA_KEY_TO_EXCEL_ATTR keeps the grid / export names).
const CARD_LABEL_OVERRIDES: Record<string, string> = {
  rough_v2: 'ACT-V2', // FAB card ROUGH-V2 row
  buying_type: 'BUYING_TYPE',
  fab_vdr: 'M_FAB_TYPE', // display only (2026-12-14); field, DB column and exports stay fab_vdr / M_FAB_VDR
};

// BUYING_TYPE (FG OTH GRID-1 card, below M_IMP_ATBT): fixed options, always shown,
// mandatory for Save & Submit. Saved to extraction_results_flat.buying_type only — not sent to SAP.
// Row of /approver/precise-body-article/search; `attributes` keyed by table column (m_collar_type, body_style …).
type PreciseBodyRow = {
  macroBodyDescription: string | null;
  microBodyArticleNumber: string | null;
  attributes?: Record<string, string | null>;
};
const BUYING_TYPE_OPTIONS = ['PLANNED', 'READY'];
// FG Created (Modify): ADMIN + APPROVER may change RATE / MRP / SEGMENT (2026-11-30).
// SAP keys: NORMT / FREE_CHAR / PLGTP (patch FM). Segment values as stored (E/V/P/SP).
const PRICE_EDIT_ROLES = new Set(['ADMIN', 'APPROVER']);
const SEGMENT_OPTIONS = ['E', 'V', 'P', 'SP'];
const canStoredUserEditPrice = (): boolean => {
  try {
    return PRICE_EDIT_ROLES.has(String(JSON.parse(localStorage.getItem('user') || '{}')?.role ?? ''));
  } catch {
    return false;
  }
};

// M_FAB_VDR (FG FAB card, shown as M_FAB_TYPE): fixed options, always shown, mandatory;
// empty → NON-NOMINATED. Three values since 2026-12-18 (stored value → shown name):
//   NOMINATED       → FABRIC NOMINATED (all FGs saved as NOMINATED before)
//   STYLE-NOMINATED → STYLE NOMINATED  (new; only FGs set from now on)
//   NON-NOMINATED   → NON NOMINATED    (all FGs saved as NON-NOMINATED before)
// Stored values are what the DB, SAP (M_FAB_VDR), exports and Snowflake get.
const FAB_VDR_OPTIONS = ['NOMINATED', 'STYLE-NOMINATED', 'NON-NOMINATED'];
const FAB_VDR_DEFAULT = 'NON-NOMINATED';
const FAB_VDR_LABELS: Record<string, string> = {
  NOMINATED: 'FABRIC NOMINATED',
  'STYLE-NOMINATED': 'STYLE NOMINATED',
  'NON-NOMINATED': 'NON NOMINATED',
};
const fabVdrLabel = (v: string | null | undefined): string =>
  FAB_VDR_LABELS[String(v ?? '').trim().toUpperCase()] ?? String(v ?? '');

// FAB card read-only rows below M_FAB_TYPE: fabric vendor + vendor design number of the
// FABRIC ARTICLE NO. (GET /approver/fabric-vendor; the DB trigger stores the same values on the FG).
type FabVendorInfo = { vendorName: string | null; vendorCode: string | null; designNo: string | null; source: string };

// FAB card "Create Fabric Article" button: hidden for now (not needed). The create flow
// (onCreateFabricArticle, fabConfirmItem dialog) is kept — set true to bring the button back.
const SHOW_CREATE_FABRIC_ARTICLE_BTN = true;

const HIDDEN_CARD_SCHEMA_KEYS = new Set([
  'shade',
  'weight',
]);

// COST SUMMARY FAB row: which consumption each FAB column multiplies by (first filled wins).
// AUTO-BGT uses the AUTO-BGT CONSUMPTION card, ACT-V2 the ACT-V2 CONSUMPTION card (Kg, then Meter);
// VDR COST / FINAL COST keep the old fallback chain.
export const FAB_CONS_FIELDS: string[][] = [
  ['roughConsumptionKg', 'roughConsumptionMeter'],     // AUTO-BGT
  ['preciseConsumptionKg', 'preciseConsumptionMeter'], // ACT-V2
  ['preciseConsumptionKg', 'roughConsumptionKg', 'preciseConsumptionMeter', 'roughConsumptionMeter'], // VDR COST
  ['preciseConsumptionKg', 'roughConsumptionKg', 'preciseConsumptionMeter', 'roughConsumptionMeter'], // FINAL COST
];

const ATTRIBUTE_GROUPS: { group: string; color: string; fields: { field: string; schemaKey: string; freeText?: boolean; mandatory?: boolean }[] }[] = [
  {
    group: 'FAB',
    color: '#e6f4ff',
    fields: [
      { field: 'fabDiv', schemaKey: 'fab_div' },
      { field: 'yarn1', schemaKey: 'yarn_01' },
      { field: 'mainMvgr', schemaKey: 'main_mvgr' },
      { field: 'fabricMainMvgr', schemaKey: 'fabric_main_mvgr' },
      { field: 'weave', schemaKey: 'weave' },
      { field: 'mFab2', schemaKey: 'm_fab2' },
      { field: 'fCount', schemaKey: 'f_count' },
      { field: 'gsm', schemaKey: 'gsm' },
      { field: 'fOunce', schemaKey: 'f_ounce' },
      { field: 'fConstruction', schemaKey: 'f_construction' },
      { field: 'composition', schemaKey: 'composition' },
      { field: 'finish', schemaKey: 'finish' },
      { field: 'fWidth', schemaKey: 'f_width' },
      { field: 'lycra', schemaKey: 'lycra_non_lycra' },
      { field: 'fabVdr', schemaKey: 'fab_vdr' }, // M_FAB_VDR right below M_LYCRA (FG only)
      { field: 'shade', schemaKey: 'shade', freeText: true },
      { field: 'autoBgt', schemaKey: 'auto_bgt', freeText: true },
      { field: 'roughV2', schemaKey: 'rough_v2', freeText: true, mandatory: true }, // ACT-V2 — required for Save & Submit
      { field: 'vendorFabricRate', schemaKey: 'vendor_fabric_rate', freeText: true, mandatory: true },
      { field: 'finalCost', schemaKey: 'final_cost', freeText: true },
    ],
  },
  {
    group: 'BODY',
    color: '#f6ffed',
    fields: [
      { field: 'collar', schemaKey: 'collar' },
      { field: 'collarStyle', schemaKey: 'collar_style' },
      { field: 'neckDetails', schemaKey: 'neck_details' },
      { field: 'neck', schemaKey: 'neck' },
      { field: 'placket', schemaKey: 'placket' },
      { field: 'fatherBelt', schemaKey: 'father_belt' },
      { field: 'childBelt', schemaKey: 'child_belt' },
      { field: 'sleeve', schemaKey: 'sleeve' },
      { field: 'sleeveFold', schemaKey: 'sleeve_fold' },
      { field: 'mSet', schemaKey: 'set' },
      { field: 'bottomFold', schemaKey: 'bottom_fold' },
      { field: 'noOfPocket', schemaKey: 'no_of_pocket' },
      { field: 'pocketType', schemaKey: 'pocket_type' },
      { field: 'extraPocket', schemaKey: 'extra_pocket' },
      { field: 'fit', schemaKey: 'fit' },
      { field: 'pattern', schemaKey: 'body_style' },
      { field: 'length', schemaKey: 'length' },
    ],
  },
  {
    group: 'VA ACC.',
    color: '#fff7e6',
    fields: [
      { field: 'drawcord', schemaKey: 'drawcord' },
      { field: 'dcShape', schemaKey: 'dc_shape' },
      { field: 'button', schemaKey: 'button' },
      { field: 'btnColour', schemaKey: 'btn_colour' },
      { field: 'zipper', schemaKey: 'zipper' },
      { field: 'zipColour', schemaKey: 'zip_colour' },
      { field: 'patchesType', schemaKey: 'patches_type' },
      { field: 'patches', schemaKey: 'patches' },
      { field: 'htrfType', schemaKey: 'htrf_type' },
      { field: 'htrfStyle', schemaKey: 'htrf_style' },
    ],
  },
  {
    group: 'VA PRCS',
    color: '#fff0f6',
    fields: [
      { field: 'printType', schemaKey: 'print_type' },
      { field: 'printStyle', schemaKey: 'print_style' },
      { field: 'printPlacement', schemaKey: 'print_placement' },
      { field: 'embroidery', schemaKey: 'embroidery' },
      { field: 'embroideryType', schemaKey: 'embroidery_type' },
      { field: 'embPlacement', schemaKey: 'emb_placement' },
      { field: 'wash', schemaKey: 'wash' },
    ],
  },
  {
    group: 'BUSINESS',
    color: '#f9f0ff',
    fields: [
      { field: 'ageGroup', schemaKey: 'age_group' },
      { field: 'articleFashionType', schemaKey: 'article_fashion_type', mandatory: true },
      { field: 'mNoOfSize', schemaKey: 'no_of_size' },
      { field: 'mNoOfClr', schemaKey: 'no_of_clr' },
      { field: 'impAtrbt2', schemaKey: 'imp_atrbt2' },
      { field: 'buyingType', schemaKey: 'buying_type' },
      { field: 'segment', schemaKey: 'segment', freeText: true, mandatory: true },
      { field: 'weight', schemaKey: 'fab_weight', freeText: true },
    ],
  },
];

export type InvalidDropdownValue = { label: string; value: string; allowed: string[]; hint?: string };

/**
 * FG Save & Submit (2026-12-24): saved values of the attributes shown on the card that are not in
 * their dropdown. The lists are the ones the card shows (see visibleAttrs): the major category's grid
 * values, or the fixed M_FAB_TYPE / BUYING_TYPE options. Empty values, typed fields and attributes
 * with no list for this major category (hidden on the card) are not checked.
 * The category's grid must be loaded first (preloadMajCatGridFor).
 */
export function getInvalidDropdownValues(item: any, majorCategory: string): InvalidDropdownValue[] {
  const invalid: InvalidDropdownValue[] = [];
  const majCat = normalizeMajorCategory(majorCategory, item.division);
  for (const g of ATTRIBUTE_GROUPS) {
    for (const { field, schemaKey, freeText } of g.fields) {
      if (freeText || HIDDEN_CARD_SCHEMA_KEYS.has(schemaKey) || BOM_ONLY_SCHEMA_KEYS.has(schemaKey)) continue;
      if (schemaKey === 'gsm' && !isGsmRequiredForDiv(item.fabDiv)) continue; // row hidden
      const value = String(item[field] ?? '').trim();
      if (!value || /^-+$/.test(value)) continue;
      const allowed = schemaKey === 'fab_vdr' ? FAB_VDR_OPTIONS
        : schemaKey === 'buying_type' ? BUYING_TYPE_OPTIONS
        : getMajCatGridEntry(majCat, f(schemaKey)) ?? [];
      if (allowed.length === 0 || allowed.some((v) => String(v).trim() === value)) continue;
      invalid.push({
        label: CARD_LABEL_OVERRIDES[schemaKey] ?? f(schemaKey),
        value,
        allowed: allowed.filter((v) => !/^-+$/.test(String(v).trim())),
        hint: field === 'mainMvgr' ? 'filled from M_FAB_MAIN_MVGR_2, change that one'
          : COSTING_GRID_CONFIGS[g.group] ? `on the ${COSTING_GRID_CONFIGS[g.group].config.title} card, then click Save on the card`
          : undefined,
      });
    }
  }
  return invalid;
}

// Never cleared by a category change: SAP / Save & Submit need them for every category
// (M_FAB_MAIN_MVGR_1/2, M_IMP_ATBT, ARTICLE FASHION TYPE, M_FAB_TYPE, BUYING_TYPE), and M_GSM is
// shown or hidden by M_FAB_DIV, not by the category.
const KEEP_ON_CATEGORY_CHANGE = new Set([
  'main_mvgr', 'fabric_main_mvgr', 'imp_atrbt2', 'article_fashion_type', 'fab_vdr', 'buying_type', 'gsm',
]);

/**
 * FG major category change (2026-12-24): filled dropdown attributes the new category does not show
 * (no dropdown values and not mandatory). They are cleared in the same save as the category.
 * Both grids must be loaded and hold this category; otherwise nothing is reported, so a failed
 * grid load can never wipe an article.
 */
export function getAttrsHiddenInCategory(
  valueOf: (field: string) => unknown,
  majorCategory: string,
): { field: string; label: string }[] {
  if (!isMajCatInGrid(majorCategory) || !isMajCatInMandatoryGrid(majorCategory)) return [];
  return ATTRIBUTE_GROUPS.flatMap((g) => g.fields)
    .filter(({ field, schemaKey, freeText }) => {
      if (freeText || KEEP_ON_CATEGORY_CHANGE.has(schemaKey)) return false;
      if (HIDDEN_CARD_SCHEMA_KEYS.has(schemaKey) || BOM_ONLY_SCHEMA_KEYS.has(schemaKey)) return false;
      if (!String(valueOf(field) ?? '').trim()) return false;
      if ((getMajCatGridEntry(majorCategory, f(schemaKey))?.length ?? 0) > 0) return false;
      return !(SCHEMA_KEY_TO_ALL_SAP_KEYS[schemaKey] ?? []).some((sk) => isMandatoryGridFieldActive(majorCategory, sk) === true);
    })
    .map(({ field, schemaKey }) => ({ field, label: f(schemaKey) }));
}

// FAB card: M_FAB_MAIN_MVGR_1 (mainMvgr) is read-only and follows M_FAB_MAIN_MVGR_2
// (fabricMainMvgr) through m_fabric_main_mvgr_mapping. null = no mapping row.
const mainMvgr1Cache = new Map<string, string | null>();
const lookupMainMvgr1 = async (mvgr2: string): Promise<string | null> => {
  const key = mvgr2.trim().toUpperCase();
  if (mainMvgr1Cache.has(key)) return mainMvgr1Cache.get(key)!;
  const token = localStorage.getItem('authToken');
  const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/fabric-main-mvgr1/${encodeURIComponent(key)}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!r.ok) throw new Error('MVGR-1 lookup failed');
  const d = await r.json();
  const mvgr1: string | null = d?.data?.mvgr1 ?? null;
  mainMvgr1Cache.set(key, mvgr1);
  return mvgr1;
};

// REFERENCE ARTICLE DESC source fields, in the user-confirmed sequence.
// These item keys span several cards (FAB / BODY / VA PRCS):
//   M_FAB_MAIN_MVGR_2 → M_WEAVE_02 → M_BLT_TYPE → M_BLT_STYLE →
//   M_FIT → M_BODY_STYLE → M_PRINT_PLACEMENT → M_WASH
const REF_DESC_FIELDS = [
  'fabricMainMvgr', // M_FAB_MAIN_MVGR_2
  'mFab2',          // M_WEAVE_02
  'fatherBelt',     // M_BLT_TYPE
  'childBelt',      // M_BLT_STYLE
  'fit',            // M_FIT
  'pattern',        // M_BODY_STYLE
  'printPlacement', // M_PRINT_PLACEMENT
  'wash',           // M_WASH
];
// color_master options for the BOM Colour dropdown — fetched once, cached across cards.
let _masterColorsCache: { code: string; name: string }[] | null = null;

// Searchable single-select for the BOM Colour field (color_master can be long).
const ColorSelect: React.FC<{
  value: string | null;
  options: { code: string; name: string }[];
  onPick: (code: string) => void;
  onClose: () => void;
}> = ({ value, options, onPick, onClose }) => {
  const [q, setQ] = useState('');
  const lower = q.trim().toLowerCase();
  const filtered = lower
    ? options.filter((c) => c.code.toLowerCase().includes(lower) || c.name.toLowerCase().includes(lower))
    : options;
  return (
    <Popover defaultOpen onOpenChange={(o) => { if (!o) onClose(); }}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-6 w-full items-center justify-between rounded border border-input bg-background px-1.5 text-[11px]"
        >
          <span className="truncate">{value || 'Select…'}</span>
          <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[230px] p-0">
        <div className="border-b border-border p-1.5">
          <Input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search colors…"
            className="h-7 text-[12px]"
          />
        </div>
        <div className="max-h-[240px] overflow-y-auto py-1">
          {filtered.map((c) => (
            <button
              key={c.code}
              type="button"
              onClick={() => onPick(c.code)}
              className={cn(
                'flex w-full items-center justify-between gap-2 px-2.5 py-1 text-left text-[12px] transition-colors hover:bg-primary/5',
                value === c.code && 'bg-primary/10 font-medium',
              )}
            >
              <span className="truncate">{c.name}</span>
              <span className="shrink-0 font-mono text-[11px] text-muted-foreground">{c.code}</span>
            </button>
          ))}
          {filtered.length === 0 && (
            <div className="px-2.5 py-2 text-[12px] text-muted-foreground">No colors match.</div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
};

// FG OTH GRID-1 card: BUSINESS attrs shown under Rate/MRP/Colours in this order
// (M_AGE_GROUP → M_IMP_ATBT → ARTICLE FASHION TYPE → SEGMENT), rest after.
const OTH_GRID_1_ORDER = ['age_group', 'imp_atrbt2', 'buying_type', 'article_fashion_type', 'segment'];

// Hidden from the FG cards only (UI). The attrs still exist in the DB/admin
// fab_weight is hidden from the FG card grid (OTH GRID-1 card).
const FG_CARD_HIDDEN_SCHEMA_KEYS = new Set(['fab_weight']);

// ─── Redesign tokens — header/icon palette per group ──────────────────────────
const GROUP_LABELS: Record<string, string> = {
  FAB: 'FAB',
  BODY: 'BODY',
  'VA ACC.': 'B TRIM',
  'VA PRCS': 'V. ADD',
  BUSINESS: 'OTH GRID-1',
};

const GROUP_ICONS: Record<string, React.ReactNode> = {
  FAB: <Shirt className="h-3.5 w-3.5" />,
  BODY: <UserIcon className="h-3.5 w-3.5" />,
  'VA ACC.': <Hash className="h-3.5 w-3.5" />,
  'VA PRCS': <Wand2 className="h-3.5 w-3.5" />,
  BUSINESS: <Briefcase className="h-3.5 w-3.5" />,
};

// Every group card shares one theme (CARD_THEME, "Ink Header"); the per-group
// colors (amber/emerald/yellow/rose/slate) were retired 2026-10-12.
const GROUP_HEADER_STYLE: Record<string, { bg: string; fg: string; border: string }> = {
  FAB: CARD_THEME,
  BODY: CARD_THEME,
  'VA ACC.': CARD_THEME,
  'VA PRCS': CARD_THEME,
  BUSINESS: CARD_THEME,
};

type CardGroup = typeof ATTRIBUTE_GROUPS[number];

export interface ApproverArticleListProps {
  items: ApproverItem[];
  majorCategory: string;
  loading: boolean;
  selectedRowKeys: React.Key[];
  onSelectionChange: (keys: React.Key[]) => void;
  onSave: (item: ApproverItem, updates: Record<string, unknown>, options?: { silent?: boolean; throwOnError?: boolean }) => void | Promise<void>;
  onCreateFabricArticle: (item: ApproverItem) => void;
  onCreateBodyArticle: (item: ApproverItem) => void;
  onProceedFGArticle: (item: ApproverItem) => void;
  onDuplicate: (item: ApproverItem, designNumber: string, imageFile?: File | null) => Promise<string | void>;
  /**
   * Modify an already-created (SAP-synced) article. Receives only the changed
   * fields. Used by the "Modify" button on the Created Articles page; pushes to
   * SAP first and persists locally only on success. Optional — pages that don't
   * support modify (new/old/rejected) simply omit it and the button is hidden.
   */
  onModify?: (item: ApproverItem, changes: Record<string, unknown>) => Promise<void>;
  onRefresh: () => void;
  pathType?: 'old' | 'new' | 'rejected' | 'created' | 'failed';
  /** When set, only these attribute group names are shown in article cards. */
  allowGroups?: string[];
  /** When true, hides the "Create Body Article" button (used by BodyArticleList). */
  hideCreateBody?: boolean;
  /** Detail page (design "Option A"): the card's top strip continues the page's ink
   *  header as one block — square top corners, no top border, divider line. */
  joinTop?: boolean;
  /** When true, cards are display-only (e.g. a combo/set parent derived from its pieces). */
  readOnly?: boolean;
  /** Set parent: take attribute visibility / required fields from this category (its Top part). */
  attributeMajorCategory?: string;
  /** Set parent: the COST SUMMARY FAB row (AUTO-BGT / ACT-V2 / VDR / FINAL) = sum over its parts of cost x PR PC CONS. */
  fabCostSummary?: (number | null)[];
  serverPagination: {
    total: number;
    current: number;
    pageSize: number;
    onChange: (page: number) => void;
  };
}

const getDisplayStatus = (item: ApproverItem) => {
  if (item.approvalStatus === 'REJECTED') return { label: 'REJECTED', color: '#ff4d4f' };
  if (item.sapSyncStatus === 'FAILED') return { label: 'FAILED', color: '#ff4d4f' };
  if (item.approvalStatus === 'APPROVED' && item.sapSyncStatus === 'SYNCED')
    return { label: 'DONE', color: '#52c41a' };
  return { label: 'PENDING', color: '#faad14' };
};

// ── Single article card ───────────────────────────────────────────────────────
const ArticleCard = React.memo(
  ({
    item,
    isSelected,
    onToggleSelect,
    onSave,
    onCreateFabricArticle,
    onCreateBodyArticle,
    onProceedFGArticle,
    onDuplicate,
    onModify,
    onRefresh,
    cardGroups,
    pathType,
    allowGroups,
    hideCreateBody,
    joinTop,
    readOnly,
    attributeMajorCategory,
    fabCostSummary,
  }: {
    item: ApproverItem;
    isSelected: boolean;
    onToggleSelect: (id: string) => void;
    onSave: (item: ApproverItem, updates: Record<string, unknown>, options?: { silent?: boolean; throwOnError?: boolean }) => void | Promise<void>;
    onCreateFabricArticle: (item: ApproverItem) => void;
    onCreateBodyArticle: (item: ApproverItem) => void;
    onProceedFGArticle: (item: ApproverItem) => void;
    onDuplicate: (item: ApproverItem, designNumber: string, imageFile?: File | null) => Promise<string | void>;
    onModify?: (item: ApproverItem, changes: Record<string, unknown>) => Promise<void>;
    onRefresh: () => void;
    cardGroups: CardGroup[];
    pathType?: 'old' | 'new' | 'rejected' | 'created' | 'failed';
    allowGroups?: string[];
    hideCreateBody?: boolean;
    joinTop?: boolean;
    readOnly?: boolean;
    attributeMajorCategory?: string;
    fabCostSummary?: (number | null)[];
  }) => {
    const [showVariants, setShowVariants] = useState(true);
    const [imgModalOpen, setImgModalOpen] = useState(false);
    const [creatingVariants, setCreatingVariants] = useState(false);
    const [variantRefreshKey, setVariantRefreshKey] = useState(0);
    // Major category save in flight → Variants table shows "Re-creating…".
    const [rebuildingVariants, setRebuildingVariants] = useState(false);
    const [localValues, setLocalValues] = useState<Record<string, string | null>>({});
    const [fabVendorInfo, setFabVendorInfo] = useState<FabVendorInfo | null>(null);
    const navigate = useNavigate();
    const [dupConfirmOpen, setDupConfirmOpen] = useState(false);
    const [duplicating, setDuplicating] = useState(false);
    const [dupDesignNo, setDupDesignNo] = useState('');
    // Optional new photo for the Duplicate copy (goes to image_url + source_image_url).
    const [dupImage, setDupImage] = useState<File | null>(null);
    const dupImagePreview = useMemo(() => (dupImage ? URL.createObjectURL(dupImage) : null), [dupImage]);
    useEffect(() => () => { if (dupImagePreview) URL.revokeObjectURL(dupImagePreview); }, [dupImagePreview]);
    const [dupDoneId, setDupDoneId] = useState<string | null>(null);
    const [dupDoneNo, setDupDoneNo] = useState('');
    const [dupError, setDupError] = useState<string | null>(null);
    const [allCollapsed, setAllCollapsed] = useState(false);
    const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
    // FG left rail: Article Information / Reference & Vendor start closed.
    const [openLeftCards, setOpenLeftCards] = useState<Set<string>>(new Set());
    // Whole left panel folds sideways into a dark rail (lg+); remembered per browser.
    const [leftPanelCollapsed, setLeftPanelCollapsed] = useState<boolean>(() => {
      try {
        return localStorage.getItem(LEFT_PANEL_KEY) === '1';
      } catch {
        return false;
      }
    });
    const setLeftPanel = (collapsed: boolean) => {
      setLeftPanelCollapsed(collapsed);
      try {
        localStorage.setItem(LEFT_PANEL_KEY, collapsed ? '1' : '0');
      } catch {
        /* storage blocked — state still works for this page */
      }
    };
    const [fabNoQuery, setFabNoQuery] = useState('');
    const [fabNoResults, setFabNoResults] = useState<{
      fabricArticleNumber: string;
      fabricArticleDescription: string | null;
      fabricRate: number | null;
      mFabDiv: string | null; mYarn: string | null;
      mFabMainMvgr1: string | null; mFabMainMvgr2: string | null;
      mConstruction: string | null; mOunz: string | null; mWidth: string | null;
      mWeave01: string | null; mWeave02: string | null; mCount: string | null;
      mComposition: string | null; mFinish: string | null; mGsm: string | null; mLycra: string | null;
    }[]>([]);
    const [fabNoLoading, setFabNoLoading] = useState(false);
    const [cmpBgtPreset, setCmpBgtPreset] = useState<Record<string, string>>({});
    const [cmpPresetUnsaved, setCmpPresetUnsaved] = useState(false);
    const cmpSavedPrVals = useMemo<Record<string, string>>(() => {
      const fmt = (v: unknown) => (v != null && v !== '' ? String(v) : '');
      return {
        'CUTTING|BGT|PR VAL':      fmt(item.cuttingBgtPrVal),
        'CUTTING|ACT|PR VAL':      fmt(item.cuttingActPrVal),
        'CUTTING|VENDOR|PR VAL':   fmt(item.cuttingVendorPrVal),
        'CUTTING|FINAL|PR VAL':    fmt(item.cuttingFinalPrVal),
        'STITCHING|BGT|PR VAL':    fmt(item.stitchingBgtPrVal),
        'STITCHING|ACT|PR VAL':    fmt(item.stitchingActPrVal),
        'STITCHING|VENDOR|PR VAL': fmt(item.stitchingVendorPrVal),
        'STITCHING|FINAL|PR VAL':  fmt(item.stitchingFinalPrVal),
        'IRONING|BGT|PR VAL':      fmt(item.ironingBgtPrVal),
        'IRONING|ACT|PR VAL':      fmt(item.ironingActPrVal),
        'IRONING|VENDOR|PR VAL':   fmt(item.ironingVendorPrVal),
        'IRONING|FINAL|PR VAL':    fmt(item.ironingFinalPrVal),
        'FINISHING|BGT|PR VAL':    fmt(item.finishingBgtPrVal),
        'FINISHING|ACT|PR VAL':    fmt(item.finishingActPrVal),
        'FINISHING|VENDOR|PR VAL': fmt(item.finishingVendorPrVal),
        'FINISHING|FINAL|PR VAL':  fmt(item.finishingFinalPrVal),
        'TOTAL|BGT|PR VAL':        fmt(item.totalBgtPrVal),
        'TOTAL|ACT|PR VAL':        fmt(item.totalActPrVal),
        'TOTAL|VENDOR|PR VAL':     fmt(item.totalVendorPrVal),
        'TOTAL|FINAL|PR VAL':      fmt(item.totalFinalPrVal),
      };
    }, [item.totalBgtPrVal, item.totalActPrVal, item.totalVendorPrVal, item.totalFinalPrVal,
        item.cuttingBgtPrVal, item.cuttingActPrVal, item.cuttingVendorPrVal, item.cuttingFinalPrVal,
        item.stitchingBgtPrVal, item.stitchingActPrVal, item.stitchingVendorPrVal, item.stitchingFinalPrVal,
        item.ironingBgtPrVal, item.ironingActPrVal, item.ironingVendorPrVal, item.ironingFinalPrVal,
        item.finishingBgtPrVal, item.finishingActPrVal, item.finishingVendorPrVal, item.finishingFinalPrVal]);
    const [preciseBodyResults, setPreciseBodyResults] = useState<PreciseBodyRow[]>([]);
    const [preciseBodyLoading, setPreciseBodyLoading] = useState(false);
    const [preciseBodySearched, setPreciseBodySearched] = useState(false);
    const [preciseBodyNoQuery, setPreciseBodyNoQuery] = useState('');
    const [preciseBodyNoResults, setPreciseBodyNoResults] = useState<PreciseBodyRow[]>([]);
    const [preciseBodyNoLoading, setPreciseBodyNoLoading] = useState(false);
    const [preciseBodyNoSearched, setPreciseBodyNoSearched] = useState(false);
    const [bodyNoQuery, setBodyNoQuery] = useState('');
    const [bodyNoResults, setBodyNoResults] = useState<{
      bodyArticleNumber: string | null;
      bodyArticleDescription: string | null;
      mCollarType: string | null; mCollarStyle: string | null;
      mNeckType: string | null; mNeckStyle: string | null;
      mPlacket: string | null; mBltType: string | null; mBltStyle: string | null;
      mSleevesMainStyle: string | null; mSleeveFold: string | null; mBtmFold: string | null;
      mNoOfPocket: string | null; mPocket: string | null; mExtraPocket: string | null;
      mFit: string | null; mBodyStyle: string | null; mLength: string | null; mSet: string | null;
      width: string | number | null;
    }[]>([]);
    const [bodyNoLoading, setBodyNoLoading] = useState(false);
    const [bodyNoSearched, setBodyNoSearched] = useState(false);
    const [fabDescQuery, setFabDescQuery] = useState('');
    const [fabDescResults, setFabDescResults] = useState<{
      fabricArticleNumber: string | null;
      fabricArticleDescription: string | null;
      fabricRate: number | null;
      mFabDiv: string | null; mYarn: string | null;
      mFabMainMvgr1: string | null; mFabMainMvgr2: string | null;
      mConstruction: string | null; mOunz: string | null; mWidth: string | null;
      mWeave01: string | null; mWeave02: string | null; mCount: string | null;
      mComposition: string | null; mFinish: string | null; mGsm: string | null; mLycra: string | null;
    }[]>([]);
    const [fabDescLoading, setFabDescLoading] = useState(false);
    const [fabDescSearched, setFabDescSearched] = useState(false);
    const [roughV2Loading, setRoughV2Loading] = useState(false);
    const roughV2FetchedRef = React.useRef(false);

    // Automatic fills (MRP from rate, ROUGH V2 / AUTO BGT, segment, descriptions,
    // consumption) are merged and sent as ONE silent save shortly after the last
    // one (1.5 s), instead of one PUT per field. Flushed early if the card unmounts.
    const latestItemRef = React.useRef(item);
    latestItemRef.current = item;
    const latestOnSaveRef = React.useRef(onSave);
    latestOnSaveRef.current = onSave;
    const autoSaveRef = React.useRef<{ updates: Record<string, unknown>; timer: ReturnType<typeof setTimeout> | null }>({
      updates: {},
      timer: null,
    });
    const flushAutoSave = useCallback(() => {
      const pending = autoSaveRef.current;
      if (pending.timer) clearTimeout(pending.timer);
      pending.timer = null;
      const updates = pending.updates;
      pending.updates = {};
      if (Object.keys(updates).length === 0) return;
      latestOnSaveRef.current({ ...latestItemRef.current, ...updates } as ApproverItem, updates, { silent: true });
    }, []);
    const queueAutoSave = useCallback(
      (updates: Record<string, unknown>) => {
        const pending = autoSaveRef.current;
        pending.updates = { ...pending.updates, ...updates };
        if (pending.timer) clearTimeout(pending.timer);
        pending.timer = setTimeout(flushAutoSave, 1500);
      },
      [flushAutoSave],
    );
    useEffect(() => flushAutoSave, [flushAutoSave]);

    // Auto-fill ACT-V2 (roughV2) and AUTO-BGT on mount — whichever is still empty —
    // from the rough-v2-rate API (exact match on 5 attrs). AUTO-BGT added 2026-11-19.
    useEffect(() => {
      const isBlank = (v: unknown) => v == null || String(v).trim() === '';
      const needRoughV2 = isBlank((item as any).roughV2);
      // Created page (Modify mode): don't stage an AUTO-BGT change just by opening an article.
      const needAutoBgt = !isModifyMode && isBlank((item as any).autoBgt);
      if (!needRoughV2 && !needAutoBgt) return;
      if (roughV2FetchedRef.current) return;
      roughV2FetchedRef.current = true;
      const getV = (key: string) => String((item as any)[key] ?? '').trim();
      const params = new URLSearchParams({
        mYarn:         getV('yarn1'),
        mFabDiv:       getV('fabDiv'),
        mFabMainMvgr1: getV('mainMvgr'),
        mWeave01:      getV('weave'),
        mLycra:        getV('lycra'),
      });
      setRoughV2Loading(true);
      const token = localStorage.getItem('authToken');
      fetch(
        `${APP_CONFIG.api.baseURL}/approver/fabric-article-data/rough-v2-rate?${params.toString()}`,
        { headers: { Authorization: `Bearer ${token}` } },
      )
        .then((r) => r.json())
        .then((d) => {
          if (d.rate != null) {
            const rateStr = String(d.rate);
            const updates: Record<string, string> = {};
            if (needRoughV2) updates.roughV2 = rateStr;
            if (needAutoBgt) updates.autoBgt = rateStr;
            setLocalValues((prev) => ({ ...prev, ...updates }));
            if (isModifyMode) {
              setPendingChanges((prev) => ({ ...prev, ...updates }));
            } else {
              queueAutoSave(updates);
            }
          }
        })
        .catch(() => {})
        .finally(() => setRoughV2Loading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const autoSavedFabDescRef = React.useRef<string | null>(null);
    const [catOpen, setCatOpen] = useState(false);
    const [catSearch, setCatSearch] = useState('');
    // Search term for the attribute-value dropdown. A single shared term is
    // enough because only one attribute (editingField) is open at a time.
    const [attrSearch, setAttrSearch] = useState('');

    // ── Group-tab visibility filter (FG articles only) ──────────────────────
    // Keys: FAB | BODY | VA ACC. | VA PRCS | BOM | PKG  (BUSINESS is merged into BOM)
    const [selectedGroupKeys, setSelectedGroupKeys] = useState<Set<string>>(
      () => new Set(['FAB']),
    );
    const toggleGroupTab = (key: string) => {
      setSelectedGroupKeys((prev) => {
        if (prev.has(key) && prev.size === 1) return prev; // keep at least 1
        const next = new Set(prev);
        if (next.has(key)) { next.delete(key); } else { next.add(key); }
        return next;
      });
    };

    // ── Major categories from DB (major_category_details table) ─────────────
    const [dbMajorCategories, setDbMajorCategories] = useState<string[]>([]);
    useEffect(() => {
      fetchMajorCategoriesByDivision(item.division || '').then(setDbMajorCategories);
    }, [item.division]);

    // ── National grid values for Body Article dropdowns ─────────────────────
    const [nationalGrid, setNationalGrid] = useState<NationalGridValues>({});
    const [nationalGridReady, setNationalGridReady] = useState(false);
    const [fabricCreating, setFabricCreating] = useState(false);
    const [fabConfirmItem, setFabConfirmItem] = useState<ApproverItem | null>(null);
    useEffect(() => {
      if (!allowGroups) return;
      fetchNationalGridValues().then((data) => {
        setNationalGrid(data);
        setNationalGridReady(true);
      });
    }, [allowGroups]);

    const isBodyArticle = allowGroups?.includes('BODY') ?? false;

    // ── Created-page "Modify" flow ──────────────────────────────────────────
    // On the Created page, articles are already APPROVED + SAP-synced. We keep
    // them editable, but stage edits as `pendingChanges` instead of auto-saving;
    // the user then clicks "Modify" to push the diff to SAP (and only then the DB).
    const isModifyMode = pathType === 'created' && !!onModify && !isBodyArticle;
    const [pendingChanges, setPendingChanges] = useState<Record<string, string | null>>({});
    const [modifying, setModifying] = useState(false);

    const prevItemRef = React.useRef<ApproverItem>(item);
    // Set when Create Body / Create Fabric Article is clicked: the next number the
    // server returns for that field is adopted even if it equals the old one.
    const awaitingLinkRef = React.useRef<Set<string>>(new Set());
    const pendingChangesRef = React.useRef(pendingChanges);
    pendingChangesRef.current = pendingChanges;
    React.useEffect(() => {
      const prev = prevItemRef.current;
      prevItemRef.current = item;
      if (prev === item) return;
      // Linked article numbers the server fills in itself (Create Body / Fabric Article,
      // or "already exists" auto-fill). Editing a BODY / FAB attribute stages them as
      // null, so a newly arrived number must replace that staged null — otherwise the
      // card stays empty and "Modify" would wipe the number again.
      const arrived: Record<string, string> = {};
      for (const k of ['bodyArticle', 'fabricArticleNumber']) {
        const now = String((item as any)[k] ?? '').trim();
        const before = String((prev as any)[k] ?? '').trim();
        if (now && (now !== before || awaitingLinkRef.current.has(k))) {
          arrived[k] = now;
          awaitingLinkRef.current.delete(k);
        }
      }
      if (Object.keys(arrived).length > 0) {
        setPendingChanges((p) => {
          const hit = Object.keys(arrived).filter((k) => k in p);
          return hit.length ? { ...p, ...Object.fromEntries(hit.map((k) => [k, arrived[k]])) } : p;
        });
      }
      setLocalValues((local) => {
        const next: Record<string, string | null> = {};
        const staged = pendingChangesRef.current;
        for (const [k, v] of Object.entries(local)) {
          if (k in arrived) { next[k] = arrived[k]; continue; }
          // Always keep keys that the user has staged — they haven't been saved yet
          if (k in staged || k in autoSaveRef.current.updates) { next[k] = v; continue; }
          const itemVal = (item as any)[k] ?? null;
          const strItemVal = itemVal === null ? null : String(itemVal);
          if (strItemVal !== (v === null ? null : String(v ?? ''))) {
            // server wins (field not staged, item has a different value)
          } else {
            next[k] = v;
          }
        }
        return next;
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [item]);

    // Auto-persist MRP when null in DB but rate is present
    React.useEffect(() => {
      if (item.approvalStatus === 'APPROVED' || item.approvalStatus === 'REJECTED') return;
      try {
        const raw = localStorage.getItem('user');
        if (raw) {
          const u = JSON.parse(raw);
          if (u.role !== 'ADMIN' && u.division && item.division && u.division !== item.division) return;
        }
      } catch {
        /* ignore */
      }
      const storedMrp = parseFloat(String((item as any).mrp ?? ''));
      const rate = parseFloat(String((item as any).rate ?? ''));
      if (isNaN(rate) || rate <= 0) return;
      const calculatedMrp = calcFgMrpFromRate(rate);
      // Skip if MRP is already saved and matches what we'd calculate — no API call needed
      if (!isNaN(storedMrp) && storedMrp > 0 && storedMrp === calculatedMrp) return;
      // Skip if MRP is already saved as any valid positive number (user may have set it manually)
      if (!isNaN(storedMrp) && storedMrp > 0) return;
      const calculated = String(calculatedMrp);
      setLocalValues((prev) => ({ ...prev, mrp: calculated }));
      queueAutoSave({ mrp: calculated });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [item.id]);

    const effectiveMajCat = useMemo(() => {
      const raw = (localValues['majorCategory'] !== undefined ? localValues['majorCategory'] : item.majorCategory) || '';
      return normalizeMajorCategory(raw, item.division);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [localValues['majorCategory'], item.majorCategory, item.division]);

    // A set (parent) article shows and requires the attributes of its Top part,
    // whose values it mirrors — not its own set category's grid, which also
    // carries lower-garment fields (e.g. M_BLT_STYLE).
    // Big Size copy (B- major category): Segment Master, the mandatory / dropdown grids and the
    // consumption / CMP presets have no B- rows, so they are read with the base article's
    // major category (big_size_base_maj_cat, 2026-12-10). The page still shows the B- category.
    const gridMajCat = useMemo(() => {
      const base = String((item as any).bigSizeBaseMajCat ?? '').trim();
      return base ? normalizeMajorCategory(base, item.division) : effectiveMajCat;
    }, [(item as any).bigSizeBaseMajCat, item.division, effectiveMajCat]);

    const attrMajCat = useMemo(
      () => (attributeMajorCategory ? normalizeMajorCategory(attributeMajorCategory, item.division) : gridMajCat),
      [attributeMajorCategory, item.division, gridMajCat],
    );

    // Segment ranges for the current major category — auto-filled when MRP or MC changes
    const [segmentRanges, setSegmentRanges] = useState<SegmentRange[]>([]);
    const segmentRangesRef = useRef<SegmentRange[]>([]);
    segmentRangesRef.current = segmentRanges;

    useEffect(() => {
      if (!gridMajCat) return;
      fetchSegmentRangesFor(gridMajCat).then((ranges) => setSegmentRanges(ranges));
    }, [gridMajCat]);

    // Body fabric consumption options (width → consumption meter) — drives the width dropdown
    const [fabricConsumptionOptions, setFabricConsumptionOptions] = useState<
      { fabWidth: number; fabConsumption: number }[]
    >([]);
    useEffect(() => {
      if (!isBodyArticle || !gridMajCat) return;
      const token = localStorage.getItem('authToken');
      fetch(
        `${APP_CONFIG.api.baseURL}/approver/body-fabric-consumption?majorCategory=${encodeURIComponent(gridMajCat)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      )
        .then((r) => r.json())
        .then((d: { fabWidth: number; fabConsumption: number }[]) => setFabricConsumptionOptions(d ?? []))
        .catch(() => setFabricConsumptionOptions([]));
    }, [isBodyArticle, gridMajCat]);

    // Auto-fill consumptionMeter from body_fabric_consumption using M_WIDTH (fWidth).
    // On load: only fills when consumptionMeter is null. On fWidth change: always fills.
    const currentFWidth = String(
      (localValues['fWidth'] !== undefined ? localValues['fWidth'] : (item as any).fWidth) ?? '',
    ).trim().replace(/"/g, '');
    const fWidthMountRef = React.useRef(true);
    useEffect(() => {
      if (!isBodyArticle || !gridMajCat || !currentFWidth) return;
      // On mount: skip if consumptionMeter already has a value
      if (fWidthMountRef.current) {
        fWidthMountRef.current = false;
        const existingMeter = String(
          (localValues['consumptionMeter'] !== undefined ? localValues['consumptionMeter'] : (item as any).consumptionMeter) ?? '',
        ).trim();
        if (existingMeter !== '') return;
      }
      getJsonShared(
        `${APP_CONFIG.api.baseURL}/approver/body-fabric-consumption/by-width?majorCategory=${encodeURIComponent(gridMajCat)}&fabWidth=${encodeURIComponent(currentFWidth)}`,
      )
        .then((d: { fabConsumption: number | null }) => {
          if (d.fabConsumption == null) return;
          const updates: Record<string, string> = {
            width: currentFWidth,
            consumptionMeter: String(d.fabConsumption),
          };
          setLocalValues((prev) => ({ ...prev, ...updates }));
          if (isModifyMode) {
            setPendingChanges((prev) => ({ ...prev, ...updates }));
          } else {
            queueAutoSave(updates);
          }
        })
        .catch(() => {});
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentFWidth, isBodyArticle, gridMajCat]);

    // Auto-fill roughConsumptionMeter/Kg for FG articles when M_WIDTH (fWidth) changes.
    // gsm on FG items is stored as field "gsm" (Prisma maps db column gsm → mGsm, but item prop is "gsm").
    // gsmStr is optional: when omitted, reads current gsm from localValues/item.
    const currentGsm = String(
      (localValues['gsm'] !== undefined ? localValues['gsm'] : (item as any).gsm) ?? '',
    ).trim();
    const computeRoughKg = (meter: number, widthStr: string, gsmStr?: string) => {
      const w = parseFloat(widthStr) || 0;
      const rawGsm = gsmStr !== undefined ? gsmStr : currentGsm;
      const gsmMid = (() => {
        if (rawGsm.includes('-')) {
          const parts = rawGsm.split('-').map(Number);
          if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) return (parts[0] + parts[1]) / 2;
        }
        return parseFloat(rawGsm) || 0;
      })();
      return w > 0 && gsmMid > 0 ? ((w * gsmMid * meter * 2.54) / 100000).toFixed(4) : null;
    };
    const applyRoughUpdates = (meter: number, widthStr: string, gsmStr?: string) => {
      const kg = computeRoughKg(meter, widthStr, gsmStr);
      const updates: Record<string, string> = {
        roughConsumptionMeter: String(meter),
        ...(kg != null ? { roughConsumptionKg: kg } : {}),
      };
      setLocalValues((prev) => ({ ...prev, ...updates }));
      if (isModifyMode) setPendingChanges((prev) => ({ ...prev, ...updates }));
      else queueAutoSave(updates);
    };

    // `item` can be stale (the detail page restores it from navigation state on reload),
    // so read the stage's PR VALs straight from the DB before deciding anything.
    // Returns cell key → saved value ('' when null in DB).
    const loadFreshItem = async (): Promise<Record<string, unknown> | null> => {
      try {
        const token = localStorage.getItem('authToken');
        const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${item.id}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        return r.ok ? await r.json() : null;
      } catch {
        return null;
      }
    };

    const fetchDbPrVals = async (stage: 'BGT' | 'ACT'): Promise<Record<string, string> | null> => {
      try {
        const fresh = await loadFreshItem();
        if (!fresh) return null;
        const out: Record<string, string> = {};
        for (const p of ['CUTTING', 'STITCHING', 'IRONING', 'FINISHING']) {
          const key = `${p}|${stage}|PR VAL`;
          const v = fresh[PR_VAL_FIELD[key]];
          out[key] = v != null && v !== '' ? String(Number(v)) : '';
        }
        return out;
      } catch {
        return null;
      }
    };

    // Shows DB values in the card and fills only the PR VALs that are null in the DB.
    // Nothing is saved here — filled values wait for the card's Save button.
    const applyCmpPreset = (
      preset: Record<string, string>,
      dbVals: Record<string, string>,
      setPreset: (p: Record<string, string>) => void,
    ) => {
      let filled = false;
      const merged = { ...preset };
      for (const [key, dbV] of Object.entries(dbVals)) {
        if (dbV !== '') merged[key] = dbV;
        else if (preset[key]) filled = true;
      }
      setPreset(merged);
      if (filled) setCmpPresetUnsaved(true);
    };

    // Runs the preset API only when at least one of the stage's PR VALs is null in the DB.
    const loadCmpStage = async (
      stage: 'BGT' | 'ACT',
      fetchPreset: () => Promise<Record<string, string> | null>,
      setPreset: (p: Record<string, string>) => void,
    ) => {
      const dbVals = await fetchDbPrVals(stage);
      if (!dbVals) return;
      if (Object.values(dbVals).every((v) => v !== '')) {
        setPreset(dbVals);
        return;
      }
      const preset = await fetchPreset();
      if (preset) applyCmpPreset(preset, dbVals, setPreset);
    };

    // BGT preset from precise_body_article_consumption (by body article).
    const fetchCmpBodyBgtPreset = async (bodyArticleNumber: string): Promise<Record<string, string> | null> => {
      try {
        const token = localStorage.getItem('authToken');
        const r = await fetch(
          `${APP_CONFIG.api.baseURL}/approver/precise-body-article/cmp-data?microBodyArticleNumber=${encodeURIComponent(bodyArticleNumber)}`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        const d: { found: boolean; cuttingValue: number | null; stitchingSam: number | null; samVal: number | null; ironingSam: number | null; finishingSam: number | null } = await r.json();
        if (!d.found) return null;
        const fmt = (v: number | null) => (v != null ? String(v) : '');
        const stSam = d.stitchingSam ?? 0;
        const stVal = d.samVal ?? 0;
        const irSam = d.ironingSam ?? 0;
        const finSam = d.finishingSam ?? 0;
        return {
          'CUTTING|BGT|PR VAL':    fmt(d.cuttingValue),
          'STITCHING|BGT|SAM':     fmt(d.stitchingSam),
          'STITCHING|BGT|SAM VAL': fmt(d.samVal),
          'STITCHING|BGT|PR VAL':  stSam && stVal ? (stSam * stVal).toFixed(4) : '',
          'IRONING|BGT|SAM':       fmt(d.ironingSam),
          'IRONING|BGT|SAM VAL':   '2.5',
          'IRONING|BGT|PR VAL':    irSam ? (irSam * 2.5).toFixed(4) : '',
          'FINISHING|BGT|SAM':     fmt(d.finishingSam),
          'FINISHING|BGT|SAM VAL': '3',
          'FINISHING|BGT|PR VAL':  finSam ? (finSam * 3).toFixed(4) : '',
        };
      } catch {
        return null;
      }
    };

    // BGT preset from rough_cmp_cost_master (by major category).
    const fetchCmpBgtPreset = async (majCat: string): Promise<Record<string, string> | null> => {
      try {
        const token = localStorage.getItem('authToken');
        const r = await fetch(
          `${APP_CONFIG.api.baseURL}/approver/rough-cmp-cost?majorCategory=${encodeURIComponent(majCat)}`,
          { headers: { Authorization: `Bearer ${token}` } },
        );
        const d: {
          cmpCost: number | null;
          cuttingSam: number | null; cuttingVal: number | null;
          stitchingSam: number | null; stitchingVal: number | null;
          ironingSam: number | null; ironingVal: number | null;
          finishingSam: number | null; finishingVal: number | null;
        } = await r.json();
        if (!d.cuttingVal && !d.stitchingSam && !d.ironingSam && !d.finishingSam) return null;
        const fmt = (v: number | null) => (v != null ? String(v) : '');
        const rate = (val: number | null, sam: number | null) =>
          val != null && sam != null && sam !== 0 ? (val / sam).toFixed(4) : '';
        return {
          'CUTTING|BGT|PR VAL':    fmt(d.cuttingVal),
          'STITCHING|BGT|SAM':     fmt(d.stitchingSam),
          'STITCHING|BGT|SAM VAL': rate(d.stitchingVal, d.stitchingSam),
          'STITCHING|BGT|PR VAL':  fmt(d.stitchingVal),
          'IRONING|BGT|SAM':       fmt(d.ironingSam),
          'IRONING|BGT|SAM VAL':   rate(d.ironingVal, d.ironingSam),
          'IRONING|BGT|PR VAL':    fmt(d.ironingVal),
          'FINISHING|BGT|SAM':     fmt(d.finishingSam),
          'FINISHING|BGT|SAM VAL': rate(d.finishingVal, d.finishingSam),
          'FINISHING|BGT|PR VAL':  fmt(d.finishingVal),
        };
      } catch {
        return null;
      }
    };

    // User explicitly picked a body article — its values replace every BGT cell (ACT is
    // left for the user). Shown as unsaved until the card's Save.
    const refreshCmpBgtFromBody = async (bodyArticleNumber: string) => {
      const preset = await fetchCmpBodyBgtPreset(bodyArticleNumber);
      if (!preset) return;
      const allEmpty = Object.fromEntries(
        ['CUTTING', 'STITCHING', 'IRONING', 'FINISHING'].map((p) => [`${p}|BGT|PR VAL`, '']),
      );
      applyCmpPreset(preset, allEmpty, setCmpBgtPreset);
    };

    // Auto-fill the CMP COST card's empty BGT cells on open: from the body article
    // (precise_body_article_consumption) when there is one, else rough_cmp_cost_master by
    // major category. Saved values win. Fires once per major category + body article (FG only).
    const currentBodyArticle = String(localValues['bodyArticle'] ?? item.bodyArticle ?? '').trim();
    const cmpBgtFetchedRef = React.useRef('');
    useEffect(() => {
      if (isBodyArticle || !gridMajCat) return;
      const key = `${gridMajCat}|${currentBodyArticle}`;
      if (cmpBgtFetchedRef.current === key) return;
      cmpBgtFetchedRef.current = key;
      loadCmpStage(
        'BGT',
        async () => (currentBodyArticle ? await fetchCmpBodyBgtPreset(currentBodyArticle) : null)
          ?? fetchCmpBgtPreset(gridMajCat),
        setCmpBgtPreset,
      );
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isBodyArticle, gridMajCat, currentBodyArticle]);

    // fWidth effect: fetches on every genuine M_WIDTH change for rough consumption.
    // Uses a "last applied" ref so re-renders from onSave don't re-trigger the fetch.
    // On first run: skips fetch if meter exists, backfills Kg only if missing.
    // Fallback: if no exact width match, uses the lowest fab_consumption for that major category.
    // With a body article, its precise_body_article_consumption value at this exact width wins;
    // picking a different body article re-runs it (the key includes the body article).
    const roughAppliedKeyRef = React.useRef('');
    useEffect(() => {
      if (isBodyArticle || !gridMajCat || !currentFWidth) return;
      const key = `${gridMajCat}:${currentFWidth}:${currentBodyArticle}`;
      const isFirstRun = roughAppliedKeyRef.current === '';
      if (isFirstRun) {
        roughAppliedKeyRef.current = key;
        // On mount: if meter already saved, only backfill Kg if it's missing
        const existingMeter = String(
          (localValues['roughConsumptionMeter'] !== undefined
            ? localValues['roughConsumptionMeter']
            : (item as any).roughConsumptionMeter) ?? '',
        ).trim();
        if (existingMeter !== '') {
          const existingKg = String(
            (localValues['roughConsumptionKg'] !== undefined
              ? localValues['roughConsumptionKg']
              : (item as any).roughConsumptionKg) ?? '',
          ).trim();
          if (existingKg !== '') return;
          const kg = computeRoughKg(parseFloat(existingMeter), currentFWidth);
          if (kg == null) return;
          const updates: Record<string, string> = { roughConsumptionKg: kg };
          setLocalValues((prev) => ({ ...prev, ...updates }));
          if (isModifyMode) setPendingChanges((prev) => ({ ...prev, ...updates }));
          else queueAutoSave(updates);
          return;
        }
      } else {
        // Subsequent runs: only fetch if the key actually changed (real fWidth change)
        if (roughAppliedKeyRef.current === key) return;
        roughAppliedKeyRef.current = key;
      }
      const token = localStorage.getItem('authToken');
      const headers = { Authorization: `Bearer ${token}` };
      const fromMajorCategory = () =>
        getJsonShared(
          `${APP_CONFIG.api.baseURL}/approver/body-fabric-consumption/by-width?majorCategory=${encodeURIComponent(gridMajCat)}&fabWidth=${encodeURIComponent(currentFWidth)}`,
        )
          .then((d: { fabConsumption: number | null }) => {
            if (d.fabConsumption != null) {
              applyRoughUpdates(d.fabConsumption, currentFWidth);
              return;
            }
            // No exact width match — fall back to lowest fab_consumption for this major category
            fetch(
              `${APP_CONFIG.api.baseURL}/approver/body-fabric-consumption?majorCategory=${encodeURIComponent(gridMajCat)}`,
              { headers },
            )
              .then((r2) => r2.json())
              .then((opts: { fabWidth: number; fabConsumption: number }[]) => {
                const valid = opts.filter((o) => o.fabConsumption != null);
                if (valid.length === 0) return;
                const lowest = valid.reduce((min, o) => o.fabConsumption < min.fabConsumption ? o : min, valid[0]);
                applyRoughUpdates(lowest.fabConsumption, currentFWidth);
              })
              .catch(() => {});
          })
          .catch(() => {});
      if (!currentBodyArticle) {
        fromMajorCategory();
        return;
      }
      // Body article picked: its precise consumption at this exact width (e.g. width48);
      // empty → the major-category rough value above.
      const preciseUrl = new URL(`${APP_CONFIG.api.baseURL}/approver/precise-body-article/by-width`, window.location.origin);
      preciseUrl.searchParams.set('majorCategory', gridMajCat);
      preciseUrl.searchParams.set('fabWidth', currentFWidth);
      preciseUrl.searchParams.set('microBodyArticleNumber', currentBodyArticle);
      preciseUrl.searchParams.set('exact', '1');
      fetch(preciseUrl.toString(), { headers })
        .then((r) => r.json())
        .then((d: { consumption: number | null }) => {
          if (d.consumption != null) applyRoughUpdates(d.consumption, currentFWidth);
          else fromMajorCategory();
        })
        .catch(() => fromMajorCategory());
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentFWidth, isBodyArticle, gridMajCat, currentBodyArticle]);

    // M_FAB_VDR defaults to NON-NOMINATED: a pending FG article opened with it empty gets it saved.
    useEffect(() => {
      if (isBodyArticle || allowGroups || isModifyMode || item.approvalStatus !== 'PENDING') return;
      const cur = String(localValues['fabVdr'] ?? item.fabVdr ?? '').trim();
      if (cur && !/^-+$/.test(cur)) return;
      const updates: Record<string, string> = { fabVdr: FAB_VDR_DEFAULT };
      setLocalValues((prev) => ({ ...prev, ...updates }));
      queueAutoSave(updates);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [item.id]);

    // Fabric vendor / vendor design number for the card's FABRIC ARTICLE NO. (FG cards only).
    // Re-fetched when the number, M_FAB_VDR or the FG vendor changes (incl. unsaved Modify edits).
    const fvOf = (f: string) => String((f in localValues ? localValues[f] : (item as any)[f]) ?? '').trim();
    const fvFabNo = fvOf('fabricArticleNumber');
    const fvFabVdr = fvOf('fabVdr').toUpperCase() || FAB_VDR_DEFAULT;
    const fvVendorName = fvOf('vendorName');
    const fvVendorCode = fvOf('vendorCode');
    useEffect(() => {
      if (isBodyArticle || allowGroups) return;
      if (!fvFabNo) { setFabVendorInfo(null); return; }
      let cancelled = false;
      const params = new URLSearchParams({
        fabricArticleNumber: fvFabNo, fabVdr: fvFabVdr, vendorName: fvVendorName, vendorCode: fvVendorCode,
      });
      const token = localStorage.getItem('authToken');
      fetch(`${APP_CONFIG.api.baseURL}/approver/fabric-vendor?${params.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d: FabVendorInfo | null) => { if (!cancelled) setFabVendorInfo(d); })
        .catch(() => { if (!cancelled) setFabVendorInfo(null); });
      return () => { cancelled = true; };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [fvFabNo, fvFabVdr, fvVendorName, fvVendorCode, isBodyArticle, allowGroups]);

    // When M_GSM changes on an FG article, recompute roughConsumptionKg using existing meter.
    // Skips first mount (fWidth effect handles initial Kg); only fires on genuine GSM changes.
    const roughGsmMountRef = React.useRef(true);
    const roughGsmAppliedRef = React.useRef('');
    useEffect(() => {
      if (isBodyArticle || !currentGsm) return;
      if (roughGsmMountRef.current) { roughGsmMountRef.current = false; return; }
      if (roughGsmAppliedRef.current === currentGsm) return;
      roughGsmAppliedRef.current = currentGsm;
      const existingMeter = String(
        (localValues['roughConsumptionMeter'] !== undefined
          ? localValues['roughConsumptionMeter']
          : (item as any).roughConsumptionMeter) ?? '',
      ).trim();
      if (!existingMeter || !currentFWidth) return;
      const kg = computeRoughKg(parseFloat(existingMeter), currentFWidth, currentGsm);
      if (kg == null) return;
      const updates: Record<string, string> = { roughConsumptionKg: kg };
      setLocalValues((prev) => ({ ...prev, ...updates }));
      if (isModifyMode) setPendingChanges((prev) => ({ ...prev, ...updates }));
      else queueAutoSave(updates);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentGsm, isBodyArticle]);

    // ── PRECISE CONSUMPTION (FG articles) ─────────────────────────────────────
    // The meter is entered by the user; Kg = width × GSM × meter × 2.54 / 100000.
    const computePreciseKg = (meter: number, widthStr: string, gsmStr?: string) => {
      const w = parseFloat(widthStr) || 0;
      const rawGsm = gsmStr !== undefined ? gsmStr : currentGsm;
      const gsmMid = (() => {
        if (rawGsm.includes('-')) {
          const parts = rawGsm.split('-').map(Number);
          if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) return (parts[0] + parts[1]) / 2;
        }
        return parseFloat(rawGsm) || 0;
      })();
      return w > 0 && gsmMid > 0 ? ((w * gsmMid * meter * 2.54) / 100000).toFixed(4) : null;
    };
    // Precise Consumption in Meter is typed by the user — never auto-filled. Only Kg is derived:
    // on open it's backfilled if missing, and an M_WIDTH change recomputes it from the typed meter.
    const preciseAppliedKeyRef = React.useRef('');
    useEffect(() => {
      if (isBodyArticle || !currentFWidth) return;
      const isFirstRun = preciseAppliedKeyRef.current === '';
      if (preciseAppliedKeyRef.current === currentFWidth) return;
      preciseAppliedKeyRef.current = currentFWidth;
      const existingMeter = String(
        (localValues['preciseConsumptionMeter'] !== undefined
          ? localValues['preciseConsumptionMeter']
          : (item as any).preciseConsumptionMeter) ?? '',
      ).trim();
      if (existingMeter === '') return;
      if (isFirstRun) {
        const existingKg = String(
          (localValues['preciseConsumptionKg'] !== undefined
            ? localValues['preciseConsumptionKg']
            : (item as any).preciseConsumptionKg) ?? '',
        ).trim();
        if (existingKg !== '') return;
      }
      const kg = computePreciseKg(parseFloat(existingMeter), currentFWidth);
      if (kg == null) return;
      const updates: Record<string, string> = { preciseConsumptionKg: kg };
      setLocalValues((prev) => ({ ...prev, ...updates }));
      if (isModifyMode) setPendingChanges((prev) => ({ ...prev, ...updates }));
      else queueAutoSave(updates);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentFWidth, isBodyArticle]);

    // When M_GSM changes on an FG article, recompute preciseConsumptionKg using existing meter.
    const preciseGsmMountRef = React.useRef(true);
    const preciseGsmAppliedRef = React.useRef('');
    useEffect(() => {
      if (isBodyArticle || !currentGsm) return;
      if (preciseGsmMountRef.current) { preciseGsmMountRef.current = false; return; }
      if (preciseGsmAppliedRef.current === currentGsm) return;
      preciseGsmAppliedRef.current = currentGsm;
      const existingMeter = String(
        (localValues['preciseConsumptionMeter'] !== undefined
          ? localValues['preciseConsumptionMeter']
          : (item as any).preciseConsumptionMeter) ?? '',
      ).trim();
      if (!existingMeter || !currentFWidth) return;
      const kg = computePreciseKg(parseFloat(existingMeter), currentFWidth, currentGsm);
      if (kg == null) return;
      const updates: Record<string, string> = { preciseConsumptionKg: kg };
      setLocalValues((prev) => ({ ...prev, ...updates }));
      if (isModifyMode) setPendingChanges((prev) => ({ ...prev, ...updates }));
      else queueAutoSave(updates);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentGsm, isBodyArticle]);
    // ── END PRECISE CONSUMPTION ───────────────────────────────────────────────

    // Auto-fill GSM (Rough Consumption) from body_fabric_consumption — only
    // when gsm is genuinely unset in the DB (item.gsm === null) and the master
    // table actually has a value for this major category. Never runs again
    // once a value exists.
    useEffect(() => {
      if (!isBodyArticle || !gridMajCat) return;
      if ((item as any).gsm != null) return;
      const token = localStorage.getItem('authToken');
      fetch(
        `${APP_CONFIG.api.baseURL}/approver/body-fabric-consumption/gsm?majorCategory=${encodeURIComponent(gridMajCat)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      )
        .then((r) => r.json())
        .then((d: { gsm: number | null }) => {
          if (d.gsm == null) return;
          const updates: Record<string, string> = { gsm: String(d.gsm) };
          setLocalValues((prev) => ({ ...prev, ...updates }));
          queueAutoSave(updates);
        })
        .catch(() => {});
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isBodyArticle, gridMajCat, item.id]);

    // Auto-correct segment when ranges first load (fixes articles saved before this feature)
    useEffect(() => {
      if (segmentRanges.length === 0) return;
      if (item.approvalStatus === 'APPROVED' || item.approvalStatus === 'REJECTED') return;
      const mrpVal = String((localValues['mrp'] !== undefined ? localValues['mrp'] : item.mrp) ?? '');
      const expected = computeSegmentFromMrp(mrpVal, segmentRanges);
      if (!expected) return;
      const current = String((localValues['segment'] !== undefined ? localValues['segment'] : item.segment) ?? '');
      if (expected === current) return;
      setLocalValues((prev) => ({ ...prev, segment: expected }));
      if (!isModifyMode) {
        queueAutoSave({ segment: expected });
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [segmentRanges]);

    // Tracks when the major-category grid JSON (for THIS article's category) has loaded
    const [gridReady, setGridReady] = useState(() => isMajCatGridLoadedFor(gridMajCat));
    // Tracks when the mandatory grid (for THIS article's category) has loaded
    const [mandatoryGridReady, setMandatoryGridReady] = useState(() => isMandatoryGridLoadedFor(gridMajCat));

    const attributeFields = useMemo(
      () =>
        cardGroups.flatMap((g) =>
          g.fields.map((a) => ({ ...a, label: CARD_LABEL_OVERRIDES[a.schemaKey] ?? f(a.schemaKey), group: g.group, groupColor: g.color, freeText: a.freeText ?? false })),
        ),
      [cardGroups],
    );

    // Compute attributes per-card from this article's own majorCategory.
    //
    // 3-tier visibility (applied once either grid is loaded AND the major category
    // has any grid data):
    //   MANDATORY  — Mandatory Grid = 1   → shown with bold label + * (required for approve)
    //   OPTIONAL   — Maj-Cat Grid has dropdown values for this major category → shown plain
    //   HIDDEN     — neither grid has this field for this major category → not shown at all
    //
    // While grids are still loading OR category has no grid data: show all fields as
    // graceful fallback so the card doesn't look broken.
    type AttrValue = { shortForm: string; fullForm: string };
    const { visibleAttrs, mandatoryKeys } = useMemo(() => {
      if (!attrMajCat) return { visibleAttrs: [], mandatoryKeys: new Set<string>() };

      const visible: Array<{
        field: string;
        label: string;
        schemaKey: string;
        group: string;
        groupColor: string;
        values: AttrValue[];
        freeText: boolean;
        isMandatory: boolean;
        mandatory?: boolean;
      }> = [];
      const mandatory = new Set<string>();

      // At least one grid must be ready before we apply filtering.
      const gridsReady = gridReady || mandatoryGridReady;

      // Graceful degradation: if the major category has NO entries in EITHER grid
      // (e.g. not yet configured in the admin panel), fall back to showing ALL fields.
      // Uses direct category key-existence checks — reliable regardless of field name variations.
      const catHasAnyGridData =
        gridsReady &&
        ((mandatoryGridReady && isMajCatInMandatoryGrid(attrMajCat)) ||
          (gridReady && isMajCatInGrid(attrMajCat)));

      for (const af of attributeFields) {
        // BOM-only fields never appear in attribute groups
        if (BOM_ONLY_SCHEMA_KEYS.has(af.schemaKey)) continue;
        // Fields explicitly hidden from the card (shade, weight)
        if (HIDDEN_CARD_SCHEMA_KEYS.has(af.schemaKey)) continue;

        // Compute whether this field has a value (used to gate mandatory-but-empty visibility)
        const curVal = localValues[af.field] !== undefined ? localValues[af.field] : (item as any)[af.field];
        const hasValue = curVal != null && String(curVal).trim() !== '' && !/^-+$/.test(String(curVal).trim());

        // freeText fields (vendor fabric rate, segment…) are always visible — user can type into them.
        if (af.freeText) {
          const sapKeys = SCHEMA_KEY_TO_ALL_SAP_KEYS[af.schemaKey] ?? [];
          const gridMandatory =
            gridsReady &&
            !!catHasAnyGridData &&
            mandatoryGridReady &&
            sapKeys.some((sk) => isMandatoryGridFieldActive(attrMajCat, sk) === true);
          const isMandatory = af.mandatory === true || gridMandatory;
          if (isMandatory) mandatory.add(af.schemaKey);
          visible.push({
            field: af.field,
            label: af.label,
            schemaKey: af.schemaKey,
            group: af.group,
            groupColor: af.groupColor,
            values: [],
            freeText: true,
            isMandatory,
            mandatory: af.mandatory,
          });
          continue;
        }

        // M_FAB_VDR on FG cards: always visible + mandatory, two fixed values (no grid has any).
        if (af.schemaKey === 'fab_vdr' && !allowGroups) {
          mandatory.add(af.schemaKey);
          visible.push({
            field: af.field,
            label: af.label,
            schemaKey: af.schemaKey,
            group: af.group,
            groupColor: af.groupColor,
            values: FAB_VDR_OPTIONS.map((v) => ({ shortForm: v, fullForm: fabVdrLabel(v) })),
            freeText: false,
            isMandatory: true,
            mandatory: true,
          });
          continue;
        }

        // SEGMENT on FG Created (Modify) for ADMIN / APPROVER: fixed dropdown (→ SAP PLGTP).
        // Elsewhere it stays the read-only value computed from MRP.
        if (af.schemaKey === 'segment' && isModifyMode && canStoredUserEditPrice()) {
          mandatory.add(af.schemaKey);
          visible.push({
            field: af.field,
            label: af.label,
            schemaKey: af.schemaKey,
            group: af.group,
            groupColor: af.groupColor,
            values: SEGMENT_OPTIONS.map((v) => ({ shortForm: v, fullForm: v })),
            freeText: false,
            isMandatory: true,
            mandatory: true,
          });
          continue;
        }

        // BUYING_TYPE: FG cards only (not Body Article), always visible + mandatory, two fixed values.
        if (af.schemaKey === 'buying_type') {
          if (allowGroups) continue;
          mandatory.add(af.schemaKey);
          visible.push({
            field: af.field,
            label: af.label,
            schemaKey: af.schemaKey,
            group: af.group,
            groupColor: af.groupColor,
            values: BUYING_TYPE_OPTIONS.map((v) => ({ shortForm: v, fullForm: v })),
            freeText: false,
            isMandatory: true,
            mandatory: true,
          });
          continue;
        }

        // M_GSM on FG cards follows M_FAB_DIV, same as the Fabric article page:
        // K / RFD_K (Knits) → shown and required; W / RFD_W / DNM / no M_FAB_DIV → hidden.
        // Overrides the category grids. Hiding never clears a stored GSM value.
        if (af.schemaKey === 'gsm' && !allowGroups) {
          const fabDiv = localValues['fabDiv'] !== undefined ? localValues['fabDiv'] : (item as any).fabDiv;
          if (!isGsmRequiredForDiv(fabDiv)) continue;
          const gsmExcelAttr = SCHEMA_KEY_TO_EXCEL_ATTR[af.schemaKey];
          const gsmVals = gsmExcelAttr ? getMajCatGridEntry(attrMajCat, gsmExcelAttr) : null;
          mandatory.add(af.schemaKey);
          visible.push({
            field: af.field,
            label: af.label,
            schemaKey: af.schemaKey,
            group: af.group,
            groupColor: af.groupColor,
            values: (gsmVals ?? []).map((v) => ({ shortForm: v, fullForm: v })),
            freeText: false,
            isMandatory: true,
          });
          continue;
        }

        // Static-options fields — always visible, values hardcoded (not from grid)
        if (af.schemaKey === 'value_add_acc_cost_type') {
          visible.push({
            field: af.field,
            label: af.label,
            schemaKey: af.schemaKey,
            group: af.group,
            groupColor: af.groupColor,
            values: [
              { shortForm: 'Rough', fullForm: 'Rough' },
              { shortForm: 'Precise', fullForm: 'Precise' },
            ],
            freeText: false,
            isMandatory: false,
            mandatory: af.mandatory,
          });
          continue;
        }

        const gridExcelAttr = SCHEMA_KEY_TO_EXCEL_ATTR[af.schemaKey];

        // Body Article: source dropdown values from national_grid_master instead of maj_cat_grid_values
        const nationalVals = allowGroups && nationalGridReady && gridExcelAttr
          ? (nationalGrid[gridExcelAttr] ?? null)
          : null;

        // Garment grid fallback (used for FG articles and Body Article when national grid has no entry)
        const gridOnlyVals = gridExcelAttr ? getMajCatGridEntry(attrMajCat, gridExcelAttr) : null;

        const values: AttrValue[] = nationalVals
          ? nationalVals.map((v) => ({ shortForm: v.code, fullForm: v.fullForm }))
          : (gridOnlyVals ?? []).map((v) => ({ shortForm: v, fullForm: v }));

        if (gridsReady && catHasAnyGridData) {
          // ── Grids loaded AND category is configured: apply 3-tier filtering ──
          // Check ALL SAP key aliases — uploaded Excel may use any variant
          const sapKeys = SCHEMA_KEY_TO_ALL_SAP_KEYS[af.schemaKey] ?? [];
          const isActiveMandatory =
            mandatoryGridReady &&
            sapKeys.some((sk) => isMandatoryGridFieldActive(attrMajCat, sk) === true);

          const excelAttr = SCHEMA_KEY_TO_EXCEL_ATTR[af.schemaKey];
          // Attribute visibility always driven by maj_cat_grid_values (same as FG articles)
          const hasDropdownValues =
            gridReady && excelAttr ? (getMajCatGridEntry(attrMajCat, excelAttr)?.length ?? 0) > 0 : false;

          const forceMandatory = af.mandatory === true;
          if (isActiveMandatory || forceMandatory) {
            // TIER 1: Mandatory — shown if field has a value OR has dropdown options.
            // Hidden only when no value AND no dropdown options (un-fillable); those
            // hidden fields are not tracked in mandatoryKeys so they don't block submit.
            if (hasValue || hasDropdownValues) {
              mandatory.add(af.schemaKey);
              visible.push({
                field: af.field,
                label: af.label,
                schemaKey: af.schemaKey,
                group: af.group,
                groupColor: af.groupColor,
                values,
                freeText: false,
                isMandatory: true,
                mandatory: af.mandatory,
              });
            }
          } else if (hasDropdownValues) {
            // TIER 2: Optional — has dropdown values but not mandatory
            visible.push({
              field: af.field,
              label: af.label,
              schemaKey: af.schemaKey,
              group: af.group,
              groupColor: af.groupColor,
              values,
              freeText: false,
              isMandatory: false,
              mandatory: af.mandatory,
            });
          } else if (forceMandatory && (hasValue || hasDropdownValues)) {
            // Force-show when mandatory override is set AND field has a value or dropdown options
            visible.push({
              field: af.field,
              label: af.label,
              schemaKey: af.schemaKey,
              group: af.group,
              groupColor: af.groupColor,
              values,
              freeText: false,
              isMandatory: true,
              mandatory: true,
            });
          }
          // TIER 3: Neither → skip (completely hidden for configured categories)
        } else {
          // ── Grids not yet loaded OR category has no grid data: graceful fallback ──
          const isMandatoryFallback = af.mandatory === true;
          if (!isMandatoryFallback || hasValue) {
            if (isMandatoryFallback) mandatory.add(af.schemaKey);
            visible.push({
              field: af.field,
              label: af.label,
              schemaKey: af.schemaKey,
              group: af.group,
              groupColor: af.groupColor,
              values,
              freeText: false,
              isMandatory: isMandatoryFallback,
              mandatory: af.mandatory,
            });
          }
        }
      }

      return { visibleAttrs: visible, mandatoryKeys: mandatory };
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [attrMajCat, gridReady, mandatoryGridReady, attributeFields, localValues, nationalGrid, nationalGridReady, allowGroups]);

    const [editingField, setEditingField] = useState<string | null>(null);

    // Vendor autocomplete state
    // null = not typed yet (show the saved name); '' = the user cleared the box.
    const [vendorQuery, setVendorQuery] = useState<string | null>(null);
    const [vendorOptions, setVendorOptions] = useState<AutocompleteOption[]>([]);
    const [vendorSearching, setVendorSearching] = useState(false);
    const vendorDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    // Preload the major-category grid (dropdown values) for THIS article's
    // category only — not the entire grid. Re-runs if the category changes.
    useEffect(() => {
      if (!gridMajCat) return;
      if (isMajCatGridLoadedFor(gridMajCat)) {
        setGridReady(true);
        return;
      }
      setGridReady(false);
      preloadMajCatGridFor(gridMajCat)
        .then(() => setGridReady(true))
        .catch(() => setGridReady(true));
    }, [gridMajCat]);

    // Preload the mandatory grid (field visibility / required) for THIS
    // article's category only — not the entire grid. Re-runs on category change.
    useEffect(() => {
      if (!gridMajCat) return;
      if (isMandatoryGridLoadedFor(gridMajCat)) {
        setMandatoryGridReady(true);
        return;
      }
      setMandatoryGridReady(false);
      preloadMandatoryGridFor(gridMajCat)
        .then(() => setMandatoryGridReady(true))
        .catch(() => setMandatoryGridReady(true));
    }, [gridMajCat]);

    const [failedImg, setFailedImg] = useState(false);
    const [refreshedUrl, setRefreshedUrl] = useState<string | null>(null);
    const refreshAttempted = React.useRef(false);

    // FG Created tab, vendors starting "V2 S": replace the image (backend keeps the
    // first one as <article>_OLD.jpg / old_image_url) and arrow between new and old.
    const canReplaceImage =
      pathType === 'created' && !allowGroups && !readOnly && String(item.vendorName ?? '').trim().toUpperCase().startsWith('V2 S');
    // Photo views shown with the arrows: front, then back (SRM back photo), then old (replace).
    const [imgViewIdx, setImgViewIdx] = useState(0);
    const [oldImgFailed, setOldImgFailed] = useState(false);
    const [backImgFailed, setBackImgFailed] = useState(false);
    useEffect(() => {
      setImgViewIdx(0);
      setBackImgFailed(false);
    }, [item.id]);
    const [localOldImageUrl, setLocalOldImageUrl] = useState<string | null>(null);
    const [replaceOpen, setReplaceOpen] = useState(false);
    const [replaceFile, setReplaceFile] = useState<File | null>(null);
    const [replacePreview, setReplacePreview] = useState<string | null>(null);
    const [replaceProgress, setReplaceProgress] = useState<number | null>(null);
    const [replaceDragOver, setReplaceDragOver] = useState(false);

    // color_master colors for the BOM Colour dropdown (fetched once, cached).
    const [masterColors, setMasterColors] = useState<{ code: string; name: string }[]>(_masterColorsCache ?? []);
    useEffect(() => {
      if (_masterColorsCache) { setMasterColors(_masterColorsCache); return; }
      const token = localStorage.getItem('authToken');
      fetch(`${APP_CONFIG.api.baseURL}/approver/colors`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
        .then((r) => (r.ok ? r.json() : { colors: [] }))
        .then((d) => {
          const c = Array.isArray(d?.colors) ? d.colors : [];
          _masterColorsCache = c;
          setMasterColors(c);
        })
        .catch(() => setMasterColors([]));
    }, []);

    const FAB_FIELDS = useMemo(
      () =>
        // Fields that make up FABRIC ARTICLE DESC (in card order). M_FAB_VDR is left out — it
        // always has a value (NOMINATED / STYLE-NOMINATED / NON-NOMINATED) and isn't part of the fabric description.
        (cardGroups.find((g) => g.group === 'FAB' || g.group === 'FABRIC')?.fields ?? []).filter(
          (f) => !f.freeText && f.field !== 'mainMvgr' && f.field !== 'fabVdr',
        ),
      [cardGroups],
    );
    const BODY_FIELDS = useMemo(
      () => (cardGroups.find((g) => g.group === 'BODY')?.fields ?? []).filter((f) => !f.freeText),
      [cardGroups],
    );
    // Canonical BODY ARTICLE DESC format: every filled Body & Construction field,
    // in card order, joined with '-' and capped at 40 chars. Shared by the live
    // rebuild effect below and by the search-select autofill, so the field always
    // ends up in the same format regardless of how it was filled — which is also
    // what makes searching by partial description meaningful (master rows are
    // expected to follow this same convention).
    const buildBodyDescription = useCallback(
      (getVal: (field: string) => string | null) => {
        const parts = BODY_FIELDS
          .map((f) => getVal(f.field))
          .filter((v): v is string => !!v && !/^-+$/.test(v.trim()));
        return parts.length > 0 ? parts.join('-').replace(/-{2,}/g, '-') : null;
      },
      [BODY_FIELDS],
    );

    const getFieldVal = useCallback(
      (field: string) => {
        const v = localValues[field] !== undefined ? localValues[field] : (item as any)[field];
        return v ? String(v).trim() : null;
      },
      [localValues, item],
    );

    // Reactively rebuild fabric/body descriptions whenever visible fields or item changes.
    // Also persists bodyArticleDescription to DB when it's missing (null in DB but computable
    // from the current body attribute values).
    React.useEffect(() => {
      if (item.approvalStatus !== 'PENDING') return;
      setLocalValues((prev) => {
        const getVal = (field: string) => {
          const v = prev[field] !== undefined ? prev[field] : (item as any)[field];
          return v ? String(v).trim() : null;
        };
        // Same rule as the Fabric Article pages (2026-12-16): fixed sequence, M_GSM for
        // M_FAB_DIV K, M_OUNZ for W / DNM.
        const newFabDesc = buildFabricArticleDesc(getVal, getVal('fabDiv'));
        const newBodyDesc = buildBodyDescription(getVal);
        // REFERENCE ARTICLE DESC = FABRIC ARTICLE DESC + BODY ARTICLE DESC joined by '-'
        const refParts = [newFabDesc, newBodyDesc].filter(Boolean) as string[];
        const newRefDesc = refParts.length > 0 ? refParts.join('-') : null;
        const updates: Record<string, string | null> = {};
        if (newFabDesc !== null && newFabDesc !== prev['fabricArticleDescription']) updates['fabricArticleDescription'] = newFabDesc;
        if (newBodyDesc !== null && newBodyDesc !== prev['bodyArticleDescription']) updates['bodyArticleDescription'] = newBodyDesc;
        if (newRefDesc !== null && newRefDesc !== prev['referenceArticleDescription']) updates['referenceArticleDescription'] = newRefDesc;
        // Persist bodyArticleDescription to DB when it was missing (null) but is now computable.
        if (newBodyDesc && !item.bodyArticleDescription) {
          setTimeout(() => {
            queueAutoSave({ bodyArticleDescription: newBodyDesc });
          }, 0);
        }
        // Persist fabricArticleDescription to DB whenever the computed value differs from what's
        // stored — guards against stale Gemini-extracted strings that don't match the joined fields.
        if (newFabDesc && newFabDesc !== item.fabricArticleDescription && autoSavedFabDescRef.current !== newFabDesc) {
          autoSavedFabDescRef.current = newFabDesc;
          setTimeout(() => {
            queueAutoSave({ fabricArticleDescription: newFabDesc });
          }, 0);
        }
        return Object.keys(updates).length > 0 ? { ...prev, ...updates } : prev;
      });
    }, [item, FAB_FIELDS, buildBodyDescription]);

    // APPROVED/REJECTED articles are normally read-only. EXCEPTION: on the
    // Created page (modify mode) we keep them editable so the user can stage
    // changes and push them to SAP via the "Modify" button.
    const isLocked = readOnly || ((item.approvalStatus === 'APPROVED' || item.approvalStatus === 'REJECTED') && !isModifyMode);
    // Body articles on the Created page: consumption sections (Rough + Precise) stay editable
    // even though the article is APPROVED — no SAP re-sync needed for these local fields.
    const isBodyCreatedPage = !readOnly && isBodyArticle && pathType === 'created';
    const status = getDisplayStatus(item);

    // Created-article identity/price fields are LOCKED even in modify mode — they
    // are fixed at creation time and must never be edited afterward (so they can
    // neither reach SAP nor change the local DB). The user cannot open these fields.
    // Exception: ADMIN users may change the vendor (EXTWG in SAP) — picking a vendor
    // name sets both code and name from the vendor master.
    const isAdminUser = useMemo(() => {
      try {
        return JSON.parse(localStorage.getItem('user') || '{}')?.role === 'ADMIN';
      } catch {
        return false;
      }
    }, []);
    const canEditPrice = useMemo(() => canStoredUserEditPrice(), []);
    // GRC lock (2026-12-01, Buying Portal rule): once goods are received for the article
    // or a variant, MRP and vendor can't change here (MDM does it in SAP). This read is the
    // hourly v2srm table, only to grey out; the backend re-checks SAP before saving.
    // RATE is greyed too — on this page a RATE edit rewrites MRP.
    const [grcLock, setGrcLock] = useState<{ locked: boolean; message?: string } | null>(null);
    useEffect(() => {
      if (!isModifyMode || !item.id) { setGrcLock(null); return; }
      let stop = false;
      fetch(`${APP_CONFIG.api.baseURL}/approver/items/${item.id}/grc`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('authToken')}` },
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => { if (!stop) setGrcLock(d); })
        .catch(() => { if (!stop) setGrcLock(null); });
      return () => { stop = true; };
    }, [isModifyMode, item.id]);
    const grcLocked = !!grcLock?.locked;
    const MODIFY_LOCKED_FIELDS = new Set<string>([
      ...(grcLocked ? ['mrp', 'rate', 'vendorCode', 'vendorName'] : []),
      ...(isAdminUser ? [] : ['vendorCode', 'vendorName']),
      // ADMIN + APPROVER may change RATE / MRP / SEGMENT (→ SAP NORMT / FREE_CHAR / PLGTP), 2026-11-30
      ...(canEditPrice ? [] : ['mrp', 'rate', 'segment']),
      'colour',
      'designNumber', 'division', 'subDivision', 'majorCategory',
    ]);
    // Body & Construction fields are read-only in FG article context — values
   const isFieldLocked = (field: string) =>
    (field === 'segment' && !(isModifyMode && canEditPrice)) ||
    field === 'mainMvgr' || // auto-filled from M_FAB_MAIN_MVGR_2
    isLocked ||
    (isModifyMode && MODIFY_LOCKED_FIELDS.has(field));

    // Division is non-editable for APPROVER/CATEGORY_HEAD users locked to a specific division
    const canEditDivision = useMemo(() => {
      if (isLocked) return false;
      if (isModifyMode) return false; // locked on the Created page
      try {
        const raw = localStorage.getItem('user');
        if (raw) {
          const u = JSON.parse(raw);
          if ((u.role === 'APPROVER' || u.role === 'CATEGORY_HEAD') && !!u.division) return false;
        }
      } catch {
        /* ignore */
      }
      return true;
    }, [isLocked, isModifyMode]);

    const imgSrc = refreshedUrl || item.imageUrl;
    const imgUrl = imgSrc && !failedImg ? getImageUrl(imgSrc) : null;

    const handleImgError = useCallback(async () => {
      if (refreshAttempted.current) {
        setFailedImg(true);
        return;
      }
      refreshAttempted.current = true;
      setFailedImg(true);
      try {
        const token = localStorage.getItem('authToken');
        const res = await fetch(`${APP_CONFIG.api.baseURL}/approver/image/${item.id}`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) return;
        const data = await res.json();
        if (data?.url) {
          const base = data.url as string;
          const freshUrl = base.includes('X-Amz-Signature')
            ? base
            : base + (base.includes('?') ? '&' : '?') + '_cb=' + Date.now();
          setRefreshedUrl(freshUrl);
          setFailedImg(false);
        }
      } catch {
        /* ignore */
      }
    }, [item.id]);

    const oldImgSrc = canReplaceImage ? localOldImageUrl || item.oldImageUrl || null : null;
    const oldImgUrl = oldImgSrc ? getImageUrl(oldImgSrc) : null;
    const hasOldImage = !!oldImgUrl;
    const fileNameFromUrl = (u: string | null | undefined) => {
      if (!u) return '';
      try {
        return decodeURIComponent(new URL(u, window.location.origin).pathname.split('/').pop() || '');
      } catch {
        return '';
      }
    };
    const newImgName = fileNameFromUrl(imgSrc);
    const oldImgName = fileNameFromUrl(oldImgSrc);
    const backImgUrl = item.backImageUrl ? getImageUrl(item.backImageUrl) : null;
    const imgViews: { key: 'front' | 'back' | 'old'; label: string; url: string | null; name: string; note: string }[] = [
      {
        key: 'front',
        label: hasOldImage ? 'New' : 'Front',
        url: imgUrl,
        name: newImgName,
        note: hasOldImage ? ' · current' : ' · front',
      },
      ...(backImgUrl
        ? [{ key: 'back' as const, label: 'Back', url: backImgFailed ? null : backImgUrl, name: fileNameFromUrl(item.backImageUrl), note: ' · back' }]
        : []),
      ...(hasOldImage
        ? [{ key: 'old' as const, label: 'Old', url: oldImgFailed ? null : oldImgUrl, name: oldImgName, note: ' · original' }]
        : []),
    ];
    const activeImgIdx = Math.min(imgViewIdx, imgViews.length - 1);
    const activeImgView = imgViews[activeImgIdx];
    const viewingOldImg = activeImgView.key === 'old';
    const shownImgUrl = activeImgView.url;
    const imgStem = (fileNameFromUrl(imgSrc) || 'article.jpg').replace(/\.[^.]+$/, '');

    const clearReplace = () => {
      setReplaceFile(null);
      setReplacePreview((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    };
    const pickReplaceFile = (f: File | null | undefined) => {
      if (!f) return;
      if (!/^image\/(jpeg|jpg|png|webp)$/.test(f.type)) {
        message.error('Use a JPG, PNG or WebP image');
        return;
      }
      if (f.size > 15 * 1024 * 1024) {
        message.error('Image must be 15 MB or smaller');
        return;
      }
      setReplaceFile(f);
      setReplacePreview((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return URL.createObjectURL(f);
      });
    };
    const cancelReplace = () => {
      if (replaceProgress !== null) return;
      setReplaceOpen(false);
      clearReplace();
    };
    const submitReplace = () => {
      if (!replaceFile || replaceProgress !== null) return;
      const form = new FormData();
      form.append('image', replaceFile);
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${APP_CONFIG.api.baseURL}/approver/items/${item.id}/replace-image`);
      const token = localStorage.getItem('authToken');
      if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
      // Upload is ~90% of the wait; the rest is the R2 copy + watermark.
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable) setReplaceProgress(Math.round((e.loaded / e.total) * 90));
      };
      xhr.onload = () => {
        let body: { imageUrl?: string; oldImageUrl?: string | null; error?: string } | null = null;
        try {
          body = JSON.parse(xhr.responseText);
        } catch {
          /* non-JSON error page */
        }
        setReplaceProgress(null);
        if (xhr.status >= 200 && xhr.status < 300 && body?.imageUrl) {
          refreshAttempted.current = false;
          setFailedImg(false);
          setRefreshedUrl(body.imageUrl);
          setLocalOldImageUrl(body.oldImageUrl ?? null);
          setOldImgFailed(false);
          setImgViewIdx(0);
          setReplaceOpen(false);
          clearReplace();
          message.success('Image replaced');
        } else {
          message.error(body?.error || 'Failed to replace image');
        }
      };
      xhr.onerror = () => {
        setReplaceProgress(null);
        message.error('Upload failed. Check your connection and try again.');
      };
      setReplaceProgress(0);
      xhr.send(form);
    };

    const calcMrpFromRate = calcFgMrpFromRate;

    const getValue = (field: string): string | null => {
      if (field in localValues) return localValues[field];
      if (field === 'mrp') {
        const stored = (item as any).mrp;
        const storedNum = parseFloat(String(stored ?? ''));
        if (isNaN(storedNum) || storedNum <= 1) {
          const rate = parseFloat(String((item as any).rate ?? ''));
          if (!isNaN(rate) && rate > 0) return String(calcMrpFromRate(rate));
        }
      }
      return (item as any)[field] ?? null;
    };

    const searchVendors = (q: string, by: 'name' | 'code' = 'name') => {
      setVendorQuery(q);
      if (vendorDebounceRef.current) clearTimeout(vendorDebounceRef.current);
      if (!q || q.trim().length < 2) {
        setVendorOptions([]);
        return;
      }
      vendorDebounceRef.current = setTimeout(async () => {
        setVendorSearching(true);
        try {
          const token = localStorage.getItem('authToken');
          const res = await fetch(
            `${APP_CONFIG.api.baseURL}/approver/vendor-search?q=${encodeURIComponent(q.trim())}${by === 'code' ? '&by=code' : ''}`,
            { headers: token ? { Authorization: `Bearer ${token}` } : {} },
          );
          const json = await res.json();
          const opts = (json.data ?? []).map(
            (v: { vendorCode: string; vendorName: string; vendorCity?: string }) => ({
              // Use "NAME||CODE" as value so duplicates with same name are distinguishable.
              // onSelect strips the code suffix before saving the actual vendor name.
              value: `${v.vendorName}||${v.vendorCode}`,
              vendorCode: v.vendorCode,
              vendorName: v.vendorName,
              // Two lines: name (typed text highlighted), then code · city.
              label: (() => {
                const name = String(v.vendorName ?? '');
                const needle = q.trim().toLowerCase();
                const at = needle ? name.toLowerCase().indexOf(needle) : -1;
                return (
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="truncate font-semibold">
                      {at >= 0 ? (
                        <>
                          {name.slice(0, at)}
                          <mark className="rounded-sm bg-amber-100 text-slate-900">{name.slice(at, at + needle.length)}</mark>
                          {name.slice(at + needle.length)}
                        </>
                      ) : (
                        name
                      )}
                    </span>
                    <span className="flex items-center gap-1.5 text-[11.5px] text-slate-500">
                      <span className="font-mono">{v.vendorCode}</span>
                      {v.vendorCity && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="truncate">{v.vendorCity}</span>
                        </>
                      )}
                    </span>
                  </span>
                );
              })(),
            }),
          );
          setVendorOptions(opts);
        } catch {
          setVendorOptions([]);
        } finally {
          setVendorSearching(false);
        }
      }, 300);
    };

    // Picking a vendor from either dropdown (name or code) fills both fields.
    const vendorJustPickedRef = React.useRef(false);
    const pickVendor = (val: string, option: AutocompleteOption) => {
      vendorJustPickedRef.current = true;
      // option.vendorName is the clean name (no code suffix)
      const cleanName = (option as any).vendorName || String(val ?? '').split('||')[0];
      const updates: Record<string, string | null> = { vendorName: cleanName };
      if ((option as any).vendorCode) updates.vendorCode = (option as any).vendorCode;
      setLocalValues((prev) => ({ ...prev, ...updates }));
      if (isModifyMode) {
        setPendingChanges((prev) => ({ ...prev, ...updates }));
      } else {
        onSave({ ...item, ...updates } as ApproverItem, updates as Record<string, unknown>);
      }
      // The pick also fired onChange with the option value — drop that pending search.
      if (vendorDebounceRef.current) clearTimeout(vendorDebounceRef.current);
      setEditingField(null);
      setVendorOptions([]);
      setVendorQuery(null);
    };

    // Vendor name / code are only set by picking from the vendor-master dropdown (pickVendor
    // saves both together). Leaving the box with typed text keeps the old vendor.
    const dropTypedVendor = (typed: string, current: string | null | undefined) => {
      const justPicked = vendorJustPickedRef.current;
      vendorJustPickedRef.current = false;
      if (!justPicked && typed.trim() && typed.trim() !== String(current ?? '').trim()) {
        message.warning('Pick a vendor from the list — typed text is not saved.');
      }
      setEditingField(null);
      setVendorOptions([]);
      setVendorQuery(null);
    };

    const handleSave = (field: string, value: string | null, extra?: Record<string, string | null>) => {
      // ACT-V2 typed while AUTO-BGT is empty → AUTO-BGT gets the same value (one save).
      if (field === 'roughV2' && extra === undefined && value?.trim() && !String(getValue('autoBgt') ?? '').trim()) {
        handleSave(field, value, { autoBgt: value.trim() });
        return;
      }
      // M_FAB_MAIN_MVGR_2 change: fetch its M_FAB_MAIN_MVGR_1 from the mapping and
      // save both together. Cleared MVGR-2 or no mapping row → MVGR-1 cleared.
      // Major category change: load the new category's segment ranges first so the
      // re-derived SEGMENT goes in the same PUT as the major category (one request).
      if (field === 'majorCategory' && value && extra === undefined) {
        setLocalValues((prev) => ({ ...prev, majorCategory: value }));
        setEditingField(null);
        // FG: attributes the new category does not show are cleared in this save too (2026-12-24).
        // Not on a set article (it copies its Top part) or a Big Size copy (category is fixed).
        const clearHidden = !allowGroups && !isBodyArticle && !isModifyMode && !attributeMajorCategory
          && item.comboRole !== 'PARENT' && !(item as any).bigSizeBaseMajCat;
        const newCat = normalizeMajorCategory(value, item.division);
        void Promise.all([
          fetchSegmentRangesFor(value).catch(() => [] as SegmentRange[]),
          ...(clearHidden ? [preloadMajCatGridFor(newCat), preloadMandatoryGridFor(newCat)] : []),
        ]).then(([ranges]) => {
          const segRanges = ranges as SegmentRange[];
          setSegmentRanges(segRanges);
          const seg = computeSegmentFromMrp(getValue('mrp'), segRanges);
          const hidden = clearHidden ? getAttrsHiddenInCategory(getValue, newCat) : [];
          handleSave(field, value, {
            ...Object.fromEntries(hidden.map((h) => [h.field, null])),
            ...(seg ? { segment: seg } : {}),
          });
          if (hidden.length > 0) {
            message.info(`Not used in ${value}, removing: ${hidden.map((h) => h.label).join(', ')}`);
          }
        });
        return;
      }
      if (field === 'fabricMainMvgr' && extra === undefined) {
        if (!value) {
          handleSave(field, value, { mainMvgr: null });
          return;
        }
        setLocalValues((prev) => ({ ...prev, fabricMainMvgr: value }));
        setEditingField(null);
        lookupMainMvgr1(value)
          .then((mvgr1) => {
            if (!mvgr1) {
              message.warning(`No M_FAB_MAIN_MVGR_1 mapping for ${value} — add it in Admin › Expenses › Fabric Main MVGR Mapping.`);
            }
            handleSave(field, value, { mainMvgr: mvgr1 });
          })
          .catch(() => {
            message.error(`Couldn't look up M_FAB_MAIN_MVGR_1 for ${value}. M_FAB_MAIN_MVGR_2 saved; MVGR-1 unchanged.`);
            handleSave(field, value, {});
          });
        return;
      }
      if (field === 'vendorCode' && value) {
        const trimmed = value.trim();
        if (!/^\d{6}$/.test(trimmed)) {
          message.error('Vendor Code must be exactly 6 digits');
          setEditingField(null);
          return;
        }
      }
      if (field === 'vendorName' && !value?.trim()) {
        message.error('Vendor Name is required');
        setEditingField(null);
        return;
      }
      // FG MRP typed by hand: snapped to a multiple of 25 — up (310 → 325), or down if up would
      // pass 50% markdown — then the markdown ((MRP − rate) ÷ MRP) must be 15–50%.
      if (field === 'mrp' && !isBodyArticle && value) {
        let mrp = parseFloat(value);
        const rate = parseFloat(String(getValue('rate') ?? ''));
        if (!isNaN(mrp) && !isNaN(rate) && rate > 0) {
          // Silent: the field just shows the rounded MRP.
          const snapped = snapFgMrp(mrp, rate);
          if (snapped !== mrp) {
            mrp = snapped;
            value = String(snapped);
          }
          const md = mrp > 0 ? ((mrp - rate) / mrp) * 100 : -Infinity;
          if (md < FG_MARKDOWN_MIN || md > FG_MARKDOWN_MAX) {
            const { min, max } = fgMrpRange(rate);
            const tooHigh = md > FG_MARKDOWN_MAX;
            notification.error({
              message: `MRP ${fmtRs(mrp)} not saved — markdown ${isFinite(md) ? md.toFixed(1) : '—'}% is too ${tooHigh ? 'high' : 'low'}`,
              description:
                `Markdown must be between ${FG_MARKDOWN_MIN}% (min) and ${FG_MARKDOWN_MAX}% (max). `
                + `For Rate ${fmtRs(rate)}, enter an MRP from ${fmtRs(min)} to ${fmtRs(max)}.`,
            });
            setEditingField(null);
            return;
          }
        }
      }
      const updates: Record<string, string | null> = { [field]: value, ...(extra ?? {}) };
      // Auto-compute roughConsumptionKg for FG articles when roughConsumptionMeter or gsm is edited.
      // GSM may be a range "140-160" — use midpoint. Width is fWidth (strip trailing ").
      if (!isBodyArticle && (field === 'roughConsumptionMeter' || field === 'gsm')) {
        const getRV = (f: string) => String(updates[f] !== undefined ? updates[f] : (localValues[f] !== undefined ? localValues[f] : (item as any)[f]) ?? '').trim();
        const w = parseFloat(getRV('fWidth').replace(/"/g, '')) || 0;
        const rawGsm = getRV('gsm');
        const gsmMid = (() => {
          if (rawGsm.includes('-')) {
            const parts = rawGsm.split('-').map(Number);
            if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) return (parts[0] + parts[1]) / 2;
          }
          return parseFloat(rawGsm) || 0;
        })();
        const m = parseFloat(getRV('roughConsumptionMeter')) || 0;
        if (w > 0 && gsmMid > 0 && m > 0)
          updates['roughConsumptionKg'] = ((w * gsmMid * m * 2.54) / 100000).toFixed(4);
      }
      // Auto-compute preciseConsumptionKg for FG articles when preciseConsumptionMeter or gsm changes.
      if (!isBodyArticle && (field === 'preciseConsumptionMeter' || field === 'gsm')) {
        const getRV = (f: string) => String(updates[f] !== undefined ? updates[f] : (localValues[f] !== undefined ? localValues[f] : (item as any)[f]) ?? '').trim();
        const w = parseFloat(getRV('fWidth').replace(/"/g, '')) || 0;
        const rawGsm = getRV('gsm');
        const gsmMid = (() => {
          if (rawGsm.includes('-')) {
            const parts = rawGsm.split('-').map(Number);
            if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) return (parts[0] + parts[1]) / 2;
          }
          return parseFloat(rawGsm) || 0;
        })();
        const m = parseFloat(getRV('preciseConsumptionMeter')) || 0;
        if (w > 0 && gsmMid > 0 && m > 0)
          updates['preciseConsumptionKg'] = ((w * gsmMid * m * 2.54) / 100000).toFixed(4);
      }
      // Auto-compute Consumption in Kg: width x gsm x consumption(meter) x 2.54 / 100000
      if (isBodyArticle && (field === 'gsm' || field === 'consumptionMeter' || field === 'width')) {
        const getRV = (f: string) => parseFloat(String(updates[f] !== undefined ? updates[f] : (localValues[f] !== undefined ? localValues[f] : (item as any)[f])) || '') || 0;
        const w = getRV('width'), g = getRV('gsm'), m = getRV('consumptionMeter');
        updates['consumptionKg'] = String(((w * g * m * 2.54) / 100000).toFixed(4));
      }
      // Auto-compute Precise Consumption in Kg: width x gsm x consumption(meter) x 2.54 / 100000
      if (
        isBodyArticle &&
        (field === 'preciseWidth' || field === 'preciseGsm' || field === 'preciseConsumptionMeter')
      ) {
        const getRV = (f: string) =>
          parseFloat(
            String(
              updates[f] !== undefined
                ? updates[f]
                : localValues[f] !== undefined
                ? localValues[f]
                : (item as any)[f],
            ) || '',
          ) || 0;
        const w = getRV('preciseWidth'), g = getRV('preciseGsm'), m = getRV('preciseConsumptionMeter');
        updates['preciseConsumptionKg'] = String(((w * g * m * 2.54) / 100000).toFixed(4));
      }
      if (field === 'rate') {
        const rate = parseFloat(String(value ?? ''));
        if (!isNaN(rate) && rate > 0) updates['mrp'] = String(calcMrpFromRate(rate));
      }
      if (field === 'mrp') {
        const seg = computeSegmentFromMrp(value, segmentRangesRef.current);
        if (seg) updates['segment'] = seg;
      }
      if (field === 'rate') {
        // Rate change also recomputes MRP, so recompute segment from new MRP too
        const newMrp = updates['mrp'];
        if (newMrp) {
          const seg = computeSegmentFromMrp(newMrp, segmentRangesRef.current);
          if (seg) updates['segment'] = seg;
        }
      }
      if (field === 'majorCategory' && value) {
        const newMcCode = getMcCodeByMajorCategory(value);
        if (newMcCode) updates['mcCode'] = newMcCode;
        // segment for the new major category was added by the pre-step above (same PUT).
        // Clear body/fabric article number and description only — attributes remain unchanged
        updates['bodyArticle'] = '';
        updates['bodyArticleDescription'] = '';
        updates['fabricArticleNumber'] = '';
        updates['fabricArticleDescription'] = '';
      }
      // When a Body & Construction attribute changes, recompute bodyArticleDescription
      // and bundle it into the same save so the DB value stays in sync with the UI.
      const bodyFieldKeys = new Set(BODY_FIELDS.map((bf) => bf.field));
      if (bodyFieldKeys.has(field)) {
        const getVal = (f: string) => {
          const v = updates[f] !== undefined ? updates[f] : (localValues[f] !== undefined ? localValues[f] : (item as any)[f]);
          return v ? String(v).trim() : null;
        };
        const newDesc = buildBodyDescription(getVal);
        if (newDesc) updates['bodyArticleDescription'] = newDesc;
        updates['bodyArticle'] = null;
      }
      // When a Construction & Fabric attribute changes, recompute fabricArticleDescription
      // and clear fabricArticleNumber (it was linked to the old description;
      // user must re-create or re-link after modifying fabric attributes).
      const fabFieldKeys = new Set(FAB_FIELDS.map((ff) => ff.field));
      if (fabFieldKeys.has(field)) {
        const getVal = (f: string) => {
          const v = updates[f] !== undefined ? updates[f] : (localValues[f] !== undefined ? localValues[f] : (item as any)[f]);
          return v ? String(v).trim() : null;
        };
        // Same rule as the Fabric Article pages (2026-12-16): fixed sequence, M_GSM for
        // M_FAB_DIV K, M_OUNZ for W / DNM.
        const newFabDesc = buildFabricArticleDesc(getVal, getVal('fabDiv'));
        if (newFabDesc) updates['fabricArticleDescription'] = newFabDesc;
        updates['fabricArticleNumber'] = null;
      }
      setLocalValues((prev) => ({ ...prev, ...updates }));
      setEditingField(null);
      if (isModifyMode) {
        // Stage the edit; it is pushed to SAP + DB only when the user clicks "Modify".
        setPendingChanges((prev) => ({ ...prev, ...updates }));
        return;
      }
      const saving = onSave({ ...item, ...updates } as ApproverItem, updates as Record<string, unknown>);
      // Major category change: the server rebuilds the colour variants with the new
      // category's sizes — reload the table once the save is done.
      if (field === 'majorCategory') {
        setRebuildingVariants(true);
        void Promise.resolve(saving).finally(() => {
          setRebuildingVariants(false);
          setVariantRefreshKey((k) => k + 1);
        });
      }

      // When Base Color changes, auto-create variants for the new color (idempotent).
      if (field === 'colour' && value && !isModifyMode) {
        const colorCode = value.trim().toUpperCase();
        setCreatingVariants(true);
        variantCreatingIds.add(item.id);
        const loadingToastId = message.loading(`Creating variants for color ${colorCode}…`);
        const token = localStorage.getItem('authToken');
        fetch(`${APP_CONFIG.api.baseURL}/approver/items/${item.id}/ensure-color-variants`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ color: colorCode }),
        })
          .then(async (r) => {
            const d = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(d?.error || 'Failed to create variants');
            message.dismiss(loadingToastId);
            if ((d.count ?? 0) > 0) {
              message.success(`${d.count} variants created for ${colorCode}`);
              setVariantRefreshKey((k) => k + 1);
            } else {
              message.info(`Variants for ${colorCode} already exist`);
            }
            onRefresh();
          })
          .catch((err) => {
            message.dismiss(loadingToastId);
            message.error(err instanceof Error ? err.message : 'Failed to create variants');
          })
          .finally(() => {
            setCreatingVariants(false);
            variantCreatingIds.delete(item.id);
          });
      }
    };

    const handleModify = async () => {
      if (!onModify || Object.keys(pendingChanges).length === 0) return;
      setModifying(true);
      try {
        await onModify(item, pendingChanges as Record<string, unknown>);
        // Parent refreshes the item on success; clear the staged diff.
        setPendingChanges({});
      } catch {
        // Parent surfaces the error toast; keep pendingChanges so the user can retry.
      } finally {
        setModifying(false);
      }
    };

    const borderColor =
      item.approvalStatus === 'APPROVED' ? '#b7eb8f' : item.approvalStatus === 'REJECTED' ? '#ffa39e' : '#e8e8e8';
    const bgColor =
      item.approvalStatus === 'APPROVED' ? '#f6ffed' : item.approvalStatus === 'REJECTED' ? '#fff1f0' : '#fff';

    // Compute markdown + active groups for render
    const groupMap: Record<string, { color: string; attrs: typeof visibleAttrs }> = {};
    for (const attr of visibleAttrs) {
      if (!groupMap[attr.group]) groupMap[attr.group] = { color: attr.groupColor, attrs: [] };
      groupMap[attr.group].attrs.push(attr);
    }
    const activeGroups = ATTRIBUTE_GROUPS.filter(
      (g) => groupMap[g.group] && (!allowGroups || allowGroups.includes(g.group)),
    );
    // For FG articles: further filter by selected group tabs
    const visibleGroups = allowGroups
      ? activeGroups
      : activeGroups.filter((g) => g.group !== 'BUSINESS' && selectedGroupKeys.has(g.group));
    const showBomCard = allowGroups ? true : selectedGroupKeys.has('BOM');
    const showPkgCard = !allowGroups && selectedGroupKeys.has('PKG');
    // CMP COST has no tab of its own — it shows with the BODY tab (FG articles only).
    const showCmpCard = !allowGroups && !isBodyArticle && selectedGroupKeys.has('BODY');
    // M_FAB_VDR decides where the FABRIC ARTICLE NO. / DESC dropdowns search: NON- / STYLE-NOMINATED
    // (also the default when blank) → Fabric Article › FG Created; NOMINATED → Fabric Article › Created.
    // Only sent when the card shows the M_FAB_VDR row; otherwise the backend keeps the Created search.
    const fabVdrShown = (groupMap['FAB']?.attrs ?? []).some((a) => a.field === 'fabVdr');
    const fabVdrVal = fabVdrShown
      ? (String(getValue('fabVdr') ?? '').trim().toUpperCase().replace(/^-+$/, '') || FAB_VDR_DEFAULT)
      : '';
    const fabVdrParam = fabVdrVal ? `&fabVdr=${encodeURIComponent(fabVdrVal)}` : '';
    const isFabVdrNominated = fabVdrVal === 'NOMINATED';

    const rateVal = String(getValue('rate') ?? '').trim();
    const mrpVal = String(getValue('mrp') ?? '').trim();
    const rateNum = parseFloat(rateVal);
    const mrpNum = parseFloat(mrpVal);
    const markdown =
      !isNaN(rateNum) && !isNaN(mrpNum) && mrpNum > 0 ? (((mrpNum - rateNum) / mrpNum) * 100).toFixed(1) + '%' : '—';
    const afterTax =
      !isNaN(rateNum) && !isNaN(mrpNum) && mrpNum > 0
        ? (((mrpNum - rateNum * 1.05) / mrpNum) * 100).toFixed(1) + '%'
        : '—';

    const renderFabBodyField = (
      field: string,
      label: string,
      autoFillFn?: () => void,
      maxLen?: number,
    ) => {
      const displayVal = localValues[field] !== undefined ? localValues[field] : (item as any)[field];
      const isEditingThis = editingField === `bot_${field}`;
      const saveVal = (raw: string | null) => {
        const v = raw || null;
        handleSave(field, maxLen && v ? v.slice(0, maxLen) : v);
      };
      return (
        <div
          className="cursor-pointer border-t border-border bg-muted/40 px-2 py-1"
          style={{ cursor: isLocked ? 'default' : 'pointer', background: isEditingThis ? '#e6f7ff' : undefined }}
          onClick={() => {
            if (!isLocked && !isEditingThis) setEditingField(`bot_${field}`);
          }}
        >
          <div className="mb-0.5 flex items-center gap-1">
            <span className="text-[9px] font-semibold uppercase tracking-wider text-muted-foreground">{label}</span>
            {autoFillFn && !isLocked && (
              <span
                className="cursor-pointer text-[9px] text-slate-700 underline"
                onClick={(e) => {
                  e.stopPropagation();
                  autoFillFn();
                }}
              >
                Auto-fill
              </span>
            )}
          </div>
          {isEditingThis ? (
            <Input
              autoFocus
              defaultValue={displayVal || ''}
              className="h-7 px-1 text-[11px]"
              maxLength={maxLen}
              onKeyDown={(e) => e.key === 'Enter' && saveVal((e.target as HTMLInputElement).value)}
              onBlur={(e) => saveVal(e.target.value)}
            />
          ) : (
            <div className="truncate text-[11px]" style={{ color: displayVal ? '#1a1a1a' : '#bfbfbf' }}>
              {displayVal || (isLocked ? '—' : 'Click to fill')}
            </div>
          )}
        </div>
      );
    };

    // ─── Helper closures used by the new layout ─────────────────────────────────

    // Compute global 1..N numbering across all visible attributes (mockup pattern)
    let _attrCounter = 0;

    const HEADER_FIELDS = [
      { label: 'MAJOR CATEGORY', field: 'majorCategory', editable: true, required: false, color: '#2f54eb' },
      isBodyArticle
        ? { label: 'BODY ARTICLE NUMBER', field: 'bodyArticle', editable: false, required: false, color: '#15803d' }
        : { label: 'ARTICLE NUMBER', field: 'articleNumber', editable: !item.sapArticleId, required: false, color: item.sapArticleId ? '#15803d' : '#FF6F61' },
      { label: 'VENDOR CODE', field: 'vendorCode', editable: true, required: true, color: '#1f2937' },
      { label: 'VENDOR NAME', field: 'vendorName', editable: true, required: true, color: '#1f2937' },
      ...(!isBodyArticle ? [
        { label: 'ARTICLE DESC', field: 'articleDescription', editable: true, required: false, color: '#4b5563' },
        { label: 'REFERENCE ARTICLE', field: 'referenceArticleNumber', editable: true, required: false, color: '#1f2937' },
        { label: 'REFERENCE ARTICLE DESC', field: 'referenceArticleDescription', editable: true, required: false, color: '#1f2937' },
      ] : []),
    ];

    const renderHeaderField = ({
      label,
      field,
      editable,
      required,
      color,
    }: { label: string; field: string; editable: boolean; required: boolean; color: string }) => {
      const baseValue =
        field === 'articleNumber'
          ? item.sapArticleId || (item as any)[field]
          : field === 'bodyArticle'
          ? (item as any)['bodyArticle']
          : field === 'majorCategory'
          ? effectiveMajCat || (item as any)[field]
          : (item as any)[field];
      const displayVal = localValues[field] !== undefined ? localValues[field] : baseValue;
      const isEditingThis = editingField === `hdr_${field}`;
      const canEdit = editable && !isFieldLocked(field);
      const isEmpty = !displayVal;
      const showRequiredError = required && isEmpty && !isLocked;
      // FG pages (design "Option A"): label stacked above a full-width value.
      const isFgCard = !allowGroups;
      const monoField = field === 'majorCategory' || field === 'articleDescription' || field === 'referenceArticleDescription';
      return (
        <div
          key={field}
          data-field-label={typeof label === 'string' ? label : undefined}
          data-item-id={item.id}
          className={isFgCard ? 'border-b border-slate-100 last:border-b-0' : 'border-b border-border last:border-b-0'}
          style={{ cursor: canEdit ? 'pointer' : 'default' }}
          onClick={() => {
            if (canEdit && !isEditingThis) setEditingField(`hdr_${field}`);
          }}
        >
          <div className={isFgCard ? 'flex flex-col gap-0.5 px-3 py-1.5' : 'flex items-start justify-between gap-2 px-2 py-0.5'}>
            <span
              className={isFgCard ? 'text-[12px] font-semibold uppercase tracking-wider' : 'shrink-0 text-[9px] font-semibold uppercase tracking-wider'}
              style={{ color: showRequiredError ? (isFgCard ? '#c2410c' : '#dc2626') : isFgCard ? '#475569' : '#6b7280' }}
            >
              {label}
              {required && <span className={isFgCard ? 'ml-0.5 text-orange-700' : 'ml-0.5 text-red-500'}>*</span>}
            </span>
            <div className={isFgCard ? 'min-w-0' : 'min-w-0 flex-1 text-right'}>
              {isEditingThis && field === 'majorCategory' ? (
                <Popover
                  open={catOpen}
                  onOpenChange={(o) => {
                    setCatOpen(o);
                    if (!o) setCatSearch('');
                  }}
                >
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className={cn('flex h-7 w-full items-center justify-between rounded border border-input bg-background px-2 hover:border-ring focus:outline-none focus:ring-1 focus:ring-ring', isFgCard ? 'text-sm' : 'text-xs')}
                    >
                      <span className="truncate text-left">{displayVal || 'Select...'}</span>
                      <ChevronDownIcon className="ml-1 h-3 w-3 shrink-0 text-muted-foreground" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-56 p-0" align="start">
                    <div className="flex items-center border-b px-2 py-1.5">
                      <Search className="mr-1.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <input
                        autoFocus
                        value={catSearch}
                        onChange={(e) => setCatSearch(e.target.value)}
                        placeholder="Search category..."
                        className="flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                      />
                    </div>
                    <div className="max-h-56 overflow-y-auto py-1">
                      {dbMajorCategories
                        .filter((cat) =>
                          cat.toLowerCase().includes(catSearch.toLowerCase()),
                        )
                        .map((cat) => (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => {
                              handleSave(field, cat);
                              setCatOpen(false);
                              setCatSearch('');
                            }}
                            className="w-full px-3 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground"
                          >
                            {cat}
                          </button>
                        ))}
                      {dbMajorCategories.filter((cat) =>
                        cat.toLowerCase().includes(catSearch.toLowerCase()),
                      ).length === 0 && (
                        <div className="px-3 py-2 text-xs text-muted-foreground">
                          No categories found
                        </div>
                      )}
                    </div>
                  </PopoverContent>
                </Popover>
              ) : isEditingThis && field === 'vendorCode' ? (
                <Autocomplete
                  autoFocus
                  value={vendorQuery ?? displayVal ?? ''}
                  onChange={(q) => searchVendors(q, 'code')}
                  options={vendorOptions}
                  header={`${vendorOptions.length} vendor${vendorOptions.length !== 1 ? 's' : ''} · ↑ ↓ to move, Enter to pick`}
                  placeholder="Type 2+ digits of the vendor code"
                  notFoundContent={vendorSearching ? <span className="flex items-center gap-2"><Spinner size="sm" /> Searching vendors…</span> : null}
                  onSelect={pickVendor}
                  onBlur={(e) => dropTypedVendor((e.target as HTMLInputElement).value, displayVal)}
                  className={isFgCard ? 'text-sm' : 'text-xs'}
                />
              ) : isEditingThis && field === 'vendorName' ? (
                <Autocomplete
                  autoFocus
                  value={vendorQuery ?? displayVal ?? ''}
                  onChange={searchVendors}
                  options={vendorOptions}
                  header={`${vendorOptions.length} vendor${vendorOptions.length !== 1 ? 's' : ''} · ↑ ↓ to move, Enter to pick`}
                  placeholder="Type 2+ letters of the vendor name"
                  notFoundContent={vendorSearching ? <span className="flex items-center gap-2"><Spinner size="sm" /> Searching vendors…</span> : null}
                  onSelect={pickVendor}
                  onBlur={(e) => dropTypedVendor((e.target as HTMLInputElement).value, displayVal)}
                  className={isFgCard ? 'text-sm' : 'text-xs'}
                />
              ) : isEditingThis ? (
                <Input
                  autoFocus
                  defaultValue={displayVal || ''}
                  className={isFgCard ? 'h-8 px-2 text-sm' : 'h-7 px-1 text-xs'}
                  onKeyDown={(e) =>
                    e.key === 'Enter' && handleSave(field, (e.target as HTMLInputElement).value || null)
                  }
                  onBlur={(e) => handleSave(field, e.target.value || null)}
                />
              ) : isFgCard ? (
                <span
                  title={displayVal || undefined}
                  className={`block truncate ${
                    displayVal
                      ? monoField
                        ? 'font-mono text-[13.5px] text-slate-900'
                        : 'text-[14.5px] font-semibold text-slate-900'
                      : showRequiredError
                      ? 'text-sm font-semibold italic text-orange-700'
                      : 'text-sm italic text-slate-500'
                  }`}
                >
                  {displayVal || (showRequiredError ? 'Required' : canEdit ? 'Click to fill' : '—')}
                </span>
              ) : (
                <span
                  className="truncate text-xs"
                  style={{
                    color: displayVal ? color : showRequiredError ? '#ea580c' : '#9ca3af',
                    fontStyle: showRequiredError ? 'italic' : 'normal',
                  }}
                >
                  {displayVal || (showRequiredError ? 'Required' : canEdit ? 'Click to fill' : '—')}
                </span>
              )}
            </div>
          </div>
        </div>
      );
    };

    // AI value for a FAB / BODY row from fg_ai_attributes (JSON keyed by card schema key).
    const fgAiAttrs: Record<string, unknown> = (() => {
      const raw = (item as any).fgAiAttributes;
      if (!raw) return {};
      if (typeof raw === 'object') return raw as Record<string, unknown>;
      try {
        return JSON.parse(String(raw)) ?? {};
      } catch {
        return {};
      }
    })();
    const fgAiValueFor = (schemaKey: string): string => {
      const v = fgAiAttrs[schemaKey];
      return v == null ? '' : String(v).trim();
    };
    // Read-only rows under M_FAB_TYPE (FAB card): filled from FABRIC ARTICLE NO., never typed.
    const renderFabVendorRows = () => {
      const vendor = fabVendorInfo?.vendorName
        ? `${fabVendorInfo.vendorName}${fabVendorInfo.vendorCode ? ` (${fabVendorInfo.vendorCode})` : ''}`
        : null;
      const rows: { key: string; label: string; value: string | null; title: string }[] = [
        {
          key: 'fabVendorName', label: 'FAB VENDOR NAME', value: vendor,
          title: fabVendorInfo?.source === 'style'
            ? "STYLE NOMINATED: the FG's own vendor (the fabric article has no single vendor)"
            : 'Vendor of the fabric article in FABRIC ARTICLE NO.',
        },
        {
          key: 'fabVendorDesignNo', label: 'FAB VENDOR DESIGN NO', value: fabVendorInfo?.designNo ?? null,
          title: 'Design number of the fabric article in FABRIC ARTICLE NO.',
        },
      ];
      const out = rows.map((r) => {
        _attrCounter += 1;
        const num = _attrCounter;
        return (
          <div
            key={r.key}
            data-field-label={r.label}
            title={r.title}
            className="flex min-h-[34px] items-center gap-3 border-b border-slate-100 px-3 py-1 dark:border-slate-800"
            style={{ background: num % 2 === 0 ? '#f8fafc' : '#ffffff', cursor: 'default' }}
          >
            <span className="w-7 shrink-0 text-right text-[13px] font-medium tabular-nums text-muted-foreground">{num}.</span>
            <span className="flex-1 basis-0 truncate text-[14.5px] font-medium leading-snug text-foreground/80">{r.label}</span>
            <span className="w-[110px] shrink-0" />
            <div className="flex min-w-0 flex-1 basis-0 justify-end">
              <span
                className="w-[180px] max-w-full truncate text-right text-[15px]"
                style={{ color: r.value ? '#0f172a' : '#cbd5e1', fontWeight: r.value ? 700 : 500 }}
              >
                {r.value || '—'}
              </span>
            </div>
          </div>
        );
      });
      if (!fabVendorInfo?.vendorName && !fabVendorInfo?.designNo) {
        out.push(
          <div key="fabVendorHint" className="border-b border-slate-100 px-3 pb-1 text-right text-[11.5px] italic text-slate-400 dark:border-slate-800">
            {fvFabNo ? 'No vendor found for this fabric article' : 'Fills from FABRIC ARTICLE NO.'}
          </div>,
        );
      }
      return out;
    };

    const renderAttributeRow = (attr: {
      field: string;
      label: string;
      schemaKey: string;
      values: any[];
      freeText: boolean;
      group: string;
      isMandatory?: boolean;
      mandatory?: boolean;
    }, big = false, plus1: boolean | 2 = false) => {
      // plus1 = B TRIM extra rows: everything 1 px bigger than the default;
      // plus1 = 2 = FG OTH GRID-1 rows: 2 px bigger.
      // big = FG FAB and BODY cards — "Refined rows" (option A, 2026-11-24):
      // 14.5 px names, 15 px bold values, 34 px rows, soft zebra, missing
      // mandatory rows light amber with an amber "Required".
      const valueText = big ? 'text-[15px]' : plus1 === 2 ? 'text-[14.5px]' : plus1 ? 'text-[13.5px]' : 'text-[11px]';
      _attrCounter += 1;
      const num = _attrCounter;
      const currentValue = getValue(attr.field);
      const isEffectivelyEmpty = !currentValue || currentValue.trim() === '';
      // M_FAB_TYPE shows FABRIC / STYLE / NON NOMINATED; stored NOMINATED / STYLE-NOMINATED / NON-NOMINATED.
      const isFabVdrRow = attr.field === 'fabVdr';
      const shownValue = isFabVdrRow ? fabVdrLabel(currentValue) : currentValue;
      const isEmpty = isEffectivelyEmpty;
      const isMandatory = attr.mandatory === true || (!attr.freeText && (attr.isMandatory ?? mandatoryKeys.has(attr.schemaKey)));
      const isEditing = editingField === attr.field;
      const isUserEdited = !!localValues[attr.field];
      const attrLocked = isFieldLocked(attr.field);

      const row = (
        <div
          key={attr.field}
          data-field-label={attr.label}
          data-item-id={item.id}
          title={attr.field === 'mainMvgr' ? 'Auto-filled from M_FAB_MAIN_MVGR_2 (Fabric Main MVGR Mapping)' : undefined}
          className={cn(
            'group flex items-center transition-colors',
            big ? 'min-h-[34px] gap-3 border-b border-slate-100 px-3 py-1 hover:!bg-slate-100 dark:border-slate-800' : plus1 ? 'min-h-[30px] gap-2 rounded px-2 py-0.5 hover:bg-muted/40' : 'gap-1.5 rounded px-1 py-0.5 hover:bg-muted/40',
          )}
          style={{
            cursor: attrLocked ? 'default' : 'pointer',
            background: big
              ? isEditing
                ? '#e0f2fe'
                : isEmpty && isMandatory
                ? '#fffbeb'
                : isUserEdited
                ? '#f0fdf4'
                : num % 2 === 0
                ? '#f8fafc'
                : '#ffffff'
              : isEditing
              ? '#e0f2fe'
              : isUserEdited
              ? '#ecfdf5'
              : isEmpty && isMandatory
              ? '#fffbeb'
              : !isEmpty && !isUserEdited
              ? '#eef2ff'
              : undefined,
          }}
          onClick={() => {
            if (!attrLocked && !isEditing) setEditingField(attr.field);
          }}
        >
          <span className={cn('shrink-0 text-right tabular-nums text-muted-foreground', big ? 'w-7 text-[13px] font-medium' : 'font-bold', big ? '' : plus1 === 2 ? 'w-6 text-[13px]' : plus1 ? 'w-5 text-[12.5px]' : 'w-4 text-[10px]')}>{num}.</span>
          <span
            className={cn(
              'flex-1 truncate leading-snug',
              big ? 'basis-0 text-[14.5px] font-medium' : plus1 === 2 ? 'text-[14px]' : plus1 ? 'text-[13px]' : 'text-[10.5px]',
              isMandatory ? 'key-field text-foreground' : 'font-semibold text-foreground/80',
            )}
          >
            {isMandatory && <span className="mandatory-mark">*</span>}
            {attr.label}
          </span>
          {big && (() => {
            // AI extraction result (fg_ai_attributes) — read-only, never saved from here.
            const ai = fgAiValueFor(attr.schemaKey);
            return (
              <span
                className="w-[110px] shrink-0 truncate text-center font-mono text-[14.5px] font-semibold text-slate-600"
                title={ai ? `AI result: ${ai}` : 'No AI result'}
              >
                {ai || <span className="text-slate-300">—</span>}
              </span>
            );
          })()}
          {/* FAB / BODY cards: name and value halves equal, so AI result sits mid-row. */}
          <div className={cn(big ? 'flex min-w-0 flex-1 basis-0 justify-end' : 'w-[110px] shrink-0')}>
          <div className={big ? 'w-[180px] max-w-full' : 'contents'}>
            {attr.freeText ? (
              isEditing ? (
                <Input
                  autoFocus
                  defaultValue={isEffectivelyEmpty ? '' : currentValue || ''}
                  className={big ? 'h-8 px-2 text-[14.5px]' : plus1 === 2 ? 'h-7 px-1.5 text-[14px]' : plus1 ? 'h-7 px-1.5 text-[13px]' : 'h-6 px-1 text-[11px]'}
                  onKeyDown={(e) =>
                    e.key === 'Enter' && handleSave(attr.field, (e.target as HTMLInputElement).value || null)
                  }
                  onBlur={(e) => handleSave(attr.field, e.target.value || null)}
                />
              ) : (
                <span
                  className={cn('block truncate text-right', valueText)}
                  style={
                    big
                      ? {
                          color: isEffectivelyEmpty ? (isMandatory ? '#b45309' : '#94a3b8') : '#0f172a',
                          fontWeight: isEffectivelyEmpty ? (isMandatory ? 600 : 500) : 700,
                        }
                      : {
                          color: isEffectivelyEmpty ? (isMandatory ? '#dc2626' : '#9ca3af') : '#111827',
                          fontStyle: isEffectivelyEmpty && !isMandatory ? 'italic' : 'normal',
                          fontWeight: isMandatory && isEffectivelyEmpty ? 700 : 600,
                        }
                  }
                >
                  {isEffectivelyEmpty
                    ? isMandatory && !isLocked
                      ? 'Required'
                      : isLocked
                      ? '—'
                      : 'Click'
                    : shownValue}
                </span>
              )
            ) : isEditing ? (
              <Popover
                open
                onOpenChange={(o) => {
                  if (!o) {
                    setEditingField(null);
                    setAttrSearch('');
                  }
                }}
              >
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className={cn(
                      'flex w-full items-center justify-between rounded border border-input bg-background hover:border-ring focus:outline-none focus:ring-1 focus:ring-ring',
                      big ? 'h-8 px-2 text-[14.5px]' : plus1 === 2 ? 'h-7 px-2 text-[14px]' : plus1 ? 'h-7 px-2 text-[13px]' : 'h-6 px-1.5 text-[11px]',
                    )}
                  >
                    <span className="truncate text-left">
                      {isEffectivelyEmpty ? 'Select' : shownValue}
                    </span>
                    <ChevronDown className="ml-1 h-3 w-3 shrink-0 text-muted-foreground" />
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  className="w-48 p-0"
                  align="end"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="flex items-center border-b px-2 py-1.5">
                    <Search className="mr-1.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <input
                      autoFocus
                      value={attrSearch}
                      onChange={(e) => setAttrSearch(e.target.value)}
                      placeholder="Search..."
                      className={`flex-1 bg-transparent ${allowGroups ? 'text-[11px]' : 'text-[13px]'} outline-none placeholder:text-muted-foreground`}
                    />
                  </div>
                  {!isEffectivelyEmpty && (
                    <button
                      type="button"
                      onClick={() => {
                        handleSave(attr.field, null);
                        setAttrSearch('');
                      }}
                      className={`flex w-full items-center gap-1.5 border-b px-3 py-1.5 text-left ${allowGroups ? 'text-[11px]' : 'text-[13px]'} font-medium text-red-600 hover:bg-red-50`}
                    >
                      <X className="h-3 w-3 shrink-0" />
                      Clear selection
                    </button>
                  )}
                  <div className="max-h-56 overflow-y-auto py-1">
                    {(() => {
                      const q = attrSearch.trim().toLowerCase();
                      const matches = attr.values.filter(
                        (v) =>
                          v.shortForm.toLowerCase().includes(q) ||
                          (v.fullForm ?? '').toLowerCase().includes(q),
                      );
                      if (matches.length === 0) {
                        return (
                          <div className={`px-3 py-2 ${allowGroups ? 'text-[11px]' : 'text-[13px]'} text-muted-foreground`}>
                            No options found
                          </div>
                        );
                      }
                      return matches.map((v) => (
                        <button
                          key={v.shortForm}
                          type="button"
                          onClick={() => {
                            handleSave(attr.field, v.shortForm);
                            setAttrSearch('');
                          }}
                          className={cn(
                            `flex w-full flex-col px-3 py-1.5 text-left ${allowGroups ? 'text-[11px]' : 'text-[13px]'} hover:bg-accent hover:text-accent-foreground`,
                            v.shortForm === currentValue && 'bg-accent/60',
                          )}
                        >
                          <span className="font-medium">{isFabVdrRow ? v.fullForm : v.shortForm}</span>
                          {!isFabVdrRow && v.fullForm && v.fullForm !== v.shortForm && (
                            <span className={`truncate ${allowGroups ? 'text-[10px]' : 'text-[12px]'} text-muted-foreground`}>
                              {v.fullForm}
                            </span>
                          )}
                        </button>
                      ));
                    })()}
                  </div>
                </PopoverContent>
              </Popover>
            ) : (
              <span
                className={cn('flex items-center justify-end gap-1.5 text-right', valueText)}
                style={
                  big
                    ? {
                        color: isEffectivelyEmpty ? (isMandatory ? '#b45309' : '#cbd5e1') : '#0f172a',
                        fontWeight: isEffectivelyEmpty ? (isMandatory ? 600 : 500) : 700,
                        fontSize: isEffectivelyEmpty && isMandatory ? '14.5px' : undefined,
                      }
                    : {
                        color: isEffectivelyEmpty ? (isMandatory ? '#dc2626' : '#9ca3af') : '#111827',
                        fontStyle: isEffectivelyEmpty && !isMandatory ? 'italic' : 'normal',
                        fontWeight: isMandatory && isEffectivelyEmpty ? 700 : 600,
                      }
                }
              >
                <span className="truncate">
                  {isEffectivelyEmpty ? (isMandatory ? 'Required' : '—') : shownValue}
                </span>
                <ChevronDown className={cn('shrink-0', big ? 'h-3.5 w-3.5 text-slate-400' : 'h-3 w-3 opacity-40')} />
              </span>
            )}
          </div>
          </div>
        </div>
      );
      if (!isFabVdrRow || !big) return row;
      return (
        <React.Fragment key={attr.field}>
          {row}
          {renderFabVendorRows()}
        </React.Fragment>
      );
    };

    const lookupRoughV2Rate = () => {
      const getV = (key: string) =>
        String((localValues[key] !== undefined ? localValues[key] : (item as any)[key]) ?? '').trim();
      const params = new URLSearchParams({
        mYarn:         getV('yarn1'),
        mFabDiv:       getV('fabDiv'),
        mFabMainMvgr1: getV('mainMvgr'),
        mWeave01:      getV('weave'),
        mLycra:        getV('lycra'),
      });
      setRoughV2Loading(true);
      const token = localStorage.getItem('authToken');
      fetch(
        `${APP_CONFIG.api.baseURL}/approver/fabric-article-data/rough-v2-rate?${params.toString()}`,
        { headers: { Authorization: `Bearer ${token}` } },
      )
        .then((r) => r.json())
        .then((d) => {
          if (d.rate != null) {
            const rateStr = String(d.rate);
            const updates: Record<string, string> = { roughV2: rateStr };
            if (!isModifyMode && !getV('autoBgt')) updates.autoBgt = rateStr; // AUTO-BGT too when empty (not on Created)
            setLocalValues((prev) => ({ ...prev, ...updates }));
            if (isModifyMode) {
              setPendingChanges((prev) => ({ ...prev, ...updates }));
            } else {
              onSave({ ...item, ...updates } as any, updates);
            }
          }
        })
        .catch(() => {})
        .finally(() => setRoughV2Loading(false));
    };

    const toggleGroupCollapse = (g: string) => {
      setCollapsedGroups((prev) => {
        const next = new Set(prev);
        if (next.has(g)) next.delete(g);
        else next.add(g);
        return next;
      });
      setAllCollapsed(false);
    };

    const isGroupCollapsed = (g: string) => allCollapsed || collapsedGroups.has(g);

    // Clickable header for the non-attribute cards (OTH GRID-1, Rough/Precise
    // Consumption) — collapses like the group cards and follows Collapse All.
    // titleSize: optional Tailwind text size for the title (default 10px).
    const renderCollapsibleHeader = (key: string, title: string, titleSize = 'text-[10px]') => {
      const collapsed = isGroupCollapsed(key);
      return (
        <button
          type="button"
          onClick={() => toggleGroupCollapse(key)}
          aria-expanded={!collapsed}
          className="flex w-full items-center justify-between border-b px-2 py-1.5 transition-colors hover:brightness-110"
          style={{ background: CARD_THEME.bg, borderColor: CARD_THEME.bg, color: CARD_THEME.fg }}
        >
          <span className={cn('flex items-center gap-1 font-bold uppercase tracking-wider', titleSize)}>
            <DollarSign className="h-3 w-3" />
            {title}
          </span>
          {collapsed ? <ChevronDown className="h-3 w-3" /> : <ChevronUp className="h-3 w-3" />}
        </button>
      );
    };

    // AI confidence + heuristic quality breakdown derived from existing data.
    // No backend signal needed — we compute Image / Clarity / Match from
    // what's already on the item.
    const aiConfidence = (item as any).avgConfidence
      ? Math.round(Number((item as any).avgConfidence))
      : 92;

    // Image Quality: have a usable imageUrl?
    const imageQualityLevel = item.imageUrl ? 'High' : 'Low';
    // Product Clarity: do we have a confident major category?
    const productClarityLevel = effectiveMajCat ? 'High' : 'Medium';
    // Attribute Match: ratio of filled visible attrs (with non-null value)
    const filledAttrCount = visibleAttrs.filter((a) => {
      const v = (item as any)[a.field];
      return v !== null && v !== undefined && String(v).trim() !== '';
    }).length;
    const attrMatchRatio = visibleAttrs.length > 0 ? filledAttrCount / visibleAttrs.length : 0;
    const attrMatchLevel = attrMatchRatio >= 0.7 ? 'High' : attrMatchRatio >= 0.4 ? 'Medium' : 'Low';
    const qualityColor = (level: string) =>
      level === 'High' ? 'text-emerald-600' : level === 'Medium' ? 'text-amber-600' : 'text-rose-600';

    // ── FG left rail (design "Option A · Ink headers") ──
    const fgLevelColor = (level: string) =>
      level === 'High' ? 'text-slate-900' : level === 'Medium' ? 'text-orange-700' : 'text-red-700';
    const isLeftCardOpen = (key: string) => openLeftCards.has(key);
    const toggleLeftCard = (key: string) =>
      setOpenLeftCards((prev) => {
        const next = new Set(prev);
        if (next.has(key)) next.delete(key);
        else next.add(key);
        return next;
      });
    const createdOrUpdated = (pathType === 'created' ? item.updatedAt : item.createdAt) || item.updatedAt || item.createdAt;
    const createdOrUpdatedLabel = createdOrUpdated
      ? new Date(createdOrUpdated as string).toLocaleString('en-IN', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        })
      : '—';
    // Required Reference & Vendor fields still empty — shown on the header so a
    // closed card can't hide them.
    const missingRequiredHeaderCount = isLocked
      ? 0
      : HEADER_FIELDS.filter((f) => {
          if (!f.required) return false;
          const v = localValues[f.field] !== undefined ? localValues[f.field] : (item as any)[f.field];
          return !String(v ?? '').trim();
        }).length;
    // Ink header; with `cardKey` it becomes a toggle (closed by default) that
    // shows `summary` while closed.
    const renderInkCardHeader = (title: string, opts: { cardKey?: string; summary?: React.ReactNode; right?: React.ReactNode } = {}) => {
      const content = (
        <>
          <span className="text-[10.5px] font-bold uppercase tracking-[0.08em]">{title}</span>
          <span className="flex min-w-0 items-center gap-2">
            {opts.cardKey && !isLeftCardOpen(opts.cardKey) && opts.summary}
            {opts.right}
            {opts.cardKey &&
              (isLeftCardOpen(opts.cardKey) ? <ChevronUp className="h-3.5 w-3.5 shrink-0" /> : <ChevronDown className="h-3.5 w-3.5 shrink-0" />)}
          </span>
        </>
      );
      const cls = 'flex w-full items-center justify-between gap-2 px-3 py-2';
      const style = { background: CARD_THEME.bg, color: CARD_THEME.fg };
      if (!opts.cardKey) return <div className={cls} style={style}>{content}</div>;
      const cardKey = opts.cardKey;
      return (
        <button
          type="button"
          onClick={() => toggleLeftCard(cardKey)}
          aria-expanded={isLeftCardOpen(cardKey)}
          className={`${cls} text-left transition-[filter] hover:brightness-125`}
          style={style}
        >
          {content}
        </button>
      );
    };
    const fgInfoRows: { label: string; value: React.ReactNode }[] = [
      {
        label: 'Category',
        value: [formatDivisionLabel(item.division), item.subDivision, effectiveMajCat].filter(Boolean).join(' › ') || '—',
      },
      {
        label: 'AI confidence',
        value: <span className="rounded-full bg-slate-800 px-2 py-0.5 text-[11px] font-bold text-white">{aiConfidence}%</span>,
      },
      { label: 'Image quality', value: <span className={fgLevelColor(imageQualityLevel)}>{imageQualityLevel}</span> },
      { label: 'Product clarity', value: <span className={fgLevelColor(productClarityLevel)}>{productClarityLevel}</span> },
      {
        label: 'Attribute match',
        value: (
          <span className={fgLevelColor(attrMatchLevel)}>
            {attrMatchLevel} · {filledAttrCount} / {visibleAttrs.length}
          </span>
        ),
      },
      { label: pathType === 'created' ? 'Last updated' : 'Created', value: createdOrUpdatedLabel },
    ];

    return (
      <>
        <div
          key={item.id}
          className={cn(
            'animate-in flex flex-col border bg-white shadow-sm transition-all fade-in-50 slide-in-from-bottom-1 duration-300',
            joinTop ? 'rounded-b-xl rounded-t-none border-t-0' : 'rounded-xl',
          )}
          style={{ borderColor }}
        >
          {/* ─── TOP HEADER STRIP (slate, matches dashboard) ─── */}
          <div
            className={cn('flex items-center justify-between gap-3 px-4 py-2.5 text-white', joinTop && 'border-t border-white/10')}
            style={{ background: joinTop ? '#1e293b' : 'linear-gradient(90deg, #1f2937 0%, #334155 100%)' }}
          >
            <div className="flex min-w-0 flex-1 items-center gap-3">
              <Checkbox
                checked={isSelected}
                disabled={item.approvalStatus === 'REJECTED' && !hideCreateBody}
                onCheckedChange={() => onToggleSelect(item.id)}
                className="border-white/60 bg-white/10 data-[state=checked]:bg-white data-[state=checked]:text-slate-900"
              />
              <Badge
                style={{ background: status.color + 'cc', color: '#fff', borderColor: status.color }}
                className="border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wider"
              >
                {status.label}
              </Badge>
              {item.sapSyncMessage && (
                <Tooltip
                  title={
                    <div className="max-h-[260px] overflow-y-auto text-xs">
                      <div className="mb-1.5 text-[13px] font-bold text-red-700">⚠ SAP Remark</div>
                      {item.displayError ? (
                        <>
                          {/* Plain-language reason first (2026-12-16), SAP's own text below. */}
                          <div className="whitespace-pre-wrap text-[13px] font-semibold leading-relaxed">{item.displayError}</div>
                          <div className="mt-2 border-t border-white/20 pt-1.5 text-[11px] uppercase tracking-wide opacity-70">SAP message</div>
                          <div className="whitespace-pre-wrap leading-relaxed opacity-80">{item.sapSyncMessage}</div>
                        </>
                      ) : (
                        <div className="whitespace-pre-wrap leading-relaxed">{item.sapSyncMessage}</div>
                      )}
                    </div>
                  }
                  side="bottom"
                >
                  <Info className="h-4 w-4 shrink-0 cursor-pointer text-amber-200" />
                </Tooltip>
              )}
              {/* ── Editable Division › SubDivision ── */}
              <span className="flex items-center gap-1 truncate text-[12px] text-white/90">
                {editingField === 'topbar_division' ? (
                  <Select
                    defaultValue={(localValues['division'] ?? item.division) || undefined}
                    onValueChange={(val) => {
                      // Changing division resets subDivision (no longer valid)
                      const updates = { division: val || null, subDivision: null as string | null };
                      setLocalValues((prev) => ({ ...prev, ...updates }));
                      setEditingField(null);
                      if (isModifyMode) {
                        setPendingChanges((prev) => ({ ...prev, ...updates }));
                      } else {
                        onSave({ ...item, ...updates } as ApproverItem, updates as Record<string, unknown>);
                      }
                    }}
                  >
                    <SelectTrigger className="h-6 w-28 border-white/30 bg-white/10 text-[11px] text-white">
                      <SelectValue placeholder="Select division" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="LADIES">LADIES</SelectItem>
                      <SelectItem value="MENS">MENS</SelectItem>
                      <SelectItem value="KIDS">KIDS</SelectItem>
                    </SelectContent>
                  </Select>
                ) : (
                  <span
                    onClick={() => {
                      if (canEditDivision) setEditingField('topbar_division');
                    }}
                    style={{
                      cursor: canEditDivision ? 'pointer' : 'default',
                      borderBottom: canEditDivision ? '1px dashed rgba(255,255,255,0.4)' : 'none',
                      fontStyle: (localValues['division'] ?? item.division) ? 'normal' : 'italic',
                      opacity: (localValues['division'] ?? item.division) ? 1 : 0.7,
                    }}
                  >
                    {formatDivisionLabel(localValues['division'] ?? item.division) ||
                      (canEditDivision ? 'set division' : '—')}
                  </span>
                )}
                <span className="text-white/40">›</span>
                {editingField === 'topbar_subDivision' ? (
                  <Select
                    defaultValue={(localValues['subDivision'] ?? item.subDivision) || undefined}
                    onValueChange={(val) => handleSave('subDivision', val || null)}
                  >
                    <SelectTrigger className="h-6 w-32 border-white/30 bg-white/10 text-[11px] text-white">
                      <SelectValue placeholder="Select sub-division" />
                    </SelectTrigger>
                    <SelectContent>
                      {(() => {
                        const effectiveDiv = (localValues['division'] ?? item.division) || '';
                        let hierKey = '';
                        if (effectiveDiv.match(/LADIES|WOMEN/i)) hierKey = 'Ladies';
                        else if (effectiveDiv.match(/KIDS/i)) hierKey = 'Kids';
                        else if (effectiveDiv.match(/MEN/i)) hierKey = 'MENS';
                        return (SIMPLIFIED_HIERARCHY[hierKey] || []).map((sd: string) => (
                          <SelectItem key={sd} value={sd}>
                            {sd}
                          </SelectItem>
                        ));
                      })()}
                    </SelectContent>
                  </Select>
                ) : (
                  <span
                    onClick={() => {
                      if (!isFieldLocked('subDivision')) setEditingField('topbar_subDivision');
                    }}
                    style={{
                      cursor: isFieldLocked('subDivision') ? 'default' : 'pointer',
                      borderBottom: isFieldLocked('subDivision') ? 'none' : '1px dashed rgba(255,255,255,0.4)',
                      fontStyle: (localValues['subDivision'] ?? item.subDivision) ? 'normal' : 'italic',
                      opacity: (localValues['subDivision'] ?? item.subDivision) ? 1 : 0.7,
                    }}
                  >
                    {(localValues['subDivision'] ?? item.subDivision) || (isFieldLocked('subDivision') ? '—' : 'set sub-div')}
                  </span>
                )}
              </span>
              {(item.sapArticleId || item.articleNumber) && (
                <Badge className="bg-white/20 px-2 py-0.5 text-[11px] font-mono text-white">
                  {item.sapArticleId || item.articleNumber}
                </Badge>
              )}
              {/* ── Design + Vendor + Price ── */}
              {(() => {
                const designLocked = item.approvalStatus !== 'PENDING' && item.sapSyncStatus !== 'FAILED';
                return (
              <span className="ml-2 flex flex-wrap items-center gap-1.5 truncate text-[11px] text-white/75">
                <span className="flex items-center gap-1">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-white/60">Design:</span>
                  {editingField === 'topbar_designNumber' ? (
                    <input
                      autoFocus
                      defaultValue={(localValues['designNumber'] ?? item.designNumber) || ''}
                      className="h-5 w-24 rounded border border-white/30 bg-white/10 px-1 text-[11px] text-white outline-none"
                      onBlur={(e) => { handleSave('designNumber', e.target.value.trim() || null); setEditingField(null); }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') { handleSave('designNumber', (e.target as HTMLInputElement).value.trim() || null); setEditingField(null); }
                        if (e.key === 'Escape') setEditingField(null);
                      }}
                    />
                  ) : (
                    <span
                      onClick={() => { if (!designLocked) setEditingField('topbar_designNumber'); }}
                      style={{
                        cursor: designLocked ? 'default' : 'pointer',
                        borderBottom: designLocked ? 'none' : '1px dashed rgba(255,255,255,0.4)',
                        fontStyle: (localValues['designNumber'] ?? item.designNumber) ? 'normal' : 'italic',
                        opacity: (localValues['designNumber'] ?? item.designNumber) ? 1 : 0.7,
                      }}
                    >
                      {(localValues['designNumber'] ?? item.designNumber) || (designLocked ? '—' : 'set design')}
                    </span>
                  )}
                </span>
                {item.vendorName && <span className="text-white/40">·</span>}
                {item.vendorName}
                {item.rate != null && <>&nbsp;·&nbsp;₹{item.rate}</>}
                {item.mrp != null && Number(item.mrp) > 1 && <> / ₹{item.mrp}</>}
              </span>
                );
              })()}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {item.pptNumber && (
                <Badge className="gap-1.5 border border-white/15 bg-white/10 font-mono text-[12px] font-semibold text-white">
                  <TagIcon className="h-3.5 w-3.5" />
                  PPT {item.pptNumber}
                </Badge>
              )}
              {isModifyMode && (
                <Button
                  size="sm"
                  onClick={handleModify}
                  disabled={Object.keys(pendingChanges).length === 0 || modifying}
                  className="h-8 border-none bg-[#FF6F61] px-3 text-[12px] font-semibold text-white shadow-sm hover:bg-[#ff5b4d] disabled:bg-white/20 disabled:text-white/50"
                >
                  {modifying ? <Spinner size="sm" /> : <Wand2 />}
                  {modifying ? 'Modifying…' : 'Modify'}
                  {Object.keys(pendingChanges).length > 0 && !modifying && (
                    <span className="ml-1 rounded-full bg-white/25 px-1.5 text-[10px] tabular-nums">
                      {Object.keys(pendingChanges).length}
                    </span>
                  )}
                </Button>
              )}
              {((pathType === 'new' && item.approvalStatus === 'PENDING') || pathType === 'created') &&
                item.division?.toUpperCase() === 'KIDS' && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => setDupConfirmOpen(true)}
                    className="h-8 border-white/40 bg-white/10 text-white hover:bg-white/20"
                  >
                    <Copy />
                    Duplicate
                  </Button>
                )}
            </div>
          </div>

          {/* ─── MAIN GRID — image+info | attribute groups ─── */}
          <div className={`grid items-start gap-3 p-3 ${leftPanelCollapsed ? 'lg:grid-cols-[44px_minmax(0,1fr)]' : allowGroups ? 'lg:grid-cols-[minmax(320px,40%)_1fr] xl:grid-cols-[minmax(360px,40%)_1fr] 2xl:grid-cols-[minmax(400px,40%)_1fr]' : 'lg:grid-cols-[minmax(320px,28%)_1fr] xl:grid-cols-[minmax(360px,26%)_1fr] 2xl:grid-cols-[minmax(400px,24%)_1fr]'}`}>
            {/* ─── LEFT: Image + Article Info + Reference ───
             *
             * Sticky rail: image + identity stay anchored to the viewport
             * while the attribute groups on the right scroll. Top offset =
             * height of the dashboard's sticky brand+filter chrome (~120px).
             */}
            <aside className="sticky top-[120px] flex min-w-0 flex-col gap-3 self-start">
              {/* Collapsed (lg+): 44px ink rail with the card names written vertically. */}
              {leftPanelCollapsed && (
                <button
                  type="button"
                  onClick={() => setLeftPanel(false)}
                  aria-label="Show Article Image, Article Information and Reference & Vendor"
                  title="Show panel"
                  className="hidden w-11 flex-col items-center gap-1 rounded-xl py-2.5 transition-[filter] hover:brightness-125 lg:flex"
                  style={{ background: CARD_THEME.bg, color: CARD_THEME.fg }}
                >
                  <ChevronRight className="mb-1 h-4 w-4" />
                  {['Article Image', 'Article Information', 'Reference & Vendor'].map((name) => (
                    <span key={name} className="flex w-full justify-center border-t border-white/15 py-3">
                      <span className="rotate-180 whitespace-nowrap text-[11px] font-bold uppercase tracking-[0.08em] [writing-mode:vertical-rl]">
                        {name}
                      </span>
                    </span>
                  ))}
                </button>
              )}
              <div className={`flex min-w-0 flex-col gap-3 ${leftPanelCollapsed ? 'lg:hidden' : ''}`}>
              <button
                type="button"
                onClick={() => setLeftPanel(true)}
                className="hidden items-center gap-1.5 self-start rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-100 lg:inline-flex"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Collapse panel
              </button>
              {!allowGroups ? (
                <>
                  {/* FG pages — design "Option A": ink headers matching the attribute cards */}
                  <div className="overflow-hidden rounded-xl border border-slate-300 bg-white">
                    {renderInkCardHeader('Article Image', {
                      right: (
                        <span className="flex items-center gap-1.5">
                          <span className="rounded-full bg-slate-700 px-2 py-0.5 text-[10.5px] font-semibold">
                            {replaceOpen
                              ? 'Replacing'
                              : imgViews.length > 1
                              ? `${activeImgView.label} · ${activeImgIdx + 1} / ${imgViews.length}`
                              : '1 / 1'}
                          </span>
                          {canReplaceImage && !replaceOpen && (
                            <button
                              type="button"
                              onClick={() => setReplaceOpen(true)}
                              className="flex h-7 items-center gap-1 rounded-md border border-slate-500 px-2 text-[11px] font-semibold text-white hover:bg-slate-700"
                            >
                              <Upload className="h-3.5 w-3.5" />
                              Replace
                            </button>
                          )}
                        </span>
                      ),
                    })}
                    <div className="flex flex-col gap-2 p-3">
                      {replaceOpen ? (
                        <>
                          <label
                            onDragOver={(e) => {
                              e.preventDefault();
                              setReplaceDragOver(true);
                            }}
                            onDragLeave={() => setReplaceDragOver(false)}
                            onDrop={(e) => {
                              e.preventDefault();
                              setReplaceDragOver(false);
                              if (replaceProgress === null) pickReplaceFile(e.dataTransfer.files?.[0]);
                            }}
                            className={cn(
                              'relative flex aspect-square w-full cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-4 text-center',
                              replaceDragOver ? 'border-slate-800 bg-slate-100' : 'border-slate-400 bg-slate-50 hover:bg-slate-100',
                            )}
                          >
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp"
                              className="sr-only"
                              disabled={replaceProgress !== null}
                              onChange={(e) => {
                                pickReplaceFile(e.target.files?.[0]);
                                e.target.value = '';
                              }}
                            />
                            {replacePreview ? (
                              <>
                                <img src={replacePreview} alt="" className="h-40 w-40 rounded-md object-contain shadow" />
                                <span className="max-w-full truncate text-xs font-semibold text-slate-900">
                                  {replaceFile?.name} · {((replaceFile?.size ?? 0) / 1024 / 1024).toFixed(1)} MB
                                </span>
                                <span className="text-xs text-slate-600 underline">Choose another file</span>
                              </>
                            ) : (
                              <>
                                <span className="flex h-11 w-11 items-center justify-center rounded-lg bg-slate-800 text-white">
                                  <Upload className="h-5 w-5" />
                                </span>
                                <span className="text-sm font-semibold text-slate-900">Drop the new photo or browse</span>
                                <span className="text-xs text-slate-600">JPG, PNG or WebP · up to 15 MB</span>
                              </>
                            )}
                          </label>
                          <p className="m-0 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-2 text-xs leading-relaxed text-slate-700">
                            Saved with the watermark as <span className="font-mono font-semibold">{imgStem}.jpg</span>.{' '}
                            {hasOldImage ? 'The original stays as ' : 'Today’s image is kept as '}
                            <span className="font-mono font-semibold">{imgStem}_OLD.jpg</span>.
                          </p>
                          {replaceProgress !== null && (
                            <div
                              className="h-1.5 overflow-hidden rounded-full bg-slate-200"
                              role="progressbar"
                              aria-label="Upload progress"
                              aria-valuenow={replaceProgress}
                              aria-valuemin={0}
                              aria-valuemax={100}
                            >
                              <span className="block h-1.5 bg-slate-900 transition-[width]" style={{ width: `${Math.max(replaceProgress, 4)}%` }} />
                            </div>
                          )}
                          <div className="flex gap-2">
                            <Button variant="outline" className="flex-1" onClick={cancelReplace} disabled={replaceProgress !== null}>
                              Cancel
                            </Button>
                            <Button
                              className="flex-1 bg-slate-900 text-white hover:bg-slate-800"
                              onClick={submitReplace}
                              disabled={!replaceFile || replaceProgress !== null}
                            >
                              <Upload className="h-4 w-4" />
                              {replaceProgress !== null ? 'Uploading…' : 'Upload & replace'}
                            </Button>
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="relative aspect-square w-full overflow-hidden rounded-lg bg-slate-100">
                            {shownImgUrl ? (
                              <>
                                <img
                                  src={shownImgUrl}
                                  alt=""
                                  className="block h-full w-full cursor-zoom-in object-contain p-2"
                                  onError={
                                    activeImgView.key === 'old'
                                      ? () => setOldImgFailed(true)
                                      : activeImgView.key === 'back'
                                      ? () => setBackImgFailed(true)
                                      : handleImgError
                                  }
                                  onClick={() => setImgModalOpen(true)}
                                />
                                <button
                                  type="button"
                                  onClick={() => setImgModalOpen(true)}
                                  aria-label="Expand image"
                                  className="absolute bottom-2.5 right-2.5 flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900/75 text-white hover:bg-slate-900"
                                >
                                  <Maximize2 className="h-4 w-4" />
                                </button>
                              </>
                            ) : (
                              <div className="flex h-full w-full items-center justify-center text-xs text-slate-500">
                                {activeImgView.key === 'front' ? 'No image' : `${activeImgView.label} image unavailable`}
                              </div>
                            )}
                            {imgViews.length > 1 && (
                              <>
                                <span className="absolute left-2.5 top-2.5 rounded-md bg-slate-900 px-2.5 py-1 text-[10.5px] font-bold tracking-[0.06em] text-white">
                                  {activeImgView.label.toUpperCase()}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => setImgViewIdx(Math.max(0, activeImgIdx - 1))}
                                  disabled={activeImgIdx === 0}
                                  aria-label="Previous image"
                                  className="absolute left-2.5 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-slate-900 shadow hover:bg-white disabled:pointer-events-none disabled:opacity-0"
                                >
                                  <ChevronLeft className="h-5 w-5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setImgViewIdx(Math.min(imgViews.length - 1, activeImgIdx + 1))}
                                  disabled={activeImgIdx === imgViews.length - 1}
                                  aria-label="Next image"
                                  className="absolute right-2.5 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-slate-900 shadow hover:bg-white disabled:pointer-events-none disabled:opacity-0"
                                >
                                  <ChevronRight className="h-5 w-5" />
                                </button>
                              </>
                            )}
                          </div>
                          {imgViews.length > 1 && (
                            <div className="flex justify-center gap-1.5" aria-hidden="true">
                              {imgViews.map((v, i) => (
                                <span
                                  key={v.key}
                                  className={cn('h-1.5 rounded-full', i === activeImgIdx ? 'w-4 bg-slate-900' : 'w-1.5 bg-slate-300')}
                                />
                              ))}
                            </div>
                          )}
                          {activeImgView.name && (
                            <span className="truncate font-mono text-[11px] text-slate-600" title={activeImgView.name}>
                              {activeImgView.name}
                              {imgViews.length > 1 && activeImgView.note}
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  <div className="overflow-hidden rounded-xl border border-slate-300 bg-white">
                    {renderInkCardHeader('Article Information', {
                      cardKey: 'info',
                      summary: (
                        <span className="truncate text-[11px] font-medium text-slate-300">
                          {aiConfidence}% · {attrMatchLevel} {filledAttrCount}/{visibleAttrs.length}
                        </span>
                      ),
                    })}
                    {isLeftCardOpen('info') && (
                      <dl className="m-0 grid grid-cols-[120px_minmax(0,1fr)] px-3 py-1 text-sm">
                        {fgInfoRows.map(({ label, value }, i) => (
                          <React.Fragment key={label}>
                            <dt className={`py-1.5 text-slate-600 ${i < fgInfoRows.length - 1 ? 'border-b border-slate-100' : ''}`}>{label}</dt>
                            <dd
                              className={`m-0 truncate py-1.5 text-right font-semibold text-slate-900 ${
                                i < fgInfoRows.length - 1 ? 'border-b border-slate-100' : ''
                              }`}
                            >
                              {value}
                            </dd>
                          </React.Fragment>
                        ))}
                      </dl>
                    )}
                  </div>

                  <div className="overflow-hidden rounded-xl border border-slate-300 bg-white">
                    {renderInkCardHeader('Reference & Vendor', {
                      cardKey: 'reference',
                      summary:
                        missingRequiredHeaderCount > 0 ? (
                          <span className="rounded-full bg-orange-100 px-2 py-0.5 text-[10.5px] font-semibold text-orange-800">
                            {missingRequiredHeaderCount} required empty
                          </span>
                        ) : (
                          <span className="truncate text-[11px] font-medium text-slate-300">
                            {(localValues.vendorName !== undefined ? localValues.vendorName : item.vendorName) || ''}
                          </span>
                        ),
                    })}
                    {isLeftCardOpen('reference') && <div className="py-1">{HEADER_FIELDS.map((f) => renderHeaderField(f as any))}</div>}
                  </div>
                </>
              ) : (
                <>
              {/* Article image — dominant focal point, mockup-style */}
              <div className="overflow-hidden rounded-[var(--radius-card)] border-2 border-foreground/20 bg-white shadow-[var(--shadow-md)]">
                <div className="flex items-center justify-between border-b-2 border-foreground/15 bg-slate-50 px-2.5 py-1.5">
                  <span className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-700">
                    <Info className="h-3 w-3" />
                    Article Image
                  </span>
                  <Badge variant="success" className="text-[9px]">1 / 1</Badge>
                </div>
                <div className="group relative aspect-square w-full bg-gradient-to-br from-slate-50 to-slate-100">
                  {imgUrl ? (
                    <>
                      <img
                        src={imgUrl}
                        alt=""
                        className="block h-full w-full cursor-zoom-in object-contain p-3 transition-transform duration-300 ease-out group-hover:scale-[1.02]"
                        onError={handleImgError}
                        onClick={() => setImgModalOpen(true)}
                      />
                      <Button
                        size="icon"
                        variant="outline"
                        className="absolute right-2 top-2 h-8 w-8 bg-white/90 opacity-0 shadow-[var(--shadow-md)] backdrop-blur transition-opacity duration-200 group-hover:opacity-100"
                        onClick={() => setImgModalOpen(true)}
                        aria-label="Expand image"
                      >
                        <Maximize2 />
                      </Button>
                    </>
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-xs text-muted-foreground">
                      No Image
                    </div>
                  )}
                </div>
              </div>

              {/* Article information */}
              <div className="overflow-hidden rounded-lg border-2 border-foreground/20 bg-white shadow-[var(--shadow-sm)]">
                <div className="border-b-2 border-foreground/15 bg-slate-50 px-2 py-1">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-700">
                    Article Information
                  </span>
                </div>
                <div className="space-y-0.5 px-2 py-1 text-[10.5px] font-medium">
                  {/* Hidden on every FG Articles page (New, Old, Rejected, Created, Failed) */}
                  {!!allowGroups && (
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-semibold text-muted-foreground">Article ID</span>
                      <span className="truncate text-right font-bold text-foreground">
                        {item.sapArticleId || item.articleNumber || '—'}
                      </span>
                    </div>
                  )}
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-muted-foreground">Category</span>
                    <span className="truncate text-right text-[11px] font-semibold text-foreground">
                      {[formatDivisionLabel(item.division), item.subDivision, effectiveMajCat]
                        .filter(Boolean)
                        .join(' › ') || '—'}
                    </span>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-muted-foreground">AI Confidence</span>
                    <Badge variant="success">{aiConfidence}%</Badge>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-muted-foreground">Image Quality</span>
                    <span className={`font-bold ${qualityColor(imageQualityLevel)}`}>{imageQualityLevel}</span>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-muted-foreground">Product Clarity</span>
                    <span className={`font-bold ${qualityColor(productClarityLevel)}`}>{productClarityLevel}</span>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-muted-foreground">Attribute Match</span>
                    <span className={`font-bold ${qualityColor(attrMatchLevel)}`}>
                      {attrMatchLevel} ({filledAttrCount}/{visibleAttrs.length})
                    </span>
                  </div>
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold text-muted-foreground">{pathType === 'created' ? 'Last Updated' : 'Created'}</span>
                    <span className="text-[11px] font-semibold text-foreground">
                      {(pathType === 'created' ? item.updatedAt : item.createdAt) || item.updatedAt || item.createdAt
                        ? new Date(((pathType === 'created' ? item.updatedAt : item.createdAt) || item.updatedAt || item.createdAt) as string).toLocaleString('en-IN', {
                            day: 'numeric',
                            month: 'short',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })
                        : '—'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Reference & Vendor — 7 editable fields stacked */}
              <div className="overflow-hidden rounded-lg border-2 border-foreground/20 bg-white shadow-[var(--shadow-sm)]">
                <div className="border-b-2 border-foreground/15 bg-slate-50 px-2 py-1">
                  <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-700">
                    Reference &amp; Vendor
                  </span>
                </div>
                <div>{HEADER_FIELDS.map((f) => renderHeaderField(f as any))}</div>
              </div>
                </>
              )}
              </div>
            </aside>

            {/* ─── RIGHT: Attribute groups + BOM + Fabric/Body + Proceed FG ─── */}
            <section className="flex min-w-0 flex-col">
              <div className="mb-1.5 flex shrink-0 items-center justify-between">
                <h3 className="flex items-center gap-1.5 text-[13px] font-bold text-slate-700">
                  <Sparkles className="h-3.5 w-3.5 text-[#FF6F61]" />
                  GARMENT ATTRIBUTES ({visibleAttrs.length})
                  {/* Legend popover */}
                  <Popover>
                    <PopoverTrigger asChild>
                      <button
                        type="button"
                        className="ml-1 inline-flex h-5 w-5 items-center justify-center rounded-full border border-slate-300 text-[10px] font-bold text-slate-500 hover:bg-slate-50"
                        aria-label="Legend"
                      >
                        ?
                      </button>
                    </PopoverTrigger>
                    <PopoverContent className="w-56 p-3">
                      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                        Legend
                      </div>
                      <div className="space-y-1.5 text-xs">
                        <div className="flex items-center gap-2">
                          <span className="inline-block h-3 w-3 rounded border border-slate-400 bg-slate-200" />
                          AI Predicted
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="inline-block h-3 w-3 rounded border border-emerald-300 bg-emerald-100" />
                          User Modified
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="inline-block h-3 w-3 rounded border border-amber-300 bg-amber-50" />
                          Required (Empty)
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-base leading-none text-red-500">*</span>
                          Mandatory Field
                        </div>
                      </div>
                    </PopoverContent>
                  </Popover>
                </h3>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setAllCollapsed((c) => !c);
                    setCollapsedGroups(new Set());
                  }}
                  className="h-7 text-xs"
                >
                  {allCollapsed ? <ChevronDown /> : <ChevronUp />}
                  {allCollapsed ? 'Expand All' : 'Collapse All'}
                </Button>
              </div>

              {/* ── Group filter tabs (FG articles only) ── */}
              {!allowGroups && (() => {
                const TAB_DEFS = [
                  { key: 'FAB',      label: 'FAB',        style: GROUP_HEADER_STYLE['FAB'] },
                  { key: 'BODY',     label: 'BODY',       style: GROUP_HEADER_STYLE['BODY'] },
                  { key: 'VA ACC.',  label: 'B TRIM',     style: GROUP_HEADER_STYLE['VA ACC.'] },
                  { key: 'VA PRCS',  label: 'V. ADD',     style: GROUP_HEADER_STYLE['VA PRCS'] },
                  // BUSINESS attrs are merged into the BOM card (OTH GRID-1) for FG articles.
                  { key: 'PKG',      label: 'PKG COST',   style: CARD_THEME },
                  // OTH GRID-1 is always last — matches its card (order-last).
                  { key: 'BOM',      label: 'OTH GRID-1', style: CARD_THEME },
                ];
                return (
                  <div className="mb-2 flex flex-wrap gap-1.5">
                    {TAB_DEFS.map(({ key, label, style }) => {
                      const active = selectedGroupKeys.has(key);
                      return (
                        <button
                          key={key}
                          type="button"
                          onClick={() => toggleGroupTab(key)}
                          className="rounded-full border-2 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider transition-all"
                          style={active
                            ? { background: style.bg, color: style.fg, borderColor: style.bg }
                            : { background: 'transparent', color: '#64748b', borderColor: '#cbd5e1' }
                          }
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                );
              })()}

              {visibleAttrs.length > 0 ? (
                <div className={`grid auto-rows-min items-start gap-3 ${
                  allowGroups
                    ? 'grid-cols-1'
                    : (() => {
                        // FG: never more than 2 columns. Switching to 3 when a 5th card (V. ADD /
                        // PKG COST) was turned on squeezed FAB and BODY to a third of the width.
                        const visibleCount = visibleGroups.length + (showBomCard ? 1 : 0) + (showPkgCard ? 1 : 0);
                        return visibleCount <= 1 ? 'grid-cols-1' : 'grid-cols-2';
                      })()
                }`}>
                  {visibleGroups.map((g) => {
                    const style = GROUP_HEADER_STYLE[g.group] ?? CARD_THEME;
                    const collapsed = isGroupCollapsed(g.group);
                    // FG articles: B TRIM and V. ADD render as costing grids.
                    const gridCfg = COSTING_GRID_CONFIGS[g.group];
                    if (gridCfg && !allowGroups) {
                      const groupAttrs = groupMap[g.group].attrs;
                      return (
                        <CostingGridCard
                          key={g.group}
                          config={gridCfg.config}
                          icon={GROUP_ICONS[g.group]}
                          style={style}
                          collapsed={collapsed}
                          onToggleCollapse={() => toggleGroupCollapse(g.group)}
                          attrs={groupAttrs}
                          getValue={getValue}
                          onSave={handleSave}
                          isFieldLocked={isFieldLocked}
                          locked={isLocked}
                          extraRows={groupAttrs
                            .filter((a) => !gridCfg.fields.has(a.field) && !FG_CARD_HIDDEN_SCHEMA_KEYS.has(a.schemaKey))
                            .map((a) => renderAttributeRow(a, false, true))}
                          loadSavedRecord={loadFreshItem}
                          draftId={isModifyMode ? undefined : item.id}
                          articleId={item.id}
                          onSaveTab={(updates) => {
                            setLocalValues((prev) => ({ ...prev, ...updates }));
                            if (isModifyMode) setPendingChanges((prev) => ({ ...prev, ...updates }));
                            else return onSave({ ...item, ...updates } as any, updates, { throwOnError: true });
                          }}
                        />
                      );
                    }
                    return (
                      <div
                        key={g.group}
                        className="overflow-hidden rounded-lg border-2 bg-white shadow-[var(--shadow-sm)]"
                        style={{ borderColor: style.border }}
                      >
                        <button
                          type="button"
                          onClick={() => toggleGroupCollapse(g.group)}
                          className={cn('flex w-full items-center justify-between border-b-2 transition-colors hover:brightness-95', !allowGroups && (g.group === 'FAB' || g.group === 'BODY') ? 'px-3 py-2' : 'px-2 py-1.5')}
                          style={{ background: style.bg, borderColor: style.bg }}
                        >
                          <span
                            className={cn('flex items-center font-bold uppercase tracking-wider', !allowGroups && (g.group === 'FAB' || g.group === 'BODY') ? 'gap-1.5 text-[13.5px] [&_svg]:h-4 [&_svg]:w-4' : 'gap-1 text-[10px]')}
                            style={{ color: style.fg }}
                          >
                            {GROUP_ICONS[g.group]}
                            {GROUP_LABELS[g.group] ?? g.group}
                          </span>
                          {collapsed ? (
                            <ChevronDown className="h-3 w-3" style={{ color: style.fg }} />
                          ) : (
                            <ChevronUp className="h-3 w-3" style={{ color: style.fg }} />
                          )}
                        </button>
                        {!collapsed && (
                          <div className={cn('space-y-0', !allowGroups && (g.group === 'FAB' || g.group === 'BODY') ? 'p-0' : 'p-1')}>
                            {!allowGroups && (g.group === 'FAB' || g.group === 'BODY') && (
                              <div className="flex items-center gap-3 border-b border-slate-200 bg-slate-50 px-3 py-2 text-[12.5px] font-bold uppercase tracking-[0.07em] text-slate-500 dark:border-slate-700 dark:bg-slate-800/60">
                                <span className="w-7 shrink-0" />
                                <span className="flex-1 basis-0">Attribute</span>
                                <span className="w-[110px] shrink-0 text-center">AI result</span>
                                <span className="flex-1 basis-0 text-right">Value</span>
                              </div>
                            )}
                            {groupMap[g.group].attrs.map((attr) => renderAttributeRow(attr, !allowGroups && (g.group === 'FAB' || g.group === 'BODY')))}

                            {/* Costing Type, CMP Cost, Basic Trim Cost, CMTP Cost — Body Article only,
                                appended after the 17 Body & Construction attribute rows. */}
                            {g.group === 'BODY' && allowGroups?.includes('BODY') &&
                              (() => {
                                const COSTING_FIELDS: { field: string; label: string; isDropdown?: boolean }[] = [
                                  { field: 'cmpCost',      label: 'CMP COST' },
                                  { field: 'cmtpCost',     label: 'CMTP COST' },
                                ];
                                return COSTING_FIELDS.map(({ field, label, isDropdown }) => {
                                  _attrCounter += 1;
                                  const num = _attrCounter;
                                  const displayVal = localValues[field] !== undefined ? localValues[field] : (item as any)[field];
                                  const isEffectivelyEmpty = !displayVal || String(displayVal).trim() === '';
                                  const isEditingThis = editingField === `costing_${field}`;
                                  const fieldLocked = isFieldLocked(field);
                                  return (
                                    <div
                                      key={field}
                                      className="group flex items-center gap-1.5 rounded px-1 py-0.5 transition-colors hover:bg-muted/40"
                                      style={{ cursor: fieldLocked ? 'default' : 'pointer' }}
                                      onClick={() => {
                                        if (!fieldLocked && !isEditingThis) setEditingField(`costing_${field}`);
                                      }}
                                    >
                                      <span className="w-4 shrink-0 text-right text-[10px] font-bold tabular-nums text-muted-foreground">{num}.</span>
                                      <span className="flex-1 truncate text-[10.5px] font-semibold leading-snug text-foreground/80">
                                        {label}
                                      </span>
                                      <div className="w-[110px] shrink-0">
                                        {isDropdown ? (
                                          <Popover
                                            open={isEditingThis}
                                            onOpenChange={(o) => { if (!o) setEditingField(null); }}
                                          >
                                            <PopoverAnchor asChild>
                                              <span
                                                className="flex items-center justify-end gap-1 text-right text-[11px]"
                                                style={{
                                                  color: isEffectivelyEmpty ? '#9ca3af' : '#111827',
                                                  fontStyle: isEffectivelyEmpty ? 'italic' : 'normal',
                                                  fontWeight: 600,
                                                }}
                                              >
                                                <span className="truncate">
                                                  {isEffectivelyEmpty ? (fieldLocked ? '—' : 'Click') : String(displayVal)}
                                                </span>
                                                <ChevronDown className="h-3 w-3 shrink-0 opacity-40" />
                                              </span>
                                            </PopoverAnchor>
                                            {isEditingThis && (
                                              <PopoverContent
                                                className="w-36 p-0"
                                                align="end"
                                                onClick={(e) => e.stopPropagation()}
                                              >
                                                {!isEffectivelyEmpty && (
                                                  <button
                                                    type="button"
                                                    onClick={() => { handleSave(field, null); setEditingField(null); }}
                                                    className={`flex w-full items-center gap-1.5 border-b px-3 py-1.5 text-left ${allowGroups ? 'text-[11px]' : 'text-[13px]'} font-medium text-red-600 hover:bg-red-50`}
                                                  >
                                                    <X className="h-3 w-3 shrink-0" />
                                                    Clear selection
                                                  </button>
                                                )}
                                                <div className="py-1">
                                                  {['Rough', 'Precise'].map((opt) => (
                                                    <button
                                                      key={opt}
                                                      type="button"
                                                      onClick={() => { handleSave(field, opt); setEditingField(null); }}
                                                      className={cn(
                                                        `flex w-full px-3 py-1.5 text-left ${allowGroups ? 'text-[11px]' : 'text-[13px]'} hover:bg-accent hover:text-accent-foreground`,
                                                        String(displayVal) === opt && 'bg-accent/60',
                                                      )}
                                                    >
                                                      <span className="font-medium">{opt}</span>
                                                    </button>
                                                  ))}
                                                </div>
                                              </PopoverContent>
                                            )}
                                          </Popover>
                                        ) : isEditingThis ? (
                                          <Input
                                            autoFocus
                                            defaultValue={isEffectivelyEmpty ? '' : String(displayVal)}
                                            className="h-6 px-1 text-[11px]"
                                            onKeyDown={(e) =>
                                              e.key === 'Enter' && handleSave(field, (e.target as HTMLInputElement).value || null)
                                            }
                                            onBlur={(e) => handleSave(field, e.target.value || null)}
                                          />
                                        ) : (
                                          <span
                                            className="block truncate text-right text-[11px]"
                                            style={{
                                              color: isEffectivelyEmpty ? '#9ca3af' : '#111827',
                                              fontStyle: isEffectivelyEmpty ? 'italic' : 'normal',
                                              fontWeight: 600,
                                            }}
                                          >
                                            {isEffectivelyEmpty ? (fieldLocked ? '—' : 'Click') : String(displayVal)}
                                          </span>
                                        )}
                                      </div>
                                    </div>
                                  );
                                });
                              })()}

                            {/* FAB: fabric article number + description + button */}
                            {g.group === 'FAB' &&
                              (() => {
                                const renderField = (
                                  field: string,
                                  label: string,
                                  autoFillFn?: () => void,
                                  maxLen?: number,
                                ) => {
                                  const displayVal =
                                    localValues[field] !== undefined ? localValues[field] : (item as any)[field];
                                  const isEditingThis = editingField === `bot_${field}`;
                                  const saveVal = (raw: string | null) => {
                                    const v = raw || null;
                                    handleSave(field, maxLen && v ? v.slice(0, maxLen) : v);
                                  };
                                  return (
                                    <div
                                      key={field}
                                      className="mt-1 border-t border-border bg-muted/30 px-2 py-1.5"
                                      style={{ cursor: isLocked ? 'default' : 'pointer' }}
                                      onClick={() => {
                                        if (!isLocked && !isEditingThis) setEditingField(`bot_${field}`);
                                      }}
                                    >
                                      <div className="mb-0.5 flex items-center justify-between gap-1">
                                        <span className={cn('font-semibold uppercase tracking-wider text-muted-foreground', !allowGroups ? 'text-[11px]' : 'text-[9px]')}>
                                          {label}
                                        </span>
                                        {autoFillFn && !isLocked && (
                                          <button
                                            type="button"
                                            className="text-[9px] text-slate-700 underline hover:text-[#FF6F61]"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              autoFillFn();
                                            }}
                                          >
                                            Auto-fill
                                          </button>
                                        )}
                                      </div>
                                      {isEditingThis ? (
                                        <Input
                                          autoFocus
                                          defaultValue={displayVal || ''}
                                          maxLength={maxLen}
                                          className="h-6 px-1 text-[11px]"
                                          onKeyDown={(e) =>
                                            e.key === 'Enter' && saveVal((e.target as HTMLInputElement).value)
                                          }
                                          onBlur={(e) => saveVal(e.target.value)}
                                        />
                                      ) : (
                                        <div
                                          className={cn('truncate', !allowGroups ? 'text-[14px] font-semibold' : 'text-[11px]')}
                                          style={{ color: displayVal ? '#111827' : '#9ca3af' }}
                                        >
                                          {displayVal || (isLocked ? '—' : 'Click to fill')}
                                        </div>
                                      )}
                                    </div>
                                  );
                                };
                                const fabAutoFill = () => {
                                  const getVal = (field: string) => {
                                    const v = localValues[field] !== undefined ? localValues[field] : (item as any)[field];
                                    return v ? String(v).trim() : null;
                                  };
                                  const desc = buildFabricArticleDesc(getVal, getVal('fabDiv'));
                                  if (desc) handleSave('fabricArticleDescription', desc);
                                };
                                const isFabNoEditing = editingField === 'bot_fabricArticleNumber';
                                const fabNoDisplayVal =
                                  localValues['fabricArticleNumber'] !== undefined
                                    ? localValues['fabricArticleNumber']
                                    : (item as any)['fabricArticleNumber'];
                                // Picking a fabric article (FABRIC ARTICLE NO. or DESC search) fills number / desc
                                // AND the FAB grid (M_FAB_DIV, M_YARN, …) from that fabric article. All fields are
                                // included (even null) so old values are cleared when the fabric article has none.
                                // AUTO-BGT = its rate; M_FAB_VDR = NOMINATED → the rate also overwrites ACT-V2.
                                // DESC fills the FAB grid too since 2026-12-01 (user) — before, only NO. did.
                                const fabPickUpdates = (r: (typeof fabNoResults)[number] | (typeof fabDescResults)[number]) => {
                                  const gridUpdates: Record<string, string | null> = {
                                    fabricArticleNumber:      r.fabricArticleNumber,
                                    fabricArticleDescription: r.fabricArticleDescription,
                                    fabDiv:                   r.mFabDiv,
                                    yarn1:                    r.mYarn,
                                    mainMvgr:                 r.mFabMainMvgr1,
                                    fabricMainMvgr:           r.mFabMainMvgr2,
                                    fConstruction:            r.mConstruction,
                                    fOunce:                   r.mOunz,
                                    fWidth:                   r.mWidth,
                                    weave:                    r.mWeave01,
                                    mFab2:                    r.mWeave02,
                                    fCount:                   r.mCount,
                                    composition:              r.mComposition,
                                    finish:                   r.mFinish,
                                    gsm:                      r.mGsm,
                                    lycra:                    r.mLycra,
                                  };
                                  if (r.fabricRate != null) gridUpdates.autoBgt = String(r.fabricRate);
                                  if (isFabVdrNominated && r.fabricRate != null) gridUpdates.roughV2 = String(r.fabricRate);
                                  return gridUpdates;
                                };
                                // Apply a fabric article to the card (number, desc + whole FAB grid) in one save.
                                const applyFabPick = (r: (typeof fabNoResults)[number]) => {
                                  const gridUpdates = fabPickUpdates(r);
                                  setLocalValues((prev) => ({ ...prev, ...gridUpdates }));
                                  setEditingField(null);
                                  setFabNoResults([]);
                                  if (isModifyMode) {
                                    setPendingChanges((prev) => ({ ...prev, ...gridUpdates }));
                                  } else {
                                    onSave({ ...item, ...gridUpdates } as any, gridUpdates);
                                  }
                                };
                                // Typed FABRIC ARTICLE NO. + Enter (2026-12-17): fill the whole grid from that exact
                                // fabric article (any fabric list), same as picking it; unknown number → number only.
                                const applyTypedFabNo = (typed: string) => {
                                  const no = typed.trim();
                                  if (!no) return;
                                  setEditingField(null);
                                  setFabNoResults([]);
                                  const listed = fabNoResults.find((x) => String(x.fabricArticleNumber ?? '').trim() === no);
                                  if (listed) { applyFabPick(listed); return; }
                                  const token = localStorage.getItem('authToken');
                                  const params = new URLSearchParams({ q: no, exactNo: '1' });
                                  if (fabVdrVal) params.set('fabVdr', fabVdrVal);
                                  fetch(`${APP_CONFIG.api.baseURL}/approver/fabric-article-data/search?${params.toString()}`, {
                                    headers: { Authorization: `Bearer ${token}` },
                                  })
                                    .then((res) => (res.ok ? res.json() : { results: [] }))
                                    .then((d) => {
                                      const hit = (d.results ?? [])[0];
                                      if (hit) {
                                        applyFabPick(hit);
                                        message.success(`Fabric article ${no}: FAB grid filled`);
                                      } else {
                                        handleSave('fabricArticleNumber', no);
                                        message.warning(`Fabric article ${no} not found (approved) — only the number was saved`);
                                      }
                                    })
                                    .catch(() => {
                                      handleSave('fabricArticleNumber', no);
                                      message.warning('Could not look up the fabric article — only the number was saved');
                                    });
                                };

                                return (
                                  <>
                                    {/* FABRIC ARTICLE NO. — search dropdown from fabric_article_data */}
                                    <div
                                      key="fabricArticleNumber"
                                      className="border-t border-border bg-slate-50 px-3 py-2 dark:bg-slate-800/40"
                                      style={{ cursor: isLocked ? 'default' : 'pointer' }}
                                      onClick={() => {
                                        if (!isLocked && !isFabNoEditing) {
                                          setEditingField('bot_fabricArticleNumber');
                                          setFabNoQuery(fabNoDisplayVal || '');
                                          setFabNoResults([]);
                                        }
                                      }}
                                    >
                                      <div className="mb-0.5 flex items-center justify-between gap-1">
                                        <span className={cn('font-semibold uppercase tracking-wider text-muted-foreground', !allowGroups ? 'text-[11.5px]' : 'text-[9px]')}>
                                          FABRIC ARTICLE NO.
                                        </span>
                                      </div>
                                      {isFabNoEditing ? (
                                        <div className="relative" onClick={(e) => e.stopPropagation()}>
                                          {/* List is portalled (Popover) so the card can't clip it; the input's
                                              onBlur still closes it. */}
                                          <Popover open>
                                          <PopoverAnchor asChild>
                                          <Input
                                            autoFocus
                                            value={fabNoQuery}
                                            placeholder="Search or type fabric article no + Enter"
                                            className="h-6 px-1 text-[11px]"
                                            onChange={(e) => {
                                              const q = e.target.value;
                                              setFabNoQuery(q);
                                              if (!q.trim()) { setFabNoResults([]); return; }
                                              setFabNoLoading(true);
                                              const token = localStorage.getItem('authToken');
                                              fetch(
                                                `${APP_CONFIG.api.baseURL}/approver/fabric-article-data/search?q=${encodeURIComponent(q)}${fabVdrParam}`,
                                                { headers: { Authorization: `Bearer ${token}` } },
                                              )
                                                .then((r) => r.json())
                                                .then((d) => setFabNoResults(d.results ?? []))
                                                .catch(() => setFabNoResults([]))
                                                .finally(() => setFabNoLoading(false));
                                            }}
                                            onBlur={() => {
                                              setTimeout(() => {
                                                setEditingField(null);
                                                setFabNoResults([]);
                                              }, 150);
                                            }}
                                            onKeyDown={(e) => {
                                              if (e.key === 'Escape') {
                                                setEditingField(null);
                                                setFabNoResults([]);
                                              }
                                              if (e.key === 'Enter' && fabNoQuery.trim()) {
                                                applyTypedFabNo(fabNoQuery);
                                              }
                                            }}
                                          />
                                          </PopoverAnchor>
                                          {(fabNoResults.length > 0 || fabNoLoading) && (
                                            <PopoverContent
                                              align="start"
                                              sideOffset={2}
                                              className="w-[var(--radix-popover-trigger-width)] min-w-[260px] p-0"
                                              onOpenAutoFocus={(e) => e.preventDefault()}
                                              onCloseAutoFocus={(e) => e.preventDefault()}
                                              onClick={(e) => e.stopPropagation()}
                                            >
                                            <div
                                              className="max-h-60 overflow-y-auto overscroll-contain py-1"
                                              // Keep focus in the input so clicking the scrollbar doesn't close the list.
                                              onMouseDown={(e) => e.preventDefault()}
                                            >
                                              {fabNoLoading ? (
                                                <div className="px-3 py-2 text-[11px] text-muted-foreground">Searching…</div>
                                              ) : (
                                                fabNoResults.map((r) => (
                                                  <button
                                                    key={r.fabricArticleNumber}
                                                    type="button"
                                                    className="flex w-full flex-col gap-0.5 px-3 py-1.5 text-left hover:bg-[#FF6F61]/10"
                                                    onMouseDown={(e) => {
                                                      e.preventDefault();
                                                      applyFabPick(r);
                                                    }}
                                                  >
                                                    <span className="text-[11px] font-medium text-gray-900">{r.fabricArticleNumber}</span>
                                                    {r.fabricArticleDescription && (
                                                      <span className="truncate text-[10px] text-muted-foreground">{r.fabricArticleDescription}</span>
                                                    )}
                                                  </button>
                                                ))
                                              )}
                                            </div>
                                            </PopoverContent>
                                          )}
                                          </Popover>
                                        </div>
                                      ) : (
                                        <div
                                          className={cn('truncate', !allowGroups ? 'text-[15px] font-semibold' : 'text-[11px]')}
                                          style={{
                                            color: fabNoDisplayVal ? '#111827' : '#9ca3af',
                                            fontWeight: 600,
                                          }}
                                        >
                                          {fabNoDisplayVal || '—'}
                                        </div>
                                      )}
                                    </div>
                                    {/* FABRIC ARTICLE DESC — search dropdown from fabric_article_data (no category filter) */}
                                    {(() => {
                                      const isFabDescEditing = editingField === 'bot_fabricArticleDescription';
                                      const fabDescDisplayVal =
                                        localValues['fabricArticleDescription'] !== undefined
                                          ? localValues['fabricArticleDescription']
                                          : (item as any)['fabricArticleDescription'];
                                      const runFabDescSearch = (q: string, withAttrFallback = false) => {
                                        if (!q.trim()) { setFabDescResults([]); setFabDescSearched(false); return; }
                                        setFabDescLoading(true);
                                        setFabDescSearched(false);
                                        const token = localStorage.getItem('authToken');
                                        const getVal = (key: string) =>
                                          (localValues[key] !== undefined ? localValues[key] : (item as any)[key]) ?? '';
                                        const params: Record<string, string> = { q };
                                        if (fabVdrVal) params.fabVdr = fabVdrVal;
                                        if (withAttrFallback) {
                                          params.mFabDiv       = getVal('fabDiv');
                                          params.mYarn         = getVal('yarn1');
                                          params.mFabMainMvgr1 = getVal('mainMvgr');
                                          params.mConstruction = getVal('fConstruction');
                                          params.mWidth        = getVal('fWidth');
                                          params.mWeave01      = getVal('weave');
                                          params.mComposition  = getVal('composition');
                                          params.mLycra        = getVal('lycra');
                                        }
                                        fetch(
                                          `${APP_CONFIG.api.baseURL}/approver/fabric-article-data/search?${new URLSearchParams(params).toString()}`,
                                          { headers: { Authorization: `Bearer ${token}` } },
                                        )
                                          .then((r) => r.json())
                                          .then((d) => {
                                            const hits = d.results ?? [];
                                            setFabDescResults(hits);
                                            setFabDescSearched(true);
                                            // Attribute fallback: desc had no match but rate resolved → auto-fill AUTO-BGT and close
                                            if (hits.length === 0 && d.attributeFallbackRate != null) {
                                              const rateStr = String(d.attributeFallbackRate);
                                              setLocalValues((prev) => ({ ...prev, autoBgt: rateStr }));
                                              setEditingField(null);
                                              setFabDescResults([]);
                                              setFabDescSearched(false);
                                              if (isModifyMode) {
                                                setPendingChanges((prev) => ({ ...prev, autoBgt: rateStr }));
                                              } else {
                                                onSave({ ...item, autoBgt: rateStr } as any, { autoBgt: rateStr });
                                              }
                                            }
                                          })
                                          .catch(() => { setFabDescResults([]); setFabDescSearched(true); })
                                          .finally(() => setFabDescLoading(false));
                                      };
                                      // On open: rows whose columns exactly equal every FAB row shown on the card —
                                      // an empty card value only matches an empty column; rows hidden for this
                                      // major category are not compared. Returns false when the card has no values yet.
                                      const runFabAttrSearch = () => {
                                        const getVal = (key: string) =>
                                          String((localValues[key] !== undefined ? localValues[key] : (item as any)[key]) ?? '').trim();
                                        const ATTR_PARAMS: [string, string][] = [
                                          ['mFabDiv', 'fabDiv'], ['mYarn', 'yarn1'], ['mFabMainMvgr1', 'mainMvgr'],
                                          ['mFabMainMvgr2', 'fabricMainMvgr'], ['mConstruction', 'fConstruction'], ['mOunz', 'fOunce'],
                                          ['mWidth', 'fWidth'], ['mWeave01', 'weave'], ['mWeave02', 'mFab2'], ['mCount', 'fCount'],
                                          ['mComposition', 'composition'], ['mFinish', 'finish'], ['mGsm', 'gsm'], ['mLycra', 'lycra'],
                                        ];
                                        const shownFields = new Set((groupMap['FAB']?.attrs ?? []).map((a) => a.field));
                                        const params: Record<string, string> = { byAttrs: '1' };
                                        for (const [param, field] of ATTR_PARAMS) {
                                          if (shownFields.has(field)) params[param] = getVal(field);
                                        }
                                        if (!Object.entries(params).some(([k, v]) => k !== 'byAttrs' && v)) return false;
                                        if (fabVdrVal) params.fabVdr = fabVdrVal;
                                        setFabDescLoading(true);
                                        setFabDescSearched(false);
                                        fetch(
                                          `${APP_CONFIG.api.baseURL}/approver/fabric-article-data/search?${new URLSearchParams(params).toString()}`,
                                          { headers: { Authorization: `Bearer ${localStorage.getItem('authToken')}` } },
                                        )
                                          .then((r) => r.json())
                                          .then((d) => { setFabDescResults(d.results ?? []); setFabDescSearched(true); })
                                          .catch(() => { setFabDescResults([]); setFabDescSearched(true); })
                                          .finally(() => setFabDescLoading(false));
                                        return true;
                                      };
                                      return (
                                        <div
                                          key="fabricArticleDescription"
                                          className="border-t border-border bg-slate-50 px-3 py-2 dark:bg-slate-800/40"
                                          style={{ cursor: isLocked ? 'default' : 'pointer' }}
                                          onClick={() => {
                                            if (!isLocked && !isFabDescEditing) {
                                              setEditingField('bot_fabricArticleDescription');
                                              setFabDescQuery(fabDescDisplayVal || '');
                                              setFabDescSearched(false);
                                              // Card values first (exact match); else fall back to the text.
                                              if (runFabAttrSearch()) return;
                                              if (fabDescDisplayVal) runFabDescSearch(fabDescDisplayVal);
                                              else setFabDescResults([]);
                                            }
                                          }}
                                        >
                                          <div className="mb-0.5 flex items-center justify-between gap-1">
                                            <span className={cn('font-semibold uppercase tracking-wider text-muted-foreground', !allowGroups ? 'text-[11.5px]' : 'text-[9px]')}>
                                              FABRIC ARTICLE DESC
                                            </span>
                                            {!isFabDescEditing && !isLocked && (
                                              <button
                                                type="button"
                                                className="text-[9px] text-slate-700 underline hover:text-[#FF6F61]"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  fabAutoFill();
                                                }}
                                              >
                                                Auto-fill
                                              </button>
                                            )}
                                          </div>
                                          {isFabDescEditing ? (
                                            <Popover
                                              open
                                              onOpenChange={(o) => {
                                                if (!o) {
                                                  setEditingField(null);
                                                  setFabDescResults([]);
                                                  setFabDescSearched(false);
                                                }
                                              }}
                                            >
                                              <PopoverAnchor asChild>
                                                <Input
                                                  autoFocus
                                                  value={fabDescQuery}
                                                  placeholder="Search fabric article desc…"
                                                  className="h-6 px-1 text-[11px]"
                                                  onClick={(e) => e.stopPropagation()}
                                                  onChange={(e) => {
                                                    const q = e.target.value;
                                                    setFabDescQuery(q);
                                                    // Desc-only while typing; attribute fallback runs on Enter/blur
                                                    runFabDescSearch(q, false);
                                                  }}
                                                  onBlur={() => {
                                                    if (fabDescLoading) return;
                                                    const trimmed = fabDescQuery.trim();
                                                    if (!trimmed) { setEditingField(null); setFabDescResults([]); return; }
                                                    // If no desc results yet, try attribute fallback before closing
                                                    if (fabDescResults.length === 0) {
                                                      runFabDescSearch(trimmed, true);
                                                    } else {
                                                      setEditingField(null);
                                                      setFabDescResults([]);
                                                    }
                                                  }}
                                                  onKeyDown={(e) => {
                                                    if (e.key === 'Escape') {
                                                      setEditingField(null);
                                                      setFabDescResults([]);
                                                    }
                                                    if (e.key === 'Enter' && fabDescQuery.trim()) {
                                                      // Run with attribute fallback on explicit Enter
                                                      runFabDescSearch(fabDescQuery.trim(), true);
                                                    }
                                                  }}
                                                />
                                              </PopoverAnchor>
                                              {(fabDescResults.length > 0 || fabDescLoading || fabDescSearched) && (
                                                <PopoverContent
                                                  align="start"
                                                  sideOffset={2}
                                                  className="w-[260px] p-0"
                                                  onOpenAutoFocus={(e) => e.preventDefault()}
                                                  onClick={(e) => e.stopPropagation()}
                                                >
                                                  <div className="max-h-56 overflow-y-auto py-1">
                                                    {fabDescLoading ? (
                                                      <div className="px-3 py-2 text-[11px] text-muted-foreground">Searching…</div>
                                                    ) : fabDescResults.length === 0 ? (
                                                      <div className="px-3 py-2 text-[11px] text-muted-foreground">No Fabric Article found</div>
                                                    ) : (
                                                      fabDescResults.map((r, i) => (
                                                        <button
                                                          key={r.fabricArticleNumber + i}
                                                          type="button"
                                                          className="flex w-full flex-col gap-0.5 px-3 py-1.5 text-left hover:bg-[#FF6F61]/10"
                                                          onMouseDown={(e) => {
                                                            e.preventDefault();
                                                            // Same as FABRIC ARTICLE NO.: number / desc / AUTO-BGT AND the
                                                            // FAB attributes from the picked fabric article (2026-12-01).
                                                            const gridUpdates = fabPickUpdates(r);
                                                            setLocalValues((prev) => ({ ...prev, ...gridUpdates }));
                                                            setEditingField(null);
                                                            setFabDescResults([]);
                                                            setFabDescSearched(false);
                                                            if (isModifyMode) {
                                                              // Stage ALL fields atomically — bypasses handleSave so the
                                                              // FAB-field side-effect (clearing fabricArticleNumber) doesn't
                                                              // overwrite the number we just selected from the dropdown.
                                                              setPendingChanges((prev) => ({ ...prev, ...gridUpdates }));
                                                            } else {
                                                              onSave({ ...item, ...gridUpdates } as any, gridUpdates);
                                                            }
                                                          }}
                                                        >
                                                          <span className="text-[11px] font-medium text-gray-900">{r.fabricArticleDescription || '—'}</span>
                                                          {r.fabricArticleNumber && (
                                                            <span className="truncate text-[10px] text-muted-foreground">{r.fabricArticleNumber}</span>
                                                          )}
                                                        </button>
                                                      ))
                                                    )}
                                                  </div>
                                                </PopoverContent>
                                              )}
                                            </Popover>
                                          ) : (
                                            <div
                                              className={cn('truncate', !allowGroups ? 'text-[15px] font-semibold' : 'text-[11px]')}
                                              style={{ color: fabDescDisplayVal ? '#111827' : '#9ca3af' }}
                                            >
                                              {fabDescDisplayVal || (isLocked ? '—' : 'Click to fill')}
                                            </div>
                                          )}
                                        </div>
                                      );
                                    })()}
                                    {SHOW_CREATE_FABRIC_ARTICLE_BTN && (
                                    <div className="border-t border-border px-3 py-2">
                                      <Button
                                        size="sm"
                                        disabled={fabricCreating || isFabVdrNominated}
                                        title={isFabVdrNominated ? 'Not available for a NOMINATED fabric vendor' : undefined}
                                        onClick={() => {
                                          if (fabricCreating || isFabVdrNominated) return;
                                          const mergedItem = {
                                            ...item,
                                            ...Object.fromEntries(
                                              Object.entries(localValues).filter(([, v]) => v !== null && v !== undefined)
                                            ),
                                          } as ApproverItem;

                                          if (isModifyMode) {
                                            // Validate required fields against the merged (UI) values
                                            const missing: string[] = [];
                                            if (!mergedItem.fabricArticleDescription) missing.push('FABRIC ARTICLE DESC');
                                            if (!mergedItem.vendorFabricRate) missing.push('VENDOR COST');
                                            if (missing.length > 0) {
                                              message.error(`Fill mandatory fields before creating Fabric Article: ${missing.join(', ')}`);
                                              return;
                                            }
                                            // Open confirm dialog — actual creation runs on confirm
                                            setFabConfirmItem(mergedItem);
                                            return;
                                          }

                                          // Non-modify mode: use the standard parent flow (modal in parent)
                                          awaitingLinkRef.current.add('fabricArticleNumber');
                                          onCreateFabricArticle(mergedItem);
                                        }}
                                        className={CARD_ACTION_BTN}
                                      >
                                        <FileText />
                                        {fabricCreating ? 'Creating...' : 'Create Fabric Article'}
                                      </Button>
                                    </div>
                                    )}
                                  </>
                                );
                              })()}

                            {/* BODY: body article + description + button */}
                            {g.group === 'BODY' &&
                              (() => {
                                const bodyAutoFill = () => {
                                  const desc = buildBodyDescription(getFieldVal);
                                  if (desc) handleSave('bodyArticleDescription', desc);
                                };
                                const isBodyNoEditing = editingField === 'bot_bodyArticle';
                                const bodyNoDisplayVal =
                                  localValues['bodyArticle'] !== undefined ? localValues['bodyArticle'] : (item as any)['bodyArticle'];
                                const isBodyDescEditing = editingField === 'bot_bodyArticleDescription';
                                const bodyDescDisplayVal =
                                  localValues['bodyArticleDescription'] !== undefined
                                    ? localValues['bodyArticleDescription']
                                    : (item as any)['bodyArticleDescription'];
                                // Fires the search for both boxes below — pulled out so opening the DESC
                                // box can search immediately using whatever's already filled, instead of
                                // waiting for the user to type another character.
                                // Scoped to this article's own major category (shown as the last segment
                                // of "Category" under Article Information) so results never include body
                                // articles that belong to a different major category.
                                const runBodySearch = (q: string) => {
                                  if (!q.trim()) { setBodyNoResults([]); setBodyNoSearched(false); return; }
                                  setBodyNoLoading(true);
                                  setBodyNoSearched(false);
                                  const token = localStorage.getItem('authToken');
                                  const params = new URLSearchParams({ q });
                                  if (gridMajCat) params.set('majorCategory', gridMajCat);
                                  fetch(
                                    `${APP_CONFIG.api.baseURL}/approver/body-article-data/search?${params.toString()}`,
                                    { headers: { Authorization: `Bearer ${token}` } },
                                  )
                                    .then((r) => r.json())
                                    .then((d) => { setBodyNoResults(d.results ?? []); setBodyNoSearched(true); })
                                    .catch(() => { setBodyNoResults([]); setBodyNoSearched(true); })
                                    .finally(() => setBodyNoLoading(false));
                                };
                                // Smart search: queries precise_body_article_consumption filtered by active grid attributes.
                                // Fires immediately on box click — no text input. Only fills bodyArticle on apply.
                                const SMART_ATTR_PARAM_MAP: Record<string, string> = {
                                  collar:           'm_collar_type',
                                  collarStyle:      'm_collar_style',
                                  neckDetails:      'm_neck_style',
                                  neck:             'm_neck_type',
                                  placket:          'm_placket',
                                  fatherBelt:       'm_blt_type',
                                  childBelt:        'm_blt_style',
                                  sleeve:           'm_sleeves_main_style',
                                  sleeveFold:       'm_sleeve_fold',
                                  bottomFold:       'm_btm_fold',
                                  pocketType:       'm_pocket',
                                  noOfPocket:       'm_no_of_pocket',
                                  extraPocket:      'm_extra_pocket',
                                  fit:              'm_fit',
                                  pattern:          'body_style',
                                  length:           'm_length',
                                };
                                const runPreciseBodySearch = () => {
                                  setPreciseBodyLoading(true);
                                  setPreciseBodySearched(false);
                                  const token = localStorage.getItem('authToken');
                                  const params = new URLSearchParams();
                                  if (gridMajCat) params.set('majorCategory', gridMajCat);
                                  // An empty attribute is sent as '-' so it must also be empty on the match.
                                  Object.entries(SMART_ATTR_PARAM_MAP).forEach(([field, paramKey]) => {
                                    params.set(paramKey, getFieldVal(field) || '-');
                                  });
                                  fetch(
                                    `${APP_CONFIG.api.baseURL}/approver/precise-body-article/search?${params.toString()}`,
                                    { headers: { Authorization: `Bearer ${token}` } },
                                  )
                                    .then((r) => r.json())
                                    .then((d) => { setPreciseBodyResults(d.results ?? []); setPreciseBodySearched(true); })
                                    .catch(() => { setPreciseBodyResults([]); setPreciseBodySearched(true); })
                                    .finally(() => setPreciseBodyLoading(false));
                                };
                                // Picking a body article (NO. or DESC search) also fills the BODY attributes
                                // from that body article, and rebuilds BODY ARTICLE DESC from them (2026-12-01).
                                // Same rule as applyBodyArticleRow: an attribute the body article has no value
                                // for is cleared, so no stale FG value is left behind. M_SET is not in the table.
                                const buildPreciseBodyUpdates = (r: PreciseBodyRow): Record<string, string> => {
                                  const updates: Record<string, string> = { bodyArticle: r.microBodyArticleNumber || '' };
                                  if (r.attributes) {
                                    Object.entries(SMART_ATTR_PARAM_MAP).forEach(([field, col]) => {
                                      const v = r.attributes?.[col];
                                      const str = v != null ? String(v).trim() : '';
                                      updates[field] = /^-+$/.test(str) ? '' : str;
                                    });
                                    const desc = buildBodyDescription((field) => {
                                      const v = updates[field] !== undefined
                                        ? updates[field]
                                        : (localValues[field] !== undefined ? localValues[field] : (item as any)[field]);
                                      return v ? String(v).trim() : null;
                                    });
                                    updates.bodyArticleDescription = desc || r.macroBodyDescription || '';
                                  }
                                  return updates;
                                };
                                const applyPreciseBodyResult = (r: PreciseBodyRow) => {
                                  const updates = buildPreciseBodyUpdates(r);
                                  setLocalValues((prev) => ({ ...prev, ...updates }));
                                  setEditingField(null);
                                  setPreciseBodyResults([]);
                                  setPreciseBodySearched(false);
                                  if (r.microBodyArticleNumber) {
                                    cmpBgtFetchedRef.current = `${gridMajCat}|${r.microBodyArticleNumber}`;
                                    refreshCmpBgtFromBody(r.microBodyArticleNumber);
                                  }
                                  if (isModifyMode) {
                                    setPendingChanges((prev) => ({ ...prev, ...updates }));
                                  } else {
                                    onSave({ ...item, ...updates } as any, updates);
                                  }
                                };
                                // Smart search for NO. field — text search on micro_body_article_number in precise table.
                                const runPreciseBodyNoSearch = (q: string) => {
                                  if (!q.trim()) { setPreciseBodyNoResults([]); setPreciseBodyNoSearched(false); return; }
                                  setPreciseBodyNoLoading(true);
                                  setPreciseBodyNoSearched(false);
                                  const token = localStorage.getItem('authToken');
                                  const params = new URLSearchParams({ q });
                                  if (gridMajCat) params.set('majorCategory', gridMajCat);
                                  fetch(
                                    `${APP_CONFIG.api.baseURL}/approver/precise-body-article/search?${params.toString()}`,
                                    { headers: { Authorization: `Bearer ${token}` } },
                                  )
                                    .then((r) => r.json())
                                    .then((d) => { setPreciseBodyNoResults(d.results ?? []); setPreciseBodyNoSearched(true); })
                                    .catch(() => { setPreciseBodyNoResults([]); setPreciseBodyNoSearched(true); })
                                    .finally(() => setPreciseBodyNoLoading(false));
                                };
                                const applyPreciseBodyNoResult = (r: PreciseBodyRow) => {
                                  const updates = buildPreciseBodyUpdates(r);
                                  setLocalValues((prev) => ({ ...prev, ...updates }));
                                  setEditingField(null);
                                  setPreciseBodyNoResults([]);
                                  setPreciseBodyNoSearched(false);
                                  if (r.microBodyArticleNumber) {
                                    cmpBgtFetchedRef.current = `${gridMajCat}|${r.microBodyArticleNumber}`;
                                    refreshCmpBgtFromBody(r.microBodyArticleNumber);
                                  }
                                  if (isModifyMode) {
                                    setPendingChanges((prev) => ({ ...prev, ...updates }));
                                  } else {
                                    onSave({ ...item, ...updates } as any, updates);
                                  }
                                };
                                // Selecting a search result (by number or by description) fills every
                                // mapped field from that body_article_data row — shared by both search boxes below.
                                // BODY ARTICLE DESC is recomputed via buildBodyDescription from the fields
                                // this row just filled, rather than pasted verbatim from the row's own
                                // description — so it always ends up in the same canonical format as when
                                // each field is picked by hand (and stays a meaningful search key later).
                                const applyBodyArticleRow = (r: (typeof bodyNoResults)[number]) => {
                                  // Body attribute fields: always overwrite (even with null/empty) so that
                                  // fields absent in body_article_data don't inherit stale FG article values.
                                  const bodyAttrMap: Record<string, string | null | undefined> = {
                                    collar:        r.mCollarType,
                                    collarStyle:   r.mCollarStyle,
                                    neckDetails:   r.mNeckStyle,
                                    neck:          r.mNeckType,
                                    placket:       r.mPlacket,
                                    fatherBelt:    r.mBltType,
                                    childBelt:     r.mBltStyle,
                                    sleeve:        r.mSleevesMainStyle,
                                    sleeveFold:    r.mSleeveFold,
                                    mSet:          r.mSet,
                                    bottomFold:    r.mBtmFold,
                                    noOfPocket:    r.mNoOfPocket,
                                    pocketType:    r.mPocket,
                                    extraPocket:   r.mExtraPocket,
                                    fit:           r.mFit,
                                    pattern:       r.mBodyStyle,
                                    length:        r.mLength,
                                  };
                                  // BOM cost fields: only overwrite when the body article has a value.
                                  const bomMap: Record<string, string | number | null | undefined> = {
                                    width: r.width,
                                  };
                                  const gridUpdates: Record<string, string> = { bodyArticle: r.bodyArticleNumber || '' };
                                  // Always write body attributes — clear old values when body_article_data has null
                                  Object.entries(bodyAttrMap).forEach(([field, v]) => {
                                    const str = (v !== null && v !== undefined) ? String(v).trim() : '';
                                    gridUpdates[field] = str;
                                  });
                                  // BOM: only overwrite if non-empty
                                  Object.entries(bomMap).forEach(([field, v]) => {
                                    if (v !== null && v !== undefined && String(v).trim() !== '') {
                                      gridUpdates[field] = String(v).trim();
                                    }
                                  });
                                  const composedDesc = buildBodyDescription((field) => {
                                    const v = gridUpdates[field] !== undefined
                                      ? gridUpdates[field]
                                      : (localValues[field] !== undefined ? localValues[field] : (item as any)[field]);
                                    return v ? String(v).trim() : null;
                                  });
                                  gridUpdates.bodyArticleDescription = composedDesc || r.bodyArticleDescription || '';
                                  setLocalValues((prev) => ({ ...prev, ...gridUpdates }));
                                  setEditingField(null);
                                  setBodyNoResults([]);
                                  setBodyNoSearched(false);
                                  if (isModifyMode) {
                                    setPendingChanges((prev) => ({ ...prev, ...gridUpdates }));
                                  } else {
                                    onSave({ ...item, ...gridUpdates } as any, gridUpdates);
                                  }
                                };
                                return (
                                  <>
                                    {/* BODY ARTICLE NO. — Smart search (precise_body_article_consumption) */}
                                    <div
                                      key="bodyArticle"
                                      className="border-t border-border bg-slate-50 px-3 py-2 dark:bg-slate-800/40"
                                      style={{ cursor: isLocked ? 'default' : 'pointer' }}
                                      onClick={() => {
                                        if (!isLocked && !isBodyNoEditing) {
                                          setEditingField('bot_bodyArticle');
                                          setPreciseBodyNoQuery('');
                                          setPreciseBodyNoResults([]);
                                          setPreciseBodyNoSearched(false);
                                        }
                                      }}
                                    >
                                      <div className="mb-0.5 flex items-center justify-between gap-1">
                                        <span className={cn('font-semibold uppercase tracking-wider text-muted-foreground', !allowGroups ? 'text-[11.5px]' : 'text-[9px]')}>
                                          BODY ARTICLE NO.
                                        </span>
                                      </div>
                                      {isBodyNoEditing ? (
                                          /* ── Smart mode: text search from precise_body_article_consumption ── */
                                          <Popover
                                            open
                                            onOpenChange={(o) => {
                                              if (!o) {
                                                setEditingField(null);
                                                setPreciseBodyNoResults([]);
                                                setPreciseBodyNoSearched(false);
                                              }
                                            }}
                                          >
                                            <PopoverAnchor asChild>
                                              <Input
                                                autoFocus
                                                value={preciseBodyNoQuery}
                                                placeholder="Search precise article no…"
                                                className="h-6 px-1 text-[11px]"
                                                onClick={(e) => e.stopPropagation()}
                                                onChange={(e) => {
                                                  const q = e.target.value;
                                                  setPreciseBodyNoQuery(q);
                                                  runPreciseBodyNoSearch(q);
                                                }}
                                                onBlur={() => {
                                                  if (preciseBodyNoLoading || preciseBodyNoSearched) return;
                                                  setEditingField(null);
                                                  setPreciseBodyNoResults([]);
                                                }}
                                                onKeyDown={(e) => {
                                                  if (e.key === 'Escape') {
                                                    setEditingField(null);
                                                    setPreciseBodyNoResults([]);
                                                  }
                                                  if (e.key === 'Enter' && preciseBodyNoQuery.trim()) {
                                                    handleSave('bodyArticle', preciseBodyNoQuery.trim() || null);
                                                    setEditingField(null);
                                                    setPreciseBodyNoResults([]);
                                                  }
                                                }}
                                              />
                                            </PopoverAnchor>
                                            {(preciseBodyNoResults.length > 0 || preciseBodyNoLoading || preciseBodyNoSearched) && (
                                              <PopoverContent
                                                align="start"
                                                sideOffset={2}
                                                className="w-[280px] p-0"
                                                onOpenAutoFocus={(e) => e.preventDefault()}
                                                onClick={(e) => e.stopPropagation()}
                                              >
                                                <div className="border-b border-border bg-slate-50 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                                                  Smart match — fills article no. + body attributes
                                                </div>
                                                <div className="max-h-56 overflow-y-auto py-1">
                                                  {preciseBodyNoLoading ? (
                                                    <div className="px-3 py-2 text-[11px] text-muted-foreground">Searching…</div>
                                                  ) : preciseBodyNoResults.length === 0 ? (
                                                    <div className="px-3 py-2 text-[11px] text-muted-foreground">No match found</div>
                                                  ) : (
                                                    preciseBodyNoResults.map((r, i) => (
                                                      <button
                                                        key={r.microBodyArticleNumber ?? i}
                                                        type="button"
                                                        className="flex w-full flex-col gap-0.5 px-3 py-1.5 text-left hover:bg-slate-800/10"
                                                        onMouseDown={(e) => {
                                                          e.preventDefault();
                                                          applyPreciseBodyNoResult(r);
                                                        }}
                                                      >
                                                        <span className="text-[11px] font-medium text-gray-900">{r.microBodyArticleNumber || '—'}</span>
                                                        {r.macroBodyDescription && (
                                                          <span className="truncate text-[10px] text-muted-foreground">{r.macroBodyDescription}</span>
                                                        )}
                                                      </button>
                                                    ))
                                                  )}
                                                </div>
                                              </PopoverContent>
                                            )}
                                          </Popover>
                                      ) : (
                                        <div
                                          className={cn('truncate', !allowGroups ? 'text-[15px] font-semibold' : 'text-[11px]')}
                                          style={{ color: bodyNoDisplayVal ? '#111827' : '#9ca3af' }}
                                        >
                                          {bodyNoDisplayVal || (isLocked ? '—' : 'Click to fill')}
                                        </div>
                                      )}
                                    </div>
                                    {/* BODY ARTICLE DESC — Smart (attribute-based) */}
                                    <div
                                      key="bodyArticleDescription"
                                      className="border-t border-border bg-slate-50 px-3 py-2 dark:bg-slate-800/40"
                                      style={{ cursor: isLocked ? 'default' : 'pointer' }}
                                      onClick={() => {
                                        if (!isLocked && !isBodyDescEditing) {
                                          setEditingField('bot_bodyArticleDescription');
                                          setPreciseBodyResults([]);
                                          setPreciseBodySearched(false);
                                          runPreciseBodySearch();
                                        }
                                      }}
                                    >
                                      <div className="mb-0.5 flex items-center justify-between gap-1">
                                        <span className={cn('font-semibold uppercase tracking-wider text-muted-foreground', !allowGroups ? 'text-[11.5px]' : 'text-[9px]')}>
                                          BODY ARTICLE DESC
                                        </span>
                                        <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                                          {!isBodyDescEditing && !isLocked && (
                                            <button
                                              type="button"
                                              className="text-[9px] text-slate-700 underline hover:text-[#FF6F61]"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                bodyAutoFill();
                                              }}
                                            >
                                              Auto-fill
                                            </button>
                                          )}
                                        </div>
                                      </div>
                                      {isBodyDescEditing ? (
                                          /* ── Smart mode: attribute-based, no text input ── */
                                          <Popover
                                            open
                                            onOpenChange={(o) => {
                                              if (!o) {
                                                setEditingField(null);
                                                setPreciseBodyResults([]);
                                                setPreciseBodySearched(false);
                                              }
                                            }}
                                          >
                                            <PopoverAnchor asChild>
                                              <div
                                                className="flex h-6 items-center rounded border border-input bg-white px-1 text-[11px] text-muted-foreground"
                                                onClick={(e) => e.stopPropagation()}
                                              >
                                                {preciseBodyLoading ? 'Searching…' : 'Matching by active grid attributes'}
                                              </div>
                                            </PopoverAnchor>
                                            {(preciseBodyResults.length > 0 || preciseBodyLoading || preciseBodySearched) && (
                                              <PopoverContent
                                                align="start"
                                                sideOffset={2}
                                                className="w-[280px] p-0"
                                                onOpenAutoFocus={(e) => e.preventDefault()}
                                                onClick={(e) => e.stopPropagation()}
                                              >
                                                <div className="border-b border-border bg-slate-50 px-3 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                                                  Smart match — fills article no. + body attributes
                                                </div>
                                                <div className="max-h-56 overflow-y-auto py-1">
                                                  {preciseBodyLoading ? (
                                                    <div className="px-3 py-2 text-[11px] text-muted-foreground">Searching…</div>
                                                  ) : preciseBodyResults.length === 0 ? (
                                                    <div className="px-3 py-2 text-[11px] text-muted-foreground">No match found</div>
                                                  ) : (
                                                    preciseBodyResults.map((r, i) => (
                                                      <button
                                                        key={r.microBodyArticleNumber ?? i}
                                                        type="button"
                                                        className="flex w-full flex-col gap-0.5 px-3 py-1.5 text-left hover:bg-slate-800/10"
                                                        onMouseDown={(e) => {
                                                          e.preventDefault();
                                                          applyPreciseBodyResult(r);
                                                        }}
                                                      >
                                                        <span className="text-[11px] font-medium text-gray-900">{r.microBodyArticleNumber || '—'}</span>
                                                        {r.macroBodyDescription && (
                                                          <span className="truncate text-[10px] text-muted-foreground">{r.macroBodyDescription}</span>
                                                        )}
                                                      </button>
                                                    ))
                                                  )}
                                                </div>
                                              </PopoverContent>
                                            )}
                                          </Popover>
                                      ) : (
                                        <div
                                          className={cn('truncate', !allowGroups ? 'text-[15px] font-semibold' : 'text-[11px]')}
                                          style={{ color: bodyDescDisplayVal ? '#111827' : '#9ca3af' }}
                                        >
                                          {bodyDescDisplayVal || (isLocked ? '—' : 'Click to fill')}
                                        </div>
                                      )}
                                    </div>
                                    {!hideCreateBody && (
                                    <div className="border-t border-border px-3 py-2">
                                      <Button
                                        size="sm"
                                        onClick={() => {
                                          // Merge unsaved localValues so backend gets current attribute values,
                                          // not the stale DB values (important on Created page before Modify is clicked).
                                          awaitingLinkRef.current.add('bodyArticle');
                                          onCreateBodyArticle({ ...item, ...localValues } as typeof item);
                                        }}
                                        className={CARD_ACTION_BTN}
                                      >
                                        <LayoutGrid />
                                        Create Body Article
                                      </Button>
                                    </div>
                                    )}
                                  </>
                                );
                              })()}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {/* BOM / Consumption card */}
                  {/* FG: OTH GRID-1 is always the last card (order-last) */}
                  {showBomCard && <div
                    className={cn('overflow-hidden rounded-lg border bg-white', !allowGroups && 'order-last')}
                    style={{ borderColor: CARD_THEME.border }}
                  >
                    {renderCollapsibleHeader('BOM', isBodyArticle ? 'ROUGH CONSUMPTION' : 'OTH GRID-1')}
                    <div className={cn('space-y-0 p-1', isGroupCollapsed('BOM') && 'hidden')}>
                      {grcLocked && isModifyMode && !allowGroups && (
                        <div role="note" className="mx-1 mb-1 mt-0.5 rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-[12px] leading-snug text-slate-700">
                          <span className="font-semibold">MRP / vendor locked: </span>
                          {grcLock?.message || 'Goods are already received for this article. MRP and vendor are locked. Ask MDM to raise it in SAP.'}
                        </div>
                      )}
                      {(allowGroups?.includes('BODY')
                        ? [
                            { label: 'Gsm',               field: 'gsm',              editable: true, mandatory: false, isDropdown: false, isColor: false, isMarkdown: false },
                            { label: 'Ratio',                 field: 'ratio',               editable: true, mandatory: false, isDropdown: false, isColor: false, isMarkdown: false },
                            { label: 'Consumption in Kg',      field: 'consumptionKg',       editable: true, mandatory: false, isDropdown: false, isColor: false, isMarkdown: false },
                            { label: 'Consumption in Meter',  field: 'consumptionMeter',    editable: true, mandatory: false, isDropdown: false, isColor: false, isMarkdown: false },
                          ]
                        : [
                            { label: 'RATE / COST', field: 'rate', editable: true, mandatory: true, isDropdown: false, isColor: false, isMarkdown: false },
                            { label: 'MRP', field: 'mrp', editable: true, mandatory: true, isDropdown: false, isColor: false, isMarkdown: false },
                            { label: 'BASE COLOR', field: 'colour', editable: true, mandatory: true, isDropdown: true, isColor: true, isMarkdown: false },
                            { label: 'SECONDARY COLOR', field: 'secondaryColour', editable: true, mandatory: false, isDropdown: true, isColor: true, isMarkdown: false },
                            { label: 'MARKDOWN', field: '_markdown', editable: false, mandatory: false, isDropdown: false, isColor: false, isMarkdown: true, isAfterTax: false },
                            { label: 'AFTER TAX', field: '_afterTax', editable: false, mandatory: false, isDropdown: false, isColor: false, isMarkdown: false, isAfterTax: true },
                          ]
                      ).map((bom) => {
                        const isEditingBom = editingField === `bom_${bom.field}`;
                        // Consumption in Kg is always derived, same as the precise section:
                        // width x gsm x consumption(meter) x 2.54 / 100000. Deriving it on every
                        // render (rather than only when an input changes) keeps rows saved under
                        // the old formula from showing a stale figure.
                        const isDerivedBomKg = bom.field === 'consumptionKg';
                        const bomLocked = (!isBodyCreatedPage && isFieldLocked(bom.field)) || isDerivedBomKg;
                        let val = bom.isMarkdown
                          ? markdown
                          : bom.isAfterTax
                          ? afterTax
                          : String(getValue(bom.field) ?? '').trim() || '—';
                        if (isDerivedBomKg) {
                          const num = (f: string) => parseFloat(String(getValue(f) ?? '')) || 0;
                          const kg = (num('width') * num('gsm') * num('consumptionMeter') * 2.54) / 100000;
                          val = kg > 0 ? kg.toFixed(4) : '—';
                        }
                        const isEmpty = val === '—';
                        const dropdownOptions: string[] = bom.isDropdown
                          ? bom.field === 'bodyConsumptionType'
                            ? ['Rough', 'Actual']
                            : []
                          : [];
                        return (
                          <div
                            key={bom.field}
                            data-field-label={bom.label}
                            data-item-id={item.id}
                            className="flex items-center gap-1.5 rounded px-1 py-0.5 transition-colors hover:bg-muted/40"
                            style={{
                              cursor: bom.editable && !bomLocked ? 'pointer' : 'default',
                              background: isEditingBom
                                ? '#e0f2fe'
                                : bom.mandatory && isEmpty && !bomLocked
                                ? '#fffbeb'
                                : undefined,
                            }}
                            onClick={() => {
                              if (bom.editable && !bomLocked && !isEditingBom) setEditingField(`bom_${bom.field}`);
                            }}
                          >
                            <span
                              className={cn('flex-1 truncate', isBodyArticle ? 'text-[12.5px]' : 'text-[14.5px]')}
                              style={{
                                color: bom.mandatory && isEmpty && !isLocked ? '#dc2626' : '#374151',
                                // FG: every name semibold, like the M_AGE_GROUP … SEGMENT rows below.
                                fontWeight: bom.mandatory || !isBodyArticle ? 600 : 400,
                              }}
                            >
                              {bom.mandatory && <span className="mr-0.5 text-red-500">*</span>}
                              {bom.label}
                              {/* While typing an FG MRP, show the range that will be accepted. */}
                              {isEditingBom && bom.field === 'mrp' && !isBodyArticle && !isNaN(rateNum) && rateNum > 0 && (
                                <span className="ml-2 text-[13.5px] font-normal text-slate-500">
                                  Allowed {fmtRs(fgMrpRange(rateNum).min)} – {fmtRs(fgMrpRange(rateNum).max)}
                                  {' '}(markdown {FG_MARKDOWN_MIN}–{FG_MARKDOWN_MAX}%)
                                </span>
                              )}
                            </span>
                            <div className="w-[100px] shrink-0 text-right">
                              {bom.field === 'width' && isBodyArticle && fabricConsumptionOptions.length > 0 ? (
                                <Popover
                                  open={isEditingBom}
                                  onOpenChange={(o) => { if (!o) setEditingField(null); }}
                                >
                                  <PopoverAnchor asChild>
                                    <span
                                      className={cn('flex items-center justify-end gap-1 text-right', isBodyArticle ? 'text-[12.5px]' : 'text-[14.5px]')}
                                      style={{
                                        color: isEmpty ? '#9ca3af' : '#111827',
                                        fontStyle: isEmpty ? 'italic' : 'normal',
                                        fontWeight: 600,
                                      }}
                                    >
                                      <span className="truncate">{isEmpty ? (bomLocked ? '—' : 'Click') : val}</span>
                                      <ChevronDown className="h-3 w-3 shrink-0 opacity-40" />
                                    </span>
                                  </PopoverAnchor>
                                  {isEditingBom && (
                                    <PopoverContent
                                      className="w-44 p-0"
                                      align="end"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      {!isEmpty && (
                                        <button
                                          type="button"
                                          onClick={() => { handleSave('width', null); setEditingField(null); }}
                                          className={`flex w-full items-center gap-1.5 border-b px-3 py-1.5 text-left ${allowGroups ? 'text-[12.5px]' : 'text-[14.5px]'} font-medium text-red-600 hover:bg-red-50`}
                                        >
                                          <X className="h-3 w-3 shrink-0" />
                                          Clear selection
                                        </button>
                                      )}
                                      <div className="max-h-48 overflow-y-auto py-1">
                                        {fabricConsumptionOptions.map((opt) => (
                                          <button
                                            key={opt.fabWidth}
                                            type="button"
                                            onClick={() => {
                                              const w = opt.fabWidth ?? 0;
                                              const m = opt.fabConsumption ?? 0;
                                              const g = parseFloat(String(localValues['gsm'] !== undefined ? localValues['gsm'] : (item as any)['gsm']) || '') || 0;
                                              const updates: Record<string, string | null> = {
                                                width: String(w),
                                                consumptionMeter: String(m),
                                                consumptionKg: String(((w * g * m * 2.54) / 100000).toFixed(4)),
                                              };
                                              setLocalValues((prev) => ({ ...prev, ...updates }));
                                              setEditingField(null);
                                              onSave({ ...item, ...updates } as any, updates);
                                            }}
                                            className={cn(
                                              `flex w-full items-center justify-between px-3 py-1.5 text-left ${allowGroups ? 'text-[12.5px]' : 'text-[14.5px]'} hover:bg-accent hover:text-accent-foreground`,
                                              val === String(opt.fabWidth) && 'bg-accent/60',
                                            )}
                                          >
                                            <span className="font-medium">{opt.fabWidth}</span>
                                            <span className={`${allowGroups ? 'text-[11.5px]' : 'text-[13.5px]'} text-muted-foreground`}>→ {opt.fabConsumption}</span>
                                          </button>
                                        ))}
                                      </div>
                                    </PopoverContent>
                                  )}
                                </Popover>
                              ) : bom.field === 'bodyConsumptionType' ? (
                                <Popover
                                  open={isEditingBom}
                                  onOpenChange={(o) => { if (!o) setEditingField(null); }}
                                >
                                  <PopoverAnchor asChild>
                                    <span
                                      className={cn('flex items-center justify-end gap-1 text-right', isBodyArticle ? 'text-[12.5px]' : 'text-[14.5px]')}
                                      style={{
                                        color: isEmpty ? '#9ca3af' : '#111827',
                                        fontStyle: isEmpty ? 'italic' : 'normal',
                                        fontWeight: 600,
                                      }}
                                    >
                                      <span className="truncate">{isEmpty ? (bomLocked ? '—' : 'Click') : val}</span>
                                      <ChevronDown className="h-3 w-3 shrink-0 opacity-40" />
                                    </span>
                                  </PopoverAnchor>
                                  {isEditingBom && (
                                    <PopoverContent
                                      className="w-36 p-0"
                                      align="end"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      {!isEmpty && (
                                        <button
                                          type="button"
                                          onClick={() => { handleSave(bom.field, null); setEditingField(null); }}
                                          className={`flex w-full items-center gap-1.5 border-b px-3 py-1.5 text-left ${allowGroups ? 'text-[12.5px]' : 'text-[14.5px]'} font-medium text-red-600 hover:bg-red-50`}
                                        >
                                          <X className="h-3 w-3 shrink-0" />
                                          Clear selection
                                        </button>
                                      )}
                                      <div className="py-1">
                                        {dropdownOptions.map((opt) => (
                                          <button
                                            key={opt}
                                            type="button"
                                            onClick={() => { handleSave(bom.field, opt); setEditingField(null); }}
                                            className={cn(
                                              `flex w-full px-3 py-1.5 text-left ${allowGroups ? 'text-[12.5px]' : 'text-[14.5px]'} hover:bg-accent hover:text-accent-foreground`,
                                              val === opt && 'bg-accent/60',
                                            )}
                                          >
                                            <span className="font-medium">{opt}</span>
                                          </button>
                                        ))}
                                      </div>
                                    </PopoverContent>
                                  )}
                                </Popover>
                              ) : isEditingBom && bom.isColor ? (
                                <ColorSelect
                                  value={val === '—' ? null : val}
                                  options={masterColors}
                                  onPick={(code) => handleSave('colour', code)}
                                  onClose={() => setEditingField(null)}
                                />
                              ) : isEditingBom && bom.isDropdown ? (
                                <Select
                                  defaultValue={val === '—' ? undefined : val}
                                  onValueChange={(v) => handleSave(bom.field, v ?? null)}
                                >
                                  <SelectTrigger className={cn('h-6 w-full', isBodyArticle ? 'text-[12.5px]' : 'text-[14.5px]')}>
                                    <SelectValue />
                                  </SelectTrigger>
                                  <SelectContent>
                                    {dropdownOptions.map((v) => (
                                      <SelectItem key={v} value={v}>
                                        {v}
                                      </SelectItem>
                                    ))}
                                  </SelectContent>
                                </Select>
                              ) : isEditingBom ? (
                                <Input
                                  autoFocus
                                  defaultValue={val === '—' ? '' : val}
                                  className={cn('h-6 px-1', isBodyArticle ? 'text-[12.5px]' : 'text-[14.5px]')}
                                  onKeyDown={(e) =>
                                    e.key === 'Enter' &&
                                    handleSave(bom.field, (e.target as HTMLInputElement).value || null)
                                  }
                                  onBlur={(e) => handleSave(bom.field, e.target.value || null)}
                                />
                              ) : (
                                <span
                                  className={cn('block truncate', isBodyArticle ? 'text-[12.5px]' : 'text-[14.5px]')}
                                  style={{
                                    color: bom.isMarkdown
                                      ? '#7c3aed'
                                      : bom.mandatory && isEmpty && !isLocked
                                      ? '#ea580c'
                                      : isEmpty
                                      ? '#9ca3af'
                                      : '#111827',
                                    fontWeight: bom.isMarkdown ? 700 : 400,
                                    fontStyle: bom.mandatory && isEmpty && !isLocked ? 'italic' : 'normal',
                                  }}
                                >
                                  {bom.mandatory && isEmpty && !isLocked ? 'Required' : val}
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}

                      {/* FG: the former BUSINESS card's attrs live here (OTH GRID-1),
                          led by Age Group → IMP ATBT → Fashion Type → Segment. */}
                      {!allowGroups && groupMap['BUSINESS'] &&
                        groupMap['BUSINESS'].attrs
                          .filter((a) => !FG_CARD_HIDDEN_SCHEMA_KEYS.has(a.schemaKey))
                          .sort((a, b) => {
                            const rank = (k: string) => {
                              const i = OTH_GRID_1_ORDER.indexOf(k);
                              return i === -1 ? OTH_GRID_1_ORDER.length : i;
                            };
                            return rank(a.schemaKey) - rank(b.schemaKey);
                          })
                          .map((a) => renderAttributeRow(a, false, 2))}

                      {/* FG: cost summary under SEGMENT — read-only, from each card's saved values.
                          FAB = the Fab card's per-unit costs on a per-piece basis: cost × PR PC CONS.
                          (no wastage — unlike the Precise Costing export's FAB row, which adds WST 4%);
                          BODY = the CMP COST TOTAL row (AUTO-BGT / ACT-V2 / VENDOR / FINAL PR VAL);
                          PKG COST = sum of its saved NET RATEs, in AUTO-BGT and ROUGH-V2 only. */}
                      {!allowGroups && (() => {
                        const COST_SOURCES: { label: string; title: string; fields: [string, string, string, string] }[] = [
                          { label: 'FAB', title: 'FAB card: AUTO-BGT / ACT-V2 / VENDOR COST / FINAL COST', fields: ['autoBgt', 'roughV2', 'vendorFabricRate', 'finalCost'] },
                          { label: 'BODY', title: 'CMP COST total: AUTO-BGT / ACT-V2 / VENDOR / FINAL PR VAL', fields: ['totalBgtPrVal', 'totalActPrVal', 'totalVendorPrVal', 'totalFinalPrVal'] },
                          { label: 'B TRIM', title: 'B TRIM card TOTAL', fields: ['bTrimTotalAutoBgt', 'bTrimTotalRoughV2', 'bTrimTotalVdrCost', 'bTrimTotalFinalCost'] },
                          { label: 'V. ADD', title: 'V. ADD card TOTAL', fields: ['vaddTotalAutoBgt', 'vaddTotalRoughV2', 'vaddTotalVendorCost', 'vaddTotalFinalCost'] },
                        ];
                        const numOf = (field: string) => {
                          const v = getFieldVal(field);
                          const n = v == null ? NaN : Number(v);
                          return Number.isFinite(n) ? n : null;
                        };
                        const fmt = (n: number | null) =>
                          n == null ? '—' : n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
                        const rows = COST_SOURCES.map((s) => ({ label: s.label, title: s.title, vals: s.fields.map(numOf) }));
                        // FAB per piece = cost × that column's consumption (FAB_CONS_FIELDS: AUTO-BGT ← AUTO-BGT
                        // CONSUMPTION, ACT-V2 ← ACT-V2 CONSUMPTION, Kg then Meter); no consumption → no FAB cost.
                        const fabConsFor = (i: number) => FAB_CONS_FIELDS[i].map(numOf).find((v): v is number => v != null) ?? null;
                        rows[0] = fabCostSummary
                          // Set parent: no consumption of its own — the parts' FAB (cost × PR PC CONS.) added up.
                          ? { ...rows[0], title: 'FAB: sum of the parts (cost × PR PC CONS., no wastage)', vals: fabCostSummary }
                          : {
                            ...rows[0],
                            title: 'FAB card cost × consumption (AUTO-BGT ← AUTO-BGT CONSUMPTION, ACT-V2 ← ACT-V2 CONSUMPTION; Kg, else Meter; no wastage)',
                            vals: rows[0].vals.map((v, i) => {
                              const cons = fabConsFor(i);
                              return v == null || cons == null ? null : v * cons;
                            }),
                          };
                        // PKG COST: saved NET RATE total goes to AUTO-BGT and ROUGH-V2; no VDR / FINAL.
                        const pkgRates = Object.values(PKG_RATE_FIELDS).map(numOf).filter((v): v is number => v != null);
                        const pkgTotal = pkgRates.length ? pkgRates.reduce((a, b) => a + b, 0) : null;
                        rows.push({ label: 'PKG COST', title: 'PKG COST: TOTAL NET RATE (saved tab)', vals: [pkgTotal, pkgTotal, null, null] });
                        const subtotals = [0, 1, 2, 3].map((i) => {
                          const vs = rows.map((r) => r.vals[i]).filter((v): v is number => v != null);
                          return vs.length ? vs.reduce((a, b) => a + b, 0) : null;
                        });
                        // MARGIN: 10% on top of each column's cost sum; TOTAL = cost sum + margin.
                        const MARGIN_PCT = 10;
                        const margins = subtotals.map((v) => (v == null ? null : (v * MARGIN_PCT) / 100));
                        const totals = subtotals.map((v, i) => (v == null ? null : v + (margins[i] as number)));
                        const COLS = 'grid grid-cols-[110px_repeat(4,minmax(0,1fr))] gap-2';
                        return (
                          <div className="mx-1 mb-1 mt-2 overflow-hidden rounded-lg border border-slate-200" role="table" aria-label="Cost summary">
                            <div className="border-b border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[12.5px] font-extrabold tracking-[0.08em] text-slate-800">
                              COST SUMMARY
                            </div>
                            <div role="row" className={cn(COLS, 'px-2.5 py-1.5 text-[12.5px] font-bold tracking-wider text-slate-500')}>
                              <span role="columnheader">COST SOURCE</span>
                              {['AUTO-BGT', 'ACT-V2', 'VDR COST', 'FINAL COST'].map((h) => (
                                <span key={h} role="columnheader" className="text-right">{h}</span>
                              ))}
                            </div>
                            {rows.map((r) => (
                              <div key={r.label} role="row" className={cn(COLS, 'items-center border-t border-slate-100 px-2.5 py-1.5')} title={r.title}>
                                <span role="rowheader" className="text-[14.5px] font-bold text-slate-900">{r.label}</span>
                                {r.vals.map((v, i) => (
                                  <span key={i} role="cell" className={cn('text-right font-mono text-[14.5px] font-semibold tabular-nums', v == null ? 'text-slate-400' : 'text-slate-900')}>
                                    {fmt(v)}
                                  </span>
                                ))}
                              </div>
                            ))}
                            <div role="row" className={cn(COLS, 'items-center border-t border-slate-200 bg-slate-50 px-2.5 py-1.5')} title={`${MARGIN_PCT}% of the sum of the rows above`}>
                              <span role="rowheader" className="text-[14.5px] font-bold text-slate-700">MARGIN {MARGIN_PCT}%</span>
                              {margins.map((v, i) => (
                                <span key={i} role="cell" className={cn('text-right font-mono text-[14.5px] font-semibold tabular-nums', v == null ? 'text-slate-400' : 'text-slate-700')}>
                                  {fmt(v)}
                                </span>
                              ))}
                            </div>
                            <div role="row" className={cn(COLS, 'items-center bg-[#1e293b] px-2.5 py-2 text-white')} title={`Sum of costs + ${MARGIN_PCT}% margin`}>
                              <span role="rowheader" className="text-[14.5px] font-extrabold tracking-wider">TOTAL</span>
                              {totals.map((v, i) => (
                                <span key={i} role="cell" className="text-right font-mono text-[15px] font-extrabold tabular-nums">{fmt(v)}</span>
                              ))}
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  </div>}

                  {/* PKG COST card — FG Articles, PKG tab only */}
                  {showPkgCard && (
                    <PkgCostCard
                      collapsed={isGroupCollapsed('PKG')}
                      onToggleCollapse={() => toggleGroupCollapse('PKG')}
                      locked={isLocked}
                      loadSavedRecord={loadFreshItem}
                      draftId={isModifyMode ? undefined : item.id}
                      articleId={item.id}
                      onSaveTab={(updates) => {
                        setLocalValues((prev) => ({ ...prev, ...updates }));
                        if (isModifyMode) setPendingChanges((prev) => ({ ...prev, ...updates }));
                        else return onSave({ ...item, ...updates } as any, updates, { throwOnError: true });
                      }}
                    />
                  )}

                  {/* CMP COST card — FG Articles, BODY tab only */}
                  {showCmpCard && (
                    <CmpCostCard
                      collapsed={isGroupCollapsed('CMP')}
                      onToggleCollapse={() => toggleGroupCollapse('CMP')}
                      locked={isLocked}
                      bgtPreset={cmpBgtPreset}
                      aiSam={{
                        CUTTING: item.aiCmpCostCutting != null ? String(Number(item.aiCmpCostCutting)) : undefined,
                        STITCHING: item.aiCmpCostStitching != null ? String(Number(item.aiCmpCostStitching)) : undefined,
                        IRONING: item.aiCmpCostIroning != null ? String(Number(item.aiCmpCostIroning)) : undefined,
                        FINISHING: item.aiCmpCostFinishing != null ? String(Number(item.aiCmpCostFinishing)) : undefined,
                      }}
                      savedPrVals={cmpSavedPrVals}
                      hasUnsavedPreset={cmpPresetUnsaved}
                      draftId={isModifyMode ? undefined : item.id}
                      articleId={item.id}
                      onSave={async (updates) => {
                        setLocalValues((prev) => ({ ...prev, ...updates }));
                        if (isModifyMode) setPendingChanges((prev) => ({ ...prev, ...updates }));
                        else await onSave({ ...item, ...updates } as any, updates, { throwOnError: true });
                        setCmpPresetUnsaved(false);
                      }}
                    />
                  )}

                  {/* AUTO-BGT CONSUMPTION card (was ROUGH CONSUMPTION; rough_consumption_* fields) — FG Articles, BODY tab only */}
                  {!isBodyArticle && selectedGroupKeys.has('BODY') && (
                    <div className="overflow-hidden rounded-lg border bg-white" style={{ borderColor: CARD_THEME.border }}>
                      {renderCollapsibleHeader('ROUGH', 'AUTO-BGT CONSUMPTION', 'text-[12.5px]')}
                      <div className={cn('space-y-0 p-1', isGroupCollapsed('ROUGH') && 'hidden')}>
                        {([
                          { label: 'Ratio',               field: 'roughRatio' },
                          { label: 'Consumption in Kg',   field: 'roughConsumptionKg' },
                          { label: 'Consumption in Meter', field: 'roughConsumptionMeter' },
                        ] as { label: string; field: string }[]).map(({ label, field }) => {
                          const isEditingR = editingField === `rough_${field}`;
                          const rawVal = localValues[field] !== undefined ? localValues[field] : (item as any)[field];
                          const displayVal = rawVal !== null && rawVal !== undefined && String(rawVal).trim() !== '' ? String(rawVal) : '—';
                          const isEmpty = displayVal === '—';
                          return (
                            <div
                              key={field}
                              // data-field-label: the Save & Submit "missing fields" popup jumps here.
                              data-field-label={`AUTO-BGT CONSUMPTION: ${label}`}
                              data-item-id={item.id}
                              className="flex cursor-pointer items-center justify-between rounded px-1.5 py-1 hover:bg-muted/40"
                              onClick={() => { if (!isEditingR) setEditingField(`rough_${field}`); }}
                            >
                              <span className="text-[15px] text-slate-600">{label}{label === 'Consumption in Meter' && <span className="mandatory-mark">*</span>}</span>
                              {isEditingR ? (
                                <input
                                  autoFocus
                                  type="number"
                                  className="w-24 rounded border border-border px-1 text-right text-[15px]"
                                  defaultValue={isEmpty ? '' : displayVal}
                                  onBlur={(e) => { handleSave(field, e.target.value || null); setEditingField(null); }}
                                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditingField(null); }}
                                />
                              ) : (
                                <span className="text-[15px]" style={{ color: isEmpty ? '#9ca3af' : '#111827' }}>{displayVal}</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* ACT-V2 CONSUMPTION card (was PRECISE CONSUMPTION; precise_consumption_* fields) — FG Articles, BODY tab only */}
                  {!isBodyArticle && selectedGroupKeys.has('BODY') && (
                    <div className="overflow-hidden rounded-lg border bg-white" style={{ borderColor: CARD_THEME.border }}>
                      {renderCollapsibleHeader('PRECISE', 'ACT-V2 CONSUMPTION', 'text-[12.5px]')}
                      <div className={cn('space-y-0 p-1', isGroupCollapsed('PRECISE') && 'hidden')}>
                        {([
                          { label: 'Ratio',               field: 'preciseRatio' },
                          { label: 'Consumption in Kg',   field: 'preciseConsumptionKg' },
                          { label: 'Consumption in Meter', field: 'preciseConsumptionMeter' },
                        ] as { label: string; field: string }[]).map(({ label, field }) => {
                          const isEditingP = editingField === `fgprecise_${field}`;
                          const rawVal = localValues[field] !== undefined ? localValues[field] : (item as any)[field];
                          const displayVal = rawVal !== null && rawVal !== undefined && String(rawVal).trim() !== '' ? String(rawVal) : '—';
                          const isEmpty = displayVal === '—';
                          return (
                            <div
                              key={field}
                              // data-field-label: the Save & Submit "missing fields" popup jumps here.
                              data-field-label={`ACT-V2 CONSUMPTION: ${label}`}
                              data-item-id={item.id}
                              className="flex cursor-pointer items-center justify-between rounded px-1.5 py-1 hover:bg-muted/40"
                              onClick={() => { if (!isEditingP) setEditingField(`fgprecise_${field}`); }}
                            >
                              <span className="text-[15px] text-slate-600">{label}{label === 'Consumption in Meter' && <span className="mandatory-mark">*</span>}</span>
                              {isEditingP ? (
                                <input
                                  autoFocus
                                  type="number"
                                  className="w-24 rounded border border-border px-1 text-right text-[15px]"
                                  defaultValue={isEmpty ? '' : displayVal}
                                  onBlur={(e) => { handleSave(field, e.target.value || null); setEditingField(null); }}
                                  onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditingField(null); }}
                                />
                              ) : (
                                <span className="text-[15px]" style={{ color: isEmpty ? '#9ca3af' : '#111827' }}>{displayVal}</span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* PRECISE CONSUMPTION card — Body Articles only */}
                  {isBodyArticle && (
                    <div
                      className="overflow-hidden rounded-lg border bg-white"
                      style={{ borderColor: CARD_THEME.border }}
                    >
                      {renderCollapsibleHeader('PRECISE', 'PRECISE CONSUMPTION')}
                      <div className={cn('space-y-0 p-1', isGroupCollapsed('PRECISE') && 'hidden')}>
                        {(
                          [
                            { label: 'Width',            field: 'preciseWidth' },
                            { label: 'Gsm',              field: 'preciseGsm' },
                            { label: 'Ratio',            field: 'preciseRatio' },
                            { label: 'Consumption in Kg',     field: 'preciseConsumptionKg' },
                            { label: 'Consumption in Meter', field: 'preciseConsumptionMeter' },
                          ] as { label: string; field: string }[]
                        ).map(({ label, field }) => {
                          const isEditingPrecise = editingField === `precise_${field}`;
                          // Consumption in Kg is always derived:
                          // width x gsm x consumption(meter) x 2.54 / 100000
                          const isDerivedKg = field === 'preciseConsumptionKg';
                          const preciseLocked = (!isBodyCreatedPage && isFieldLocked(field)) || isDerivedKg;
                          let preciseVal = String(getValue(field) ?? '').trim() || '—';
                          if (isDerivedKg) {
                            const num = (f: string) => parseFloat(String(getValue(f) ?? '')) || 0;
                            const kg =
                              (num('preciseWidth') * num('preciseGsm') * num('preciseConsumptionMeter') * 2.54) /
                              100000;
                            preciseVal = kg > 0 ? kg.toFixed(4) : '—';
                          }
                          const preciseEmpty = preciseVal === '—';
                          return (
                            <div
                              key={field}
                              className="flex items-center gap-1.5 rounded px-1 py-0.5 transition-colors hover:bg-muted/40"
                              style={{ cursor: preciseLocked ? 'default' : 'pointer' }}
                              onClick={() => {
                                if (!preciseLocked && !isEditingPrecise) setEditingField(`precise_${field}`);
                              }}
                            >
                              <span className="flex-1 truncate text-[11px]" style={{ color: '#374151' }}>
                                {label}
                              </span>
                              <div className="w-[100px] shrink-0 text-right">
                                {isEditingPrecise ? (
                                  <Input
                                    autoFocus
                                    defaultValue={preciseEmpty ? '' : preciseVal}
                                    className="h-6 px-1 text-[11px]"
                                    onKeyDown={(e) =>
                                      e.key === 'Enter' &&
                                      handleSave(field, (e.target as HTMLInputElement).value || null)
                                    }
                                    onBlur={(e) => handleSave(field, e.target.value || null)}
                                  />
                                ) : (
                                  <span
                                    className="block truncate text-[11px]"
                                    style={{ color: preciseEmpty ? '#9ca3af' : '#111827' }}
                                  >
                                    {preciseVal}
                                  </span>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-md border border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
                  {effectiveMajCat ? `No attributes defined for ${effectiveMajCat}` : 'No major category set.'}
                </div>
              )}
            </section>

          </div>

          {/* ─── Variants section ─── */}
          {item.isGeneric && (
            <div className="border-t border-border">
              <button
                type="button"
                onClick={() => setShowVariants((v) => !v)}
                className="flex w-full items-center justify-between px-3 py-1.5 transition-colors hover:brightness-95"
                style={{ background: showVariants ? '#e2e8f0' : '#f8fafc' }}
              >
                <span className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                  <Users className="h-3.5 w-3.5" />
                  Variants
                </span>
                <span className="text-[11px] text-muted-foreground">{showVariants ? '▲ Hide' : '▼ Show'}</span>
              </button>
              {showVariants && (
                <VariantSubTable
                  genericId={item.id}
                  genericRecord={item}
                  onRefresh={onRefresh}
                  pathType={pathType}
                  refreshKey={variantRefreshKey}
                  rebuilding={rebuildingVariants}
                />
              )}
            </div>
          )}

          {/* ─── Tip footer ─── */}
          <div className="flex shrink-0 items-center gap-1.5 border-t border-border bg-slate-50/70 px-3 py-1 text-[10.5px] text-slate-500">
            <Info className="h-3 w-3 text-amber-500" />
            <span>
              {isModifyMode
                ? 'Click any value to edit, then press “Modify” to push your changes to SAP. Use ◀ / ▶ to move between articles.'
                : 'Click any value to edit — all changes are saved automatically. Use ◀ / ▶ to move between articles.'}
            </span>
          </div>
        </div>

        {/* Image preview — same viewer as the dashboard cards (ImagePreviewDialog) */}
        {imgModalOpen && shownImgUrl && (
          <ImagePreviewDialog
            src={shownImgUrl}
            title={item.designNumber || 'Image Preview'}
            onClose={() => setImgModalOpen(false)}
          />
        )}

        {/* Duplicate — asks for Design Number, then offers to open the new copy */}
        <Dialog
          open={dupConfirmOpen}
          onOpenChange={(o) => {
            if (duplicating) return;
            setDupConfirmOpen(o);
            if (!o) { setDupDesignNo(''); setDupError(null); setDupDoneId(null); setDupDoneNo(''); setDupImage(null); }
          }}
        >
          <DialogContent showClose={false} className="max-w-[440px] gap-0 p-0 outline-none">
            {(() => {
              const closeDup = () => { setDupConfirmOpen(false); setDupDesignNo(''); setDupError(null); setDupDoneId(null); setDupDoneNo(''); setDupImage(null); };
              const runDup = async () => {
                const designNo = dupDesignNo.trim();
                if (!designNo || duplicating) return;
                setDuplicating(true);
                setDupError(null);
                try {
                  const newId = await onDuplicate(item, designNo, dupImage);
                  setDupDoneNo(designNo);
                  setDupDoneId(newId || '');
                } catch (err) {
                  setDupError(err instanceof Error ? err.message : 'Failed to duplicate article');
                } finally {
                  setDuplicating(false);
                }
              };
              const closeBtn = (
                <button
                  type="button"
                  aria-label="Close"
                  disabled={duplicating}
                  onClick={closeDup}
                  className="absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
                >
                  <X className="h-4 w-4" />
                </button>
              );
              if (dupDoneId !== null) {
                return (
                  <>
                    {closeBtn}
                    <div className="flex flex-col items-center gap-2.5 px-6 pb-2 pt-7 text-center">
                      <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#1e293b]">
                        <Check className="h-5 w-5 text-white" strokeWidth={3} />
                      </span>
                      <DialogTitle className="text-xl">Copy created</DialogTitle>
                      <p className="m-0 text-[13px] text-slate-600">
                        <b className="font-mono text-slate-900">{dupDoneNo}</b> is now in <b className="text-slate-900">New Articles</b> as PENDING.
                      </p>
                    </div>
                    <div className="flex justify-center gap-2 px-6 pb-5 pt-4">
                      <Button variant="outline" onClick={closeDup}>Stay here</Button>
                      {dupDoneId && (
                        <Button
                          autoFocus
                          className="bg-[#1e293b] text-white hover:bg-[#0f172a]"
                          onClick={() => { const id = dupDoneId; closeDup(); navigate(`/approver/${id}`); }}
                        >
                          Open the copy <ArrowRight className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  </>
                );
              }
              const sourceLabel = item.designNumber || item.articleNumber || 'article';
              return (
                <>
                  {closeBtn}
                  <div className="flex flex-col gap-4 px-6 pb-1 pt-6">
                    <div className="flex items-center gap-2.5 pr-8">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-slate-100">
                        <Copy className="h-[18px] w-[18px] text-[#1e293b]" />
                      </span>
                      <div className="flex min-w-0 flex-col">
                        <DialogTitle className="truncate text-[19px]">Duplicate {sourceLabel}</DialogTitle>
                        <span className="text-[12.5px] text-slate-500">
                          {pathType === 'created' ? 'New PENDING copy in New Articles' : 'New copy with all the same values'}
                        </span>
                      </div>
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <label htmlFor={`dup-design-${item.id}`} className="text-[11.5px] font-bold tracking-[0.06em] text-slate-700">
                        DESIGN NUMBER <span className="text-red-700">*</span>
                      </label>
                      <Input
                        id={`dup-design-${item.id}`}
                        autoFocus
                        placeholder="Design number for the copy"
                        value={dupDesignNo}
                        onChange={(e) => { setDupDesignNo(e.target.value); if (dupError) setDupError(null); }}
                        onKeyDown={(e) => { if (e.key === 'Enter') void runDup(); }}
                        disabled={duplicating}
                        aria-invalid={!!dupError}
                        className={cn(
                          'h-[42px] bg-white font-mono font-semibold focus-visible:border-slate-700 focus-visible:ring-slate-900/10',
                          dupError && 'border-red-600',
                        )}
                      />
                      {dupError && <p className="m-0 text-xs text-red-700">{dupError}</p>}
                    </div>
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[11.5px] font-bold tracking-[0.06em] text-slate-700">
                        IMAGE <span className="font-medium normal-case tracking-normal text-slate-500">(optional — keeps the same photo if empty)</span>
                      </span>
                      {dupImage && dupImagePreview ? (
                        <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-2">
                          <img src={dupImagePreview} alt="" className="h-14 w-11 shrink-0 rounded-md border border-slate-200 bg-white object-contain" />
                          <div className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate text-[13px] font-semibold text-slate-900">{dupImage.name}</span>
                            <span className="text-[11.5px] text-slate-500">{(dupImage.size / 1024 / 1024).toFixed(1)} MB · used for the copy</span>
                          </div>
                          <button
                            type="button"
                            aria-label="Remove image"
                            disabled={duplicating}
                            onClick={() => setDupImage(null)}
                            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200 hover:text-slate-800 disabled:opacity-40"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      ) : (
                        <label
                          className={cn(
                            'flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-3 text-[13px] font-semibold text-slate-600 hover:border-slate-500 hover:bg-slate-50',
                            duplicating && 'pointer-events-none opacity-50',
                          )}
                        >
                          <Upload className="h-4 w-4" />
                          Upload a different image
                          <input
                            type="file"
                            accept="image/*"
                            className="sr-only"
                            disabled={duplicating}
                            onChange={(e) => {
                              const f = e.target.files?.[0] ?? null;
                              e.target.value = '';
                              if (!f) return;
                              if (!f.type.startsWith('image/')) { setDupError('Please choose an image file.'); return; }
                              if (f.size > 15 * 1024 * 1024) { setDupError('Image is larger than 15 MB.'); return; }
                              setDupError(null);
                              setDupImage(f);
                            }}
                          />
                        </label>
                      )}
                    </div>
                    {pathType === 'created' && (
                      <details className="text-[12.5px] text-slate-600">
                        <summary className="cursor-pointer font-semibold text-slate-700">What gets copied?</summary>
                        <div className="pt-1.5">Everything except the article number, SAP status and body / fabric article number.</div>
                      </details>
                    )}
                  </div>
                  <div className="flex justify-end gap-2 px-6 pb-5 pt-4">
                    <Button variant="outline" onClick={closeDup} disabled={duplicating}>Cancel</Button>
                    <Button
                      disabled={duplicating || dupDesignNo.trim() === ''}
                      onClick={() => void runDup()}
                      className="bg-[#1e293b] text-white hover:bg-[#0f172a]"
                    >
                      {duplicating
                        ? <><Loader2 className="h-4 w-4 animate-spin" /> Duplicating…</>
                        : <><Copy className="h-4 w-4" /> Duplicate</>}
                    </Button>
                  </div>
                </>
              );
            })()}
          </DialogContent>
        </Dialog>

        {/* Create Fabric Article confirmation (modify mode) */}
        <Dialog open={!!fabConfirmItem && !fabricCreating} onOpenChange={(o) => { if (!o && !fabricCreating) setFabConfirmItem(null); }}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="flex items-center gap-2">
                <FileText className="h-4 w-4 text-sky-500" />
                Create Fabric Article
              </DialogTitle>
            </DialogHeader>
            <p className="m-0">
              Create fabric article for &quot;{fabConfirmItem?.articleNumber || fabConfirmItem?.id}&quot;?
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setFabConfirmItem(null)} disabled={fabricCreating}>
                Cancel
              </Button>
              <Button
                disabled={fabricCreating}
                className="bg-[#FF6F61] hover:bg-[#e85d50] text-white"
                onClick={async () => {
                  if (!fabConfirmItem) return;
                  const mergedItem = fabConfirmItem;
                  setFabricCreating(true);
                  try {
                    const token = localStorage.getItem('authToken');
                    // Send current UI values as overrides so the backend builds the fabric
                    // article from the screen values, not the (potentially stale) DB row.
                    // Keys match extraction_results_flat column names.
                    const overrides: Record<string, unknown> = {
                      fabricArticleDescription: mergedItem.fabricArticleDescription ?? null,
                      vendorFabricRate:         mergedItem.vendorFabricRate ?? null,
                      fabDiv:                   (mergedItem as any).fabDiv ?? null,
                      yarn1:                    (mergedItem as any).yarn1 ?? null,
                      mainMvgr:                 (mergedItem as any).mainMvgr ?? null,
                      fabricMainMvgr:           (mergedItem as any).fabricMainMvgr ?? null,
                      fConstruction:            (mergedItem as any).fConstruction ?? null,
                      fOunce:                   (mergedItem as any).fOunce ?? null,
                      fWidth:                   (mergedItem as any).fWidth ?? null,
                      mFab2:                    (mergedItem as any).mFab2 ?? null,
                      fCount:                   (mergedItem as any).fCount ?? null,
                      weave:                    (mergedItem as any).weave ?? null,
                      composition:              (mergedItem as any).composition ?? null,
                      finish:                   (mergedItem as any).finish ?? null,
                      gsm:                      (mergedItem as any).gsm ?? null,
                      lycra:                    (mergedItem as any).lycra ?? null,
                    };
                    // Create fabric article; skipFlatUpdate so fabricArticleNumber is NOT
                    // written to DB yet — it is staged here and saved only when Modify is clicked.
                    const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/create-fabric-article`, {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                      body: JSON.stringify({ ids: [item.id], submitNow: true, skipFlatUpdate: true, overrides }),
                    });
                    const data = await r.json();
                    if (!r.ok) {
                      if (data.fabricArticleNumber) {
                        handleSave('fabricArticleNumber', String(data.fabricArticleNumber));
                        message.success(`Fabric Article already exists: ${data.fabricArticleNumber} — auto-filled. Click Modify to save.`);
                      } else {
                        message.error(data.error || 'Failed to create fabric article');
                      }
                      return;
                    }
                    const result = data.results?.[0];
                    if (result?.success && result?.sapArticleNumber) {
                      handleSave('fabricArticleNumber', result.sapArticleNumber);
                      message.success(`Fabric article created: ${result.sapArticleNumber}. Click Modify to save.`);
                    } else if (result && !result.success) {
                      message.error(`Fabric article created but SAP sync failed: ${result.message || 'Unknown error'}`);
                    }
                  } finally {
                    setFabricCreating(false);
                    setFabConfirmItem(null);
                  }
                }}
              >
                {fabricCreating ? 'Creating...' : 'Create Fabric Article'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    );
  },
);

ArticleCard.displayName = 'ArticleCard';

// ── List ─────────────────────────────────────────────────────────────────────
export const ApproverArticleList: React.FC<ApproverArticleListProps> = ({
  items,
  loading,
  selectedRowKeys,
  onSelectionChange,
  onSave,
  onCreateFabricArticle,
  onCreateBodyArticle,
  onProceedFGArticle,
  onModify,
  onRefresh,
  pathType,
  allowGroups,
  hideCreateBody,
  joinTop,
  readOnly,
  attributeMajorCategory,
  fabCostSummary,
  serverPagination,
}) => {
  const visibleCardGroups = allowGroups
    ? ATTRIBUTE_GROUPS.filter((g) => allowGroups.includes(g.group))
    : ATTRIBUTE_GROUPS;

  const handleToggleSelect = useCallback(
    (id: string) => {
      onSelectionChange(
        selectedRowKeys.includes(id) ? selectedRowKeys.filter((k) => k !== id) : [...selectedRowKeys, id],
      );
    },
    [selectedRowKeys, onSelectionChange],
  );

  const handleToggleAll = useCallback(() => {
    const ids = items.filter((i) => i.approvalStatus !== 'REJECTED').map((i) => i.id);
    const allOn = ids.every((id) => selectedRowKeys.includes(id));
    onSelectionChange(allOn ? [] : ids);
  }, [items, selectedRowKeys, onSelectionChange]);

  const handleDuplicate = useCallback(
    async (item: ApproverItem, designNumber: string, imageFile?: File | null): Promise<string | undefined> => {
      const token = localStorage.getItem('authToken');
      // Optional new photo: upload it to R2 (articlecreation bucket) first, then send its URL.
      let imageUrl: string | undefined;
      if (imageFile) {
        const fd = new FormData();
        fd.append('image', imageFile);
        const up = await fetch(`${APP_CONFIG.api.baseURL}/approver/upload-image?purpose=duplicate`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: fd,
        });
        const upData = await up.json().catch(() => null);
        if (!up.ok || !upData?.url) throw new Error(upData?.error || 'Image upload failed. Please try again.');
        imageUrl = String(upData.url);
      }
      const res = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${item.id}/duplicate`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ designNumber, ...(imageUrl ? { imageUrl } : {}) }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new Error(data?.error || 'Failed to duplicate article');
      }
      const data = await res.json().catch(() => null);
      onRefresh();
      return data?.id ? String(data.id) : undefined;
    },
    [onRefresh],
  );

  if (loading) {
    return (
      <div className="py-16 text-center">
        <Spinner size="lg" />
      </div>
    );
  }

  if (items.length === 0) {
    return <div className="py-16 text-center text-muted-foreground">No articles found.</div>;
  }

  const eligibleIds = items.filter((i) => i.approvalStatus !== 'REJECTED').map((i) => i.id);
  const allSelected = eligibleIds.length > 0 && eligibleIds.every((id) => selectedRowKeys.includes(id));

  return (
    <div>
      {items.map((item) => (
        <ArticleCard
          key={item.id}
          item={item}
          isSelected={selectedRowKeys.includes(item.id)}
          onToggleSelect={handleToggleSelect}
          onSave={onSave}
          onCreateFabricArticle={onCreateFabricArticle}
          onCreateBodyArticle={onCreateBodyArticle}
          onProceedFGArticle={onProceedFGArticle}
          onDuplicate={handleDuplicate}
          onModify={onModify}
          onRefresh={onRefresh}
          cardGroups={visibleCardGroups}
          pathType={pathType}
          allowGroups={allowGroups}
          hideCreateBody={hideCreateBody}
          joinTop={joinTop}
          readOnly={readOnly}
          attributeMajorCategory={attributeMajorCategory}
          fabCostSummary={fabCostSummary}
        />
      ))}
    </div>
  );
};
