import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
  FileText,
  LayoutGrid,
  Info,
  Users,
  Copy,
  Maximize2,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Search,
  Wand2,
  X,
} from 'lucide-react';
import {
  Autocomplete,
  Badge,
  Button,
  Checkbox,
  Input,
  Popover,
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
import {
  SCHEMA_KEY_TO_EXCEL_ATTR,
  SAP_NAME_TO_SCHEMA_KEY,
  normalizeMajorCategory,
} from '../../../data/majCatAttributeMap';
import { getMajorCategoriesByDivision, getMcCodeByMajorCategory } from '../../../data/majorCategoryMcCodeMap';
import {
  preloadGMGridFor,
  getCachedGMGrid,
  type GmGridAttr,
  preloadGMDescFormatFor,
  type GmDescFormatRow,
} from '../../../services/articleConfigService';
import { getImageUrl } from '../../../shared/utils/common/helpers';
import { APP_CONFIG } from '../../../constants/app/config';
import { formatDivisionLabel } from '../../../shared/utils/ui/formatters';
import { SIMPLIFIED_HIERARCHY } from '../../extraction/components/SimplifiedCategorySelector';
import GMVariantTable from './GMVariantTable';
import { GMDuplicateDialog } from './GMDuplicateDialog';
import { ImagePreviewDialog } from '@/shared/components/articles/ArticleSpecCard';

// Module-level segment range cache (shared across card instances, keyed by UPPER major category)
// BOM cost fields saved to gm_article_data NUMERIC(10,2) columns.
const GM_COST_FIELDS = new Set(['roughV2', 'vdrCost', 'finalCost']);

// A copy made with Duplicate keeps its source's hierarchy (the backend refuses these too).
const DUPLICATE_LOCKED_FIELDS = new Set(['division', 'subDivision', 'majorCategory']);

// GM MRP rule (BOM card), same as FG OTH GRID-1: RATE fills MRP = rate + 30%;
// a typed MRP must keep the markdown ((MRP − rate) ÷ MRP) between 15% and 50%, like FG.
const round2 = (n: number) => Math.round(n * 100) / 100;
const calcGmMrpFromRate = (rate: number): number => round2(rate * 1.3);
const GM_MARKDOWN_MIN = 15;
const GM_MARKDOWN_MAX = 50;
/** Allowed MRP for a rate: markdown 15% (min MRP, rounded up to the paisa) to 50% (max MRP). */
const gmMrpRange = (rate: number) => ({
  min: Math.ceil((rate / (1 - GM_MARKDOWN_MIN / 100)) * 100) / 100,
  max: round2(rate / (1 - GM_MARKDOWN_MAX / 100)),
});
const fmtRs = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

type SegmentRange = { segment_type: string; min: number; max: number };
const segmentRangeCache = new Map<string, SegmentRange[]>();

const fetchSegmentRangesFor = async (mc: string): Promise<SegmentRange[]> => {
  const key = (mc || '').trim().toUpperCase();
  if (!key) return [];
  if (segmentRangeCache.has(key)) return segmentRangeCache.get(key)!;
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

const computeSegmentFromMrp = (mrp: string | null | undefined, ranges: SegmentRange[]): string | null => {
  const m = parseFloat(String(mrp ?? ''));
  if (isNaN(m) || ranges.length === 0) return null;
  const match = ranges.find((r) => m >= r.min && m <= r.max);
  return match ? match.segment_type : null;
};

const f = (schemaKey: string) => SCHEMA_KEY_TO_EXCEL_ATTR[schemaKey] ?? schemaKey;

type GmFamilyAttr = { code: string; name: string; values: string[]; mandatory: boolean };

const gmGridAttrToFamilyAttr = (a: GmGridAttr): GmFamilyAttr => ({
  code: a.familyCode,
  name: a.familyName,
  values: a.values,
  mandatory: a.mandatory,
});

// GM grid attributes are dynamic per major category. When the grid has no
// readable family name, derive one from the code: GM_LENGTH_CM → "Length (cm)".
const UNIT_SUFFIX: Record<string, string> = { CM: '(cm)', MM: '(mm)', G: '(g)', KG: '(kg)', ML: '(ml)' };
const labelFromCode = (code: string): string => {
  const parts = code.replace(/^GM_/i, '').split('_').filter(Boolean);
  const unit = parts.length > 1 ? UNIT_SUFFIX[parts[parts.length - 1].toUpperCase()] : undefined;
  const text = (unit ? parts.slice(0, -1) : parts)
    .map((w) => (w.toUpperCase() === 'UOM' ? 'UOM' : w.toLowerCase()))
    .join(' ');
  return text ? text.charAt(0).toUpperCase() + text.slice(1) + (unit ? ` ${unit}` : '') : code;
};
const gmAttrLabel = (a: GmFamilyAttr): string =>
  a.name && a.name.trim() && a.name !== a.code ? a.name : labelFromCode(a.code);

// Fixed BOM dropdowns, shared by the card and the check below.
const GM_FASHION_TYPES = ['C'];
const GM_BUYING_TYPES = ['PLANNED', 'READY'];

export type InvalidGmValue = { label: string; value: string; allowed: string[] };

/**
 * Values that are not in their dropdown (2026-12-29, same rule as FG / Fabric). Lists come from
 * gm_major_category_grid_values of the article's major category. Upper/lower case is ignored, like the
 * server's modify check. Not checked: empty values, "-", typed attributes (no list), hidden attributes.
 * Call preloadGMGridFor(majorCategory) first.
 */
export function getInvalidGMDropdownValues(item: any): InvalidGmValue[] {
  const out: InvalidGmValue[] = [];
  const check = (label: string, raw: unknown, allowed: string[]) => {
    const value = String(raw ?? '').trim();
    if (!value || /^-+$/.test(value) || allowed.length === 0) return;
    if (!allowed.some((a) => a.trim().toUpperCase() === value.toUpperCase())) out.push({ label, value, allowed });
  };
  for (const a of getCachedGMGrid(item.majorCategory || '') ?? []) {
    check(`${gmAttrLabel(gmGridAttrToFamilyAttr(a))} (${a.familyCode})`, item[a.familyCode], a.values);
  }
  check('Fashion type', item.articleFashionType, GM_FASHION_TYPES);
  check('BUYING_TYPE', item.buyingType, GM_BUYING_TYPES);
  return out;
}

const RequiredMark = () => <span className="ml-0.5 text-red-500">*</span>;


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
]);

// Schema keys hidden from the article card entirely (display-only — the values
// are still extracted, stored, and sent to SAP). Shade & Weight were removed
// from the card on all approver pages by request.
const HIDDEN_CARD_SCHEMA_KEYS = new Set([
  'shade',
  'weight',
]);

const ATTRIBUTE_GROUPS: { group: string; color: string; fields: { field: string; schemaKey: string; freeText?: boolean }[] }[] = [
  {
    group: 'FAB',
    color: '#e6f4ff',
    fields: [
      { field: 'fabDiv', schemaKey: 'fab_div' },
      { field: 'yarn1', schemaKey: 'yarn_01' },
      { field: 'mainMvgr', schemaKey: 'main_mvgr' },
      { field: 'fabricMainMvgr', schemaKey: 'fabric_main_mvgr' },
      { field: 'fConstruction', schemaKey: 'f_construction' },
      { field: 'fWidth', schemaKey: 'f_width' },
      { field: 'mFab2', schemaKey: 'm_fab2' },
      { field: 'fCount', schemaKey: 'f_count' },
      { field: 'weave', schemaKey: 'weave' },
      { field: 'composition', schemaKey: 'composition' },
      { field: 'finish', schemaKey: 'finish' },
      { field: 'gsm', schemaKey: 'gsm' },
      { field: 'lycra', schemaKey: 'lycra_non_lycra' },
      { field: 'fabVdr', schemaKey: 'fab_vdr' },
      { field: 'fOunce', schemaKey: 'f_ounce' },
      { field: 'shade', schemaKey: 'shade', freeText: true },
      { field: 'weight', schemaKey: 'weight', freeText: true },
    ],
  },
];

