import { cn } from '@/lib/utils';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import {
  CheckCircle2, XCircle, FileText, LayoutGrid, Rocket, Sparkles,
  ChevronLeft, ChevronRight, ArrowLeft, Loader2, RotateCcw, RotateCw,
} from 'lucide-react';
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Tooltip,
} from '@/shared/components/ui-tw';
import { message } from '@/lib/message';
import {
  FabricArticleList, getInvalidFabricDropdownValues, isGsmRequiredForDiv, preloadFabricDropdownCheck,
  type ApproverArticleListProps, type InvalidDropdownValue,
} from '../components/FabricArticleList';
import type { ApproverItem } from '../types';
import { ArticleHistoryButton } from '../../approver/components/ArticleHistoryButton';
import { APP_CONFIG } from '../../../constants/app/config';
import { getMcCodeByMajorCategory } from '../../../data/majorCategoryMcCodeMap';
import { formatDivisionLabel } from '../../../shared/utils/ui/formatters';
import { canApproveFabricByType, cannotApproveType, CANNOT_APPROVE_TIP } from '../../../shared/utils/articleTypeAccess';

// ─── Helpers ─────────────────────────────────────────────────────────────────

const inferMcCode = (majorCategory?: string | null) => getMcCodeByMajorCategory(majorCategory);

function getMissingMandatoryFields(item: any, isFGMode = false): string[] {
  const missing: string[] = [];
  if (!item.vendorName) missing.push('VENDOR NAME');
  if (!isFGMode && !item.mrp) missing.push('MRP');
  if (isFGMode && !item.articleFashionType) missing.push('ARTICLE FASHION TYPE');
  if (!String(item.buyingType ?? '').trim()) missing.push('BUYING_TYPE');
  // Fabric has no mandatory grid (2026-11-23): FAB attributes are not grid-required,
  // except M_GSM for Knits — required when M_FAB_DIV is K or RFD_K.
  if (!isFGMode && isGsmRequiredForDiv(item.fabDiv) && !String(item.gsm ?? '').trim()) {
    missing.push('M_GSM');
  }
  return missing;
}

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
  // ── end of FAB (first 15 rows) — fabric articles send only these to SAP ──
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
];

// Fabric articles (fabric_article_data) live in a fabric SAP class that has only
// the FAB characteristics — sending BODY/VA/BUSINESS ones makes the patch FM
// answer ok:false (NOT_IN_CLASS), so the fabric Modify sends just these 15,
// plus the MARA header field ARTICLE FASHION TYPE → FASHGRD.
// Fabric Article › FG Created (isFGMode) sends FAB only.
const FAB_ONLY_MODIFY_FIELDS = MODIFY_FIELDS.slice(0, MODIFY_FIELDS.findIndex(f => f.sapName === 'M_LYCRA') + 1);
const FABRIC_MODIFY_FIELDS = [
  ...FAB_ONLY_MODIFY_FIELDS,
  { field: 'articleFashionType', sapName: 'FASHGRD' },
  // SEGMENT (PLGTP) is NOT modifiable: it follows the rate, and rate is locked.
];

// Readable reason from a patch-FM EV_JSON that came back ok:false.
function patchFailureReason(evJson: any): string | null {
  const rows: any[] = evJson?.results ?? evJson?.plan ?? [];
  const bad = rows.filter(r => r?.status && !['PLANNED', 'APPLIED'].includes(String(r.status)));
  if (bad.length === 0) return evJson?.msg || evJson?.error || null;
  return bad.map(r => `${r.fn}: ${r.status}${r.msg ? ` (${r.msg})` : ''}`).join('; ');
}

// ─── Types ────────────────────────────────────────────────────────────────────

type ConfirmDialog =
  | { kind: 'approve'; count: number }
  | { kind: 'reject'; count: number }
  | { kind: 'revert'; item: ApproverItem }
  | { kind: 'createFabric'; item: ApproverItem }
  | { kind: 'createBody'; item: ApproverItem }
  | { kind: 'proceedFG'; item: ApproverItem }
  | null;

type InfoDialog =
  | { kind: 'mandatoryMissing'; modify?: boolean; errors: { articleId: string; missing: string[]; invalid?: InvalidDropdownValue[] }[] }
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
  pathType?: 'old' | 'new' | 'rejected' | 'created' | 'failed';
  filters: DetailFilters;
  listPage?: number;
}

// ─── Component ────────────────────────────────────────────────────────────────

