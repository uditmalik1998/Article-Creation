import { cn } from '@/lib/utils';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import {
  CheckCircle2, XCircle, FileText, LayoutGrid, Rocket, Sparkles,
  ChevronLeft, ChevronRight, ArrowLeft, Loader2, RotateCw, RotateCcw, History, Plus, Trash2, PackagePlus, X, Check, AlertTriangle, Copy,
} from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
} from '@/shared/components/ui-tw';
import { message } from '@/lib/message';
import { toast } from 'sonner';
import { ApproverArticleList, FAB_CONS_FIELDS, getInvalidDropdownValues, type InvalidDropdownValue } from '../components/ApproverArticleList';
import { sizeSyncText } from '../components/sizeSyncText';
import { getUnsavedCards, getUserEditedCards } from '../components/unsavedCards';
import { clearArticleDrafts } from '../components/cardDrafts';
import { getLiveCmpActTotal, useLiveCmpActVersion } from '../components/CmpCostCard';
import { getLiveCostActTotal, useLiveCostActVersion } from '../components/CostingGridCard';
import { getLivePkgSaved, useLivePkgSavedVersion } from '../components/PkgCostCard';
import { guardLeave, registerLeaveGuard } from '../../../shared/utils/leaveGuard';
import type { ApproverItem } from '../types';
import { APP_CONFIG } from '../../../constants/app/config';
import { addNotification } from '../../../shared/services/notifications/notificationStore';
import { getMcCodeByMajorCategory } from '../../../data/majorCategoryMcCodeMap';
import {
  SAP_NAME_TO_SCHEMA_KEY,
  SCHEMA_KEY_TO_DB_FIELD,
  SCHEMA_KEY_TO_EXCEL_ATTR,
  normalizeMajorCategory,
} from '../../../data/majCatAttributeMap';
import {
  preloadMandatoryGridFor,
  preloadMajCatGridFor,
  isMandatoryGridFieldActive,
  getMandatoryGridFieldLabel,
  getMajCatGridEntry,
} from '../../../services/articleConfigService';
import { formatDivisionLabel } from '../../../shared/utils/ui/formatters';
import { variantCreatingIds } from '../../fabric-article/variantCreationState';
import { isGsmRequiredForDiv } from '../../fabric-article/components/FabricArticleList';
import { CARD_THEME } from '../components/cardTheme';
import { BigSizeDialog, isBigSizeDivision, isBigSizeMajorCategory } from '../components/BigSizeDialog';

// ─── History field display labels (camelCase → human label) ──────────────────
const FIELD_LABELS: Record<string, string> = {
  majorCategory: 'Major Category', mrp: 'MRP', rate: 'Rate / Cost',
  vendorCode: 'Vendor Code', vendorName: 'Vendor Name',
  designNumber: 'Design Number', pptNumber: 'PPT Number',
  articleNumber: 'Article Number', division: 'Division', subDivision: 'Sub Division',
  segment: 'Segment', season: 'Season', year: 'Year',
  fabDiv: 'M_FAB_DIV', yarn1: 'M_YARN', yarn2: 'M_YARN-02',
  mainMvgr: 'M_FAB_MAIN_MVGR_1', fabricMainMvgr: 'M_FAB_MAIN_MVGR_2',
  weave: 'M_WEAVE_01', mFab2: 'M_WEAVE_02',
  composition: 'M_COMPOSITION', finish: 'M_FINISH',
  fConstruction: 'M_CONSTRUCTION', shade: 'M_SHADE', lycra: 'M_LYCRA',
  gsm: 'M_GSM', fCount: 'M_COUNT', fOunce: 'M_OUNZ', fWidth: 'M_WIDTH',
  fabVdr: 'M_FAB_VDR', macroMvgr: 'M_MACRO_MVGR', impAtrbt2: 'M_IMP_ATBT',
  collar: 'M_COLLAR_TYPE', collarStyle: 'M_COLLAR_STYLE',
  neck: 'M_NECK_TYPE', neckDetails: 'M_NECK_STYLE',
  placket: 'M_PLACKET', fatherBelt: 'M_BLT_TYPE', childBelt: 'M_BLT_STYLE',
  sleeve: 'M_SLEEVES_MAIN_STYLE', sleeveFold: 'M_SLEEVE_FOLD', mSet: 'M_SET',
  bottomFold: 'M_BTM_FOLD', noOfPocket: 'M_NO_OF_POCKET', pocketType: 'M_POCKET',
  extraPocket: 'M_EXTRA_POCKET', fit: 'M_FIT', pattern: 'M_BODY_STYLE', length: 'M_LENGTH',
  drawcord: 'M_DC_STYLE', dcShape: 'M_DC_SHAPE', button: 'M_BTN_TYPE', btnColour: 'M_BTN_CLR',
  zipper: 'M_ZIP_TYPE', zipColour: 'M_ZIP_COL',
  patches: 'M_PATCHE_TYPE', patchesType: 'M_PATCH_STYLE',
  htrfType: 'M_HTRF_TYPE', htrfStyle: 'M_HTRF_STYLE',
  printType: 'M_PRINT_TYPE', printPlacement: 'M_PRINT_PLACEMENT', printStyle: 'M_PRINT_STYLE',
  embroidery: 'M_EMB_TYPE', embroideryType: 'M_EMBROIDERY_STYLE', embPlacement: 'M_EMB_PLACEMENT',
  wash: 'M_WASH', ageGroup: 'M_AGE_GROUP', mNoOfSize: 'M_NO_OF_SIZE', mNoOfClr: 'M_NO_OF_CLR',
  weight: 'M_FAB_WEIGHT', colour: 'Colour', fashionGrid: 'Fashion Grid',
  articleFashionType: 'M_ARTICLE_FASHION_TYPE',
  articleDimension: 'Article Dimension', referenceArticleNumber: 'Reference Article No.',
  valueAddAccCostType: 'Value Add Acc. Cost Type', valueAddCost: 'Value Add Acc. Cost',
  vendorFabricRate: 'Vendor Fabric Rate',
  fabCost: 'Fab Cost',
  width: 'Width', fabricArticleNumber: 'Fabric Article No.',
  bodyArticle: 'Body Article No.', mvgrBrandVendor: 'M_BRAND / Vendor MVGR',
  variantColor: 'Variant Colour', variantWeight: 'Variant Weight',
};

// Field label for the history list: known label, else camelCase split into words
// (preciseConsumptionMeter → Precise Consumption Meter).
const historyFieldLabel = (field: string) =>
  FIELD_LABELS[field] ??
  field.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());

// ─── Helpers ─────────────────────────────────────────────────────────────────

// Cost fields summed from a set's pieces into the set article (see Backend comboLinkService).
// cmtpCost / cmpCost / fabCost / valueAddCost / valueAddProcessCost no longer exist on the article.
const COMBO_COST_COLUMNS: { field: string; label: string }[] = [
  { field: 'rate', label: 'Rate' },
  { field: 'mrp', label: 'MRP' },
  { field: 'vendorFabricRate', label: 'Vendor Fab Rate' },
];
const formatComboCost = (v: unknown) => {
  const n = v == null || v === '' ? NaN : Number(v);
  return Number.isFinite(n) ? n.toLocaleString('en-IN', { maximumFractionDigits: 2 }) : '—';
};

const inferMcCode = (majorCategory?: string | null) => getMcCodeByMajorCategory(majorCategory);

// Maps schemaKey → all SAP key aliases for mandatory-grid lookups
const SCHEMA_KEY_TO_ALL_SAP_KEYS: Record<string, string[]> = Object.entries(SAP_NAME_TO_SCHEMA_KEY).reduce(
  (acc, [sapKey, schemaKey]) => {
    if (!acc[schemaKey]) acc[schemaKey] = [];
    acc[schemaKey].push(sapKey);
    return acc;
  },
  {} as Record<string, string[]>,
);

// Fields that must be filled before a Fabric Article can be created from an FG article.
// Each entry: [db field name, SAP key used in the mandatory grid, display label].
const FAB_CREATION_FIELDS: [string, string, string][] = [
  ['yarn1',          'M_YARN',           'M_YARN'],
  ['mainMvgr',       'M_FAB_MAIN_MVGR_1','M_FAB_MAIN_MVGR_1'],
  ['fabricMainMvgr', 'M_FAB_MAIN_MVGR_2','M_FAB_MAIN_MVGR_2'],
  ['fConstruction',  'M_CONSTRUCTION',   'M_CONSTRUCTION'],
  ['mFab2',          'M_WEAVE_02',       'M_WEAVE_02'],
  ['weave',          'M_WEAVE_01',       'M_WEAVE_01'],
  ['gsm',            'M_GSM',            'M_GSM'],
  ['lycra',          'M_LYCRA',          'M_LYCRA'],
  ['composition',    'M_COMPOSITION',    'M_COMPOSITION'],
  ['finish',         'M_FINISH',         'M_FINISH'],
];

// Returns true when a field has major-category-specific dropdown values configured —
// the same check the inline card uses to decide whether to show a field.
function hasGridDropdownValues(majorCat: string, schemaKey: string): boolean {
  const excelAttr = SCHEMA_KEY_TO_EXCEL_ATTR[schemaKey];
  if (!excelAttr) return false;
  return (getMajCatGridEntry(majorCat, excelAttr)?.length ?? 0) > 0;
}

function getMissingFabricCreationFields(item: any): string[] {
  const missing: string[] = [];
  if (!item.fabricArticleDescription) missing.push('FABRIC ARTICLE DESC');
  if (!item.vendorFabricRate) missing.push('VENDOR FABRIC RATE');
  const majorCat = item.majorCategory || '';
  for (const [dbField, sapKey, label] of FAB_CREATION_FIELDS) {
    const schemaKey = SAP_NAME_TO_SCHEMA_KEY[sapKey];
    if (!schemaKey) continue;
    // Only validate when mandatory in the grid AND has dropdown values (i.e. visible in UI)
    if (!isMandatoryGridFieldActive(majorCat, sapKey)) continue;
    if (!hasGridDropdownValues(majorCat, schemaKey)) continue;
    if (!item[dbField]) missing.push(label);
  }
  return missing;
}

// majorCatOverride: a set parent is checked against its Top part's category (see attributeMajorCategory).
function getMissingMandatoryFields(item: any, majorCatOverride?: string | null): string[] {
  const missing: string[] = [];
  if (!item.vendorName) missing.push('VENDOR NAME');
  if (!item.rate) missing.push('RATE / COST');
  if (!item.mrp) missing.push('MRP');
  if (!item.articleFashionType) missing.push('ARTICLE FASHION TYPE');
  if (!item.segment) missing.push('SEGMENT');
  if (!item.fabricArticleNumber) missing.push('FABRIC ARTICLE NO.');
  if (!item.vendorFabricRate) missing.push('VENDOR FABRIC RATE');
  if (item.roughV2 == null || String(item.roughV2).trim() === '') missing.push('ACT-V2');
  // Always required by the SAP creation step (zmmArtCreationService MANDATORY), whatever the category grid says.
  if (!item.impAtrbt2) missing.push('M_IMP_ATBT');
  if (!String(item.buyingType ?? '').trim()) missing.push('BUYING_TYPE');
  // M_GSM follows M_FAB_DIV (same as the Fabric article page): required for K / RFD_K,
  // not required (and hidden) for W / RFD_W / DNM — whatever the category grid says.
  if (isGsmRequiredForDiv(item.fabDiv) && !String(item.gsm ?? '').trim()) missing.push('M_GSM');
  // Big Size copy: the mandatory grid is read with the base major category (no B- rows).
  const majorCat = majorCatOverride || item.bigSizeBaseMajCat || item.majorCategory || '';
  if (!majorCat) return missing;
  for (const [schemaKey, dbField] of Object.entries(SCHEMA_KEY_TO_DB_FIELD)) {
    if (schemaKey === 'gsm') continue; // handled above by M_FAB_DIV
    const sapKeys = SCHEMA_KEY_TO_ALL_SAP_KEYS[schemaKey] ?? [];
    if (sapKeys.length === 0) continue;
    // Only validate when mandatory in the grid AND has dropdown values (i.e. visible in UI)
    const isActive = sapKeys.some((sk) => isMandatoryGridFieldActive(majorCat, sk) === true);
    if (!isActive) continue;
    if (!hasGridDropdownValues(majorCat, schemaKey)) continue;
    const value = item[dbField as string];
    if (!value) {
      const activeSapKey = sapKeys.find((sk) => isMandatoryGridFieldActive(majorCat, sk) === true)!;
      missing.push(getMandatoryGridFieldLabel(activeSapKey) || activeSapKey);
    }
  }
  return missing;
}

// Grids behind the Save & Submit checks: required fields + dropdown values. The dropdown grid is
// keyed like the card does (normalised category).
const preloadCheckGrids = (cat: string, division?: string | null) => Promise.all([
  preloadMandatoryGridFor(cat).catch(() => {}),
  ...Array.from(new Set([cat, normalizeMajorCategory(cat, division)])).map((c) => preloadMajCatGridFor(c).catch(() => {})),
]);

type SubmitBlock = { articleId: string; itemId?: string; missing: string[]; invalid?: InvalidDropdownValue[] };

// "K, W" / "8_SNGL, ALPN, … +127 more"
const allowedText = (v: string[]) =>
  v.length <= 8 ? v.join(', ') : `${v.slice(0, 6).join(', ')} … +${v.length - 6} more`;

const PAGE_SIZE = 50;

// DB field name → SAP characteristic name for every field visible in the Modify form.
// App value → value SAP accepts (twin of Backend flatToRfcMap SAP_VALUE_MAP, 2026-12-24): SAP's
// M_FAB_VDR has no STYLE-NOMINATED, so it goes to SAP as NOMINATED; the app keeps STYLE-NOMINATED.
const SAP_VALUE_MAP: Record<string, Record<string, string>> = {
  M_FAB_VDR: { 'STYLE-NOMINATED': 'NOMINATED' },
};