// REFERENCE ARTICLE DESC source fields, in the user-confirmed sequence.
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
          className="flex h-6 w-full items-center justify-between rounded border border-input bg-background px-1.5 text-[13px]"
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
            className="h-7 text-[14px]"
          />
        </div>
        <div className="max-h-[240px] overflow-y-auto py-1">
          {filtered.map((c) => (
            <button
              key={c.code}
              type="button"
              onClick={() => onPick(c.code)}
              className={cn(
                'flex w-full items-center justify-between gap-2 px-2.5 py-1 text-left text-[14px] transition-colors hover:bg-primary/5',
                value === c.code && 'bg-primary/10 font-medium',
              )}
            >
              <span className="truncate">{c.name}</span>
              <span className="shrink-0 font-mono text-[13px] text-muted-foreground">{c.code}</span>
            </button>
          ))}
          {filtered.length === 0 && (
            <div className="px-2.5 py-2 text-[14px] text-muted-foreground">No colors match.</div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
};

type CardGroup = typeof ATTRIBUTE_GROUPS[number];

export interface ApproverArticleListProps {
  items: ApproverItem[];
  majorCategory: string;
  loading: boolean;
  selectedRowKeys: React.Key[];
  onSelectionChange: (keys: React.Key[]) => void;
  onSave: (item: ApproverItem, updates: Record<string, unknown>, options?: { silent?: boolean }) => void;
  onCreateFabricArticle: (item: ApproverItem) => void;
  onCreateBodyArticle: (item: ApproverItem) => void;
  /**
   * Modify an already-created (SAP-synced) article. Receives only the changed
   * fields. Used by the "Modify" button on the Created Articles page; pushes to
   * SAP first and persists locally only on success. Optional — pages that don't
   * support modify (new/old/rejected) simply omit it and the button is hidden.
   */
  onModify?: (item: ApproverItem, changes: Record<string, unknown>) => Promise<void>;
  onRefresh: () => void;
  pathType?: 'old' | 'new' | 'rejected' | 'created' | 'failed';
  hideGroups?: string[];
  fabHierarchy?: {
    divisions: string[];
    subDivsByDiv: Record<string, string[]>;
    majCatsBySubDiv: Record<string, string[]>;
    mcDesByMajCat: Record<string, string[]>;
  };
  /** When true, hides the "Create Body Article" button (e.g. on the Body Article detail page) */
  hideCreateBody?: boolean;
  /** When true, hides reference/article-desc fields and renames Article Number to Fabric Article Number. */
  isFGMode?: boolean;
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
    onModify,
    onRefresh,
    cardGroups,
    pathType,
    hideGroups,
    isFGMode,
    fabHierarchy,
  }: {
    item: ApproverItem;
    isSelected: boolean;
    onToggleSelect: (id: string) => void;
    onSave: (item: ApproverItem, updates: Record<string, unknown>, options?: { silent?: boolean }) => void;
    onCreateFabricArticle: (item: ApproverItem) => void;
    onCreateBodyArticle: (item: ApproverItem) => void;
    onModify?: (item: ApproverItem, changes: Record<string, unknown>) => Promise<void>;
    onRefresh: () => void;
    cardGroups: CardGroup[];
    pathType?: 'old' | 'new' | 'rejected' | 'created' | 'failed';
    hideGroups?: string[];
    isFGMode?: boolean;
    fabHierarchy?: {
      divisions: string[];
      subDivsByDiv: Record<string, string[]>;
      majCatsBySubDiv: Record<string, string[]>;
      mcDesByMajCat: Record<string, string[]>;
    };
  }) => {
    const [showVariants, setShowVariants] = useState(item.source === 'SRM');
    const [imgModalOpen, setImgModalOpen] = useState(false);
    const [localValues, setLocalValues] = useState<Record<string, string | null>>({});
    const [dupConfirmOpen, setDupConfirmOpen] = useState(false);
    const autoSavedFabDescRef = useRef<string | null>(null);
    const [gmDescFormat, setGmDescFormat] = useState<GmDescFormatRow[]>([]);
    // Search term for every dropdown on the card. A single shared term is
    // enough because only one dropdown (editingField) is open at a time.
    const [attrSearch, setAttrSearch] = useState('');

    // ── Created-page "Modify" flow ──────────────────────────────────────────
    // On the Created page, articles are already APPROVED + SAP-synced. We keep
    // them editable, but stage edits as `pendingChanges` instead of auto-saving;
    // the user then clicks "Modify" to push the diff to SAP (and only then the DB).
    const isModifyMode = pathType === 'created' && !!onModify;
    const [pendingChanges, setPendingChanges] = useState<Record<string, string | null>>({});
    const [modifying, setModifying] = useState(false);

    const prevItemRef = React.useRef<ApproverItem>(item);
    React.useEffect(() => {
      const prev = prevItemRef.current;
      prevItemRef.current = item;
      if (prev === item) return;
      setLocalValues((local) => {
        const next: Record<string, string | null> = {};
        for (const [k, v] of Object.entries(local)) {
          const itemVal = (item as any)[k] ?? null;
          const strItemVal = itemVal === null ? null : String(itemVal);
          if (strItemVal !== (v === null ? null : String(v ?? ''))) {
            // server wins
          } else {
            next[k] = v;
          }
        }
        return next;
      });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [item]);

    const effectiveMajCat = useMemo(() => {
      const raw = (localValues['majorCategory'] !== undefined ? localValues['majorCategory'] : item.majorCategory) || '';
      return normalizeMajorCategory(raw, item.division);
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [localValues['majorCategory'], item.majorCategory, item.division]);

    // Segment ranges for the current major category — auto-filled when MRP or MC changes
    const [segmentRanges, setSegmentRanges] = useState<SegmentRange[]>([]);
    const segmentRangesRef = useRef<SegmentRange[]>([]);
    segmentRangesRef.current = segmentRanges;

    useEffect(() => {
      if (!effectiveMajCat) return;
      fetchSegmentRangesFor(effectiveMajCat).then((ranges) => setSegmentRanges(ranges));
    }, [effectiveMajCat]);

    // Auto-correct segment when ranges first load (fixes articles saved before this feature)
    useEffect(() => {
      if (segmentRanges.length === 0) return;
      if (item.approvalStatus !== 'PENDING') return;
      const mrpVal = String((localValues['rate'] !== undefined ? localValues['rate'] : item.rate) ?? '');
      const expected = computeSegmentFromMrp(mrpVal, segmentRanges);
      if (!expected) return;
      const current = String((localValues['segment'] !== undefined ? localValues['segment'] : item.segment) ?? '');
      if (expected === current) return;
      setLocalValues((prev) => ({ ...prev, segment: expected }));
      if (!isModifyMode) {
        onSave({ ...item, segment: expected } as ApproverItem, { segment: expected } as Record<string, unknown>, { silent: true });
      }
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [segmentRanges]);

    // GM attribute grid values for this article's major category
    const [gmFamilyAttrs, setGmFamilyAttrs] = useState<GmFamilyAttr[]>([]);
    const [gmGridLoaded, setGmGridLoaded] = useState(false);
    useEffect(() => {
      if (!effectiveMajCat) { setGmFamilyAttrs([]); setGmGridLoaded(true); return; }
      setGmGridLoaded(false);
      preloadGMGridFor(effectiveMajCat)
        .then((attrs) => setGmFamilyAttrs(attrs.map(gmGridAttrToFamilyAttr)))
        .catch(() => setGmFamilyAttrs([]))
        .finally(() => setGmGridLoaded(true));
    }, [effectiveMajCat]);

    const [editingField, setEditingField] = useState<string | null>(null);

    // Vendor autocomplete state
    // null = not typed yet (show the saved name); '' = the user cleared the box.
    const [vendorQuery, setVendorQuery] = useState<string | null>(null);
    const [vendorOptions, setVendorOptions] = useState<AutocompleteOption[]>([]);
    const [vendorSearching, setVendorSearching] = useState(false);
    const vendorDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

    const [failedImg, setFailedImg] = useState(false);
    const [refreshedUrl, setRefreshedUrl] = useState<string | null>(null);
    const refreshAttempted = React.useRef(false);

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
        (cardGroups.find((g) => g.group === 'FAB' || g.group === 'FABRIC')?.fields ?? []).filter(
          (f) => !f.freeText && f.field !== 'mainMvgr',
        ),
      [cardGroups],
    );

    // Fetch description format for this GM article's major category (non-FG only).
    useEffect(() => {
      if (isFGMode || !item.majorCategory) return;
      preloadGMDescFormatFor(item.majorCategory).then(setGmDescFormat);
    }, [isFGMode, item.majorCategory]);

    const getFieldVal = useCallback(
      (field: string) => {
        const v = localValues[field] !== undefined ? localValues[field] : (item as any)[field];
        return v ? String(v).trim() : null;
      },
      [localValues, item],
    );

    // Rebuild description in local state whenever item data or format changes.
    // GM: always recomputed from format — field is read-only, user cannot override.
    // FG: always rebuilt from FAB_FIELDS (existing behaviour).
    React.useEffect(() => {
      if (item.approvalStatus !== 'PENDING') return;
      setLocalValues((prev) => {
        const getVal = (field: string) => {
          const v = prev[field] !== undefined ? prev[field] : (item as any)[field];
          return v ? String(v).trim() : null;
        };
        const updates: Record<string, string | null> = {};
        if (!isFGMode && gmDescFormat.length > 0) {
          const parts = gmDescFormat
            .map((f) => getVal(f.familyCode))
            .filter((v): v is string => Boolean(v) && !/^-+$/.test(v));
          const desc = parts.length > 0 ? parts.join('-').replace(/-{2,}/g, '-').replace(/-+$/, '') : null;
          if (desc !== null && desc !== prev['fabricArticleDescription']) updates['fabricArticleDescription'] = desc;
        } else if (isFGMode) {
          const fabParts = FAB_FIELDS.map((f) => getVal(f.field)).filter((v): v is string => Boolean(v) && !/^-+$/.test(v));
          const fabJoined = fabParts.length > 0 ? fabParts.join('-').replace(/-{2,}/g, '-').replace(/-+$/, '') : null;
          if (fabJoined !== null && fabJoined !== prev['fabricArticleDescription']) updates['fabricArticleDescription'] = fabJoined;
        }
        return Object.keys(updates).length > 0 ? { ...prev, ...updates } : prev;
      });
    }, [item, FAB_FIELDS, isFGMode, gmDescFormat]);

    // Auto-save the computed description to DB whenever it drifts from the stored value.
    // GM: always overwrites — description is system-generated, not user-editable.
    // FG: only fills if empty (don't overwrite manually set values).
    React.useEffect(() => {
      if (item.approvalStatus !== 'PENDING') return;

      let computed: string | null = null;

      if (!isFGMode) {
        if (gmDescFormat.length === 0) return;
        const gmParts = gmDescFormat
          .map((f) => {
            const v = localValues[f.familyCode] !== undefined ? localValues[f.familyCode] : (item as any)[f.familyCode];
            return v ? String(v).trim() : null;
          })
          .filter((v): v is string => Boolean(v) && !/^-+$/.test(v));
        if (gmParts.length === 0) return;
        computed = gmParts.join('-').replace(/-{2,}/g, '-').replace(/-+$/, '');
      } else {
        if (item.fabricArticleDescription) return; // FG: don't overwrite existing
        const effectiveFabFields = FAB_FIELDS.length > 0
          ? FAB_FIELDS
          : (ATTRIBUTE_GROUPS.find((g) => g.group === 'FAB')?.fields ?? []).filter(
              (f) => !f.freeText && f.field !== 'mainMvgr',
            );
        const fabParts = effectiveFabFields
          .map((f) => {
            const v = localValues[f.field] !== undefined ? localValues[f.field] : (item as any)[f.field];
            return v ? String(v).trim() : null;
          })
          .filter((v): v is string => Boolean(v) && !/^-+$/.test(v));
        if (fabParts.length === 0) return;
        computed = fabParts.join('-').replace(/-{2,}/g, '-').replace(/-+$/, '');
      }

      if (computed === null || computed === item.fabricArticleDescription) return;
      if (autoSavedFabDescRef.current === computed) return;
      autoSavedFabDescRef.current = computed;
      onSave({ ...item, fabricArticleDescription: computed } as ApproverItem, { fabricArticleDescription: computed }, { silent: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [item.id, item.fabricArticleDescription, FAB_FIELDS, isFGMode, localValues, gmDescFormat]);

    // APPROVED/REJECTED articles are normally read-only. EXCEPTION: on the
    // Created page (modify mode) we keep them editable so the user can stage
    // changes and push them to SAP via the "Modify" button.
    const isLocked = (item.approvalStatus === 'APPROVED' || item.approvalStatus === 'REJECTED') && !isModifyMode;
    const status = getDisplayStatus(item);

    // Created-article identity/price fields are LOCKED even in modify mode — they
    // are fixed at creation time and must never be edited afterward (so they can
    // neither reach SAP nor change the local DB). The user cannot open these fields.
    // GM Modify (2026-12-08): COST/RATE + MRP open for ADMIN / APPROVER / GM_APPROVER
    // (segment follows them); vendor always locked. GRC lock: once goods are received
    // (v2srm article_last_grc, only to grey out — the backend re-checks SAP EKBE).
    const canEditPrice = useMemo(() => {
      try {
        const u = JSON.parse(localStorage.getItem('user') || 'null');
        return ['ADMIN', 'APPROVER', 'GM_APPROVER'].includes(String(u?.role || ''));
      } catch { return false; }
    }, []);
    const [grcLock, setGrcLock] = useState<{ locked: boolean; message?: string } | null>(null);
    useEffect(() => {
      if (!isModifyMode || !item.id || !canEditPrice) { setGrcLock(null); return; }
      let stop = false;
      fetch(`${APP_CONFIG.api.baseURL}/approver/gm-articles/${item.id}/grc`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('authToken')}` },
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => { if (!stop) setGrcLock(j); })
        .catch(() => { if (!stop) setGrcLock(null); });
      return () => { stop = true; };
    }, [isModifyMode, item.id, canEditPrice]);
    const grcLocked = !!grcLock?.locked;
    const MODIFY_LOCKED_FIELDS = new Set<string>([
      'vendorCode', 'vendorName', 'colour',
      'designNumber', 'division', 'subDivision', 'majorCategory', 'segment',
      ...(canEditPrice && !grcLocked ? [] : ['mrp', 'rate']),
    ]);
    const isFieldLocked = (field: string) =>
      isLocked
      || (isModifyMode && MODIFY_LOCKED_FIELDS.has(field))
      || (!!item.isDuplicate && DUPLICATE_LOCKED_FIELDS.has(field));

    // Division is non-editable for APPROVER/CATEGORY_HEAD users locked to a specific division
    const canEditDivision = useMemo(() => {
      if (isLocked) return false;
      if (isModifyMode) return false; // locked on the Created page
      if (item.isDuplicate) return false;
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
    }, [isLocked, isModifyMode, item.isDuplicate]);

    const imgSrc = refreshedUrl || item.imageUrl;
    const imgUrl = imgSrc && !failedImg ? getImageUrl(imgSrc) : null;
    // Front / Back photo switch (back photo only when SRM sent one).
    const [showBackImg, setShowBackImg] = useState(false);
    const [backImgFailed, setBackImgFailed] = useState(false);
    useEffect(() => {
      setShowBackImg(false);
      setBackImgFailed(false);
    }, [item.id]);
    const backImgUrl = item.backImageUrl ? getImageUrl(item.backImageUrl) : null;
    const showingBack = showBackImg && !!backImgUrl;
    const shownImgUrl = showingBack ? (backImgFailed ? null : backImgUrl) : imgUrl;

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

    const calcMrpFromRate = calcGmMrpFromRate;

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
              label: (
                <div className="flex justify-between gap-2">
                  <span className="font-medium">{v.vendorName}</span>
                  <span className="text-[13px] text-muted-foreground">
                    {v.vendorCode}
                    {v.vendorCity ? ` · ${v.vendorCity}` : ''}
                  </span>
                </div>
              ),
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
    const pickVendor = (val: string, option: AutocompleteOption) => {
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

    const handleSave = (field: string, value: string | null) => {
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
      const updates: Record<string, string | null> = { [field]: value };
      if (field === 'rate') {
        const rate = parseFloat(String(value ?? ''));
        // A new rate always resets MRP to rate + 30% (same as FG).
        if (!isNaN(rate) && rate > 0) updates['mrp'] = String(calcMrpFromRate(rate));
        const seg = computeSegmentFromMrp(value, segmentRangesRef.current);
        if (seg) updates['segment'] = seg;
      }
      if (field === 'majorCategory' && value) {
        const newMcCode = getMcCodeByMajorCategory(value);
        if (newMcCode) updates['mcCode'] = newMcCode;
        const mcDesOptions = fabHierarchy?.mcDesByMajCat[value] ?? [];
        if (mcDesOptions.length > 0) updates['mcDescription'] = mcDesOptions[0];
        const currentMrp = getValue('rate');
        fetchSegmentRangesFor(value).then((ranges) => {
          setSegmentRanges(ranges);
          const seg = computeSegmentFromMrp(currentMrp, ranges);
          if (seg) {
            setLocalValues((prev) => ({ ...prev, segment: seg }));
            onSave({ ...item, segment: seg } as ApproverItem, { segment: seg } as Record<string, unknown>);
          }
        });
        // Null only attributes that belong to the OLD category but NOT the new one.
        // Attributes shared between both categories keep their values.
        const applyAttrNulls = (newCatAttrs: { familyCode: string }[]) => {
          const newFamilyCodes = new Set(newCatAttrs.map((a) => a.familyCode));
          const nulls: Record<string, null> = {};
          for (const attr of gmFamilyAttrs) {
            if (!newFamilyCodes.has(attr.code)) {
              nulls[attr.code] = null;
            }
          }
          return nulls;
        };
        const cached = getCachedGMGrid(value);
        if (cached !== null) {
          Object.assign(updates, applyAttrNulls(cached));
        } else {
          // Grid not cached yet — fetch async then send a follow-up save
          const oldAttrs = [...gmFamilyAttrs];
          preloadGMGridFor(value).then((newCatAttrs) => {
            const newFamilyCodes = new Set(newCatAttrs.map((a) => a.familyCode));
            const nullUpdates: Record<string, null> = {};
            for (const attr of oldAttrs) {
              if (!newFamilyCodes.has(attr.code)) nullUpdates[attr.code] = null;
            }
            if (Object.keys(nullUpdates).length > 0) {
              onSave({ ...item, ...nullUpdates } as ApproverItem, nullUpdates as Record<string, unknown>, { silent: true });
            }
          });
        }
      }
      // Recompute fabricArticleDescription when a relevant attribute changes.
      const getVal = (f: string) => {
        const v = updates[f] !== undefined ? updates[f] : (localValues[f] !== undefined ? localValues[f] : (item as any)[f]);
        return v ? String(v).trim() : null;
      };
      if (!isFGMode && gmDescFormat.length > 0) {
        // GM mode: rebuild from description format table when any format field changes
        const gmFormatKeys = new Set(gmDescFormat.map((f) => f.familyCode));
        if (gmFormatKeys.has(field)) {
          const gmParts = gmDescFormat.map((f) => getVal(f.familyCode)).filter((v): v is string => Boolean(v) && !/^-+$/.test(v));
          const newDesc = gmParts.length > 0 ? gmParts.join('-').replace(/-{2,}/g, '-').replace(/-+$/, '') : null;
          if (newDesc) updates['fabricArticleDescription'] = newDesc;
        }
      } else if (isFGMode) {
        // FG mode: rebuild from FAB_FIELDS when a fabric attribute changes
        const fabFieldKeys = new Set(FAB_FIELDS.map((ff) => ff.field));
        if (fabFieldKeys.has(field)) {
          const fabParts = FAB_FIELDS.map((f) => getVal(f.field)).filter((v): v is string => Boolean(v) && !/^-+$/.test(v));
          const newFabDesc = fabParts.length > 0 ? fabParts.join('-').replace(/-{2,}/g, '-').replace(/-+$/, '') : null;
          if (newFabDesc) updates['fabricArticleDescription'] = newFabDesc;
        }
      }
      setLocalValues((prev) => ({ ...prev, ...updates }));
      setEditingField(null);
      if (isModifyMode) {
        // Stage the edit; it is pushed to SAP + DB only when the user clicks "Modify".
        setPendingChanges((prev) => ({ ...prev, ...updates }));
        return;
      }
      onSave({ ...item, ...updates } as ApproverItem, updates as Record<string, unknown>);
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
    const rateNum = parseFloat(String(getValue('rate') ?? ''));
    const mrpNum  = parseFloat(String(getValue('mrp')  ?? ''));
    const markdown =
      !isNaN(rateNum) && !isNaN(mrpNum) && mrpNum > 0
        ? (((mrpNum - rateNum) / mrpNum) * 100).toFixed(1) + '%'
        : '—';
    const afterTax =
      !isNaN(rateNum) && !isNaN(mrpNum) && mrpNum > 0
        ? (((mrpNum - rateNum * 1.05) / mrpNum) * 100).toFixed(1) + '%'
        : '—';

    // ─── Card layout (design H) ─────────────────────────────────────────────────
    // Left rail: photo + "Article details" (all identity fields as real inputs).
    // Right: GM grid (dynamic per major category, Required / Optional), then a
    // separate BOM card, then colour variants. Every state colour is slate.

    const FIELD_LABEL = 'flex min-w-0 flex-col gap-[3px] text-[14px] font-semibold text-slate-600';
    const FIELD_INPUT =
      'h-[34px] rounded-lg border-slate-200 bg-white px-2.5 text-[15px] font-medium text-slate-900 shadow-none ' +
      'hover:border-slate-400 focus-visible:border-slate-500 focus-visible:ring-slate-400/25 ' +
      'disabled:bg-slate-50 disabled:text-slate-500 disabled:opacity-100';
    const FIELD_BOX =
      'flex h-[34px] w-full min-w-0 items-center justify-between gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 ' +
      'text-left text-[15px] font-medium text-slate-900 transition-colors hover:border-slate-400 ' +
      'focus:outline-none focus-visible:border-slate-500 focus-visible:ring-[3px] focus-visible:ring-slate-400/25 ' +
      'data-[state=open]:border-slate-500 data-[state=open]:ring-[3px] data-[state=open]:ring-slate-400/25 ' +
      'disabled:cursor-not-allowed disabled:bg-slate-50 disabled:text-slate-500 disabled:hover:border-slate-200';
    const OPTION_ROW = 'flex w-full flex-col px-3 py-1.5 text-left text-[14px] hover:bg-slate-100';

    const readField = (field: string): string => String(getValue(field) ?? '').trim();

    // Text input that saves on blur / Enter, and only when the value changed.
    // Keyed on the current value so a server or auto-calculated change (e.g. MRP
    // from rate) re-seeds the box.
    const renderTextField = (
      field: string,
      label: React.ReactNode,
      opts: { value?: string; disabled?: boolean; placeholder?: string; mono?: boolean; invalid?: boolean; hint?: string } = {},
    ) => {
      const current = opts.value ?? readField(field);
      return (
        <label key={field} className={FIELD_LABEL}>
          <span>{label}</span>
          <Input
            key={`${field}:${current}`}
            defaultValue={current}
            disabled={opts.disabled}
            placeholder={opts.disabled ? '—' : opts.placeholder}
            invalid={opts.invalid}
            className={cn(FIELD_INPUT, opts.mono && 'font-mono text-[14.5px]')}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            onBlur={(e) => {
              const next = e.target.value.trim();
              if (next === current) return;
              if (field === 'vendorCode' && next && !/^\d{6}$/.test(next)) {
                message.error('Vendor Code must be exactly 6 digits');
                e.target.value = current;
                return;
              }
              if (GM_COST_FIELDS.has(field) && next && !/^\d+(\.\d{1,2})?$/.test(next)) {
                message.error('Enter a number with up to 2 decimals');
                e.target.value = current;
                return;
              }
              // MRP typed by hand: markdown ((MRP − rate) ÷ MRP) must be 15–50%, same as FG.
              if (field === 'mrp' && next) {
                const mrp = parseFloat(next);
                const rate = parseFloat(String(getValue('rate') ?? ''));
                if (isNaN(mrp)) {
                  message.error('Enter a valid MRP');
                  e.target.value = current;
                  return;
                }
                if (!isNaN(rate) && rate > 0) {
                  const md = mrp > 0 ? ((mrp - rate) / mrp) * 100 : -Infinity;
                  if (md < GM_MARKDOWN_MIN || md > GM_MARKDOWN_MAX) {
                    const { min, max } = gmMrpRange(rate);
                    notification.error({
                      message: `MRP ${fmtRs(mrp)} not saved — markdown ${isFinite(md) ? md.toFixed(1) : '—'}% is too ${md > GM_MARKDOWN_MAX ? 'high' : 'low'}`,
                      description:
                        `Markdown must be between ${GM_MARKDOWN_MIN}% (min) and ${GM_MARKDOWN_MAX}% (max). `
                        + `For Rate ${fmtRs(rate)}, enter an MRP from ${fmtRs(min)} to ${fmtRs(max)}.`,
                    });
                    e.target.value = current;
                    return;
                  }
                }
              }
              handleSave(field, next || null);
            }}
          />
          {opts.hint && (
            <span className="text-[12.5px] font-normal tabular-nums text-slate-500">{opts.hint}</span>
          )}
        </label>
      );
    };

    // Searchable single-select shown as a normal field box.
    const renderPickField = (opts: {
      id: string;
      label: React.ReactNode;
      value: string;
      placeholder: string;
      options: string[];
      onPick: (v: string | null) => void;
      disabled?: boolean;
      invalid?: boolean;
      emptyText?: string;
      allowClear?: boolean;
      optionLabel?: (v: string) => string;
    }) => {
      const open = editingField === `pick_${opts.id}`;
      const show = (v: string) => opts.optionLabel?.(v) ?? v;
      const q = attrSearch.trim().toLowerCase();
      const filtered = opts.options.filter((o) => o.toLowerCase().includes(q) || show(o).toLowerCase().includes(q));
      return (
        <div key={opts.id} className={FIELD_LABEL}>
          <span>{opts.label}</span>
          <Popover
            open={open}
            onOpenChange={(o) => {
              setEditingField(o ? `pick_${opts.id}` : null);
              setAttrSearch('');
            }}
          >
            <PopoverTrigger asChild>
              <button
                type="button"
                disabled={opts.disabled}
                className={cn(FIELD_BOX, opts.invalid && 'border-red-300 bg-red-50/60')}
              >
                <span className={cn('truncate', !opts.value && 'font-normal text-slate-400')}>
                  {opts.value ? show(opts.value) : opts.disabled ? '—' : opts.placeholder}
                </span>
                {!opts.disabled && <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
              </button>
            </PopoverTrigger>
            <PopoverContent className="w-[var(--radix-popover-trigger-width)] min-w-56 p-0" align="start">
              <div className="flex items-center border-b px-2 py-1.5">
                <Search className="mr-1.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                <input
                  autoFocus
                  value={attrSearch}
                  onChange={(e) => setAttrSearch(e.target.value)}
                  placeholder="Search..."
                  className="flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground"
                />
              </div>
              {opts.allowClear && opts.value && (
                <button
                  type="button"
                  onClick={() => opts.onPick(null)}
                  className="flex w-full items-center gap-1.5 border-b px-3 py-1.5 text-left text-[14px] font-medium text-red-600 hover:bg-red-50"
                >
                  <X className="h-3 w-3 shrink-0" />
                  Clear selection
                </button>
              )}
              <div className="max-h-60 overflow-y-auto py-1">
                {filtered.length === 0 ? (
                  <div className="px-3 py-2 text-[14px] text-muted-foreground">{opts.emptyText ?? 'No options found'}</div>
                ) : (
                  filtered.map((o) => (
                    <button
                      key={o}
                      type="button"
                      onClick={() => opts.onPick(o)}
                      className={cn(OPTION_ROW, o === opts.value && 'bg-slate-100 font-semibold')}
                    >
                      {show(o)}
                    </button>
                  ))
                )}
              </div>
            </PopoverContent>
          </Popover>
        </div>
      );
    };

    // ── Article details: option lists from the hierarchy ──
    const currentDivision = readField('division');
    const currentSubDiv = readField('subDivision');
    const currentMajCat = effectiveMajCat || readField('majorCategory');
    const divisionOptions = fabHierarchy?.divisions ?? [];
    const subDivOptions =
      currentDivision && fabHierarchy?.subDivsByDiv[currentDivision]
        ? fabHierarchy.subDivsByDiv[currentDivision]
        : Object.values(fabHierarchy?.subDivsByDiv ?? {}).flat();
    const majCatOptions = (() => {
      let cats: string[];
      if (currentSubDiv && fabHierarchy?.majCatsBySubDiv[currentSubDiv]) {
        cats = fabHierarchy.majCatsBySubDiv[currentSubDiv];
      } else if (currentDivision && fabHierarchy?.subDivsByDiv[currentDivision]) {
        cats = fabHierarchy.subDivsByDiv[currentDivision].flatMap((sd) => fabHierarchy!.majCatsBySubDiv[sd] ?? []);
      } else {
        cats = Object.values(fabHierarchy?.majCatsBySubDiv ?? {}).flat();
      }
      return Array.from(new Set(cats)).sort();
    })();
    const mcDesOptions = fabHierarchy?.mcDesByMajCat[readField('majorCategory') || currentMajCat] ?? [];

    const saveDivision = (val: string | null) => {
      // Changing division resets subDivision (no longer valid)
      const updates = { division: val || null, subDivision: null as string | null };
      setLocalValues((prev) => ({ ...prev, ...updates }));
      setEditingField(null);
      setAttrSearch('');
      if (isModifyMode) {
        setPendingChanges((prev) => ({ ...prev, ...updates }));
      } else {
        onSave({ ...item, ...updates } as ApproverItem, updates as Record<string, unknown>);
      }
    };
    const pickAndSave = (field: string) => (v: string | null) => {
      handleSave(field, v);
      setAttrSearch('');
    };

    const designLocked = item.approvalStatus !== 'PENDING' && item.sapSyncStatus !== 'FAILED';
    const articleNumberEditable = !isFGMode ? false : !item.sapArticleId && !item.fabricArticleNumber && !isFieldLocked('articleNumber');
    const vendorCodeVal = readField('vendorCode');
    const vendorNameVal = readField('vendorName');
    const createdAtRaw = (pathType === 'created' ? item.updatedAt : item.createdAt) || item.updatedAt || item.createdAt;

    // ── GM grid: attributes come from the major category, never hard-coded ──
    const gmRows = gmFamilyAttrs.map((attr) => ({ attr, value: readField(attr.code) }));
    const gmRequiredRows = gmRows.filter((r) => r.attr.mandatory);
    const gmOptionalRows = gmRows.filter((r) => !r.attr.mandatory);
    const gmFilledCount = gmRows.filter((r) => r.value).length;
    const gmRequiredDone = gmRequiredRows.filter((r) => r.value).length;

    const renderGmRow = ({ attr, value }: { attr: GmFamilyAttr; value: string }) => {
      const locked = isFieldLocked(attr.code);
      const isEditing = editingField === attr.code;
      const missing = attr.mandatory && !value && !isLocked;
      const freeText = attr.values.length === 0;
      const q = attrSearch.trim().toLowerCase();
      return (
        <div
          key={attr.code}
          className="grid min-h-[48px] grid-cols-[minmax(0,1fr)_minmax(0,1fr)] items-center gap-2.5 border-b border-slate-100 px-4 py-1.5 @2xl:border-r @2xl:even:border-r-0"
        >
          <span className="flex min-w-0 flex-col gap-1">
            <span className="truncate text-[15px] font-semibold leading-[18px] text-slate-900">
              {gmAttrLabel(attr)}
              {attr.mandatory && <RequiredMark />}
            </span>
            <span className="truncate font-mono text-[13px] leading-[14px] text-slate-500">{attr.code}</span>
          </span>
          {freeText ? (
            <Input
              key={`${attr.code}:${value}`}
              defaultValue={value}
              disabled={locked}
              placeholder={locked ? '—' : 'Type value'}
              invalid={missing}
              className={cn(FIELD_INPUT, 'h-8')}
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              onBlur={(e) => {
                const next = e.target.value.trim();
                if (next !== value) handleSave(attr.code, next || null);
              }}
            />
          ) : (
            <Popover
              open={isEditing}
              onOpenChange={(o) => {
                setEditingField(o ? attr.code : null);
                setAttrSearch('');
              }}
            >
              <PopoverTrigger asChild>
                <button
                  type="button"
                  disabled={locked}
                  className={cn(
                    FIELD_BOX,
                    'h-8',
                    !value && 'border-dashed border-slate-300 bg-slate-50 font-normal text-slate-400',
                    missing && 'border-red-300 bg-red-50/60 text-red-600',
                  )}
                >
                  <span className="truncate">{value || (locked ? '—' : missing ? 'Required — choose…' : 'Choose…')}</span>
                  {!locked && <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
                </button>
              </PopoverTrigger>
              <PopoverContent className="w-[var(--radix-popover-trigger-width)] min-w-56 p-0" align="end">
                <div className="flex items-center border-b px-2 py-1.5">
                  <Search className="mr-1.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <input
                    autoFocus
                    value={attrSearch}
                    onChange={(e) => setAttrSearch(e.target.value)}
                    placeholder="Search..."
                    className="flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground"
                  />
                </div>
                {value && (
                  <button
                    type="button"
                    onClick={() => {
                      handleSave(attr.code, null);
                      setAttrSearch('');
                    }}
                    className="flex w-full items-center gap-1.5 border-b px-3 py-1.5 text-left text-[14px] font-medium text-red-600 hover:bg-red-50"
                  >
                    <X className="h-3 w-3 shrink-0" />
                    Clear selection
                  </button>
                )}
                <div className="max-h-60 overflow-y-auto py-1">
                  {(() => {
                    const matches = attr.values.filter((v) => v.toLowerCase().includes(q));
                    if (matches.length === 0) {
                      return <div className="px-3 py-2 text-[14px] text-muted-foreground">No options found</div>;
                    }
                    return matches.map((v) => (
                      <button
                        key={v}
                        type="button"
                        onClick={() => {
                          handleSave(attr.code, v);
                          setAttrSearch('');
                        }}
                        className={cn(OPTION_ROW, v === value && 'bg-slate-100 font-semibold')}
                      >
                        {v}
                      </button>
                    ));
                  })()}
                </div>
              </PopoverContent>
            </Popover>
          )}
        </div>
      );
    };

    // ── BOM card fields ──
    type BomField = {
      label: string;
      field: string;
      mandatory: boolean;
      kind: 'text' | 'pick' | 'colour' | 'markdown' | 'afterTax';
      options?: string[];
    };
    const BOM_FIELDS: BomField[] = [
      ...(!isFGMode
        ? ([
            { label: 'Cost / rate', field: 'rate', mandatory: true, kind: 'text' },
            { label: 'MRP', field: 'mrp', mandatory: true, kind: 'text' },
            { label: 'Markdown', field: '_markdown', mandatory: false, kind: 'markdown' },
            { label: 'After tax', field: '_afterTax', mandatory: false, kind: 'afterTax' },
            ...(item.source !== 'SRM' ? [{ label: 'Base colour', field: 'colour', mandatory: false, kind: 'colour' }] : []),
          ] as BomField[])
        : []),
      { label: 'Fashion type', field: 'articleFashionType', mandatory: true, kind: 'pick', options: GM_FASHION_TYPES },
      // BUYING_TYPE: fixed PLANNED / READY, mandatory, DB only (not sent to SAP).
      { label: 'BUYING_TYPE', field: 'buyingType', mandatory: true, kind: 'pick', options: GM_BUYING_TYPES },
      ...(!isFGMode
        ? ([
            { label: 'Segment', field: 'segment', mandatory: true, kind: 'text' },
            { label: 'Rough V2', field: 'roughV2', mandatory: false, kind: 'text' },
            { label: 'Vendor cost', field: 'vdrCost', mandatory: false, kind: 'text' },
            { label: 'Final cost', field: 'finalCost', mandatory: false, kind: 'text' },
          ] as BomField[])
        : []),
      ...(isFGMode
        ? ([
            { label: 'Vendor fabric rate', field: 'fabricRate', mandatory: false, kind: 'text' },
            { label: 'V2 fabric rate', field: 'v2FabricRate', mandatory: false, kind: 'text' },
            { label: 'Value add acc. cost', field: 'valueAddCost', mandatory: false, kind: 'text' },
          ] as BomField[])
        : []),
    ];
    const bomRequired = BOM_FIELDS.filter((b) => b.mandatory);
    const bomRequiredDone = bomRequired.filter((b) => readField(b.field)).length;
    const colourName = (code: string) => {
      const c = masterColors.find((m) => m.code === code);
      return c ? `${c.name} · ${c.code}` : code;
    };

    const renderBomField = (bom: BomField) => {
      const label = (
        <>
          {bom.label}
          {bom.mandatory && <RequiredMark />}
        </>
      );
      if (bom.kind === 'markdown' || bom.kind === 'afterTax') {
        return (
          <div key={bom.field} className={FIELD_LABEL}>
            <span>{label}</span>
            <span className="flex h-[34px] items-center rounded-lg bg-slate-100 px-2.5 text-[15px] font-semibold tabular-nums text-slate-900">
              {bom.kind === 'markdown' ? markdown : afterTax}
            </span>
          </div>
        );
      }
      const value = readField(bom.field);
      const locked = isFieldLocked(bom.field);
      const missing = bom.mandatory && !value && !isLocked;
      if (bom.kind === 'colour' || bom.kind === 'pick') {
        return renderPickField({
          id: `bom_${bom.field}`,
          label,
          value,
          placeholder: 'Choose…',
          options: bom.kind === 'colour' ? masterColors.map((c) => c.code) : bom.options ?? [],
          optionLabel: bom.kind === 'colour' ? colourName : undefined,
          onPick: pickAndSave(bom.field),
          disabled: locked,
          invalid: missing,
        });
      }
      // MRP: the range that will be accepted for the current rate, shown under the box.
      const hint =
        bom.field === 'mrp' && !isNaN(rateNum) && rateNum > 0
          ? `${fmtRs(gmMrpRange(rateNum).min)} – ${fmtRs(gmMrpRange(rateNum).max)}`
          : undefined;
      return renderTextField(bom.field, label, { value, disabled: locked, invalid: missing, placeholder: 'Type value', hint });
    };

    const CARD = 'overflow-hidden rounded-xl border border-slate-200 bg-white';
    const countPill = (done: number, total: number) => (
      <span
        className={cn(
          'shrink-0 rounded-full px-2.5 py-0.5 text-[14px] font-bold tabular-nums',
          done === total ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800',
        )}
      >
        Required {done}/{total}
      </span>
    );

    return (
      <>
        <div
          key={item.id}
          className="animate-in flex flex-col overflow-hidden rounded-xl border bg-slate-50/70 shadow-sm transition-all fade-in-50 slide-in-from-bottom-1 duration-300"
          style={{ borderColor }}
        >
          {/* ─── Header strip: selection, status, title, per-article actions ─── */}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 bg-slate-800 px-4 py-2.5 text-white">
            <Checkbox
              checked={isSelected}
              disabled={item.approvalStatus === 'REJECTED'}
              onCheckedChange={() => onToggleSelect(item.id)}
              className="border-white/60 bg-white/10 data-[state=checked]:bg-white data-[state=checked]:text-slate-800"
            />
            <div className="flex min-w-0 flex-1 flex-col">
              <strong className="truncate text-[16px] font-semibold">
                {[currentMajCat, readField('designNumber')].filter(Boolean).join(' · ') || 'Untitled article'}
              </strong>
              <span className="truncate text-[14px] text-slate-300">
                {[vendorNameVal, item.pptNumber ? `PPT ${item.pptNumber}` : null, item.sapArticleId || item.articleNumber]
                  .filter(Boolean)
                  .join(' · ') || '—'}
              </span>
            </div>
            <Badge
              style={{ background: status.color + 'cc', color: '#fff', borderColor: status.color }}
              className="border px-2 py-0.5 text-[12px] font-semibold uppercase tracking-wider"
            >
              {status.label}
            </Badge>
            {item.isDuplicate && (
              <Tooltip title="Copy of another article. Division, sub-division and major category can't be changed.">
                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-white/40 px-2 py-0.5 text-[12px] font-semibold text-slate-100">
                  <Copy className="h-3 w-3" /> Duplicate copy
                </span>
              </Tooltip>
            )}
            {item.sapSyncMessage && (
              <Tooltip
                title={
                  <div className="max-h-[260px] overflow-y-auto text-[14px]">
                    <div className="mb-1.5 text-[15px] font-bold text-red-700">⚠ SAP Remark</div>
                    {item.displayError ? (
                      <>
                        {/* Plain-language reason first, SAP's own text below (same as FG). */}
                        <div className="whitespace-pre-wrap font-semibold leading-relaxed">{item.displayError}</div>
                        <div className="mt-2 border-t border-white/20 pt-1.5 text-[12px] uppercase tracking-wide opacity-70">SAP message</div>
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
            {isModifyMode && (
              <Button
                size="sm"
                onClick={handleModify}
                disabled={Object.keys(pendingChanges).length === 0 || modifying}
                className="h-8 border-none bg-white px-3 text-[14px] font-semibold text-slate-800 shadow-sm hover:bg-slate-100 disabled:bg-white/20 disabled:text-white/50"
              >
                {modifying ? <Spinner size="sm" /> : <Wand2 />}
                {modifying ? 'Modifying…' : 'Modify'}
                {Object.keys(pendingChanges).length > 0 && !modifying && (
                  <span className="ml-1 rounded-full bg-slate-800/10 px-1.5 text-[12px] tabular-nums">
                    {Object.keys(pendingChanges).length}
                  </span>
                )}
              </Button>
            )}
            {pathType === 'new' && item.approvalStatus === 'PENDING' && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setDupConfirmOpen(true)}
                className="h-8 border-white/40 bg-white/10 text-white hover:bg-white/20 hover:text-white"
              >
                <Copy />
                Duplicate
              </Button>
            )}
          </div>

          {/* ─── Body: details rail | GM grid + BOM + variants ─── */}
          <div className="grid items-start gap-3 p-3 lg:grid-cols-[clamp(360px,42%,560px)_minmax(0,1fr)]">
            <aside className="flex min-w-0 flex-col gap-3">
              {/* Photo */}
              <div className="group relative aspect-[5/4] w-full overflow-hidden rounded-xl border border-slate-200 bg-gradient-to-br from-slate-50 to-slate-100">
                {shownImgUrl ? (
                  <img
                    src={shownImgUrl}
                    alt=""
                    className="block h-full w-full cursor-zoom-in object-contain p-3"
                    onError={showingBack ? () => setBackImgFailed(true) : handleImgError}
                    onClick={() => setImgModalOpen(true)}
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-[16px] text-muted-foreground">
                    {showingBack ? 'Back photo unavailable' : 'No Image'}
                  </div>
                )}
                {backImgUrl && (
                  <>
                    <span className="absolute left-2.5 top-2.5 rounded-md bg-slate-900 px-2.5 py-1 text-[10.5px] font-bold tracking-[0.06em] text-white">
                      {showingBack ? 'BACK' : 'FRONT'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowBackImg(false)}
                      disabled={!showingBack}
                      aria-label="Show front photo"
                      className="absolute left-2.5 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-slate-900 shadow hover:bg-white disabled:pointer-events-none disabled:opacity-0"
                    >
                      <ChevronLeft className="h-5 w-5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowBackImg(true)}
                      disabled={showingBack}
                      aria-label="Show back photo"
                      className="absolute right-2.5 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-slate-900 shadow hover:bg-white disabled:pointer-events-none disabled:opacity-0"
                    >
                      <ChevronRight className="h-5 w-5" />
                    </button>
                  </>
                )}
                <span className="absolute bottom-2.5 left-3 rounded-md bg-white/85 px-2 py-0.5 text-[13.5px] font-medium text-slate-600">
                  {backImgUrl ? `${showingBack ? 'Back' : 'Front'} photo · ${showingBack ? 2 : 1} of 2` : 'Article photo · 1 of 1'}
                </span>
                {shownImgUrl && (
                  <Button
                    size="icon"
                    variant="outline"
                    className="absolute bottom-2 right-2 h-8 w-8 bg-white/90 shadow-[var(--shadow-md)] backdrop-blur"
                    onClick={() => setImgModalOpen(true)}
                    aria-label="Open photo full screen"
                  >
                    <Maximize2 />
                  </Button>
                )}
              </div>

              {/* Article details */}
              <section className={cn(CARD, 'flex flex-col gap-2.5 px-3.5 pb-3 pt-3')}>
                <div className="flex flex-wrap items-baseline gap-x-2.5">
                  <h2 className="m-0 text-[16px] font-bold text-slate-900">Article details</h2>
                  <span className="text-[14px] text-slate-500">
                    {pathType === 'created' ? 'Last updated' : 'Created'}{' '}
                    {createdAtRaw
                      ? new Date(createdAtRaw as string).toLocaleString('en-IN', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : '—'}
                  </span>
                </div>
                {/* Paired fields, two per line; description spans both columns. */}
                <div className="grid grid-cols-2 gap-x-2.5 gap-y-2">
                  {renderPickField({
                    id: 'division',
                    label: <>Division<RequiredMark /></>,
                    value: currentDivision,
                    placeholder: 'Choose division',
                    options: divisionOptions,
                    optionLabel: (d) => formatDivisionLabel(d) || d,
                    onPick: saveDivision,
                    disabled: !canEditDivision,
                  })}
                  {renderPickField({
                    id: 'subDivision',
                    label: <>Sub-division<RequiredMark /></>,
                    value: currentSubDiv,
                    placeholder: 'Choose sub-division',
                    options: subDivOptions,
                    onPick: pickAndSave('subDivision'),
                    disabled: isFieldLocked('subDivision'),
                    allowClear: true,
                  })}
                {renderPickField({
                  id: 'majorCategory',
                  label: <>Major category<RequiredMark /></>,
                  value: currentMajCat,
                  placeholder: 'Choose major category',
                  options: majCatOptions,
                  emptyText: 'No categories found',
                  onPick: (v) => v && pickAndSave('majorCategory')(v),
                  disabled: isFieldLocked('majorCategory'),
                })}
                {renderPickField({
                  id: 'mcDescription',
                  label: <>MC description<RequiredMark /></>,
                  value: readField('mcDescription'),
                  placeholder: 'Choose MC description',
                  options: mcDesOptions,
                  emptyText: currentMajCat ? 'No descriptions found' : 'Select a major category first',
                  onPick: (v) => v && pickAndSave('mcDescription')(v),
                  disabled: isFieldLocked('mcDescription'),
                })}
                {renderTextField('designNumber', <>Design number<RequiredMark /></>, {
                  disabled: designLocked,
                  placeholder: 'Type design number',
                  mono: true,
                })}
                {renderTextField('articleNumber', isFGMode ? 'Fabric article number' : 'Article number', {
                  value: String(item.sapArticleId || getValue('articleNumber') || '').trim(),
                  disabled: !articleNumberEditable,
                  placeholder: 'Type article number',
                })}
                <div className="col-span-2 min-w-0">
                  {renderTextField('fabricArticleDescription', 'Article description', {
                    disabled: !isFGMode ? true : isFieldLocked('fabricArticleDescription'),
                    placeholder: 'Auto-built from attributes',
                  })}
                </div>
                <div className={FIELD_LABEL}>
                  <span>
                    Vendor code
                    <RequiredMark />
                  </span>
                  {editingField === 'hdr_vendorCode' ? (
                    <Autocomplete
                      autoFocus
                      value={vendorQuery ?? vendorCodeVal}
                      onChange={(q) => searchVendors(q, 'code')}
                      options={vendorOptions}
                      notFoundContent={vendorSearching ? <Spinner size="sm" /> : null}
                      placeholder="Type 2+ digits of the vendor code"
                      onSelect={pickVendor}
                      onBlur={(e) => {
                        // A typed code (not picked) is saved as-is; handleSave checks it is 6 digits.
                        const val = (e.target as HTMLInputElement).value.trim();
                        if (val && val !== vendorCodeVal) handleSave('vendorCode', val);
                        else setEditingField(null);
                        setVendorOptions([]);
                        setVendorQuery(null);
                      }}
                      className={cn(FIELD_INPUT, 'font-mono text-[14.5px]')}
                    />
                  ) : (
                    <button
                      type="button"
                      disabled={isFieldLocked('vendorCode')}
                      onClick={() => setEditingField('hdr_vendorCode')}
                      className={cn(FIELD_BOX, !vendorCodeVal && !isLocked && 'border-red-300 bg-red-50/60')}
                    >
                      <span className={cn('truncate font-mono', !vendorCodeVal && 'font-sans font-normal text-slate-400')}>
                        {vendorCodeVal || (isFieldLocked('vendorCode') ? '—' : '6-digit vendor code')}
                      </span>
                      {!isFieldLocked('vendorCode') && <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
                    </button>
                  )}
                </div>
                <div className={FIELD_LABEL}>
                  <span>
                    Vendor name
                    <RequiredMark />
                  </span>
                  {editingField === 'hdr_vendorName' ? (
                    <Autocomplete
                      autoFocus
                      value={vendorQuery ?? vendorNameVal}
                      onChange={searchVendors}
                      options={vendorOptions}
                      notFoundContent={vendorSearching ? <Spinner size="sm" /> : null}
                      placeholder="Search vendor"
                      onSelect={pickVendor}
                      onBlur={(e) => {
                        const val = (e.target as HTMLInputElement).value.trim();
                        if (val && val !== vendorNameVal) handleSave('vendorName', val);
                        else setEditingField(null);
                        setVendorOptions([]);
                        setVendorQuery(null);
                      }}
                      className={FIELD_INPUT}
                    />
                  ) : (
                    <button
                      type="button"
                      disabled={isFieldLocked('vendorName')}
                      onClick={() => setEditingField('hdr_vendorName')}
                      className={cn(FIELD_BOX, !vendorNameVal && !isLocked && 'border-red-300 bg-red-50/60')}
                    >
                      <span className={cn('truncate', !vendorNameVal && 'font-normal text-slate-400')}>
                        {vendorNameVal || (isFieldLocked('vendorName') ? '—' : 'Search vendor')}
                      </span>
                      {!isFieldLocked('vendorName') && <Search className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
                    </button>
                  )}
                </div>
                </div>
              </section>
            </aside>

            <div className="flex min-w-0 flex-col gap-3">
              {/* GM grid — rows come from this major category's grid; two per line when wide */}
              <section className={cn(CARD, '@container')}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-100 px-4 py-3.5">
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <h2 className="m-0 text-[18px] font-bold text-slate-900">General merchandise grid</h2>
                    <span className="text-[14.5px] text-slate-500">
                      {gmRows.length > 0
                        ? `${gmRows.length} attributes for ${currentMajCat} · ${gmFilledCount} filled`
                        : currentMajCat || 'No major category set'}
                    </span>
                  </div>
                  {gmRequiredRows.length > 0 && countPill(gmRequiredDone, gmRequiredRows.length)}
                </div>
                {gmRows.length === 0 ? (
                  <div className="px-4 py-6 text-center text-[15px] text-slate-500">
                    {!currentMajCat ? (
                      'Choose a major category to load its grid.'
                    ) : !gmGridLoaded ? (
                      <Spinner size="sm" />
                    ) : (
                      `No GM attributes are set up for ${currentMajCat}.`
                    )}
                  </div>
                ) : (
                  [
                    { title: 'Required', rows: gmRequiredRows },
                    { title: 'Optional', rows: gmOptionalRows },
                  ]
                    .filter((s) => s.rows.length > 0)
                    .map((s) => (
                      <div key={s.title}>
                        <div className="flex items-center gap-2 border-b border-slate-100 bg-slate-50 px-4 py-2.5">
                          <strong className="text-[14px] uppercase tracking-[0.06em] text-slate-700">{s.title}</strong>
                          <span className="text-[14.5px] text-slate-500">{s.rows.length}</span>
                        </div>
                        <div className="grid @2xl:grid-cols-2">{s.rows.map(renderGmRow)}</div>
                      </div>
                    ))
                )}
              </section>

              {/* BOM — its own card, never mixed into the grid */}
              <section className={CARD}>
                <div className="flex items-center gap-2.5 border-b border-slate-100 px-4 py-3.5">
                  <h2 className="m-0 text-[18px] font-bold text-slate-900">BOM</h2>
                  {bomRequired.length > 0 && countPill(bomRequiredDone, bomRequired.length)}
                </div>
                {grcLocked && isModifyMode && (
                  <div role="note" className="mx-4 mt-3 rounded-md border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-[12px] leading-snug text-slate-700">
                    <span className="font-semibold">Cost / MRP locked: </span>
                    {grcLock?.message || 'Goods are already received for this article. Cost and MRP are locked. Ask MDM to raise it in SAP.'}
                  </div>
                )}
                <div className="grid grid-cols-[repeat(auto-fit,minmax(110px,1fr))] gap-x-3 gap-y-3 px-4 py-3.5">
                  {BOM_FIELDS.map(renderBomField)}
                </div>
              </section>
            </div>
          </div>

          {/* Colour variants — generic articles only; full width under both columns */}
          {item.isGeneric && (
            <section className={cn(CARD, 'mx-3 mb-3')}>
              <button
                type="button"
                onClick={() => setShowVariants((v) => !v)}
                className="flex w-full items-center gap-2.5 px-4 py-3.5 text-left hover:bg-slate-50"
              >
                <Users className="h-4 w-4 text-slate-500" />
                <h2 className="m-0 flex-1 text-[17px] font-bold text-slate-900">Colour variants</h2>
                <span className="text-[14.5px] text-slate-500">{showVariants ? 'Hide' : 'Show'}</span>
                {showVariants ? (
                  <ChevronUp className="h-4 w-4 text-slate-400" />
                ) : (
                  <ChevronDown className="h-4 w-4 text-slate-400" />
                )}
              </button>
              {showVariants && (
                <div className="border-t border-slate-100">
                  <GMVariantTable genericId={item.id} genericRecord={item} pathType={pathType} onRefresh={onRefresh} />
                </div>
              )}
            </section>
          )}

          {/* ─── Tip footer ─── */}
          <div className="flex shrink-0 items-center gap-1.5 border-t border-slate-200 bg-white px-4 py-1.5 text-[13px] text-slate-500">
            <Info className="h-3 w-3 text-slate-400" />
            <span>
              {isModifyMode
                ? 'Edit any field, then press “Modify” to push your changes to SAP. Use ‹ / › to move between articles.'
                : 'Every field saves as soon as you leave it. Use ‹ / › to move between articles.'}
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

        {dupConfirmOpen && <GMDuplicateDialog item={item} onClose={() => setDupConfirmOpen(false)} />}
      </>
    );
  },
);

ArticleCard.displayName = 'ArticleCard';

// ── List ─────────────────────────────────────────────────────────────────────
export const GMArticleList: React.FC<ApproverArticleListProps> = ({
  items,
  loading,
  selectedRowKeys,
  onSelectionChange,
  onSave,
  onCreateFabricArticle,
  onCreateBodyArticle,
  onModify,
  onRefresh,
  pathType,
  hideGroups,
  isFGMode,
  serverPagination,
  fabHierarchy,
}) => {
  const cardGroups = ATTRIBUTE_GROUPS;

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
          onModify={onModify}
          onRefresh={onRefresh}
          cardGroups={cardGroups}
          pathType={pathType}
          hideGroups={hideGroups}
          isFGMode={isFGMode}
          fabHierarchy={fabHierarchy}
        />
      ))}
    </div>
  );
};