const DEFAULT_APPROVE_ROLES = ['ADMIN', 'APPROVER', 'CATEGORY_HEAD', 'SUB_DIVISION_HEAD', 'PO_COMMITTEE', 'PD'];

export default function ArticleDetailPage({
  ListComponent = FabricArticleList,
  skipMandatoryFieldsCheck = false,
  approveEndpoint = '/fabric-article/approve',
  itemsBaseEndpoint = '/approver/items',
  rejectEndpoint = '/approver/fabric-article-data/reject',
  approveRoles = DEFAULT_APPROVE_ROLES,
  isFGMode = false,
}: {
  ListComponent?: React.ComponentType<ApproverArticleListProps>;
  skipMandatoryFieldsCheck?: boolean;
  /** Override the approve POST endpoint. Defaults to /fabric-article/approve. */
  approveEndpoint?: string;
  /** Override the base path for GET/PUT item calls. Defaults to /approver/items. */
  itemsBaseEndpoint?: string;
  /** Override the reject POST endpoint. Defaults to /approver/fabric-article-data/reject. */
  rejectEndpoint?: string;
  /** Roles that can use the Save & Submit (approve) button. Defaults to standard approver roles. */
  approveRoles?: string[];
  /** When true, hides reference/article-desc fields and renames Article Number to Fabric Article Number. */
  isFGMode?: boolean;
} = {}) {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const location = useLocation();
  const navState = location.state as DetailNavigationState | null;
  // Prefer the nav-state pathType; fall back to the URL so a hard refresh of a
  // detail page (esp. the PD page) keeps the correct flow (Save & Submit target).
  const pathFromUrl: DetailNavigationState['pathType'] =
    (location.pathname.startsWith('/fabric-article/old-articles') || location.pathname.startsWith('/body-article/old-articles')) ? 'old'
    : (location.pathname.startsWith('/fabric-article/rejected') || location.pathname.startsWith('/body-article/rejected')) ? 'rejected'
    : (location.pathname.startsWith('/fabric-article/created') || location.pathname.startsWith('/body-article/created')) ? 'created'
    : (location.pathname.startsWith('/fabric-article/failed') || location.pathname.startsWith('/body-article/failed')) ? 'failed'
    : (location.pathname.startsWith('/fabric-article') || location.pathname.startsWith('/body-article')) ? 'new'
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
  const [infoDialog, setInfoDialog] = useState<InfoDialog>(null);
  const [approving, setApproving] = useState(false);
  const [confirmingCreator, setConfirmingCreator] = useState(false);

  // Fabric article master hierarchy (div → sub_div → maj_cat)
  const [fabHierarchy, setFabHierarchy] = useState<{
    divisions: string[];
    subDivsByDiv: Record<string, string[]>;
    majCatsBySubDiv: Record<string, string[]>;
    mcDesByMajCat: Record<string, string[]>;
  }>({ divisions: [], subDivsByDiv: {}, majCatsBySubDiv: {}, mcDesByMajCat: {} });

  const isBodyArticlePage = skipMandatoryFieldsCheck;
  // Fabric pages: Admin, or an approver with the Fabric Article type (Admin › Users) — same rule as the backend.
  // Admin › Users "Can't approve": edits like a Creator, no submit / reject / SAP retry.
  const noApprove = !isBodyArticlePage && cannotApproveType(user, 'FABRIC');
  const canApprove = !noApprove && (isBodyArticlePage
    ? user?.role != null && approveRoles.includes(user.role)
    : canApproveFabricByType(user));
  // Confirm button: visible to everyone on body article page EXCEPT BODY_APPROVER
  const canCreatorConfirm = isBodyArticlePage && user?.role !== 'BODY_APPROVER';
  // Save & Submit on body article page: only BODY_APPROVER and ADMIN can submit to SAP
  const canSubmitBodyArticle = !isBodyArticlePage || user?.role === 'BODY_APPROVER' || user?.role === 'ADMIN';
  // Save & Submit on FG New Articles page: Admin, or an approver with the Fabric Article type
  const canSubmitFabricArticle = !isFGMode || canApproveFabricByType(user);

  // ─── Init ───────────────────────────────────────────────────────────────────

  useEffect(() => {
    const str = localStorage.getItem('user');
    if (str) { try { setUser(JSON.parse(str)); } catch { /* skip */ } }
  }, []);

  useEffect(() => {
    const token = localStorage.getItem('authToken');
    fetch(`${APP_CONFIG.api.baseURL}/approver/fabric-article-master/hierarchy`, {
      headers: { Authorization: `Bearer ${token}` },
    }).then(r => r.json()).then(setFabHierarchy).catch(() => {});
  }, []);

  // Fetch by ID when opened directly (no navigation state)
  useEffect(() => {
    if (navState?.items?.length) { setLoadingItem(false); return; }
    if (!id) return;
    setLoadingItem(true);
    const token = localStorage.getItem('authToken');
    fetch(`${APP_CONFIG.api.baseURL}${itemsBaseEndpoint}/${id}`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(item => {
        const withMc = { ...item, mcCode: item.mcCode || inferMcCode(item.majorCategory) };
        setItems([withMc]);
        setCurrentIndex(0);
        setTotalCount(1);
      })
      .catch(() => message.error('Failed to load article'))
      .finally(() => setLoadingItem(false));
  }, [id]);


  // ─── Navigation ─────────────────────────────────────────────────────────────

  const currentItem = items[currentIndex] ?? null;
  // Position within the current loaded batch (max 50 items)
  const globalPosition = items.length === 0 ? 0 : currentIndex + 1;
  const batchSize = items.length;
  const isFirstArticle = currentIndex === 0;
  const isLastArticle = currentIndex >= items.length - 1;

  function getBasePath() {
    const prefix = location.pathname.startsWith('/body-article') ? '/body-article' : '/fabric-article';
    if (isFGMode) {
      if (pathType === 'created') return `${prefix}/fg-created`;
      if (pathType === 'failed') return `${prefix}/fg-failed`;
      return `${prefix}/fg-new`;
    }
    if (pathType === 'old') return `${prefix}/old-articles`;
    if (pathType === 'rejected') return `${prefix}/rejected`;
    if (pathType === 'created') return `${prefix}/created`;
    if (pathType === 'failed') return `${prefix}/failed`;
    return prefix;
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
    if (currentIndex > 0) setCurrentIndex(currentIndex - 1);
  }, [currentIndex]);

  const goNext = useCallback(() => {
    if (currentIndex < items.length - 1) setCurrentIndex(currentIndex + 1);
  }, [currentIndex, items.length]);

  // Auto-select current item
  useEffect(() => {
    if (currentItem && (currentItem.approvalStatus !== 'REJECTED' || isBodyArticlePage)) {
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
      const r = await fetch(`${APP_CONFIG.api.baseURL}${itemsBaseEndpoint}/${currentItem.id}`, { headers: { Authorization: `Bearer ${token}` } });
      if (r.ok) { const saved = await r.json(); updateItemInList(saved); }
    } catch { message.error('Failed to refresh'); }
  };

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
        const r = await fetch(`${APP_CONFIG.api.baseURL}${itemsBaseEndpoint}/${id}`, { headers: { Authorization: `Bearer ${token}` } });
        if (r.ok) {
          const saved = await r.json();
          updateItemInList(saved);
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
                message: saved.sapSyncMessage || 'SAP creation failed',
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
    void refetchCurrentItem();
    if (currentItem.approvalStatus === 'APPROVED' && currentItem.sapSyncStatus === 'PENDING') {
      pollUntilSynced(currentItem.id);
    } else {
      stopSyncPoll();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentItem?.id]);

  const pendingSelectedKeys = useMemo(
    () => selectedRowKeys.filter(key => {
      const status = items.find(i => i.id === key)?.approvalStatus;
      return status === 'PENDING' || (skipMandatoryFieldsCheck && status === 'REJECTED');
    }),
    [selectedRowKeys, items, skipMandatoryFieldsCheck],
  );

  // Dropdown lists for the "value must be in the dropdown" check (Fabric only, not Body).
  const checkDropdowns = ListComponent === FabricArticleList;
  const [dropdownsVersion, setDropdownsVersion] = useState(0);
  const currentMvgr2 = currentItem?.fabricMainMvgr;
  useEffect(() => {
    if (!checkDropdowns) return;
    let stop = false;
    void preloadFabricDropdownCheck(currentMvgr2).then(() => { if (!stop) setDropdownsVersion(v => v + 1); });
    return () => { stop = true; };
  }, [checkDropdowns, currentMvgr2]);

  const approveBlockedReasons = useMemo(() => {
    if (skipMandatoryFieldsCheck) return [];
    const pendingItems = items.filter(i => pendingSelectedKeys.includes(i.id));
    return pendingItems.reduce<{ articleId: string; missing: string[]; invalid: InvalidDropdownValue[] }[]>((acc, item) => {
      const missing: string[] = [];
      if (!item.vendorCode) missing.push('VENDOR CODE');
      // Division and Sub-Division are mandatory for Save & Submit (2026-11-19).
      if (!String(item.division ?? '').trim()) missing.push('DIVISION');
      if (!String(item.subDivision ?? '').trim()) missing.push('SUB-DIVISION');
      // Major Category too — without it the category's mandatory-attribute checks are skipped.
      if (!String(item.majorCategory ?? '').trim()) missing.push('MAJOR CATEGORY');
      // Color is mandatory on New Articles — skipped in FG and SRM Fabric Article mode.
      if (pathType === 'new' && !isFGMode && item.source !== 'SRM' && !item.colour) missing.push('COLOUR');
      // Fabric Article Desc and MC Description are mandatory in FG mode.
      if (isFGMode) {
        if (!(item.fabricArticleDescription || '').trim()) missing.push('FABRIC ARTICLE DESC.');
        if (!(item.mcDescription || '').trim()) missing.push('MC DESCRIPTION');
      }
      // Segment and Article Fashion Type are mandatory for SRM Fabric Articles.
      if (item.source === 'SRM') {
        if (!item.segment) missing.push('SEGMENT');
        if (!item.articleFashionType) missing.push('ARTICLE FASHION TYPE');
      }
      // UOM: Save & Submit only. Not in getMissingMandatoryFields, which Modify also uses —
      // created articles have UOM locked and may be empty.
      if (!String(item.uom ?? '').trim()) missing.push('UOM');
      missing.push(...getMissingMandatoryFields(item, isFGMode));
      // Every value shown on the card must be one of its dropdown values (2026-12-29, like FG).
      const invalid = checkDropdowns ? getInvalidFabricDropdownValues(item) : [];
      if (missing.length > 0 || invalid.length > 0) {
        acc.push({ articleId: item.sapArticleId || item.articleNumber || item.designNumber || item.id, missing, invalid });
      }
      return acc;
    }, []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSelectedKeys, items, pathType, skipMandatoryFieldsCheck, isFGMode, checkDropdowns, dropdownsVersion]);

  const handleApproveClick = () => {
    if (pendingSelectedKeys.length === 0) return;
    if (checkDropdowns && dropdownsVersion === 0) {
      message.info('Dropdown lists are still loading. Try again in a moment.');
      return;
    }
    if (approveBlockedReasons.length > 0) { setInfoDialog({ kind: 'mandatoryMissing', errors: approveBlockedReasons }); return; }
    setConfirmDialog({ kind: 'approve', count: pendingSelectedKeys.length });
  };

  const doApprove = async () => {
    const endpoint = approveEndpoint;
    setApproving(true);
    try {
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

      // Body article submit returns { results: [{ success, message }] } — check for failures
      if (Array.isArray(payload?.results)) {
        const failed = payload.results.filter((res: any) => !res.success);
        const succeeded = payload.results.filter((res: any) => res.success);
        if (failed.length > 0) {
          failed.forEach((res: any) => message.error(res.message || 'Submission failed'));
        }
        if (succeeded.length > 0) {
          message.success(`${succeeded.length} article(s) submitted to SAP successfully`);
        }
        setSelectedRowKeys([]);
        await refetchCurrentItem();
        return;
      }

      // Async approval: /approve returns 202 immediately and the SAP create runs in
      // the background worker. Inform the user, free the UI, and poll for completion
      // so the SAP article number fills in (or a failure popup shows) without blocking.
      const approvedId = currentItem?.id;
      const approvedCount = payload?.count ?? payload?.queued ?? pendingSelectedKeys.length;
      message.success(`Approved ${approvedCount} article(s) — creating in SAP in the background…`);
      setSelectedRowKeys([]);
      await refetchCurrentItem();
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

  const doCreatorConfirm = async () => {
    if (!currentItem) return;
    setConfirmingCreator(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/approver/body-articles/${currentItem.id}/confirm`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error('Failed to confirm');
      const updated = await res.json();
      setItems(prev => prev.map(i => i.id === updated.id ? { ...i, fgCreatorApproved: updated.fgCreatorApproved } : i));
      message.success('Article confirmed — now visible to Body Approver');
    } catch {
      message.error('Failed to confirm article');
    } finally {
      setConfirmingCreator(false);
    }
  };

  const doReject = async () => {
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}${rejectEndpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids: pendingSelectedKeys }),
      });
      if (!r.ok) {
        const err = await r.json().catch(() => null);
        message.error(err?.error || (isFGMode ? 'Failed to delete fabric article' : 'Failed to reject items'));
        return;
      }
      setSelectedRowKeys([]);
      if (isFGMode) {
        message.success('Fabric article deleted');
        navigate(buildBackUrl());
      } else {
        message.success('Items rejected');
        await refetchCurrentItem();
      }
    } catch { message.error(isFGMode ? 'Failed to delete fabric article' : 'Failed to reject items'); }
  };

  const doRevert = async (item: ApproverItem) => {
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/fabric-article-data/${item.id}/revert`, {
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

  const doCreateFabric = async (item: ApproverItem) => {
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/create-fabric-article`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids: [item.id] }),
      });
      const data = await r.json();
      if (!r.ok) {
        message.error(data.error || 'Failed to create fabric article');
        return;
      }
      message.success('Fabric article creation initiated');
      await refetchCurrentItem();
    } catch { message.error('Failed to create fabric article'); }
  };

  const doCreateBody = async (item: ApproverItem) => {
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/create-body-article`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids: [item.id] }),
      });
      if (!r.ok) throw new Error('Request failed');
      message.success('Body article creation initiated');
      await refetchCurrentItem();
    } catch { message.error('Failed to create body article'); }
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

  // Option A header applies to Fabric articles only (Body articles reuse this page).
  const inkHeader = ListComponent === FabricArticleList;

  return (
    <div className="flex flex-col">
      {/* Sticky header */}
      {/* Design "Option A" (Fabric articles only — this page also serves Body articles):
          this bar and the article card's top strip read as one ink block. */}
      <div className={cn('sticky top-0 z-30 -mx-1 px-1 pt-1', inkHeader ? 'mb-0' : 'mb-2')}>
        <div className={cn(
          'overflow-hidden shadow-[var(--shadow-md)]',
          inkHeader ? 'rounded-t-xl border border-slate-800' : 'rounded-xl border border-white/60 bg-white/85 backdrop-blur',
        )}>
          <div className={cn('flex flex-wrap items-center justify-between gap-2 text-white', inkHeader ? 'px-4 py-2' : 'px-3 py-1.5')}
            style={{ background: inkHeader ? '#1e293b' : 'linear-gradient(90deg, #1f2937 0%, #334155 100%)' }}>
            {/* At most half the header, so a long sub-division list ends in "…" and the buttons stay on this row. */}
            <div className="flex min-w-0 items-center gap-2.5 md:max-w-[50%]">
              {/* Back button */}
              <Button size="sm" variant="ghost" onClick={() => navigate(buildBackUrl(), {
                  state: navState?.filters ? { restoreFilters: navState.filters } : undefined,
                })}
                className="h-7 px-1.5 text-white hover:bg-white/15 hover:text-white">
                <ArrowLeft className="h-4 w-4" />
              </Button>
              <div className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-full', inkHeader ? 'bg-white/10' : 'bg-[#FF6F61]/90')}>
                <Sparkles className="h-3.5 w-3.5 text-white" />
              </div>
              <div className="min-w-0">
                <div className={cn('font-display truncate font-semibold leading-tight tracking-tight', inkHeader ? 'text-[14px]' : 'text-[13px]')}>
                  {isFGMode
                    ? (pathType === 'created' ? 'FG Created Articles' : 'FG New Articles')
                    : pathType === 'old' ? 'Old Articles' : pathType === 'new' ? 'New Articles'
                    : pathType === 'rejected' ? 'Rejected Articles'
                    : pathType === 'created' ? 'Created Articles'
                    : 'Article Detail'}
                </div>
                {user?.division && (
                  <div className="truncate text-[10px] font-medium text-white/65" title={user.subDivision ? String(user.subDivision).split(',').join(', ') : undefined}>
                    {formatDivisionLabel(user.division)}{user.subDivision ? ` · ${user.subDivision}` : ''}
                  </div>
                )}
              </div>
              {/* Prev / Next nav */}
              {totalCount > 0 && (
                <div className="ml-1.5 flex shrink-0 whitespace-nowrap items-center gap-0.5 rounded-md bg-white/10 px-0.5 py-0.5">
                  <Button size="sm" variant="ghost" onClick={goPrev} disabled={isFirstArticle}
                    className="h-6 px-1.5 text-white hover:bg-white/15 hover:text-white disabled:opacity-30">
                    <ChevronLeft />
                  </Button>
                  {inkHeader ? (
                    <span className="px-1 text-[12.5px] font-bold tabular-nums">{globalPosition} <span className="font-medium text-white/70">of</span> {batchSize}</span>
                  ) : (
                    <span className="px-0.5 text-[11px] font-semibold tabular-nums">{globalPosition} / {batchSize}</span>
                  )}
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
                  {!noApprove && currentItem.sapSyncStatus === 'FAILED' && !currentItem.sapArticleId && (
                    <Button size="sm" variant="outline" onClick={doRetrySync} className="mr-1 h-7 px-2 text-[12px]">
                      <RotateCw className="h-3.5 w-3.5" /> Retry SAP
                    </Button>
                  )}
                </>
              )}
              {canCreatorConfirm && currentItem?.fgCreatorApproved !== 'APPROVED' && (
                <Button size="sm" variant="outline"
                  onClick={doCreatorConfirm}
                  disabled={confirmingCreator}
                  className="h-7 px-2.5 text-[12px] border-green-500 text-green-700 hover:bg-green-50">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {confirmingCreator ? 'Confirming…' : 'Confirm'}
                </Button>
              )}
              {canCreatorConfirm && currentItem?.fgCreatorApproved === 'APPROVED' && (
                <span className="flex h-7 items-center gap-1 rounded-md bg-green-100 px-2.5 text-[12px] font-medium text-green-700">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Confirmed
                </span>
              )}
              {!isBodyArticlePage && !isFGMode && user?.role === 'ADMIN' && currentItem?.approvalStatus === 'REJECTED' && (
                <Button size="sm" variant="outline"
                  onClick={() => setConfirmDialog({ kind: 'revert', item: currentItem })}
                  title="Move this rejected article back to New Articles (pending)"
                  className="h-7 border-amber-300/60 bg-transparent px-2.5 text-[12px] font-semibold text-amber-200 hover:bg-amber-500/15 hover:text-amber-100">
                  <RotateCcw /> Revert
                </Button>
              )}
              <Tooltip title={noApprove ? CANNOT_APPROVE_TIP : !canApprove ? 'Only Approver, Sub-Division Head, Category Head or Admin can reject articles' : undefined}>
                {/* span wrapper: disabled <button> swallows pointer events; span keeps hover alive */}
                <span className="inline-block">
                  <Button size="sm" variant={inkHeader ? 'outline' : 'destructive'}
                    onClick={() => { if (pendingSelectedKeys.length > 0) setConfirmDialog({ kind: 'reject', count: pendingSelectedKeys.length }); }}
                    disabled={!canApprove || pendingSelectedKeys.length === 0}
                    className={inkHeader
                      ? 'h-8 border-red-300/60 bg-transparent px-3 text-[12.5px] font-semibold text-red-300 hover:bg-red-500/15 hover:text-red-200 disabled:opacity-40'
                      : 'h-7 px-2.5 text-[12px]'}>
                    <XCircle /> Reject
                  </Button>
                </span>
              </Tooltip>
              {currentItem && itemsBaseEndpoint === '/approver/fabric-article-data' && (
                <ArticleHistoryButton endpoint={`${itemsBaseEndpoint}/${currentItem.id}/history`} />
              )}
              <Tooltip
                side="bottom"
                contentClassName="bg-white text-foreground border border-border p-0 max-w-xs shadow-lg"
                title={
                  noApprove
                    ? CANNOT_APPROVE_TIP
                    : !canApprove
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
                            {invalid.length > 0 && (
                              <div className="text-red-700">Not in dropdown: {invalid.map(v => `${v.label} "${v.value}"`).join(', ')}</div>
                            )}
                          </div>
                        ))}
                        {approveBlockedReasons.length > 5 && (
                          <div className="mt-1 text-muted-foreground">…and {approveBlockedReasons.length - 5} more</div>
                        )}
                      </div>
                    )
                    : undefined
                }
              >
                {/* span wrapper: disabled <button> swallows pointer events; span keeps hover alive */}
                <span className="inline-block">
                  <Button size="sm" onClick={handleApproveClick}
                    disabled={!canApprove || !canSubmitBodyArticle || !canSubmitFabricArticle || pendingSelectedKeys.length === 0 || (!checkDropdowns && approveBlockedReasons.length > 0)}
                    className={inkHeader
                      ? 'h-8 border-none bg-white px-3.5 text-[12.5px] font-bold text-slate-900 shadow-sm hover:bg-slate-100 disabled:bg-white/20 disabled:text-white/50'
                      : 'h-7 border-none bg-[#FF6F61] px-3 text-[12px] font-semibold text-white shadow-sm hover:bg-[#ff5b4d] disabled:bg-white/20 disabled:text-white/50'}>
                    <CheckCircle2 /> Save &amp; Submit
                    {approveBlockedReasons.length > 0 && (inkHeader ? (
                      <span className="ml-1 inline-flex items-center gap-0.5 rounded-full bg-amber-100 px-1.5 text-[11px] font-bold text-amber-800">
                        ⚠ {approveBlockedReasons.length}
                      </span>
                    ) : (
                      <span className="ml-1 text-[10px] text-amber-200">⚠ {approveBlockedReasons.length}</span>
                    ))}
                  </Button>
                </span>
              </Tooltip>
            </div>
          </div>
        </div>
      </div>

      {/* Article detail */}
      {loadingItem ? (
        <div className="flex h-64 items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <ListComponent
          {...(inkHeader ? { joinTop: true } : {})}
          items={currentItem ? [currentItem] : []}
          majorCategory={currentItem?.majorCategory || ''}
          loading={false}
          selectedRowKeys={selectedRowKeys}
          onSelectionChange={setSelectedRowKeys}
          onCreateFabricArticle={item => setConfirmDialog({ kind: 'createFabric', item })}
          onCreateBodyArticle={item => setConfirmDialog({ kind: 'createBody', item })}
          onProceedFGArticle={item => setConfirmDialog({ kind: 'proceedFG', item })}
          onDuplicate={async () => {}}
          onModify={async (row, changes) => {
            if (!changes || Object.keys(changes).length === 0) return;

            // Run the same mandatory-field validation as Save & Submit.
            const mergedItem = { ...row, ...(changes as any) };
            const missing = getMissingMandatoryFields(mergedItem, isFGMode);
            if (!mergedItem.vendorCode) missing.unshift('VENDOR CODE');
            // Same dropdown-value check too (2026-12-29, like FG): every value shown, changed or not,
            // except the ones locked on this page (UOM; fashion type on FG Created).
            let invalid: InvalidDropdownValue[] = [];
            if (checkDropdowns) {
              await preloadFabricDropdownCheck(mergedItem.fabricMainMvgr);
              invalid = getInvalidFabricDropdownValues(mergedItem, isFGMode ? ['uom', 'articleFashionType'] : ['uom']);
            }
            if (missing.length > 0 || invalid.length > 0) {
              const articleId = mergedItem.sapArticleId || mergedItem.articleNumber || mergedItem.id;
              setInfoDialog({ kind: 'mandatoryMissing', modify: true, errors: [{ articleId, missing, invalid }] });
              throw new Error('Fields need correction');
            }

            const isFabricData = itemsBaseEndpoint === '/approver/fabric-article-data';
            // FG Created (isFGMode): FAB only — no FASHGRD / PLGTP.
            const fabricFields = isFGMode ? FAB_ONLY_MODIFY_FIELDS : FABRIC_MODIFY_FIELDS;
            if (isFabricData && !fabricFields.some(({ field }) => field in changes)) {
              const errMsg = isFGMode
                ? 'Only FAB attributes can be modified on a created fabric article.'
                : 'Only FAB attributes and Article Fashion Type can be modified on a created fabric article.';
              message.error(errMsg);
              throw new Error(errMsg);
            }
            const ivMatnr = String(row.articleNumber ?? '').padStart(18, '0');
            // Fabric: only the attributes the user actually changed go to SAP.
            const ivChanges = (isFabricData ? fabricFields.filter(({ field }) => field in changes) : MODIFY_FIELDS)
              .map(({ field, sapName }) => {
                const val = field in changes ? changes[field] : (row as any)[field];
                const str = val != null ? String(val) : '';
                return `${sapName}=${SAP_VALUE_MAP[sapName]?.[str.trim().toUpperCase()] ?? str}`;
              })
              .join('|');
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

              const r = await fetch('https://sap-api.v2retail.net/api/rfc/proxy?env=prod', {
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
              });
              if (!r.ok) {
                let errMsg = 'Failed to modify article in SAP';
                try { const p = await r.json(); if (p?.error) errMsg = p.error; } catch { /* skip */ }
                message.error(errMsg);
                throw new Error(errMsg);
              }
              const body = await r.json();
              let evJson: any = body.EV_JSON ?? {};
              if (typeof evJson === 'string') {
                try { evJson = JSON.parse(evJson); } catch { evJson = {}; }
              }
              const exReturn = body.EX_RETURN ?? {};
              if (evJson.ok === false || exReturn.TYPE === 'E' || exReturn.TYPE === 'A') {
                const reason = evJson.ok === false ? patchFailureReason(evJson) : null;
                const errMsg = reason
                  ? `SAP modification failed — ${reason}`
                  : (exReturn.TYPE === 'E' || exReturn.TYPE === 'A') && exReturn.MESSAGE ? exReturn.MESSAGE : 'SAP modification failed';
                message.error(errMsg);
                throw new Error(errMsg);
              }
              // SAP succeeded via RFC proxy — now persist the changes to the DB only.
              // Fabric rows are in fabric_article_data → own endpoint; others keep the flat-table one.
              const modifyUrl = isFabricData
                ? `${APP_CONFIG.api.baseURL}/approver/fabric-article-data/${row.id}/modify`
                : `${APP_CONFIG.api.baseURL}/approver/items/${row.id}/modify`;
              const dbRes = await fetch(modifyUrl, {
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
          onRefresh={refetchCurrentItem}
          pathType={pathType}
          fabHierarchy={fabHierarchy}
          isFGMode={isFGMode}
          serverPagination={{ total: totalCount, current: currentPage, pageSize: PAGE_SIZE, onChange: () => {} }}
          onSave={async (row, directUpdates, options) => {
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
              const r = await fetch(`${APP_CONFIG.api.baseURL}${itemsBaseEndpoint}/${row.id}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
                body: JSON.stringify(updatePayload),
              });
              if (!r.ok) {
                let errMsg = 'Failed to save';
                try { const p = await r.json(); if (p?.error) errMsg = p.error; } catch { /* skip */ }
                setItems(prevItems);
                message.error(errMsg);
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
            } catch {
              setItems(prevItems);
              message.error('Failed to save. Please check your connection.');
            }
          }}
        />
      )}

      {/* Confirm dialog */}
      <Dialog open={!!confirmDialog} onOpenChange={o => !o && setConfirmDialog(null)}>
        <DialogContent>
          {confirmDialog?.kind === 'approve' && (
            <>
              <DialogHeader><DialogTitle>Confirm Approval</DialogTitle></DialogHeader>
              <p className="m-0">Are you sure you want to approve {confirmDialog.count} items? This action cannot be undone.</p>
              <DialogFooter>
                <Button variant="outline" onClick={() => setConfirmDialog(null)} disabled={approving}>Cancel</Button>
                <Button disabled={approving} onClick={doApprove}>
                  {approving ? <><Loader2 className="h-4 w-4 animate-spin" /> Approving…</> : 'Approve'}
                </Button>
              </DialogFooter>
            </>
          )}
          {confirmDialog?.kind === 'reject' && (
            <>
              <DialogHeader><DialogTitle>{isFGMode ? 'Confirm Deletion' : 'Confirm Rejection'}</DialogTitle></DialogHeader>
              <p className="m-0">{isFGMode ? `Delete ${confirmDialog.count} fabric article${confirmDialog.count > 1 ? 's' : ''} from the system?` : `Are you sure you want to reject ${confirmDialog.count} items?`}</p>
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
                It will show in Fabric New Articles again.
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
              <div className="max-h-[400px] overflow-y-auto">
                {infoDialog.errors.map(({ articleId, missing, invalid }) => (
                  <div key={articleId} className="mb-3">
                    <div className="mb-1 text-[13px] font-semibold">{articleId}</div>
                    <div className="flex flex-wrap gap-1">
                      {missing.map(f => (
                        <span key={f} className="rounded border border-red-300 bg-red-50 px-1.5 py-0.5 text-[11px] text-red-700">{f}</span>
                      ))}
                    </div>
                    {!!invalid?.length && (
                      <div className={missing.length > 0 ? 'mt-2' : undefined}>
                        <div className="mb-1 text-[12px] font-semibold text-red-700">Value not in the dropdown list. Pick a value from the list:</div>
                        <div className="flex flex-col gap-1">
                          {invalid.map(v => (
                            <div key={v.label} className="rounded border border-red-300 bg-red-50 px-2 py-1 text-[12px] text-red-700">
                              <span className="font-semibold">{v.label}: "{v.value}"</span> is not valid
                              <span className="block text-[11px] text-slate-600">
                                Allowed: {allowedText(v.allowed)}{v.hint ? ` (${v.hint})` : ''}
                              </span>
                            </div>
                          ))}
                        </div>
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
    </div>
  );
}