const MODIFY_FIELDS: { field: string; sapName: string }[] = [
  // Vendor code on an existing article (admin only — locked for everyone else)
  { field: 'vendorCode',        sapName: 'EXTWG' },
  // FAB
  { field: 'fabDiv',             sapName: 'M_FAB_DIV' },
  { field: 'yarn1',              sapName: 'M_YARN' },
  { field: 'mainMvgr',          sapName: 'M_FAB_MAIN_MVGR_1' },
  { field: 'fabricMainMvgr',    sapName: 'M_FAB_MAIN_MVGR_2' },
  { field: 'fabVdr',            sapName: 'M_FAB_VDR' },
  { field: 'weave',             sapName: 'M_WEAVE_01' },
  { field: 'mFab2',             sapName: 'M_WEAVE_02' },
  { field: 'fCount',            sapName: 'M_COUNT' },
  { field: 'gsm',               sapName: 'M_GSM' },
  { field: 'fOunce',            sapName: 'M_OUNZ' },
  { field: 'fConstruction',     sapName: 'M_CONSTRUCTION' },
  { field: 'composition',       sapName: 'M_COMPOSITION' },
  { field: 'finish',            sapName: 'M_FINISH' },
  { field: 'fWidth',            sapName: 'M_WIDTH' },
  { field: 'lycra',             sapName: 'M_LYCRA' },
  // BODY
  { field: 'collar',            sapName: 'M_COLLAR_TYPE' },
  { field: 'collarStyle',       sapName: 'M_COLLAR_STYLE' },
  { field: 'neckDetails',       sapName: 'M_NECK_STYLE' },
  { field: 'neck',              sapName: 'M_NECK_TYPE' },
  { field: 'placket',           sapName: 'M_PLACKET' },
  { field: 'fatherBelt',        sapName: 'M_BLT_TYPE' },
  { field: 'childBelt',         sapName: 'M_BLT_STYLE' },
  { field: 'sleeve',            sapName: 'M_SLEEVES_MAIN_STYLE' },
  { field: 'sleeveFold',        sapName: 'M_SLEEVE_FOLD' },
  { field: 'mSet',              sapName: 'M_SET' },
  { field: 'bottomFold',        sapName: 'M_BTM_FOLD' },
  { field: 'noOfPocket',        sapName: 'M_NO_OF_POCKET' },
  { field: 'pocketType',        sapName: 'M_POCKET' },
  { field: 'extraPocket',       sapName: 'M_EXTRA_POCKET' },
  { field: 'fit',               sapName: 'M_FIT' },
  { field: 'pattern',           sapName: 'M_BODY_STYLE' },
  { field: 'length',            sapName: 'M_LENGTH' },
  // VA ACC.
  { field: 'drawcord',          sapName: 'M_DC_STYLE' },
  { field: 'dcShape',           sapName: 'M_DC_SHAPE' },
  { field: 'button',            sapName: 'M_BTN_TYPE' },
  { field: 'btnColour',         sapName: 'M_BTN_CLR' },
  { field: 'zipper',            sapName: 'M_ZIP_TYPE' },
  { field: 'zipColour',         sapName: 'M_ZIP_COL' },
  { field: 'patchesType',       sapName: 'M_PATCH_STYLE' },
  { field: 'patches',           sapName: 'M_PATCHE_TYPE' },
  { field: 'htrfType',          sapName: 'M_HTRF_TYPE' },
  { field: 'htrfStyle',         sapName: 'M_HTRF_STYLE' },
  // VA PRCS
  { field: 'printType',         sapName: 'M_PRINT_TYPE' },
  { field: 'printStyle',        sapName: 'M_PRINT_STYLE' },
  { field: 'printPlacement',    sapName: 'M_PRINT_PLACEMENT' },
  { field: 'embroidery',        sapName: 'M_EMB_TYPE' },
  { field: 'embroideryType',    sapName: 'M_EMBROIDERY_STYLE' },
  { field: 'embPlacement',      sapName: 'M_EMB_PLACEMENT' },
  { field: 'wash',              sapName: 'M_WASH' },
  // BUSINESS
  { field: 'ageGroup',          sapName: 'M_AGE_GROUP' },
  { field: 'impAtrbt2',         sapName: 'M_IMP_ATBT' },
  // ARTICLE FASHION TYPE (OTH GRID-1) — MARA header field, patch FM key FASHGRD
  { field: 'articleFashionType', sapName: 'FASHGRD' },
  // Admin only (2026-11-30): MARA keys of the patch FM. FREE_CHAR also updates the
  // VK12 (VKP0) selling price of the generic + all its variants in SAP.
  { field: 'rate',              sapName: 'NORMT' },
  { field: 'mrp',               sapName: 'FREE_CHAR' },
  // Segment is not typed by hand: it follows MRP, so it changes with RATE / MRP.
  { field: 'segment',           sapName: 'PLGTP' },
  { field: 'weight',            sapName: 'M_FAB_WEIGHT' },
];

// ─── Types ────────────────────────────────────────────────────────────────────

/** Thrown by onSave when the caller passed throwOnError (the error toast is already shown). */
class SaveFailedError extends Error {}

type ConfirmDialog =
  | { kind: 'approve'; count: number; unsavedCards: string[]; article?: { number: string; mc: string; vendor: string } }
  | { kind: 'reject'; count: number }
  | { kind: 'revert'; item: ApproverItem }
  | { kind: 'createFabric'; item: ApproverItem }
  | { kind: 'createBody'; item: ApproverItem }
  | { kind: 'proceedFG'; item: ApproverItem }
  | null;

type InfoDialog =
  | { kind: 'mandatoryMissing'; errors: SubmitBlock[]; modify?: boolean }
  | { kind: 'sapSyncFailed'; failures: { id: string; message: string }[]; total: number }
  | { kind: 'sapPartialFailed'; failures: { id: string; message: string }[]; total: number }
  | null;

export interface DetailFilters {
  status: string;
  division: string;
  subDivision: string;
  majorCategory: string;
  source: string;
  search: string;
  startDate?: string;
  endDate?: string;
  pathType?: string;
}

export interface DetailNavigationState {
  items: ApproverItem[];
  currentIndex: number;
  currentPage: number;
  totalCount: number;
  pathType?: 'old' | 'new' | 'rejected' | 'created';
  filters: DetailFilters;
  listPage?: number;
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function ArticleDetailPage({
  baseRoute = '/approver',
  extraApproverRoles = [],
}: {
  baseRoute?: string;
  extraApproverRoles?: string[];
} = {}) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const navState = location.state as DetailNavigationState | null;
  // Prefer the nav-state pathType; fall back to the URL so a hard refresh of a
  // detail page (esp. the PD page) keeps the correct flow (Save & Submit target).
  const pathFromUrl: DetailNavigationState['pathType'] =
    location.pathname.startsWith(`${baseRoute}/old-articles`) ? 'old'
    : location.pathname.startsWith(`${baseRoute}/rejected`) ? 'rejected'
    : location.pathname.startsWith(`${baseRoute}/created`) ? 'created'
    : location.pathname.startsWith(baseRoute) ? 'new'
    : undefined;
  const pathType = navState?.pathType ?? pathFromUrl;

  const [items, setItems] = useState<ApproverItem[]>(navState?.items ?? []);
  const [currentIndex, setCurrentIndex] = useState(navState?.currentIndex ?? 0);
  const [currentPage, setCurrentPage] = useState(navState?.currentPage ?? 1);
  const [totalCount, setTotalCount] = useState(navState?.totalCount ?? 0);
  const [loadingItem, setLoadingItem] = useState(!navState?.items?.length);
  const [user, setUser] = useState<any>(null);

  // Action state
  const [selectedRowKeys, setSelectedRowKeys] = useState<React.Key[]>([]);
  const [confirmDialog, setConfirmDialog] = useState<ConfirmDialog>(null);
  // Big Size copy popup (FG New page, MENS / LADIES).
  const [bigSizeOpen, setBigSizeOpen] = useState(false);
  // Leaving with unsaved costing cards (sidebar, back, ◀ ▶): Save & leave / Leave without saving / Stay.
  const [leavePrompt, setLeavePrompt] = useState<{ labels: string[]; proceed: () => void } | null>(null);
  const [leaveSaving, setLeaveSaving] = useState(false);
  // Per-card progress in the leave popup, keyed by card label.
  const [leaveStatus, setLeaveStatus] = useState<Record<string, 'saving' | 'saved' | 'failed'>>({});
  const [infoDialog, setInfoDialog] = useState<InfoDialog>(null);
  const [approving, setApproving] = useState(false);
  // Bumped once the per-category mandatory grid finishes loading, so the
  // Save & Submit gate recomputes against real grid data (fixes the hard-refresh
  // race where the gate ran before the grid cache was populated).
  const [gridVersion, setGridVersion] = useState(0);

  // Maps itemId → number of variants missing weight (for Save & Submit gate)

  // Article change history
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyRecords, setHistoryRecords] = useState<any[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [historyUserFilter, setHistoryUserFilter] = useState('__ALL__');
  // BEFORE = changed while a new article, AFTER = changed once created
  const [historyStageFilter, setHistoryStageFilter] = useState<'__ALL__' | 'BEFORE' | 'AFTER'>('__ALL__');
  const historyFiltered = useMemo(() => {
    const q = historySearch.toLowerCase();
    return historyRecords.filter((r) => {
      if (historyUserFilter !== '__ALL__' && (r.changed_by_name ?? '—') !== historyUserFilter) return false;
      if (historyStageFilter !== '__ALL__' && r.stage !== historyStageFilter) return false;
      if (!q) return true;
      return (
        historyFieldLabel(r.field_name).toLowerCase().includes(q) ||
        String(r.field_name ?? '').toLowerCase().includes(q) ||
        (r.old_value ?? '').toLowerCase().includes(q) ||
        (r.new_value ?? '').toLowerCase().includes(q) ||
        (r.changed_by_name ?? '').toLowerCase().includes(q)
      );
    });
  }, [historyRecords, historySearch, historyUserFilter, historyStageFilter]);

  const canApprove = user?.role === 'ADMIN' || user?.role === 'APPROVER' || user?.role === 'CATEGORY_HEAD' || user?.role === 'SUB_DIVISION_HEAD' || user?.role === 'PO_COMMITTEE' || user?.role === 'PD' || (extraApproverRoles.length > 0 && extraApproverRoles.includes(user?.role));
  // CREATOR can reject FG articles but not approve them.
  const canReject = canApprove || user?.role === 'CREATOR';

  // ─── Init ───────────────────────────────────────────────────────────────────

  useEffect(() => {
    const str = localStorage.getItem('user');
    if (str) { try { setUser(JSON.parse(str)); } catch { /* skip */ } }
  }, []);


  // Active set categories of the Set MC Master (a set's own photo before it is linked as PARENT).
  const [setCategories, setSetCategories] = useState<Set<string>>(new Set());
  useEffect(() => {
    const token = localStorage.getItem('authToken');
    fetch(`${APP_CONFIG.api.baseURL}/approver/set-categories`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(res => { if (Array.isArray(res?.data)) setSetCategories(new Set(res.data as string[])); })
      .catch(() => {});
  }, []);

  // Id of an article just loaded fresh by the fetch below, so the open-refresh
  // effect doesn't read it a second time.
  const freshlyFetchedIdRef = useRef<string | null>(null);

  // Fetch by ID when opened directly (no navigation state)
  useEffect(() => {
    if (navState?.items?.length) { setLoadingItem(false); return; }
    if (!id) return;
    setLoadingItem(true);
    const token = localStorage.getItem('authToken');
    fetch(`${APP_CONFIG.api.baseURL}/approver/items/${id}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(item => {
        const withMc = { ...item, mcCode: item.mcCode || inferMcCode(item.majorCategory) };
        freshlyFetchedIdRef.current = withMc.id ?? null;
        setItems([withMc]);
        setCurrentIndex(0);
        setTotalCount(1);
      })
      .catch(() => message.error('Failed to load article'))
      .finally(() => setLoadingItem(false));
  }, [id]);


  // Ensure the mandatory grid for every loaded article's major category is cached,
  // then bump gridVersion so the Save & Submit gate recomputes with real data.
  // Without this, a hard refresh runs the gate against an empty grid (every field
  // reads as "not mandatory") and the button stays enabled despite empty Required fields.
  useEffect(() => {
    const cats = new Map(items
      .map(i => [(i.bigSizeBaseMajCat || i.majorCategory || '').trim(), i.division] as const)
      .filter(([c]) => c));
    if (cats.size === 0) return;
    Promise.all(Array.from(cats, ([c, div]) => preloadCheckGrids(c, div)))
      .then(() => setGridVersion(v => v + 1));
  }, [items]);

  // ─── Navigation ─────────────────────────────────────────────────────────────

  const currentItem = items[currentIndex] ?? null;
  // Position within the current loaded batch (max 50 items)
  const globalPosition = items.length === 0 ? 0 : currentIndex + 1;
  const batchSize = items.length;
  const isFirstArticle = currentIndex === 0;
  const isLastArticle = currentIndex >= items.length - 1;
  const isComboItem = currentItem?.comboRole === 'PARENT'
    || setCategories.has((currentItem?.majorCategory ?? '').trim().toUpperCase());

  function getBasePath() {
    if (pathType === 'old') return `${baseRoute}/old-articles`;
    if (pathType === 'rejected') return `${baseRoute}/rejected`;
    if (pathType === 'created') return `${baseRoute}/created`;
    return baseRoute;
  }

  // Rebuild the list URL with the same filters that were active when the card was
  // opened, so Back returns to an identically-filtered (and identically-paged) list.
  function buildBackUrl() {
    const f = navState?.filters;
    const p = new URLSearchParams();
    p.set('page', String(navState?.listPage ?? 1));
    if (f) {
      if (f.search) p.set('search', f.search);
      if (f.division && f.division !== 'ALL') p.set('division', f.division);
      if (f.subDivision && f.subDivision !== 'ALL') p.set('subDivision', f.subDivision);
      if (f.majorCategory) p.set('majorCategory', f.majorCategory);
      if (f.source && f.source !== 'ALL') p.set('source', f.source);
      if (f.startDate) p.set('startDate', f.startDate);
      if (f.endDate) p.set('endDate', f.endDate);
    }
    return `${getBasePath()}?${p.toString()}`;
  }

  const goPrev = useCallback(() => {
    if (currentIndex > 0) guardLeave(() => setCurrentIndex(currentIndex - 1));
  }, [currentIndex]);

  const goNext = useCallback(() => {
    if (currentIndex < items.length - 1) guardLeave(() => setCurrentIndex(currentIndex + 1));
  }, [currentIndex, items.length]);

  // ─── Big Size pair (Option A, 2026-12-10) ──────────────────────────────────
  // A Big Size copy carries big_size_id = its base article's id. When a pair exists the
  // page shows a Base / Big size strip (Set Article style); without one nothing changes.
  // Up to 2 Big Size copies per base, one per price group (2026-12-15).
  const [bigPair, setBigPair] = useState<{ base: ApproverItem; bigs: ApproverItem[] } | null>(null);
  const [bigPairSwitching, setBigPairSwitching] = useState(false);
  // The other articles of the pair are validated on Save & Submit too: load their grids.
  const bigPairGridCats = [bigPair?.base, ...(bigPair?.bigs ?? [])]
    .map(i => (i?.bigSizeBaseMajCat || i?.majorCategory || '').trim()).filter(Boolean).join('|');
  useEffect(() => {
    if (!bigPairGridCats) return;
    Promise.all(Array.from(new Set(bigPairGridCats.split('|'))).map(c => preloadCheckGrids(c, bigPair?.base.division)))
      .then(() => setGridVersion(v => v + 1));
  }, [bigPairGridCats]);
  const loadBigPair = useCallback(async (articleId: string) => {
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/big-size-pair/${articleId}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!r.ok) { setBigPair(null); return null; }
      const p = await r.json();
      const bigs: ApproverItem[] = Array.isArray(p?.bigs) ? p.bigs : p?.big ? [p.big] : [];
      const pair = p?.base && bigs.length ? { base: p.base as ApproverItem, bigs } : null;
      setBigPair(pair);
      bigPairCheckedRef.current = articleId;
      setBigPairLoadedId(articleId);
      return pair;
    } catch { setBigPair(null); return null; }
  }, []);
  // Article whose pair lookup has finished — Save & Submit then opens the Big Size popup
  // straight away instead of waiting for another lookup (2026-12-14).
  const bigPairCheckedRef = useRef<string | null>(null);
  // Same, as state: the Created page shows its Big Size button only after the lookup (no flicker).
  const [bigPairLoadedId, setBigPairLoadedId] = useState<string | null>(null);
  // Save & Submit on a MENS / LADIES article without a Big Size copy opens the Big Size
  // popup first (mandatory, 2026-12-14); once the copy exists, the normal submit continues.
  const [bigSizeSubmitMode, setBigSizeSubmitMode] = useState(false);
  const [submitAfterBig, setSubmitAfterBig] = useState(false);
  // The user may decline Big Size in that popup (2026-12-15): the next submit of this
  // article then goes ahead without asking again.
  const bigSizeDeclinedRef = useRef<string | null>(null);
  // Switching between the two tabs of the same pair keeps the strip on screen (no collapse);
  // only a different article clears it before the pair is looked up again.
  const bigPairRef = useRef(bigPair);
  bigPairRef.current = bigPair;
  useEffect(() => {
    const pair = bigPairRef.current;
    const samePair = !!pair && !!currentItem?.id && (currentItem.id === pair.base.id || pair.bigs.some(b => b.id === currentItem.id));
    if (!samePair) setBigPair(null);
    if (bigPairCheckedRef.current !== currentItem?.id) bigPairCheckedRef.current = null;
    // A pair only exists for MENS / LADIES — skip the lookup for every other article.
    if (baseRoute !== '/approver' || !currentItem?.id || !isBigSizeDivision(currentItem.division)) return;
    void loadBigPair(currentItem.id);
  }, [baseRoute, currentItem?.id, currentItem?.division, loadBigPair]);

  const flowOfStatus = (status?: string | null): DetailNavigationState['pathType'] =>
    status === 'APPROVED' ? 'created' : status === 'REJECTED' ? 'rejected' : 'new';
  const routeOfStatus = (status?: string | null, articleId?: string) => {
    const f = flowOfStatus(status);
    return f === 'created' ? `${baseRoute}/created/${articleId}` : f === 'rejected' ? `${baseRoute}/rejected/${articleId}` : `${baseRoute}/${articleId}`;
  };
  // Switch tab: same flow (e.g. both New) → swap the article in place, keeping the ◀ ▶ list;
  // otherwise open the other article on its own page (Created / Rejected).
  const [bigPairTarget, setBigPairTarget] = useState<string | null>(null);
  const switchBigPairTab = (targetId: string) => {
    if (!targetId || targetId === currentItem?.id) return;
    guardLeave(async () => {
      setBigPairSwitching(true);
      setBigPairTarget(targetId);
      try {
        const token = localStorage.getItem('authToken');
        const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${targetId}`, { headers: { Authorization: `Bearer ${token}` } });
        if (!r.ok) throw new Error('load failed');
        const item = await r.json();
        if (flowOfStatus(item.approvalStatus) !== (pathType ?? 'new')) {
          navigate(routeOfStatus(item.approvalStatus, item.id));
          return;
        }
        const withMc = { ...item, mcCode: item.mcCode || inferMcCode(item.majorCategory) };
        freshlyFetchedIdRef.current = withMc.id ?? null;
        setItems(prev => prev.map((it, i) => (i === currentIndex ? withMc : it)));
      } catch {
        message.error('Could not open the other article of this Big Size pair');
      } finally {
        setBigPairSwitching(false);
        setBigPairTarget(null);
      }
    });
  };
  const showBigPair = !!bigPair?.base && (bigPair?.bigs.length ?? 0) > 0;
  // Big Size button stays while a slot of the 2 is free and every copy has its own sizes
  // (a copy without a size list covers every size) — 2026-12-15.
  const bigSlotFree = !bigPair || (bigPair.bigs.length < 2 && bigPair.bigs.every(b => !!(b.bigSizeSizes ?? '').trim()));
  // "Big A" / "Big B" by creation order.
  const bigLetter = (id?: string | null) => {
    const i = bigPair?.bigs.findIndex(b => b.id === id) ?? -1;
    return i < 0 ? '' : (bigPair!.bigs.length > 1 ? `Big ${String.fromCharCode(65 + i)}` : 'Big size');
  };
  // Copy the Delete button acts on: the open Big tab, or the only copy when the base is open.
  const deleteTarget = bigPair?.bigs.find(b => b.id === currentItem?.id) ?? (bigPair?.bigs.length === 1 ? bigPair.bigs[0] : null);

  // Delete a PENDING Big Size copy (base untouched). If the copy is open, the base takes its slot.
  const [bigDeleteOpen, setBigDeleteOpen] = useState(false);
  const [bigDeleting, setBigDeleting] = useState(false);
  const canDeleteBig = !!deleteTarget && deleteTarget.approvalStatus === 'PENDING' && !deleteTarget.articleNumber;
  const deleteBigCopy = async () => {
    const big = deleteTarget; const base = bigPair?.base;
    if (!big || !base) return;
    setBigDeleting(true);
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/big-size/${big.id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
      const pl = await r.json().catch(() => null);
      if (!r.ok) throw new Error(pl?.error || 'Could not delete the Big Size article');
      let baseItem: ApproverItem | null = null;
      if (currentItem?.id === big.id) {
        const br = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${base.id}`, { headers: { Authorization: `Bearer ${token}` } });
        if (br.ok) { const b = await br.json(); baseItem = { ...b, mcCode: b.mcCode || inferMcCode(b.majorCategory) }; freshlyFetchedIdRef.current = baseItem?.id ?? null; }
      }
      // Drop the deleted copy from the ◀ ▶ list; when it was open, the base takes its slot.
      const slotId = items[currentIndex]?.id;
      const next = items.flatMap((it) => (it.id === big.id ? (baseItem && it.id === slotId ? [baseItem] : []) : [it]));
      const newIndex = Math.max(0, next.findIndex((it) => it.id === (slotId === big.id ? baseItem?.id : slotId)));
      if (next.length === 0) { navigate(buildBackUrl()); return; }
      setItems(next);
      setCurrentIndex(newIndex);
      const restBigs = (bigPair?.bigs ?? []).filter(b => b.id !== big.id);
      setBigPair(restBigs.length && bigPair ? { base: bigPair.base, bigs: restBigs } : null);
      setBigDeleteOpen(false);
      message.success(`Big Size article ${big.majorCategory ?? ''} deleted`);
    } catch (e) {
      message.error(e instanceof Error ? e.message : 'Could not delete the Big Size article');
    } finally {
      setBigDeleting(false);
    }
  };

  // In-app navigation away (sidebar, back, ◀ ▶) asks first when costing cards hold unsaved changes.
  useEffect(() => registerLeaveGuard((proceed) => {
    const cards = getUserEditedCards();
    if (cards.length === 0) return false;
    setLeaveStatus({});
    setLeavePrompt({ labels: cards.map((c) => c.label), proceed });
    return true;
  }), []);

  // Refresh / close tab / typed URL: the browser's own "Leave site?" warning. The local
  // card drafts keep the values either way.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (getUserEditedCards().length === 0) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  const saveAndLeave = async () => {
    if (!leavePrompt) return;
    setLeaveSaving(true);
    // On "Try again" only cards still unsaved come back here; saved ones keep their tick.
    for (const card of getUserEditedCards()) {
      setLeaveStatus((prev) => ({ ...prev, [card.label]: 'saving' }));
      try {
        await card.save();
        setLeaveStatus((prev) => ({ ...prev, [card.label]: 'saved' }));
      } catch {
        // Popup stays open on the failed card: Stay to fix it, or leave without saving.
        setLeaveStatus((prev) => ({ ...prev, [card.label]: 'failed' }));
        setLeaveSaving(false);
        return;
      }
    }
    setLeaveSaving(false);
    const { proceed } = leavePrompt;
    setLeavePrompt(null);
    proceed();
  };

  const leaveWithoutSaving = () => {
    if (!leavePrompt) return;
    for (const card of getUserEditedCards()) card.discardDraft?.();
    const { proceed } = leavePrompt;
    setLeavePrompt(null);
    proceed();
  };

  // Auto-select current item
  useEffect(() => {
    if (currentItem && currentItem.approvalStatus !== 'REJECTED') {
      setSelectedRowKeys([currentItem.id]);
    } else {
      setSelectedRowKeys([]);
    }
  }, [currentItem?.id]);

  // ─── Action helpers ──────────────────────────────────────────────────────────

  const updateItemInList = (updated: Partial<ApproverItem> & { id: string }) => {
    setItems(prev => {
      const idx = prev.findIndex(i => i.id === updated.id);
      if (idx === -1) return prev;
      const copy = [...prev];
      copy[idx] = { ...copy[idx], ...updated, mcCode: (updated as any).mcCode || inferMcCode((updated as any).majorCategory) || copy[idx].mcCode || '' };
      return copy;
    });
  };

  const refetchCurrentItem = async () => {
    if (!currentItem) return;
    const token = localStorage.getItem('authToken');
    try {
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${currentItem.id}`, { headers: { Authorization: `Bearer ${token}` } });
      if (r.ok) { const saved = await r.json(); updateItemInList(saved); }
    } catch { message.error('Failed to refresh'); }
  };

  // Modify that timed out at the RFC proxy and is waiting for SAP confirmation (2026-12-01).
  type ModifyPendingRow = { id: string; status: 'PENDING' | 'DONE' | 'FAILED'; message?: string | null; createdAt: string; resolvedAt?: string | null };
  const [modifyPending, setModifyPending] = useState<ModifyPendingRow | null>(null);
  const modifyPendingRef = useRef<ModifyPendingRow | null>(null);
  const modifyPendingItemId = pathType === 'created' ? currentItem?.id : undefined;
  useEffect(() => {
    if (!modifyPendingItemId) { setModifyPending(null); return; }
    let stop = false;
    let timer: number | undefined;
    const load = async () => {
      try {
        const token = localStorage.getItem('authToken');
        const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${modifyPendingItemId}/modify-pending`, { headers: { Authorization: `Bearer ${token}` } });
        if (!r.ok || stop) return;
        const row: ModifyPendingRow | null = (await r.json())?.data ?? null;
        const prevStatus = modifyPendingRef.current?.status;
        modifyPendingRef.current = row;
        setModifyPending(row);
        // SAP confirmed while the page was open → show the saved values.
        if (prevStatus === 'PENDING' && row?.status === 'DONE') void refetchCurrentItem();
        if (row?.status === 'PENDING' && !stop) timer = window.setTimeout(load, 60_000);
      } catch { /* banner is best-effort */ }
    };
    void load();
    return () => { stop = true; if (timer) window.clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modifyPendingItemId, modifyPending?.id]);

  // After an async approval, the SAP create runs in the background worker. Poll the
  // article until its sync resolves so the SAP number / failure shows without a
  // manual refresh. Non-blocking — the user can keep working.
  const pollSyncRef = useRef<number | null>(null);
  const stopSyncPoll = useCallback(() => {
    if (pollSyncRef.current) { window.clearInterval(pollSyncRef.current); pollSyncRef.current = null; }
  }, []);
  const pollUntilSynced = useCallback((id: string) => {
    stopSyncPoll();
    let elapsed = 0;
    pollSyncRef.current = window.setInterval(async () => {
      elapsed += 4;
      const token = localStorage.getItem('authToken');
      try {
        const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${id}`, { headers: { Authorization: `Bearer ${token}` } });
        if (r.ok) {
          const saved = await r.json();
          updateItemInList(saved);
          // Set article: pieces are created first — keep their tabs current too.
          if (saved.comboRole === 'PARENT') void loadComboChildrenRef.current();
          if (saved.sapSyncStatus === 'SYNCED') {
            stopSyncPoll();
            message.success(`SAP article created: ${saved.sapArticleId || saved.articleNumber || ''}`);
          } else if (saved.sapSyncStatus === 'FAILED') {
            stopSyncPoll();
            // Backend reverts a failed article to PENDING (back in New Articles).
            // Show the reason so the approver can fix the flagged fields and resubmit.
            setInfoDialog({
              kind: 'sapSyncFailed',
              failures: [{
                id: saved.articleNumber || saved.designNumber || saved.id,
                message: saved.displayError ? `${saved.displayError}\n\nSAP: ${saved.sapSyncMessage ?? ''}` : (saved.sapSyncMessage || 'SAP creation failed'),
              }],
              total: 1,
            });
          }
        }
      } catch { /* transient — keep polling */ }
      if (elapsed >= 180) stopSyncPoll(); // give up after 3 min; the status badge still reflects state
    }, 4000);
  }, [stopSyncPoll, updateItemInList]);

  useEffect(() => stopSyncPoll, [stopSyncPoll]); // stop polling on unmount

  // On opening an article, refresh it from the DB (the list's copy can be stale,
  // e.g. the SAP number filled in after the list loaded) and resume polling if
  // it's still being created in SAP. This is why a synced article that was opened
  // from a stale list now shows its SAP article number instead of "Creating in SAP…".
  useEffect(() => {
    if (!currentItem) return;
    // Skip the refresh when this article was just fetched by id (hard refresh / direct link).
    if (freshlyFetchedIdRef.current === currentItem.id) freshlyFetchedIdRef.current = null;
    else void refetchCurrentItem();
    if (currentItem.approvalStatus === 'APPROVED' && currentItem.sapSyncStatus === 'PENDING') {
      pollUntilSynced(currentItem.id);
    } else {
      stopSyncPoll();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentItem?.id]);

  // ─── Combo/Set articles (Kurti Set, Baba Suit, ...) ─────────────────────────
  // SRM sends each piece (Top, Lower, ...) as its own article, linked to the set
  // parent by the backend. Each piece gets its own tab with the full card (its
  // own major category drives its fields); the parent tab is read-only — its
  // costs are the sum of the pieces and its attributes mirror the Top piece.
  // Save & Submit on the parent submits the whole set.
  const [comboChildren, setComboChildren] = useState<ApproverItem[]>([]);
  const [comboLoading, setComboLoading] = useState(false);
  const [comboTab, setComboTab] = useState<string>('parent');

  const loadComboChildren = useCallback(async () => {
    if (!currentItem) return;
    setComboLoading(true);
    const token = localStorage.getItem('authToken');
    try {
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/combo-articles/${currentItem.id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (r.ok) {
        const payload = await r.json();
        setComboChildren(payload.children ?? []);
        if (payload.parent) updateItemInList(payload.parent);
      }
    } catch { /* transient */ }
    finally { setComboLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentItem?.id]);
  const loadComboChildrenRef = useRef(loadComboChildren);
  loadComboChildrenRef.current = loadComboChildren;

  useEffect(() => {
    setComboTab('parent');
    if (isComboItem) void loadComboChildren();
    else setComboChildren([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isComboItem, currentItem?.id]);

  // Pieces have their own major categories — cache their mandatory grids too.
  const comboChildCats = comboChildren.map(c => (c.majorCategory || '').trim()).filter(Boolean).join('|');
  useEffect(() => {
    if (!comboChildCats) return;
    Promise.all(Array.from(new Set(comboChildCats.split('|'))).map(c => preloadCheckGrids(c, comboChildren[0]?.division)))
      .then(() => setGridVersion(v => v + 1));
  }, [comboChildCats]);

  const activeComboChild = isComboItem && comboTab !== 'parent'
    ? comboChildren.find(c => c.id === comboTab) ?? null
    : null;
  const displayedItem = activeComboChild ?? currentItem;
  // The set's Top part (children come Top-first): the parent's attributes mirror it,
  // so the parent shows and requires that part's attribute grid, not the set category's.
  const setTopCategory = comboChildren[0]?.majorCategory || null;

  // COST SUMMARY FAB row of the set: each part's FAB cost × its own consumption for that
  // column (FAB_CONS_FIELDS — same rule as the per-article summary), added up.
  const setFabCostSummary = useMemo(() => {
    if (!isComboItem || comboChildren.length === 0) return undefined;
    const num = (v: unknown) => (v == null || String(v).trim() === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
    return ['autoBgt', 'roughV2', 'vendorFabricRate', 'finalCost'].map((field, i) => {
      let sum: number | null = null;
      for (const c of comboChildren as any[]) {
        const cost = num(c[field]);
        const cons = FAB_CONS_FIELDS[i].map((f) => num(c[f])).find((v): v is number => v != null) ?? null;
        if (cost != null && cons != null) sum = (sum ?? 0) + cost * cons;
      }
      return sum;
    });
  }, [isComboItem, comboChildren]);

  const addComboChild = async () => {
    if (!currentItem) return;
    const token = localStorage.getItem('authToken');
    try {
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/combo-articles/${currentItem.id}/children`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) {
        const p = await r.json().catch(() => null);
        throw new Error(p?.error || 'Failed to add part');
      }
      const child = await r.json();
      setComboChildren(prev => [...prev, child]);
      setComboTab(child.id);
    } catch (err) { message.error(err instanceof Error ? err.message : 'Failed to add part'); }
  };

  const removeComboChild = async (childId: string) => {
    const token = localStorage.getItem('authToken');
    try {
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/combo-articles/children/${childId}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) {
        const p = await r.json().catch(() => null);
        throw new Error(p?.error || 'Failed to remove part');
      }
      setComboTab('parent');
      await loadComboChildren();
    } catch (err) { message.error(err instanceof Error ? err.message : 'Failed to remove part'); }
  };

  // Save an edit made on a piece's tab, then reload the parent so its summed
  // costs / mirrored attributes reflect the change.
  const saveComboChild = async (row: ApproverItem, directUpdates: Record<string, unknown> | undefined, options?: { silent?: boolean; throwOnError?: boolean }) => {
    const prevChildren = comboChildren;
    const child = comboChildren.find(c => c.id === row.id);
    if (!child) return;
    let updatePayload: Record<string, unknown> = Object.fromEntries(
      Object.entries(directUpdates || {}).map(([k, v]) => [k, v === undefined ? null : v]),
    );
    if (Object.keys(updatePayload).length === 0) {
      updatePayload = Object.fromEntries(
        Object.entries(row).filter(([k, v]) => (child as any)[k] !== v).map(([k, v]) => [k, v === undefined ? null : v]),
      );
    }
    if (updatePayload.majorCategory && !updatePayload.mcCode) {
      updatePayload.mcCode = inferMcCode(updatePayload.majorCategory as string) || undefined;
    }
    if (Object.keys(updatePayload).length === 0) return;
    setComboChildren(prev => prev.map(c => (c.id === row.id ? { ...c, ...updatePayload } as ApproverItem : c)));
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${row.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(updatePayload),
      });
      if (!r.ok) {
        let errMsg = 'Failed to save';
        try { const p = await r.json(); if (p?.error) errMsg = p.error; } catch { /* skip */ }
        setComboChildren(prevChildren);
        message.error(errMsg);
        if (options?.throwOnError) throw new SaveFailedError(errMsg);
        return;
      }
      const saved = await r.json();
      setComboChildren(prev => prev.map(c => (c.id === saved.id ? { ...c, ...saved } : c)));
      // Reload the set: parent totals change, and the Top piece may change with a major category edit.
      await loadComboChildren();
      if (!options?.silent) message.success('Saved');
    } catch (e) {
      if (e instanceof SaveFailedError) throw e;
      setComboChildren(prevChildren);
      message.error('Failed to save. Please check your connection.');
      if (options?.throwOnError) throw new SaveFailedError('Failed to save');
    }
  };

  // Set parts live in comboChildren, not items — a pending (e.g. failed) part of an
  // already-created set must still be submittable from its own tab.
  const pendingSelectedKeys = useMemo(
    () => selectedRowKeys.filter(key => [...items, ...comboChildren].find(i => i.id === key)?.approvalStatus === 'PENDING'),
    [selectedRowKeys, items, comboChildren],
  );

  // On a set that is no longer pending itself, opening a pending part's tab selects
  // that part so Save & Submit sends just it.
  useEffect(() => {
    if (activeComboChild?.approvalStatus === 'PENDING' && currentItem?.approvalStatus !== 'PENDING') {
      setSelectedRowKeys([activeComboChild.id]);
    }
  }, [activeComboChild?.id, activeComboChild?.approvalStatus, currentItem?.approvalStatus]);

  // A set article is submitted as a whole — its pending pieces are validated too.
  const pendingComboChildren = useMemo(
    () => (isComboItem && pendingSelectedKeys.includes(currentItem?.id ?? '') ? comboChildren.filter(c => c.approvalStatus === 'PENDING') : []),
    [isComboItem, pendingSelectedKeys, currentItem?.id, comboChildren],
  );

  // Big Size pair: the base and its Big Size copy are submitted together (like a set), so the
  // other article of the pair is validated with this one while it is still PENDING.
  // Up to 2 Big copies (2026-12-15): every other PENDING article of the group comes along.
  const bigPairPartners = useMemo<ApproverItem[]>(() => {
    if (!bigPair || !currentItem) return [];
    if (!pendingSelectedKeys.includes(currentItem.id)) return [];
    const all = [bigPair.base, ...bigPair.bigs];
    if (!all.some(a => a.id === currentItem.id)) return [];
    return all.filter(a => a.id !== currentItem.id && a.approvalStatus === 'PENDING');
  }, [bigPair, currentItem, pendingSelectedKeys]);

  // Re-check when a CMP card's live ACT TOTAL changes (typed values aren't in `items` yet).
  const liveCmpActVersion = useLiveCmpActVersion();
  const liveCostActVersion = useLiveCostActVersion();
  const livePkgSavedVersion = useLivePkgSavedVersion();
  const approveBlockedReasons = useMemo(() => {
    const selectedPending = [...items, ...comboChildren].filter(i => pendingSelectedKeys.includes(i.id));
    const pendingItems = [...selectedPending, ...pendingComboChildren.filter(c => !selectedPending.some(s => s.id === c.id))];
    for (const p of bigPairPartners) if (!pendingItems.some(i => i.id === p.id)) pendingItems.push(p);
    const comboBlock = isComboItem && pendingSelectedKeys.length > 0 && comboChildren.length === 0
      ? [{ articleId: `Set: ${[currentItem?.majorCategory, currentItem?.designNumber].filter(Boolean).join(' · ') || 'Set article'}`, itemId: currentItem?.id, missing: ['CHILD PIECES (Top / Lower not linked yet)'] }]
      : [];
    return pendingItems.reduce<SubmitBlock[]>((acc, item) => {
      const missing: string[] = [];
      if (!item.vendorCode) missing.push('VENDOR CODE');
      // Color is mandatory on New Articles — on Save & Submit the approver's
      // direct approval auto-generates variants from this BOM color.
      if (pathType === 'new' && !item.colour) missing.push('COLOUR');
      // Body Article NO and DESC are mandatory for FG articles.
      // Body Article NO must be exactly 10 digits.
      const bodyNo = (item.bodyArticle || '').trim();
      if (!bodyNo) {
        missing.push('BODY ARTICLE NO.');
      } else if (!/^\d{10}$/.test(bodyNo)) {
        missing.push('BODY ARTICLE NO. (must be exactly 10 digits)');
      }
      if (!(item.bodyArticleDescription || '').trim()) missing.push('BODY ARTICLE DESC.');
      // M_FAB_VDR is mandatory (NOMINATED / STYLE-NOMINATED / NON-NOMINATED; the card fills NON-NOMINATED by default).
      // A set parent copies it from its Top piece, which is checked itself.
      const fabVdr = String(item.fabVdr ?? '').trim();
      if (item.comboRole !== 'PARENT' && (!fabVdr || /^-+$/.test(fabVdr))) missing.push('M_FAB_TYPE'); // shown as M_FAB_TYPE on the card (2026-12-14)
      // Costing cards. A set parent's costs are the sum of its parts (recomputeComboParent),
      // and every part is checked here itself — so the parent is not.
      if (item.comboRole !== 'PARENT') {
        // CMP COST: ACT TOTAL PR VAL is required — the card's live value when it's on screen
        // (typed values are saved by Save & Submit first), else the saved total / ACT PR VALs.
        const liveAct = getLiveCmpActTotal(item.id);
        const savedAct = [item.totalActPrVal, item.cuttingActPrVal, item.stitchingActPrVal, item.ironingActPrVal, item.finishingActPrVal]
          .some((v) => v != null && String(v).trim() !== '');
        if (liveAct !== undefined ? !liveAct.trim() : !savedAct) missing.push('CMP COST: ACT-V2 TOTAL PR VAL');
        // B TRIM / V. ADD: TOTAL ACT-V2 is required — the card's live total when it's on screen,
        // else the saved one.
        for (const [card, field] of [['B TRIM', 'bTrimTotalRoughV2'], ['V. ADD', 'vaddTotalRoughV2']] as const) {
          const live = getLiveCostActTotal(item.id, field);
          const act = live !== undefined ? live : String((item as any)[field] ?? '');
          if (!act.trim()) missing.push(`${card}: TOTAL ACT-V2`);
        }
        // PKG COST must be saved with its own Save button first (the default rates shown and
        // typed-but-unsaved values don't count). Card off screen → a saved PKG tab.
        const livePkg = getLivePkgSaved(item.id);
        const pkgSaved = livePkg !== undefined ? livePkg : String((item as any).pkgCostType ?? '').trim() !== '';
        if (!pkgSaved) missing.push('PKG COST: not saved (click Save on the PKG COST card)');
        // AUTO-BGT / ACT-V2 CONSUMPTION cards: Consumption in Meter is required (saved on blur).
        for (const [card, field] of [['AUTO-BGT', 'roughConsumptionMeter'], ['ACT-V2', 'preciseConsumptionMeter']] as const) {
          if (!String((item as any)[field] ?? '').trim()) missing.push(`${card} CONSUMPTION: Consumption in Meter`);
        }
      }
      missing.push(...getMissingMandatoryFields(item, isComboItem && item.id === currentItem?.id ? setTopCategory : null));
      // Every value shown on the card must be one of its dropdown values (2026-12-24). A set parent
      // copies its attributes from the Top part, which is checked itself.
      const invalid = item.comboRole === 'PARENT' && comboChildren.length > 0
        ? []
        : getInvalidDropdownValues(item, (item.bigSizeBaseMajCat || item.majorCategory || '').trim());
      // Readable name: SAP / article number once it exists, else category + design
      // number (a new set article has neither SAP number nor image name).
      const label = item.sapArticleId || item.articleNumber
        || [item.majorCategory, item.designNumber].filter(Boolean).join(' · ') || item.id;
      const articleId = item.comboRole === 'CHILD'
        ? `Part: ${label}`
        : item.comboRole === 'PARENT' ? `Set: ${label}`
        : bigLetter(item.id) ? `${bigLetter(item.id)}: ${label}`
        : bigPair?.base?.id === item.id && bigPairPartners.length ? `Base: ${label}` : label;
      if (missing.length > 0 || invalid.length > 0) acc.push({ articleId, itemId: item.id, missing, invalid });
      return acc;
    }, comboBlock);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSelectedKeys, items, gridVersion, pathType, pendingComboChildren, comboChildren, isComboItem, setTopCategory, liveCmpActVersion, liveCostActVersion, livePkgSavedVersion, bigPairPartners, bigPair]);

  // Jump to a missing field: open the right set tab, scroll its row into view and
  // flash it. Rows carry data-field-label / data-item-id (ApproverArticleList).
  const focusMissingField = (itemId: string | undefined, fieldLabel: string) => {
    setInfoDialog(null);
    if (isComboItem && itemId) {
      if (itemId === currentItem?.id) setComboTab('parent');
      else if (comboChildren.some(c => c.id === itemId)) setComboTab(itemId);
    }
    // A field of the other Big Size pair article: open its tab first, then look for the row.
    const onPartner = !!itemId && bigPairPartners.some(p => p.id === itemId);
    if (onPartner) switchBigPairTab(itemId!);
    const norm = (s: string) => s.replace(/\(.*?\)/g, '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const want = norm(fieldLabel);
    // Wait a tick so a tab switch has rendered the target card.
    window.setTimeout(() => {
      const rows = Array.from(document.querySelectorAll<HTMLElement>('[data-field-label]'))
        .filter(r => norm(r.dataset.fieldLabel || '') === want);
      const row = rows.find(r => !itemId || r.dataset.itemId === itemId) ?? rows[0];
      if (!row) {
        message.warning(`"${fieldLabel}" is not visible on this card — expand its section and try again.`);
        return;
      }
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      row.classList.remove('field-jump-highlight');
      void row.offsetWidth; // restart the animation if it is clicked twice
      row.classList.add('field-jump-highlight');
      window.setTimeout(() => row.classList.remove('field-jump-highlight'), 2600);
    }, onPartner ? 1200 : 150);
  };

  const handleApproveClick = async () => {
    if (pendingSelectedKeys.length === 0) return;
    if (approveBlockedReasons.length > 0) { setInfoDialog({ kind: 'mandatoryMissing', errors: approveBlockedReasons }); return; }

    // Block submit while variants are being auto-created from a Base Color change
    const stillCreating = pendingSelectedKeys.filter((id) => variantCreatingIds.has(String(id)));
    if (stillCreating.length > 0) {
      message.warning('Variants are still being created from the Base Color change. Please wait a moment and try again.');
      return;
    }

    // MENS / LADIES New article without a Big Size copy: the Big Size popup comes first.
    // The page's pair lookup already answered → open at once; else ask the server first.
    if (
      baseRoute === '/approver' && pathType === 'new' && currentItem
      && currentItem.approvalStatus === 'PENDING' && pendingSelectedKeys.includes(currentItem.id)
      && isBigSizeDivision(currentItem.division) && !isBigSizeMajorCategory(currentItem.majorCategory)
      && !isComboItem && !bigPair?.bigs.length && bigSizeDeclinedRef.current !== currentItem.id
    ) {
      if (bigPairCheckedRef.current === currentItem.id) {
        setBigSizeSubmitMode(true);
        setBigSizeOpen(true);
        return;
      }
      const pair = await loadBigPair(currentItem.id);
      if (!pair?.bigs.length) {
        setBigSizeSubmitMode(true);
        setBigSizeOpen(true);
        return;
      }
      // The pair just loaded: run again once its partner is part of the checks.
      setSubmitAfterBig(true);
      return;
    }

    // TODO: Re-enable on Tuesday — variant weight validation before submit
    // const token = localStorage.getItem('authToken');
    // for (const id of pendingSelectedKeys) {
    //   try {
    //     const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${id}/variants`, {
    //       headers: { Authorization: `Bearer ${token}` },
    //     });
    //     if (r.ok) {
    //       const data = await r.json();
    //       const variants: any[] = data.data || data;
    //       const missingWeight = variants.filter((v) => v.variantWeight === null || v.variantWeight === undefined || String(v.variantWeight).trim() === '');
    //       if (missingWeight.length > 0) {
    //         message.error(`${missingWeight.length} variant${missingWeight.length > 1 ? 's are' : ' is'} missing Weight (kg). Fill in weight for all variants before submitting.`);
    //         return;
    //       }
    //     }
    //   } catch {
    //     // non-blocking — if fetch fails just proceed
    //   }
    // }

    setConfirmDialog({
      kind: 'approve',
      count: pendingSelectedKeys.length + pendingComboChildren.length + bigPairPartners.length,
      unsavedCards: getUnsavedCards().map((c) => c.label),
      article: currentItem ? {
        number: currentItem.articleNumber || currentItem.designNumber || '',
        mc: currentItem.majorCategory || '',
        vendor: currentItem.vendorName || '',
      } : undefined,
    });
  };

  // After the Big Size copy is made from Save & Submit, continue the submit once the pair
  // (and so its partner's checks) is loaded — both articles go together.
  useEffect(() => {
    if (!submitAfterBig || bigPairPartners.length === 0) return;
    setSubmitAfterBig(false);
    void handleApproveClick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [submitAfterBig, bigPairPartners]);

  // Save & Submit popup: cards typed but not saved go into the DB first, so the copy gets them.
  const saveUnsavedCardsFirst = async () => {
    for (const card of getUnsavedCards()) {
      try {
        await card.save();
      } catch {
        throw new Error(`Could not save ${card.label}. Fix it and try again — no Big Size copy was made.`);
      }
    }
  };

  const doApprove = async () => {
    const endpoint = '/approver/approve';
    setApproving(true);
    try {
      // Cards the user filled but didn't Save (B TRIM, V. ADD, PKG COST, CMP COST) are
      // saved first; if one fails, nothing is sent to SAP.
      for (const card of getUnsavedCards()) {
        try {
          await card.save();
        } catch {
          throw new Error(`Could not save ${card.label}. Nothing was sent to SAP — fix it and try again.`);
        }
      }
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids: pendingSelectedKeys }),
      });
      if (!r.ok) {
        const errPayload = await r.json().catch(() => null);
        throw new Error(errPayload?.detail || errPayload?.error || 'Approval failed');
      }
      const payload = await r.json();
      setConfirmDialog(null);
      clearArticleDrafts([...pendingSelectedKeys.map(String), ...pendingComboChildren.map((c) => c.id), ...bigPairPartners.map((p) => p.id)]);
      // Async approval: /approve returns 202 immediately and the SAP create runs in
      // the background worker. Inform the user, free the UI, and poll for completion
      // so the SAP article number fills in (or a failure popup shows) without blocking.
      const approvedId = currentItem?.id;
      const approvedCount = payload?.count ?? payload?.queued ?? pendingSelectedKeys.length;
      message.success(`Approved ${approvedCount} article(s) — creating in SAP in the background…`);
      const sizeText = sizeSyncText(payload?.sizeSync);
      if (sizeText) message.info(`Sizes updated to match the Size Master: ${sizeText}.`);
      setSelectedRowKeys([]);
      await refetchCurrentItem();
      if (isComboItem) await loadComboChildren();
      if (approvedId && bigPair) void loadBigPair(approvedId);
      if (approvedId) pollUntilSynced(approvedId);
    } catch (e) {
      setConfirmDialog(null);
      message.error(e instanceof Error ? e.message : 'Failed to approve items');
    }
    finally { setApproving(false); }
  };

  // Re-queue a FAILED generic for the background SAP-sync worker, then resume polling.
  const doRetrySync = async () => {
    if (!currentItem) return;
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/retry-sap-sync`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids: [currentItem.id] }),
      });
      if (!r.ok) throw new Error('Retry failed');
      message.success('Re-queued — creating in SAP in the background…');
      await refetchCurrentItem();
      pollUntilSynced(currentItem.id);
    } catch (e) {
      message.error(e instanceof Error ? e.message : 'Failed to re-queue');
    }
  };

  const doReject = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids: pendingSelectedKeys }),
      });
      if (!r.ok) throw new Error('Rejection failed');
      message.success('Items rejected');
      clearArticleDrafts(pendingSelectedKeys.map(String));
      setSelectedRowKeys([]);
      await refetchCurrentItem();
    } catch { message.error('Failed to reject items'); }
  };

  // ADMIN only: a mistakenly rejected article goes back to PENDING (New Articles).
  const doRevert = async (item: ApproverItem) => {
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${item.id}/revert`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) {
        const p = await r.json().catch(() => null);
        throw new Error(p?.error || 'Revert failed');
      }
      message.success('Article moved back to New Articles (pending)');
      await refetchCurrentItem();
    } catch (e) { message.error(e instanceof Error ? e.message : 'Revert failed'); }
  };

  const openHistory = async (articleId: string) => {
    setHistoryOpen(true);
    setHistoryLoading(true);
    setHistoryRecords([]);
    setHistorySearch('');
    setHistoryUserFilter('__ALL__');
    setHistoryStageFilter('__ALL__');
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${articleId}/history`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) throw new Error('Failed');
      setHistoryRecords(await r.json());
    } catch { message.error('Failed to load history'); }
    finally { setHistoryLoading(false); }
  };

  const doCreateFabric = async (item: ApproverItem) => {
    const tid = 'fabric-create';
    toast.loading('Creating fabric article and syncing to SAP…', { id: tid });
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/create-fabric-article`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids: [item.id], submitNow: true }),
      });
      const data = await r.json();
      if (!r.ok) {
        if (data.fabricArticleNumber && item) {
          // Backend already wrote the number back to the FG row (like Create Body Article)
          updateItemInList({ id: item.id, fabricArticleNumber: String(data.fabricArticleNumber) } as any);
          toast.success(`Fabric Article already exists: ${data.fabricArticleNumber} — auto-filled`, { id: tid, duration: 6000 });
        } else {
          toast.error(data.error || 'Failed to create fabric article', { id: tid, duration: 8000 });
        }
        return;
      }
      const result = data.results?.[0];
      if (result?.success && result?.sapArticleNumber) {
        toast.success(`Fabric article created: ${result.sapArticleNumber}`, { id: tid, duration: 6000 });
      } else if (result && !result.success) {
        toast.warning(`Row created but SAP sync failed: ${result.message || 'Unknown error'}`, { id: tid, duration: 8000 });
      } else {
        toast.success('Fabric article created', { id: tid });
      }
      await refetchCurrentItem();
    } catch {
      toast.error('Failed to create fabric article', { id: tid });
    }
  };

  const doCreateBody = async (item: ApproverItem) => {
    const tid = 'body-create';
    toast.loading('Creating body article and syncing to SAP…', { id: tid });
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/create-body-article`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          ids: [item.id],
          submitNow: true,
          bodyDescriptions: { [item.id]: item.bodyArticleDescription ?? null },
          // Pass current UI attribute values so backend doesn't use stale DB values
          attributeOverrides: {
            [item.id]: {
              collar: (item as any).collar ?? null,
              collarStyle: (item as any).collarStyle ?? null,
              neck: (item as any).neck ?? null,
              neckDetails: (item as any).neckDetails ?? null,
              placket: (item as any).placket ?? null,
              fatherBelt: (item as any).fatherBelt ?? null,
              childBelt: (item as any).childBelt ?? null,
              sleeve: (item as any).sleeve ?? null,
              sleeveFold: (item as any).sleeveFold ?? null,
              mSet: (item as any).mSet ?? null,
              bottomFold: (item as any).bottomFold ?? null,
              noOfPocket: (item as any).noOfPocket ?? null,
              pocketType: (item as any).pocketType ?? null,
              extraPocket: (item as any).extraPocket ?? null,
              fit: (item as any).fit ?? null,
              pattern: (item as any).pattern ?? null,
              length: (item as any).length ?? null,
            },
          },
        }),
      });
      const data = await r.json();
      if (!r.ok) {
        if (r.status === 409 && data.bodyArticleNumber) {
          // Already exists — backend already wrote the number back to flat row; just refetch
          toast.success(`Body Article already exists: ${data.bodyArticleNumber} — auto-filled`, { id: tid, duration: 6000 });
          await refetchCurrentItem();
          return;
        }
        toast.error(data.error || 'Failed to create body article', { id: tid, duration: 8000 });
        return;
      }
      const result = data.results?.[0];
      if (result?.success && result?.sapArticleNumber) {
        toast.success(`Body article created: ${result.sapArticleNumber}`, { id: tid, duration: 6000 });
      } else if (result && !result.success) {
        toast.warning(`Row created but SAP sync failed: ${result.message || 'Unknown error'}`, { id: tid, duration: 8000 });
      } else {
        toast.success('Body article created', { id: tid });
      }
      await refetchCurrentItem();
    } catch { toast.error('Failed to create body article', { id: tid }); }
  };

  const doProceedFG = async (item: ApproverItem) => {
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/proceed-fg-article`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids: [item.id] }),
      });
      if (!r.ok) throw new Error('Request failed');
      message.success('FG article creation initiated');
      await refetchCurrentItem();
    } catch { message.error('Failed to proceed with FG article creation'); }
  };

  // ─── Render ──────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col">
      {/* Sticky header */}
      {/* Design "Option A": this bar and the article card's top strip read as one ink
          block — nav + actions here, the article's identity on the line below. */}
      <div className={cn('sticky top-0 z-30 -mx-1 px-1 pt-1', isComboItem ? 'mb-2' : 'mb-0')}>
        <div className={cn('overflow-hidden border border-slate-800 shadow-[var(--shadow-md)]', isComboItem ? 'rounded-xl' : 'rounded-t-xl')}>
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2 text-white" style={{ background: '#1e293b' }}>
            <div className="flex min-w-0 items-center gap-2.5">
              {/* Back button */}
              <Button size="sm" variant="ghost" onClick={() => guardLeave(() => navigate(buildBackUrl(), {
                  state: navState?.filters ? { restoreFilters: navState.filters } : undefined,
                }))}
                className="h-7 px-1.5 text-white hover:bg-white/15 hover:text-white">
                <ArrowLeft className="h-4 w-4" />
              </Button>
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/10">
                <Sparkles className="h-3.5 w-3.5 text-white" />
              </div>
              <div className="min-w-0">
                <div className="font-display truncate text-[14px] font-semibold leading-tight tracking-tight">
                  {pathType === 'old' ? 'Old Articles' : pathType === 'new' ? 'New Articles'
                    : pathType === 'rejected' ? 'Rejected Articles'
                    : pathType === 'created' ? 'Created Articles'
                    : 'Article Detail'}
                </div>
                {user?.division && (
                  <div className="truncate text-[10px] font-medium text-white/65">
                    {formatDivisionLabel(user.division)}{user.subDivision ? ` · ${user.subDivision}` : ''}
                  </div>
                )}
              </div>
              {/* Prev / Next nav */}
              {totalCount > 0 && (
                <div className="ml-2 flex items-center gap-0.5 rounded-lg bg-white/10 px-1 py-0.5">
                  <Button size="sm" variant="ghost" onClick={goPrev} disabled={isFirstArticle}
                    className="h-6 px-1.5 text-white hover:bg-white/15 hover:text-white disabled:opacity-30">
                    <ChevronLeft />
                  </Button>
                  <span className="px-1 text-[12.5px] font-bold tabular-nums">{globalPosition} <span className="font-medium text-white/70">of</span> {batchSize}</span>
                  <Button size="sm" variant="ghost" onClick={goNext} disabled={isLastArticle}
                    className="h-6 px-1.5 text-white hover:bg-white/15 hover:text-white disabled:opacity-30">
                    <ChevronRight />
                  </Button>
                </div>
              )}
            </div>
            {/* Actions */}
            <div className="flex shrink-0 flex-wrap items-center justify-end gap-1">
              {currentItem?.approvalStatus === 'APPROVED' && (
                <>
                  <span
                    className={
                      'mr-1 inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ' +
                      (currentItem.sapSyncStatus === 'SYNCED'
                        ? 'bg-emerald-100 text-emerald-700'
                        : currentItem.sapSyncStatus === 'FAILED'
                        ? 'bg-rose-100 text-rose-700'
                        : 'bg-amber-100 text-amber-700')
                    }
                    title="SAP creation status"
                  >
                    {currentItem.sapSyncStatus === 'SYNCED'
                      ? `SAP ✓ ${currentItem.sapArticleId || currentItem.articleNumber || ''}`
                      : currentItem.sapSyncStatus === 'FAILED'
                      ? 'SAP sync failed'
                      : 'Creating in SAP…'}
                  </span>
                  {currentItem.sapSyncStatus === 'FAILED' && !currentItem.sapArticleId && (
                    <Button size="sm" variant="outline" onClick={doRetrySync} className="mr-1 h-7 px-2 text-[12px]">
                      <RotateCw className="h-3.5 w-3.5" /> Retry SAP
                    </Button>
                  )}
                </>
              )}
              {user?.role === 'ADMIN' && currentItem?.approvalStatus === 'REJECTED' && (
                <Button size="sm" variant="outline"
                  onClick={() => setConfirmDialog({ kind: 'revert', item: currentItem })}
                  title="Move this rejected article back to New Articles (pending)"
                  className="h-8 border-amber-300/60 bg-transparent px-3 text-[12.5px] font-semibold text-amber-200 hover:bg-amber-500/15 hover:text-amber-100">
                  <RotateCcw /> Revert
                </Button>
              )}
              {baseRoute === '/approver' && pathType === 'new' && currentItem?.approvalStatus === 'PENDING' && isBigSizeDivision(currentItem.division) && !isBigSizeMajorCategory(currentItem.majorCategory) && bigSlotFree && (bigPair?.base.id ?? currentItem.id) === currentItem.id && (
                <Button size="sm" variant="outline"
                  onClick={() => setBigSizeOpen(true)}
                  title="Make a Big Size copy of this article under another major category"
                  className="h-8 border-slate-400/60 bg-slate-700/60 px-3 text-[12.5px] font-semibold text-white hover:bg-slate-600 hover:text-white">
                  <Copy /> Big Size
                </Button>
              )}
              {/* Created page (2026-12-15): Big Size declined on submit can still be added later. */}
              {baseRoute === '/approver' && pathType === 'created' && currentItem?.approvalStatus === 'APPROVED' && isBigSizeDivision(currentItem.division) && !isBigSizeMajorCategory(currentItem.majorCategory) && bigPairLoadedId === currentItem.id && bigSlotFree && (bigPair?.base.id ?? currentItem.id) === currentItem.id && (
                <Button size="sm" variant="outline"
                  onClick={() => setBigSizeOpen(true)}
                  title="Make Big Size article(s) of this created article — they open on the New page to submit"
                  className="h-8 border-slate-400/60 bg-slate-700/60 px-3 text-[12.5px] font-semibold text-white hover:bg-slate-600 hover:text-white">
                  <Copy /> Big Size
                </Button>
              )}
              <Tooltip title={!canReject ? 'Only Creator, Approver, Sub-Division Head, Category Head or Admin can reject articles' : undefined}>
                {/* span wrapper: disabled <button> swallows pointer events; span keeps hover alive */}
                <span className="inline-block">
                  <Button size="sm" variant="outline"
                    onClick={() => { if (pendingSelectedKeys.length > 0) setConfirmDialog({ kind: 'reject', count: pendingSelectedKeys.length }); }}
                    disabled={!canReject || pendingSelectedKeys.length === 0}
                    className="h-8 border-red-300/60 bg-transparent px-3 text-[12.5px] font-semibold text-red-300 hover:bg-red-500/15 hover:text-red-200 disabled:opacity-40">
                    <XCircle /> Reject
                  </Button>
                </span>
              </Tooltip>
              {currentItem && (
                <button
                  onClick={() => openHistory(currentItem.id)}
                  title="View change history"
                  className="group flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] font-semibold text-slate-200 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <History className="h-3.5 w-3.5 transition-transform group-hover:rotate-12" />
                  <span>History</span>
                </button>
              )}
              <Tooltip
                side="bottom"
                contentClassName="bg-white text-foreground border border-border p-0 max-w-xs shadow-lg"
                title={
                  !canApprove
                    ? 'Only Approver, Sub-Division Head, Category Head or Admin can approve articles'
                    : approveBlockedReasons.length > 0
                    ? (
                      <div className="p-3 text-xs leading-relaxed">
                        <div className="mb-2 flex items-center gap-1.5 text-[13px] font-bold text-red-600">
                          <span>⚠</span> Fix these fields first:
                        </div>
                        {approveBlockedReasons.slice(0, 5).map(({ articleId, missing, invalid }) => (
                          <div key={articleId} className="mb-1.5 rounded border border-red-200 bg-red-50 px-2 py-1.5">
                            <div className="mb-0.5 truncate text-[11px] font-semibold text-amber-800">{articleId}</div>
                            {missing.length > 0 && <div className="text-red-700">{missing.join(', ')}</div>}
                            {!!invalid?.length && (
                              <div className="text-red-700">Not in dropdown: {invalid.map((v) => `${v.label} "${v.value}"`).join(', ')}</div>
                            )}
                          </div>
                        ))}
                        {approveBlockedReasons.length > 5 && (
                          <div className="mt-1 text-muted-foreground">…and {approveBlockedReasons.length - 5} more</div>
                        )}
                        <div className="mt-2 text-[11px] text-muted-foreground">Click Save &amp; Submit to go to each field.</div>
                      </div>
                    )
                    : undefined
                }
              >
                {/* span wrapper: disabled <button> swallows pointer events; span keeps hover alive */}
                <span className="inline-block">
                  {/* Not disabled when fields are missing: the click opens the list of
                      missing fields, each of which jumps to its row. */}
                  <Button size="sm" onClick={handleApproveClick}
                    disabled={!canApprove || pendingSelectedKeys.length === 0}
                    className="h-8 border-none bg-white px-3.5 text-[12.5px] font-bold text-slate-900 shadow-sm hover:bg-slate-100 disabled:bg-white/20 disabled:text-white/50">
                    <CheckCircle2 /> Save &amp; Submit
                    {approveBlockedReasons.length > 0 && (
                      <span className="ml-1 inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-1.5 text-[11px] font-bold text-amber-800">
                        ⚠ {approveBlockedReasons.length}
                      </span>
                    )}
                  </Button>
                </span>
              </Tooltip>
            </div>
          </div>
        </div>
      </div>

      {/* Big Size pair — Base / Big size tabs (Option A, Set Article style). Only when a pair exists. */}
      {!loadingItem && showBigPair && currentItem && (() => {
        const tabs = [
          { key: 'base', item: bigPair!.base!, label: 'Base' },
          ...bigPair!.bigs.map((b) => ({ key: b.id, item: b, label: bigLetter(b.id) })),
        ];
        const cur = bigPair!.bigs.find((b) => b.id === currentItem.id) ?? bigPair!.base;
        const fmt = (v: unknown) => (v == null || v === '' ? '—' : `₹${Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
        return (
          <div className="mb-2 overflow-hidden rounded-xl border bg-white" style={{ borderColor: CARD_THEME.border }}>
            <div className="flex flex-wrap items-center gap-1.5 px-3 py-2" style={{ background: CARD_THEME.bg, color: CARD_THEME.fg }}>
              <span className="mr-1 flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.08em]">
                <Copy className="h-4 w-4" /> Big Size pair
              </span>
              {tabs.map(({ key, item: tabItem, label }) => {
                const active = bigPairTarget ? tabItem.id === bigPairTarget : tabItem.id === currentItem.id;
                return (
                  <button key={key} type="button" onClick={() => switchBigPairTab(tabItem.id)} disabled={bigPairSwitching}
                    className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${active ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-200 hover:bg-white/10'}`}>
                    <span className={`h-1.5 w-1.5 rounded-full ${tabItem.sapSyncStatus === 'SYNCED' ? 'bg-emerald-500' : tabItem.approvalStatus === 'REJECTED' ? 'bg-rose-500' : tabItem.approvalStatus === 'APPROVED' ? 'bg-amber-400' : key !== 'base' ? 'bg-amber-300' : 'bg-slate-400'}`} />
                    <span className="font-semibold">{tabItem.majorCategory || label}</span>
                    <span className={active ? 'text-slate-500' : 'text-slate-300'}>· {label}</span>
                  </button>
                );
              })}
              {bigPairSwitching && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-300" />}
              <span className="ml-auto text-[11.5px] text-slate-300">{bigPair!.base.approvalStatus === 'PENDING' ? `Save & Submit sends ${bigPair!.bigs.length > 1 ? 'all three' : 'both'} together` : 'Base is created · Big Size is submitted from New Articles'}</span>
              {canDeleteBig && (
                <Button size="sm" variant="ghost" onClick={() => setBigDeleteOpen(true)}
                  title={`Delete the Big Size article ${deleteTarget?.majorCategory ?? ''}`}
                  className="h-7 px-2 text-[12px] text-rose-300 hover:bg-white/10 hover:text-rose-200">
                  <Trash2 className="h-3.5 w-3.5" /> Delete {bigPair!.bigs.length > 1 ? bigLetter(deleteTarget?.id) : (deleteTarget?.majorCategory || 'Big size')}
                </Button>
              )}
            </div>
            {bigPairSwitching ? (
              <div className="flex min-h-[37px] items-center gap-5 border-t border-slate-200 px-3.5 py-2" aria-busy="true" aria-label="Loading the other article">
                {[150, 80, 80, 90].map((w, i) => (
                  <span key={i} className="h-3.5 animate-pulse rounded bg-slate-200" style={{ width: w }} />
                ))}
                <span className="ml-auto h-3.5 w-36 animate-pulse rounded bg-slate-200" />
              </div>
            ) : (
            <div className="flex min-h-[37px] flex-wrap items-center gap-x-5 gap-y-1 border-t border-slate-200 px-3.5 py-2 text-[12.5px] text-slate-600">
              <span><b className="text-slate-900">{cur.majorCategory || '—'}</b>{cur.mcCode ? ` · MC ${cur.mcCode}` : ''}</span>
              <span>Cost <b className="text-slate-900">{fmt(cur.rate)}</b></span>
              <span>MRP <b className="text-slate-900">{fmt(cur.mrp)}</b></span>
              <span>Segment <b className="text-slate-900">{cur.segment || '—'}</b></span>
              {cur.bigSizeSizes && <span>Sizes <b className="text-slate-900">{cur.bigSizeSizes.split(',').join(', ')}</b></span>}
              <span className="ml-auto">{cur.approvalStatus || 'PENDING'} · {cur.id === bigPair!.base.id ? 'base article' : `${bigLetter(cur.id)} copy`}</span>
            </div>
            )}
          </div>
        );
      })()}

      {/* Combo/Set article — one tab per piece (Kurti Set, Baba Suit, ...). Same slate card style
          as the other cards on this page (slate header bar, slate outline, white body: cardTheme.ts). */}
      {!loadingItem && isComboItem && currentItem && (
        <div className="mb-2 overflow-hidden rounded-xl border bg-white" style={{ borderColor: CARD_THEME.border }}>
          <div className="flex flex-wrap items-center gap-1.5 px-3 py-2" style={{ background: CARD_THEME.bg, color: CARD_THEME.fg }}>
            <span className="mr-1 flex items-center gap-1.5 text-[10.5px] font-bold uppercase tracking-[0.08em]">
              <PackagePlus className="h-4 w-4" /> Set Article
            </span>
            {[{ id: 'parent', item: currentItem, label: `${currentItem.majorCategory || 'Set'} (Summary)` },
              ...comboChildren.map((c, i) => ({ id: c.id, item: c, label: `${c.majorCategory || 'Part'}${i === 0 ? ' · Top' : ''}` }))]
              .map(({ id: tabId, item: tabItem, label }) => (
                <button key={tabId} type="button" onClick={() => setComboTab(tabId)}
                  className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[12px] font-medium transition-colors ${comboTab === tabId ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-200 hover:bg-white/10'}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${tabItem.sapSyncStatus === 'SYNCED' ? 'bg-emerald-500' : tabItem.sapSyncStatus === 'FAILED' ? 'bg-rose-500' : tabItem.approvalStatus === 'APPROVED' ? 'bg-amber-400' : 'bg-slate-400'}`} />
                  {label}
                </button>
              ))}
            {comboLoading && <Loader2 className="h-3.5 w-3.5 animate-spin text-slate-300" />}
            <div className="ml-auto flex items-center gap-1.5">
              {activeComboChild && !(activeComboChild as any).srmOriginalDesignNumber && activeComboChild.approvalStatus === 'PENDING' && (
                <Button size="sm" variant="ghost" onClick={() => removeComboChild(activeComboChild.id)} className="h-7 px-2 text-[12px] text-rose-300 hover:bg-white/10 hover:text-rose-200">
                  <Trash2 className="h-3.5 w-3.5" /> Remove part
                </Button>
              )}
              <Button size="sm" variant="outline" onClick={addComboChild} disabled={currentItem.approvalStatus !== 'PENDING'} className="h-7 border-white/30 bg-transparent px-2.5 text-[12px] text-slate-50 hover:bg-white/10 hover:text-white disabled:opacity-40">
                <Plus className="h-3.5 w-3.5" /> Add part
              </Button>
            </div>
          </div>

          {comboTab === 'parent' && (
            <div className="p-2">
              {comboChildren.length === 0 ? (
                <div className="rounded-md border border-dashed border-slate-300 bg-slate-50 px-3 py-3 text-center text-[12px] text-slate-600">
                  {comboLoading ? 'Loading parts…' : 'No parts linked yet — the parts uploaded with this set in SRM are linked automatically. Use "Add part" if one is missing.'}
                </div>
              ) : (
                <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
                  <table className="w-full text-[12px]">
                    <thead className="bg-slate-100 text-slate-700">
                      <tr>
                        <th className="px-2 py-1 text-left font-semibold">Part</th>
                        {COMBO_COST_COLUMNS.map(c => <th key={c.field} className="px-2 py-1 text-right font-semibold">{c.label}</th>)}
                        <th className="px-2 py-1 text-left font-semibold">SAP</th>
                      </tr>
                    </thead>
                    <tbody>
                      {comboChildren.map((c, i) => (
                        <tr key={c.id} className="cursor-pointer border-t border-slate-100 hover:bg-slate-50" onClick={() => setComboTab(c.id)}>
                          <td className="px-2 py-1 font-medium text-slate-800">{c.majorCategory || 'Part'}{i === 0 && <span className="ml-1 text-[10px] text-slate-500">(Top — attributes shown on set)</span>}</td>
                          {COMBO_COST_COLUMNS.map(col => <td key={col.field} className="px-2 py-1 text-right tabular-nums">{formatComboCost((c as any)[col.field])}</td>)}
                          <td className="px-2 py-1 text-slate-600">{c.sapArticleId || (c.sapSyncStatus === 'FAILED' ? 'Failed' : c.approvalStatus === 'APPROVED' ? 'Creating…' : '—')}</td>
                        </tr>
                      ))}
                      <tr className="border-t-2 border-slate-300 bg-slate-100 font-semibold text-slate-900">
                        <td className="px-2 py-1">Set total</td>
                        {COMBO_COST_COLUMNS.map(col => <td key={col.field} className="px-2 py-1 text-right tabular-nums">{formatComboCost((currentItem as any)[col.field])}</td>)}
                        <td className="px-2 py-1">{currentItem.sapArticleId || '—'}</td>
                      </tr>
                    </tbody>
                  </table>
                  <div className="border-t border-slate-100 px-2 py-1 text-[11px] text-slate-500">
                    The set card below is read-only: costs are the sum of the parts and attributes come from the Top part. Edit them on each part's tab. Save &amp; Submit creates every part in SAP, then the set.
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Modify waiting for SAP confirmation (timed out at the proxy) — slate, not coral */}
      {modifyPending && (modifyPending.status === 'PENDING'
        || (modifyPending.resolvedAt && Date.now() - new Date(modifyPending.resolvedAt).getTime() < 6 * 3600_000)) && (
        <div
          role="status"
          className={`mx-4 mt-3 flex items-start gap-2 rounded-md border px-3 py-2 text-[13px] ${
            modifyPending.status === 'FAILED'
              ? 'border-red-300 bg-red-50 text-red-800'
              : 'border-slate-300 bg-slate-50 text-slate-800'
          }`}
        >
          {modifyPending.status === 'PENDING' && <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin" />}
          <div>
            <span className="font-semibold">
              {modifyPending.status === 'PENDING' ? 'Modify waiting for SAP' : modifyPending.status === 'DONE' ? 'Modify confirmed' : 'Modify not applied'}
            </span>
            {' — '}
            {modifyPending.status === 'PENDING'
              ? `sent at ${new Date(modifyPending.createdAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' })}. SAP took longer than usual; we check SAP after 10 minutes and save the change once it is confirmed (up to 30 min). Don't send it again.`
              : modifyPending.message}
          </div>
        </div>
      )}

      {/* Article detail */}
      {loadingItem ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <ApproverArticleList
          joinTop={!isComboItem && !showBigPair}
          items={displayedItem ? [displayedItem] : []}
          majorCategory={displayedItem?.majorCategory || ''}
          readOnly={isComboItem && !activeComboChild}
          attributeMajorCategory={isComboItem && !activeComboChild ? setTopCategory || undefined : undefined}
          fabCostSummary={isComboItem && !activeComboChild ? setFabCostSummary : undefined}
          loading={false}
          selectedRowKeys={selectedRowKeys}
          onSelectionChange={setSelectedRowKeys}
          onCreateFabricArticle={item => {
            const missing = getMissingFabricCreationFields(item);
            if (missing.length > 0) {
              message.error(`Fill mandatory fields before creating Fabric Article: ${missing.join(', ')}`);
              return;
            }
            setConfirmDialog({ kind: 'createFabric', item });
          }}
          onCreateBodyArticle={item => setConfirmDialog({ kind: 'createBody', item })}
          onProceedFGArticle={item => setConfirmDialog({ kind: 'proceedFG', item })}
          onDuplicate={async (_item, _designNumber) => {}}
          onModify={async (row, changes) => {
            if (!changes || Object.keys(changes).length === 0) return;

            // Run the same mandatory-field validation as Save & Submit.
            const mergedItem = { ...row, ...(changes as any) };
            const missing = getMissingMandatoryFields(mergedItem, isComboItem && mergedItem.id === currentItem?.id ? setTopCategory : null);
            if (!mergedItem.vendorCode) missing.unshift('VENDOR CODE');
            if (!mergedItem.bodyArticle) missing.push('BODY ARTICLE NO.');
            // Same dropdown-value check too (2026-12-24): every value shown on the card, changed or not.
            // A set article shows its Top part's lists.
            const checkCat = String((mergedItem.comboRole === 'PARENT' && setTopCategory)
              || mergedItem.bigSizeBaseMajCat || mergedItem.majorCategory || '').trim();
            if (checkCat) await preloadCheckGrids(checkCat, mergedItem.division);
            const invalid = getInvalidDropdownValues(mergedItem, checkCat);
            if (missing.length > 0 || invalid.length > 0) {
              const articleId = mergedItem.sapArticleId || mergedItem.articleNumber || mergedItem.id;
              setInfoDialog({ kind: 'mandatoryMissing', modify: true, errors: [{ articleId, itemId: mergedItem.id, missing, invalid }] });
              throw new Error('Fields need correction');
            }

            const ivMatnr = String(row.articleNumber ?? '').padStart(18, '0');
            // RATE / MRP / SEGMENT go to SAP only when the value really changed:
            // FREE_CHAR rewrites the VK12 price of every variant, so never resend it idly.
            const PRICE_FIELDS = new Set(['rate', 'mrp', 'segment']);
            let ivChanges = MODIFY_FIELDS
              .filter(({ field }) => field in changes)
              .filter(({ field }) => !PRICE_FIELDS.has(field)
                || String(changes[field] ?? '').trim() !== String((row as any)[field] ?? '').trim())
              .map(({ field, sapName }) => {
                const val = changes[field];
                const str = val != null ? String(val).trim() : '';
                return `${sapName}=${SAP_VALUE_MAP[sapName]?.[str.toUpperCase()] ?? str}`;
              })
              .join('|');
            // If none of the changed fields map to SAP attributes, skip the RFC call
            // and go straight to DB save (e.g. only bodyArticle/BOM fields changed).
            if (!ivChanges) {
              const token = localStorage.getItem('authToken');
              const dbRes = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${row.id}/modify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ changes, skipSap: true }),
              });
              if (!dbRes.ok) {
                let errMsg = 'Failed to save to database';
                try { const p = await dbRes.json(); if (p?.error) errMsg = p.error; } catch { /* skip */ }
                message.error(errMsg);
                throw new Error(errMsg);
              }
              const saved = await dbRes.json();
              setItems(prev => {
                const idx = prev.findIndex(i => i.id === row.id);
                if (idx === -1) return prev;
                const copy = [...prev];
                copy[idx] = { ...copy[idx], ...saved, mcCode: saved.mcCode || inferMcCode(saved.majorCategory) || copy[idx].mcCode || '' };
                return copy;
              });
              message.success('Changes saved to database');
              return;
            }
            try {
              // National Grid validation — must pass before SAP is touched.
              const token = localStorage.getItem('authToken');
              const valRes = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${row.id}/validate-modify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ changes }),
              });
              if (!valRes.ok) {
                let errMsg = 'Validation failed';
                try {
                  const p = await valRes.json();
                  if (p?.error) errMsg = p.error;
                  if (p?.details?.length) {
                    errMsg += ': ' + (p.details as any[]).map((d: any) => d.message).join('; ');
                  }
                } catch { /* skip */ }
                message.error(errMsg);
                throw new Error(errMsg);
              }
              // SAP already holds the new MRP → leave FREE_CHAR out: every MRP write adds a
              // new VKP0 price set, so a resend must never happen (2026-12-09).
              const val = await valRes.json().catch(() => ({}));
              const sapAlready: string[] = Array.isArray(val?.sapAlready) ? val.sapAlready : [];
              if (sapAlready.length > 0) {
                ivChanges = ivChanges.split('|').filter(t => !sapAlready.includes(t.split('=')[0])).join('|');
              }
              if (!ivChanges) {
                const dbRes = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${row.id}/modify`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                  body: JSON.stringify({ changes, skipSap: true }),
                });
                if (!dbRes.ok) {
                  let errMsg = 'Failed to save to database';
                  try { const p = await dbRes.json(); if (p?.error) errMsg = p.error; } catch { /* skip */ }
                  message.error(errMsg);
                  throw new Error(errMsg);
                }
                const saved = await dbRes.json();
                setItems(prev => {
                  const idx = prev.findIndex(i => i.id === row.id);
                  if (idx === -1) return prev;
                  const copy = [...prev];
                  copy[idx] = { ...copy[idx], ...saved, mcCode: saved.mcCode || inferMcCode(saved.majorCategory) || copy[idx].mcCode || '' };
                  return copy;
                });
                message.success('SAP already has this MRP — saved to database');
                return;
              }

              // SAP can take longer than Cloudflare's 100 s (524) while it still finishes the
              // change (MRP rewrites VK12 for every variant). A timeout is NOT a failure:
              // the change is parked and the backend confirms it from SAP later (2026-12-01).
              const sapCtrl = new AbortController();
              const sapTimer = window.setTimeout(() => sapCtrl.abort(), 115_000);
              let r: Response | null = null;
              let sapTimedOut = false;
              try {
                r = await fetch('https://sap-api.v2retail.net/api/rfc/proxy?env=prod', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/json',
                    'X-RFC-Key': 'v2-rfc-proxy-2026',
                  },
                  body: JSON.stringify({
                    bapiname: 'Z_ART_PATCH_RFC_V69',
                    IV_MATNR: ivMatnr,
                    IV_CHANGES: ivChanges,
                    IV_TEST_MODE: '',
                  }),
                  signal: sapCtrl.signal,
                });
                if (r.status === 524 || r.status === 504) sapTimedOut = true;
              } catch {
                // Aborted, or Cloudflare's 524 page (no CORS headers → "Failed to fetch").
                sapTimedOut = true;
              } finally {
                window.clearTimeout(sapTimer);
              }
              if (sapTimedOut || !r) {
                const pendRes = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${row.id}/modify-pending`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                  body: JSON.stringify({ changes, ivChanges }),
                });
                const pend = await pendRes.json().catch(() => ({}));
                if (!pendRes.ok) {
                  const errMsg = pend?.error || 'SAP did not answer in time, and the change could not be queued for checking';
                  message.error(errMsg);
                  throw new Error(errMsg);
                }
                const artNo = row.sapArticleId || row.articleNumber || '';
                message.info(`SAP is still processing ${artNo}. We will check SAP in about 10 minutes and save the change once SAP confirms it — you'll get a notification.`);
                addNotification({
                  type: 'info',
                  title: `Modify ${artNo}: SAP still processing`,
                  description: 'SAP is taking longer than usual. The change will be saved here once SAP confirms it (10–30 min).',
                });
                modifyPendingRef.current = pend;
                setModifyPending(pend);
                return;
              }
              const body = await r.json().catch(() => ({}));
              // Some RFC proxy versions return non-2xx for RFCs without an EX_RETURN
              // parameter, even when the RFC executed successfully in SAP. Detect this
              // by looking for "RFC executed successfully" in the top-level message.
              const proxyMsg: string = body?.message || body?.error || body?.MESSAGE || '';
              const rfcSucceeded = r.ok || proxyMsg.toLowerCase().includes('rfc executed successfully');
              if (!rfcSucceeded) {
                const errMsg = body?.error || body?.message || 'Failed to modify article in SAP';
                message.error(errMsg);
                throw new Error(errMsg);
              }
              let evJson: any = body.EV_JSON ?? {};
              if (typeof evJson === 'string') {
                try { evJson = JSON.parse(evJson); } catch { evJson = {}; }
              }
              const exReturn = body.EX_RETURN ?? {};
              // When ok=false, SAP returns a plan but applies nothing.
              // Show which attributes couldn't be resolved so the user knows what to fix in CT04/KSML.
              if (evJson.ok === false && Array.isArray(evJson.plan)) {
                const badFields = (evJson.plan as any[])
                  .filter((p) => p.status === 'UNKNOWN' || p.status === 'NOT_IN_CLASS')
                  .map((p) => p.fn);
                if (badFields.length > 0) {
                  const errMsg = `SAP could not resolve attributes: ${badFields.join(', ')}. Assign them to the article's class in CT04/KSML and retry.`;
                  message.error(errMsg);
                  throw new Error(errMsg);
                }
              }
              const sapFailed = exReturn.TYPE === 'E' || exReturn.TYPE === 'A'
                || (exReturn.TYPE !== 'S' && evJson.ok === false);
              if (sapFailed) {
                const errMsg = exReturn.MESSAGE || evJson.message || 'SAP modification failed';
                message.error(errMsg);
                throw new Error(errMsg);
              }
              // SAP succeeded via RFC proxy — now persist the changes to the DB only.
              const dbRes = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${row.id}/modify`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify({ changes, skipSap: true }),
              });
              if (!dbRes.ok) {
                let errMsg = 'SAP updated but failed to save to database';
                try { const p = await dbRes.json(); if (p?.error) errMsg = p.error; } catch { /* skip */ }
                message.error(errMsg);
                throw new Error(errMsg);
              }
              const saved = await dbRes.json();
              setItems(prev => {
                const idx = prev.findIndex(i => i.id === row.id);
                if (idx === -1) return prev;
                const copy = [...prev];
                copy[idx] = { ...copy[idx], ...saved, mcCode: saved.mcCode || inferMcCode(saved.majorCategory) || copy[idx].mcCode || '' };
                return copy;
              });
              message.success('Article modified in SAP and database');
            } catch (err) {
              throw err instanceof Error ? err : new Error('Failed to modify');
            }
          }}
          onRefresh={activeComboChild ? loadComboChildren : refetchCurrentItem}
          pathType={pathType}
          serverPagination={{ total: totalCount, current: currentPage, pageSize: PAGE_SIZE, onChange: () => {} }}
          onSave={async (row, directUpdates, options) => {
            if (comboChildren.some(c => c.id === row.id)) { await saveComboChild(row, directUpdates, options); return; }
            const prevItems = [...items];
            const newData = [...items];
            const index = newData.findIndex(i => i.id === row.id);
            let updatePayload: Record<string, unknown> = {};
            if (index > -1) {
              const item = newData[index];
              updatePayload = Object.fromEntries(
                Object.entries(directUpdates || {}).map(([k, v]) => [k, v === undefined ? null : v]),
              );
              if (Object.keys(updatePayload).length === 0) {
                updatePayload = Object.fromEntries(
                  Object.entries(row).filter(([k, v]) => (item as any)[k] !== v).map(([k, v]) => [k, v === undefined ? null : v]),
                );
              }
              if (updatePayload.majorCategory && !updatePayload.mcCode) {
                updatePayload.mcCode = inferMcCode(updatePayload.majorCategory as string) || undefined;
              }
              newData.splice(index, 1, { ...item, ...updatePayload });
              setItems(newData);
            }
            if (Object.keys(updatePayload).length === 0) return;
            try {
              const token = localStorage.getItem('authToken');
              const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${row.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify(updatePayload),
              });
              if (!r.ok) {
                let errMsg = 'Failed to save';
                try { const p = await r.json(); if (p?.error) errMsg = p.error; } catch { /* skip */ }
                setItems(prevItems);
                message.error(errMsg);
                if (options?.throwOnError) throw new SaveFailedError(errMsg);
                return;
              }
              const saved = await r.json();
              setItems(prev => {
                const idx = prev.findIndex(i => i.id === saved.id);
                if (idx === -1) return prev;
                const copy = [...prev];
                copy[idx] = { ...copy[idx], ...saved, mcCode: saved.mcCode || inferMcCode(saved.majorCategory) || copy[idx].mcCode || '' };
                return copy;
              });
              if (!options?.silent) message.success('Saved');
            } catch (e) {
              if (e instanceof SaveFailedError) throw e;
              setItems(prevItems);
              message.error('Failed to save. Please check your connection.');
              if (options?.throwOnError) throw new SaveFailedError('Failed to save');
            }
          }}
        />
      )}

      {/* Leave with unsaved costing cards */}
      <Dialog open={!!leavePrompt} onOpenChange={(o) => { if (!o && !leaveSaving) setLeavePrompt(null); }}>
        <DialogContent
          showClose={false}
          className="max-w-[480px] gap-0 p-0 outline-none"
          onInteractOutside={(e) => { if (leaveSaving) e.preventDefault(); }}
          onEscapeKeyDown={(e) => { if (leaveSaving) e.preventDefault(); }}
        >
          {leavePrompt && (() => {
            const failedLabel = Object.entries(leaveStatus).find(([, st]) => st === 'failed')?.[0];
            const articleNo = currentItem?.articleNumber || currentItem?.designNumber;
            return (
              <>
                <div className="relative bg-[#1e293b] px-5 pb-4 pt-[18px] text-white">
                  <div className="text-[11px] font-bold tracking-[0.08em] text-slate-400">UNSAVED CHANGES</div>
                  <DialogTitle className="mb-2.5 mt-1 text-[21px] font-semibold text-white">Save before leaving?</DialogTitle>
                  {articleNo && (
                    <span className="inline-flex items-center rounded-full bg-white/10 px-2.5 py-1 font-mono text-[12.5px] font-semibold text-slate-200">
                      {articleNo}
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label="Close"
                    disabled={leaveSaving}
                    onClick={() => setLeavePrompt(null)}
                    className="absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white disabled:opacity-40"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
                <div className="flex flex-col gap-3 px-5 py-4">
                  <div className="overflow-hidden rounded-[10px] border border-slate-200">
                    <div className="bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700">
                      {leavePrompt.labels.length === 1 ? '1 card has changes' : `${leavePrompt.labels.length} cards have changes`}
                    </div>
                    {leavePrompt.labels.map((label, i) => {
                      const st = leaveStatus[label];
                      return (
                        <div key={`${label}-${i}`} className="flex items-center gap-2.5 border-t border-slate-200 px-3 py-2">
                          {st === 'saved' ? (
                            <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[#1e293b]">
                              <Check className="h-2.5 w-2.5 text-white" strokeWidth={3.2} />
                            </span>
                          ) : st === 'saving' ? (
                            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-slate-700" />
                          ) : st === 'failed' ? (
                            <AlertTriangle className="h-4 w-4 shrink-0 text-red-700" />
                          ) : (
                            <span className="mx-1 h-2 w-2 shrink-0 rounded-full bg-amber-500" />
                          )}
                          <span className="text-[13px] font-bold text-slate-900">{label}</span>
                          <span className={cn('ml-auto text-xs', st === 'failed' ? 'font-semibold text-red-700' : 'text-slate-500')}>
                            {st === 'saved' ? 'saved' : st === 'saving' ? 'saving…' : st === 'failed' ? 'save failed' : 'not saved'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                  {failedLabel && (
                    <p className="m-0 text-[12.5px] text-red-800">
                      Could not save {failedLabel}. Stay to fix it, or leave without saving.
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
                  <button
                    type="button"
                    onClick={leaveWithoutSaving}
                    disabled={leaveSaving}
                    className="h-9 rounded-lg px-1.5 text-[13.5px] font-bold text-red-700 hover:bg-red-50 disabled:opacity-40"
                  >
                    Leave without saving
                  </button>
                  <span className="ml-auto flex gap-2">
                    <Button variant="outline" onClick={() => setLeavePrompt(null)} disabled={leaveSaving}>Stay</Button>
                    <Button onClick={saveAndLeave} disabled={leaveSaving} className="bg-[#1e293b] text-white hover:bg-[#0f172a]">
                      {leaveSaving ? <><Loader2 className="h-4 w-4 animate-spin" /> Saving…</> : failedLabel ? 'Try again' : 'Save & leave'}
                    </Button>
                  </span>
                </div>
              </>
            );
          })()}
        </DialogContent>
      </Dialog>

      {/* Confirm dialog */}
      <Dialog open={!!confirmDialog} onOpenChange={o => !o && setConfirmDialog(null)}>
        <DialogContent
          showClose={confirmDialog?.kind !== 'approve'}
          className={confirmDialog?.kind === 'approve' ? 'max-w-[480px] gap-0 p-0' : undefined}
          onInteractOutside={(e) => { if (approving) e.preventDefault(); }}
          onEscapeKeyDown={(e) => { if (approving) e.preventDefault(); }}
        >
          {confirmDialog?.kind === 'approve' && (
            <>
              <div className="relative bg-[#1e293b] px-5 pb-4 pt-[18px] text-white">
                <div className="text-[11px] font-bold tracking-[0.08em] text-slate-400">APPROVE &amp; SEND TO SAP</div>
                <DialogTitle className="mb-2.5 mt-1 text-[21px] font-semibold text-white">
                  Approve {confirmDialog.count} article{confirmDialog.count === 1 ? '' : 's'}?
                </DialogTitle>
                {confirmDialog.count === 1 && confirmDialog.article?.number && (
                  <span className="inline-flex max-w-full items-center gap-2 rounded-full bg-white/10 px-2.5 py-1 font-mono text-[12.5px] font-semibold text-slate-200">
                    {confirmDialog.article.number}
                    {(confirmDialog.article.mc || confirmDialog.article.vendor) && (
                      <span className="truncate font-sans text-xs font-medium opacity-70">
                        {[confirmDialog.article.mc, confirmDialog.article.vendor].filter(Boolean).map((s) => `· ${s}`).join(' ')}
                      </span>
                    )}
                  </span>
                )}
                <button
                  type="button"
                  aria-label="Close"
                  disabled={approving}
                  onClick={() => setConfirmDialog(null)}
                  className="absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white disabled:opacity-40"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="flex flex-col gap-3 px-5 py-4">
                {confirmDialog.unsavedCards.length > 0 && (
                  <div className="overflow-hidden rounded-[10px] border border-slate-200">
                    <div className="bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700">Unsaved changes — saved first</div>
                    {confirmDialog.unsavedCards.map((card) => (
                      <div key={card} className="flex items-center gap-2.5 border-t border-slate-200 px-3 py-2">
                        <span className="h-2 w-2 shrink-0 rounded-full bg-amber-500" />
                        <span className="text-[13px] font-bold text-slate-900">{card}</span>
                        <span className="ml-auto text-xs text-slate-500">not saved yet</span>
                      </div>
                    ))}
                  </div>
                )}
                <p className="m-0 text-[12.5px] text-slate-500">Once sent to SAP the approval can’t be undone.</p>
              </div>
              <div className="flex justify-end gap-2 border-t border-slate-200 bg-slate-50 px-5 py-3">
                <Button variant="outline" onClick={() => setConfirmDialog(null)} disabled={approving}>Cancel</Button>
                <Button disabled={approving} onClick={doApprove} className="bg-[#1e293b] text-white hover:bg-[#0f172a]">
                  {approving
                    ? <><Loader2 className="h-4 w-4 animate-spin" /> Approving…</>
                    : confirmDialog.unsavedCards.length > 0 ? 'Save & Approve' : 'Approve'}
                </Button>
              </div>
            </>
          )}
          {confirmDialog?.kind === 'reject' && (
            <>
              <DialogHeader><DialogTitle>Confirm Rejection</DialogTitle></DialogHeader>
              <p className="m-0">Are you sure you want to reject {confirmDialog.count} items?</p>
              <DialogFooter>
                <Button variant="outline" onClick={() => setConfirmDialog(null)}>Cancel</Button>
                <Button variant="destructive" onClick={async () => { setConfirmDialog(null); await doReject(); }}>Reject</Button>
              </DialogFooter>
            </>
          )}
          {confirmDialog?.kind === 'revert' && (
            <>
              <DialogHeader><DialogTitle>Revert rejection</DialogTitle></DialogHeader>
              <p className="m-0">
                Move "{confirmDialog.item.articleNumber || confirmDialog.item.designNumber || confirmDialog.item.id}" back to pending?
                It will show in New Articles again, with its rejected variants.
              </p>
              <DialogFooter>
                <Button variant="outline" onClick={() => setConfirmDialog(null)}>Cancel</Button>
                <Button onClick={async () => { const item = confirmDialog.item; setConfirmDialog(null); await doRevert(item); }}>
                  <RotateCcw /> Revert
                </Button>
              </DialogFooter>
            </>
          )}
          {confirmDialog?.kind === 'createFabric' && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2"><FileText className="h-4 w-4 text-sky-500" /> Create Fabric Article</DialogTitle>
              </DialogHeader>
              <p className="m-0">Create fabric article for "{confirmDialog.item.articleNumber || confirmDialog.item.id}"?</p>
              <DialogFooter>
                <Button variant="outline" onClick={() => setConfirmDialog(null)}>Cancel</Button>
                <Button onClick={async () => { const item = confirmDialog.item; setConfirmDialog(null); await doCreateFabric(item); }}>Create Fabric Article</Button>
              </DialogFooter>
            </>
          )}
          {confirmDialog?.kind === 'createBody' && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2"><LayoutGrid className="h-4 w-4 text-purple-500" /> Create Body Article</DialogTitle>
              </DialogHeader>
              <p className="m-0">Create body article for "{confirmDialog.item.articleNumber || confirmDialog.item.id}"?</p>
              <DialogFooter>
                <Button variant="outline" onClick={() => setConfirmDialog(null)}>Cancel</Button>
                <Button onClick={async () => { const item = confirmDialog.item; setConfirmDialog(null); await doCreateBody(item); }}>Create Body Article</Button>
              </DialogFooter>
            </>
          )}
          {confirmDialog?.kind === 'proceedFG' && (
            <>
              <DialogHeader>
                <DialogTitle className="flex items-center gap-2"><Rocket className="h-4 w-4 text-amber-500" /> Proceed for FG Article Creation</DialogTitle>
              </DialogHeader>
              <p className="m-0">Proceed with FG article creation for "{confirmDialog.item.articleNumber || confirmDialog.item.id}"?</p>
              <DialogFooter>
                <Button variant="outline" onClick={() => setConfirmDialog(null)}>Cancel</Button>
                <Button onClick={async () => { const item = confirmDialog.item; setConfirmDialog(null); await doProceedFG(item); }}>Proceed</Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Info dialog */}
      <Dialog open={!!infoDialog} onOpenChange={o => !o && setInfoDialog(null)}>
        <DialogContent className="max-w-[600px]">
          {infoDialog?.kind === 'mandatoryMissing' && (
            <>
              <DialogHeader><DialogTitle>
                {!infoDialog.errors.some(e => e.invalid?.length) ? `Cannot ${infoDialog.modify ? 'Modify' : 'Approve'} — Mandatory Fields Missing`
                  : !infoDialog.errors.some(e => e.missing.length) ? `Cannot ${infoDialog.modify ? 'Modify' : 'Submit'} — Values Not in Dropdown`
                  : `Cannot ${infoDialog.modify ? 'Modify' : 'Submit'} — Fields Need Correction`}
              </DialogTitle></DialogHeader>
              <div className="mb-1 text-xs text-muted-foreground">Click a field to go to it.</div>
              <div className="max-h-[400px] overflow-y-auto">
                {infoDialog.errors.map(({ articleId, itemId, missing, invalid }) => (
                  <div key={itemId ?? articleId} className="mb-3">
                    <div className="mb-1 text-[13px] font-semibold">{articleId}</div>
                    <div className="flex flex-wrap gap-1">
                      {missing.map(f => (
                        <button key={f} type="button" onClick={() => focusMissingField(itemId, f)}
                          className="rounded border border-red-300 bg-red-50 px-1.5 py-0.5 text-[11px] text-red-700 transition-colors hover:border-red-500 hover:bg-red-100">
                          {f} →
                        </button>
                      ))}
                    </div>
                    {!!invalid?.length && (
                      <div className={missing.length > 0 ? 'mt-2' : undefined}>
                        <div className="mb-1 text-[12px] font-semibold text-red-700">Value not in the dropdown list. Pick a value from the list:</div>
                        <div className="flex flex-col gap-1">
                          {invalid.map(v => (
                            <button key={v.label} type="button" onClick={() => focusMissingField(itemId, v.label)}
                              className="rounded border border-red-300 bg-red-50 px-2 py-1 text-left text-[12px] text-red-700 transition-colors hover:border-red-500 hover:bg-red-100">
                              <span className="font-semibold">{v.label}: "{v.value}"</span> is not valid →
                              <span className="block text-[11px] text-slate-600">
                                Allowed: {allowedText(v.allowed)}{v.hint ? ` (${v.hint})` : ''}
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                    {missing.includes('SEGMENT') && (
                      <div className="mt-1.5 rounded bg-amber-50 px-2 py-1 text-[11px] leading-relaxed text-amber-800">
                        SEGMENT can't be typed: it is filled automatically from the MRP, using the price bands for this
                        major category in Admin → Segment Master. If it stays empty, check that the MRP is set and that
                        the category has bands covering that MRP.
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <DialogFooter><Button onClick={() => setInfoDialog(null)}>OK</Button></DialogFooter>
            </>
          )}
          {infoDialog?.kind === 'sapSyncFailed' && (
            <>
              <DialogHeader><DialogTitle>SAP Sync Failed ({infoDialog.total} article{infoDialog.total > 1 ? 's' : ''})</DialogTitle></DialogHeader>
              <div className="max-h-[300px] overflow-y-auto">
                {infoDialog.failures.length > 0
                  ? infoDialog.failures.map((f, i) => <div key={i} className="mb-2 rounded bg-red-50 px-2 py-1.5 text-[13px] text-red-700">{f.message}</div>)
                  : <div className="rounded bg-red-50 px-2 py-1.5 text-[13px] text-red-700">SAP rejected the article. Check the ⚠ SAP Error banner on the article card below.</div>
                }
                <div className="mt-3 text-xs text-muted-foreground">Please fix the highlighted field{infoDialog.total > 1 ? 's' : ''} and try approving again.</div>
              </div>
              <DialogFooter><Button onClick={() => setInfoDialog(null)}>OK</Button></DialogFooter>
            </>
          )}
          {infoDialog?.kind === 'sapPartialFailed' && (
            <>
              <DialogHeader><DialogTitle>{infoDialog.total} Article{infoDialog.total > 1 ? 's' : ''} Failed SAP Sync</DialogTitle></DialogHeader>
              <div className="max-h-[300px] overflow-y-auto">
                {infoDialog.failures.map((f, i) => <div key={i} className="mb-2 rounded bg-amber-50 px-2 py-1.5 text-[13px] text-amber-700">{f.message}</div>)}
              </div>
              <DialogFooter><Button onClick={() => setInfoDialog(null)}>OK</Button></DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>

      {/* Delete Big Size copy — confirm */}
      <Dialog open={bigDeleteOpen} onOpenChange={(o) => { if (!o && !bigDeleting) setBigDeleteOpen(false); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Delete Big Size article?</DialogTitle></DialogHeader>
          <div className="space-y-2 text-[13.5px] text-slate-700">
            <p>
              <b className="text-slate-900">{deleteTarget?.majorCategory}{bigPair && bigPair.bigs.length > 1 ? ` (${bigLetter(deleteTarget?.id)})` : ''}</b>
              {deleteTarget?.mcCode ? ` · MC ${deleteTarget.mcCode}` : ''}{deleteTarget?.bigSizeSizes ? ` · sizes ${deleteTarget.bigSizeSizes}` : ''} will be deleted with every card and any colours added on it.
            </p>
            <p>The base article <b className="text-slate-900">{bigPair?.base?.majorCategory}</b> stays as it is, and you can make a new Big Size copy from it. This can&apos;t be undone.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setBigDeleteOpen(false)} disabled={bigDeleting}>Cancel</Button>
            <Button onClick={deleteBigCopy} disabled={bigDeleting} className="bg-rose-600 text-white hover:bg-rose-700">
              {bigDeleting && <Loader2 className="h-4 w-4 animate-spin" />} Delete Big Size article
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Article change history dialog */}
      <BigSizeDialog
        open={bigSizeOpen}
        item={currentItem ?? null}
        submitMode={bigSizeSubmitMode}
        fromCreated={pathType === 'created'}
        existingBigs={bigPair && bigPair.base.id === currentItem?.id ? bigPair.bigs : []}
        beforeCreate={bigSizeSubmitMode ? saveUnsavedCardsFirst : undefined}
        onClose={() => { setBigSizeOpen(false); setBigSizeSubmitMode(false); if (currentItem?.id) void loadBigPair(currentItem.id); }}
        onCreated={async (newIds) => {
          setBigSizeOpen(false);
          if (bigSizeSubmitMode && currentItem?.id) {
            // Save & Submit flow: stay on the base, load the pair, then continue the submit.
            setBigSizeSubmitMode(false);
            await loadBigPair(currentItem.id);
            setSubmitAfterBig(true);
            return;
          }
          if (newIds[0]) navigate(`${baseRoute}/${newIds[0]}`);
        }}
        onDecline={() => {
          // "No Big Size — submit base only": remember it for this article and submit as usual.
          setBigSizeOpen(false);
          setBigSizeSubmitMode(false);
          if (currentItem?.id) bigSizeDeclinedRef.current = currentItem.id;
          void handleApproveClick();
        }}
      />
      <Dialog open={historyOpen} onOpenChange={o => { if (!o) { setHistoryOpen(false); setHistorySearch(''); setHistoryUserFilter('__ALL__'); setHistoryStageFilter('__ALL__'); } }}>
        <DialogContent className="max-w-4xl p-0 overflow-hidden">
          {/* Header */}
          <div className="flex items-center gap-3 border-b bg-gradient-to-r from-slate-50 to-white px-5 py-4">
            <div className="flex h-8 w-8 items-center justify-center rounded-full bg-red-100">
              <History className="h-4 w-4 text-red-500" />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold leading-tight text-foreground">Article Change History</h2>
              <p className="text-[11px] text-muted-foreground leading-tight mt-0.5">
                {historyLoading ? 'Loading…' : `${historyRecords.length} change${historyRecords.length !== 1 ? 's' : ''} recorded`}
              </p>
            </div>
          </div>

          {/* Filters */}
          {!historyLoading && historyRecords.length > 0 && (() => {
            const uniqueUsers = Array.from(new Set(historyRecords.map(r => r.changed_by_name ?? '—')));
            return (
              <div className="flex gap-2 border-b bg-slate-50/60 px-4 py-3">
                <div className="relative flex-1">
                  <svg className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
                  <Input
                    placeholder="Search field, old or new value…"
                    value={historySearch}
                    onChange={e => setHistorySearch(e.target.value)}
                    className="h-8 pl-8 text-[12px] bg-white"
                  />
                </div>
                <Select value={historyUserFilter} onValueChange={setHistoryUserFilter}>
                  <SelectTrigger className="h-8 w-[140px] bg-white text-[12px]">
                    <SelectValue placeholder="All users" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__ALL__">All users</SelectItem>
                    {uniqueUsers.map(u => <SelectItem key={u} value={u}>{u}</SelectItem>)}
                  </SelectContent>
                </Select>
                <Select value={historyStageFilter} onValueChange={(v) => setHistoryStageFilter(v as typeof historyStageFilter)}>
                  <SelectTrigger className="h-8 w-[150px] bg-white text-[12px]">
                    <SelectValue placeholder="All stages" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__ALL__">All stages</SelectItem>
                    <SelectItem value="BEFORE">Before creation</SelectItem>
                    <SelectItem value="AFTER">After creation</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            );
          })()}

          {/* Body */}
          <div className="max-h-[420px] overflow-y-auto">
            {historyLoading ? (
              <div className="flex flex-col items-center justify-center gap-3 py-16 text-muted-foreground">
                <Loader2 className="h-6 w-6 animate-spin text-red-400" />
                <span className="text-[13px]">Loading history…</span>
              </div>
            ) : historyRecords.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-16 text-muted-foreground">
                <History className="h-8 w-8 opacity-20" />
                <span className="text-[13px]">No changes recorded yet.</span>
                <span className="text-[11px] opacity-70">Changes will appear here after the first save.</span>
              </div>
            ) : (() => {
              const filtered = historyFiltered;
              return filtered.length === 0 ? (
                <div className="flex flex-col items-center justify-center gap-2 py-14 text-muted-foreground">
                  <span className="text-[13px]">No results match your search.</span>
                </div>
              ) : (
                <table className="w-full text-[12px] border-collapse">
                  <thead className="sticky top-0 z-10">
                    <tr className="border-b bg-slate-50 text-left">
                      <th className="px-4 py-2.5 w-36 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Date / Time</th>
                      <th className="px-4 py-2.5 w-28 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Changed By</th>
                      <th className="px-4 py-2.5 w-28 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Stage</th>
                      <th className="px-4 py-2.5 w-36 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Field</th>
                      <th className="px-4 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">Old Value</th>
                      <th className="px-4 py-2.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">New Value</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filtered.map((r, i) => (
                      <tr key={r.id ?? i} className="group transition-colors hover:bg-slate-50/80">
                        <td className="px-4 py-3 whitespace-nowrap">
                          <span className="text-[11px] text-slate-500">
                            {new Date(r.changed_at).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5">
                            <div className="flex h-5 w-5 flex-shrink-0 items-center justify-center rounded-full bg-slate-200 text-[9px] font-bold text-slate-600">
                              {(r.changed_by_name ?? '?')[0].toUpperCase()}
                            </div>
                            <span className="text-[12px] font-medium text-slate-700">{r.changed_by_name ?? '—'}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3 whitespace-nowrap">
                          {r.stage === 'AFTER' ? (
                            <span className="inline-block rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-white dark:bg-slate-200 dark:text-slate-900" title="Changed after the article was created (Created page)">
                              After creation
                            </span>
                          ) : (
                            <span className="inline-block rounded border border-slate-200 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-600" title="Changed while the article was new (before it was created)">
                              Before creation
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span className="inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700" title={r.field_name}>
                            {historyFieldLabel(r.field_name)}
                          </span>
                        </td>
                        <td className="px-4 py-3 max-w-[140px]">
                          {r.old_value
                            ? <span className="inline-block max-w-full truncate rounded bg-red-50 px-1.5 py-0.5 text-[11px] font-medium text-red-600 border border-red-100" title={r.old_value}>{r.old_value}</span>
                            : <span className="text-[11px] italic text-slate-400">empty</span>}
                        </td>
                        <td className="px-4 py-3 max-w-[140px]">
                          {r.new_value
                            ? <span className="inline-block max-w-full truncate rounded bg-green-50 px-1.5 py-0.5 text-[11px] font-medium text-green-700 border border-green-100" title={r.new_value}>{r.new_value}</span>
                            : <span className="text-[11px] italic text-slate-400">empty</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              );
            })()}
          </div>

          {/* Footer */}
          <div className="flex items-center justify-between border-t bg-slate-50/60 px-5 py-3">
            <span className="text-[11px] text-muted-foreground">
              {(() => {
                const filtered = historyFiltered;
                return filtered.length !== historyRecords.length
                  ? `Showing ${filtered.length} of ${historyRecords.length} changes`
                  : `${historyRecords.length} total change${historyRecords.length !== 1 ? 's' : ''}`;
              })()}
            </span>
            <Button variant="outline" size="sm" onClick={() => setHistoryOpen(false)} className="h-7 px-4 text-[12px]">Close</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
