import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import {
  CheckCircle2, XCircle, FileText, LayoutGrid, Sparkles,
  ChevronLeft, ChevronRight, ArrowLeft, Loader2, RotateCw, RotateCcw,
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
import { GMArticleList, type ApproverArticleListProps, getInvalidGMDropdownValues, type InvalidGmValue } from '../components/GMArticleList';
import type { ApproverItem } from '../types';
import { ArticleHistoryButton } from '../../approver/components/ArticleHistoryButton';
import { APP_CONFIG } from '../../../constants/app/config';
import { cannotApproveType, CANNOT_APPROVE_TIP } from '../../../shared/utils/articleTypeAccess';
import { getMcCodeByMajorCategory } from '../../../data/majorCategoryMcCodeMap';
import {
  preloadGMGridFor,
  getCachedGMGrid,
} from '../../../services/articleConfigService';
import { formatDivisionLabel } from '../../../shared/utils/ui/formatters';
import { addNotification } from '../../../shared/services/notifications/notificationStore';

// ─── Helpers ─────────────────────────────────────────────────────────────────

const inferMcCode = (majorCategory?: string | null) => getMcCodeByMajorCategory(majorCategory);

function getMissingMandatoryFields(item: any, isFGMode = false): string[] {
  const missing: string[] = [];
  if (!item.vendorName) missing.push('VENDOR NAME');
  if (!isFGMode && !item.mrp) missing.push('MRP');
  if (isFGMode && !item.articleFashionType) missing.push('ARTICLE FASHION TYPE');
  if (!String(item.buyingType ?? '').trim()) missing.push('BUYING_TYPE');
  // GM uses its own GM grid, not the FG mandatory grid (removed 2026-11-23).
  return missing;
}

const allowedText = (v: string[]) =>
  v.length <= 8 ? v.join(', ') : `${v.slice(0, 6).join(', ')} … +${v.length - 6} more`;

const PAGE_SIZE = 50;

// GM Created "Modify" (2026-12-08): page field → Z_ART_PATCH_RFC_V69 key. GM_* attributes go
// under their own name (SAP characteristic = family code). Vendor / division / MC stay locked.
// GM description has no V69 key yet (MAKTX) → saved in our DB only.
const GM_MODIFY_MARA_KEYS: Record<string, string> = {
  articleFashionType: 'FASHGRD',
  rate: 'NORMT',       // cost
  mrp: 'FREE_CHAR',    // SAP also rewrites the VK12 (VKP0) price of the generic + variants
  segment: 'PLGTP',
};
const GM_PRICE_FIELDS = new Set(['rate', 'mrp']);

/** IV_CHANGES for the fields that really changed ("K=V|K=V"). */
function buildGmIvChanges(row: any, changes: Record<string, unknown>): string {
  const norm = (f: string, v: unknown) => {
    if (v == null) return '';
    if (GM_PRICE_FIELDS.has(f)) { const n = Number(String(v).replace(/,/g, '')); return Number.isFinite(n) && String(v).trim() !== '' ? String(n) : String(v).trim(); }
    return String(v).trim();
  };
  const parts: string[] = [];
  for (const [field, value] of Object.entries(changes)) {
    const key = /^GM_[A-Z0-9_]+$/.test(field) ? field : GM_MODIFY_MARA_KEYS[field];
    if (!key) continue;
    if (norm(field, value) === norm(field, row?.[field])) continue;
    parts.push(`${key}=${norm(field, value)}`);
  }
  return parts.join('|');
}

// ─── Types ────────────────────────────────────────────────────────────────────

type ConfirmDialog =
  | { kind: 'approve'; count: number }
  | { kind: 'reject'; count: number }
  | { kind: 'revert'; item: ApproverItem }
  | { kind: 'createFabric'; item: ApproverItem }
  | { kind: 'createBody'; item: ApproverItem }
  | null;

type InfoDialog =
  | { kind: 'mandatoryMissing'; modify?: boolean; errors: { articleId: string; missing: string[]; invalid?: InvalidGmValue[] }[] }
  | { kind: 'sapSyncFailed'; failures: { id: string; message: string; displayError?: string | null }[]; total: number }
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

const DEFAULT_APPROVE_ROLES = ['ADMIN', 'APPROVER', 'CATEGORY_HEAD', 'SUB_DIVISION_HEAD', 'PO_COMMITTEE', 'PD', 'GM_APPROVER'];

export default function ArticleDetailPage({
  ListComponent = GMArticleList,
  skipMandatoryFieldsCheck = false,
  approveEndpoint = '/approver/gm-articles/submit',
  itemsBaseEndpoint = '/approver/gm-articles',
  rejectEndpoint = '/approver/gm-articles/reject',
  approveRoles = DEFAULT_APPROVE_ROLES,
  isFGMode = false,
}: {
  ListComponent?: React.ComponentType<ApproverArticleListProps>;
  skipMandatoryFieldsCheck?: boolean;
  /** Override the approve POST endpoint. Defaults to /fabric-article/approve. */
  approveEndpoint?: string;
  /** Override the base path for GET/PUT item calls. Defaults to /approver/items. */
  itemsBaseEndpoint?: string;
  /** Override the reject POST endpoint. Defaults to /approver/reject. */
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
    location.pathname.startsWith('/gm-article/old-articles') ? 'old'
    : location.pathname.startsWith('/gm-article/rejected') ? 'rejected'
    : location.pathname.startsWith('/gm-article/created') ? 'created'
    : location.pathname.startsWith('/gm-article/failed') ? 'failed'
    : location.pathname.startsWith('/gm-article') ? 'new'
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
  // Bumped once the per-category mandatory grid finishes loading, so the
  // Save & Submit gate recomputes against real grid data (fixes the hard-refresh
  // race where the gate ran before the grid cache was populated).
  const [gridVersion, setGridVersion] = useState(0);

  // Fabric article master hierarchy (div → sub_div → maj_cat)
  const [fabHierarchy, setFabHierarchy] = useState<{
    divisions: string[];
    subDivsByDiv: Record<string, string[]>;
    majCatsBySubDiv: Record<string, string[]>;
    mcDesByMajCat: Record<string, string[]>;
  }>({ divisions: [], subDivsByDiv: {}, majCatsBySubDiv: {}, mcDesByMajCat: {} });

  // Admin › Users "Can't approve": edits like a Creator, no submit / reject / SAP retry.
  const noApprove = cannotApproveType(user, 'GM');
  const canApprove = !noApprove && user?.role != null && approveRoles.includes(user.role);
  const isBodyArticlePage = skipMandatoryFieldsCheck;
  // Confirm button: visible to everyone on body article page EXCEPT BODY_APPROVER
  const canCreatorConfirm = isBodyArticlePage && user?.role !== 'BODY_APPROVER';
  // Save & Submit on body article page: only BODY_APPROVER and ADMIN can submit to SAP
  const canSubmitBodyArticle = !isBodyArticlePage || user?.role === 'BODY_APPROVER' || user?.role === 'ADMIN';
  // Save & Submit in FG mode (copied from the fabric page): Admin only
  const canSubmitFabricArticle = !isFGMode || user?.role === 'ADMIN';

  // ─── Init ───────────────────────────────────────────────────────────────────

  useEffect(() => {
    const str = localStorage.getItem('user');
    if (str) { try { setUser(JSON.parse(str)); } catch { /* skip */ } }
  }, []);

  useEffect(() => {
    const token = localStorage.getItem('authToken');
    fetch(`${APP_CONFIG.api.baseURL}/approver/gm-hierarchy`, {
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

  // Ensure the GM attribute grid for every loaded article's major category is
  // cached, then bump gridVersion so the Save & Submit gate recomputes.
  useEffect(() => {
    const cats = Array.from(
      new Set(items.map(i => (i.majorCategory || '').trim()).filter(Boolean)),
    );
    if (cats.length === 0) return;
    Promise.all(cats.map(c => preloadGMGridFor(c).catch(() => {})))
      .then(() => setGridVersion(v => v + 1));
  }, [items]);

  // ─── Navigation ─────────────────────────────────────────────────────────────

  const currentItem = items[currentIndex] ?? null;
  // Position within the current loaded batch (max 50 items)
  const globalPosition = items.length === 0 ? 0 : currentIndex + 1;
  const batchSize = items.length;
  const isFirstArticle = currentIndex === 0;
  const isLastArticle = currentIndex >= items.length - 1;

  function getBasePath() {
    const prefix = '/gm-article';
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

  // Modify that timed out at the RFC proxy and is waiting for SAP confirmation (same as FG).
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
        const r = await fetch(`${APP_CONFIG.api.baseURL}${itemsBaseEndpoint}/${modifyPendingItemId}/modify-pending`, { headers: { Authorization: `Bearer ${token}` } });
        if (!r.ok || stop) return;
        const row: ModifyPendingRow | null = (await r.json())?.data ?? null;
        const prevStatus = modifyPendingRef.current?.status;
        modifyPendingRef.current = row;
        setModifyPending(row);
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
                displayError: saved.displayError,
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

  const approveBlockedReasons = useMemo(() => {
    if (skipMandatoryFieldsCheck) return [];
    const pendingItems = items.filter(i => pendingSelectedKeys.includes(i.id));
    return pendingItems.reduce<{ articleId: string; missing: string[]; invalid: InvalidGmValue[] }[]>((acc, item) => {
      const missing: string[] = [];
      // Article details: the hierarchy is mandatory for Save & Submit.
      if (!(item.division || '').trim()) missing.push('DIVISION');
      if (!(item.subDivision || '').trim()) missing.push('SUB-DIVISION');
      if (!(item.majorCategory || '').trim()) missing.push('MAJOR CATEGORY');
      if (!(item.mcDescription || '').trim()) missing.push('MC DESCRIPTION');
      if (!(item.designNumber || '').trim()) missing.push('DESIGN NUMBER');
      if (!item.vendorCode) missing.push('VENDOR CODE');
      // Color is mandatory on New Articles — skipped in FG and SRM Fabric Article mode.
      if (pathType === 'new' && !isFGMode && item.source !== 'SRM' && !item.colour) missing.push('COLOUR');
      // Fabric Article Desc is mandatory in FG mode (MC Description is checked above for every article).
      if (isFGMode) {
        if (!(item.fabricArticleDescription || '').trim()) missing.push('FABRIC ARTICLE DESC.');
      }
      // Segment and Article Fashion Type are mandatory for SRM Fabric Articles.
      if (item.source === 'SRM') {
        if (!item.segment) missing.push('SEGMENT');
        if (!item.articleFashionType) missing.push('ARTICLE FASHION TYPE');
      }
      missing.push(...getMissingMandatoryFields(item, isFGMode));
      // GM attribute mandatory check — uses gm_major_category_grid_values mandatory flag
      const gmAttrs = getCachedGMGrid(item.majorCategory || '');
      if (gmAttrs) {
        for (const attr of gmAttrs) {
          if (attr.mandatory && !(item as any)[attr.familyCode]) {
            missing.push(attr.familyCode);
          }
        }
      }
      // Every value shown must be one of its dropdown values (2026-12-29, same as FG / Fabric).
      const invalid = getInvalidGMDropdownValues(item);
      if (missing.length > 0 || invalid.length > 0) {
        acc.push({ articleId: item.sapArticleId || item.articleNumber || item.designNumber || item.id, missing, invalid });
      }
      return acc;
    }, []);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pendingSelectedKeys, items, gridVersion, pathType, skipMandatoryFieldsCheck, isFGMode]);

  const handleApproveClick = () => {
    if (pendingSelectedKeys.length === 0) return;
    // No grid yet (still loading, or the load failed): load it before anything can be submitted.
    const notLoaded = items
      .filter(i => pendingSelectedKeys.includes(i.id) && (i.majorCategory || '').trim() && !getCachedGMGrid(i.majorCategory || ''))
      .map(i => (i.majorCategory || '').trim());
    if (notLoaded.length > 0) {
      message.info('Dropdown lists are still loading. Try again in a moment.');
      void Promise.all([...new Set(notLoaded)].map(c => preloadGMGridFor(c))).then(() => setGridVersion(v => v + 1));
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
          // A popup, not a toast: the reason has to stay readable.
          setInfoDialog({
            kind: 'sapSyncFailed',
            failures: failed.map((res: any) => ({ id: res.id, message: res.message || 'Submission failed', displayError: res.displayError })),
            total: failed.length,
          });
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
      if (!r.ok) throw new Error('Rejection failed');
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

  // ADMIN only: a mistakenly rejected GM article goes back to PENDING (GM New Articles), like FG.
  const doRevert = async (item: ApproverItem) => {
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/gm-articles/${item.id}/revert`, {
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

  // ─── Render ──────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col">
      {/* Sticky header */}
      <div className="sticky top-0 z-30 mb-2 -mx-1 px-1 pt-1">
        <div className="overflow-hidden rounded-xl border border-white/60 bg-white/85 shadow-[var(--shadow-md)] backdrop-blur">
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 text-white"
            style={{ background: 'linear-gradient(90deg, #1f2937 0%, #334155 100%)' }}>
            {/* At most half the header, so a long sub-division list ends in "…" and the buttons stay on this row. */}
            <div className="flex min-w-0 items-center gap-2.5 md:max-w-[50%]">
              {/* Back button */}
              <Button size="sm" variant="ghost" onClick={() => navigate(buildBackUrl(), {
                  state: navState?.filters ? { restoreFilters: navState.filters } : undefined,
                })}
                className="h-7 px-1.5 text-white hover:bg-white/15 hover:text-white">
                <ArrowLeft className="h-4 w-4" />
              </Button>
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[#FF6F61]/90">
                <Sparkles className="h-3.5 w-3.5 text-white" />
              </div>
              <div className="min-w-0">
                <div className="font-display truncate text-[13px] font-semibold leading-tight tracking-tight">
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
                  <span className="px-0.5 text-[11px] font-semibold tabular-nums">{globalPosition} / {batchSize}</span>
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
              {user?.role === 'ADMIN' && currentItem?.approvalStatus === 'REJECTED' && (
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
                  <Button size="sm" variant="outline"
                    onClick={() => { if (pendingSelectedKeys.length > 0) setConfirmDialog({ kind: 'reject', count: pendingSelectedKeys.length }); }}
                    disabled={!canApprove || pendingSelectedKeys.length === 0}
                    className="h-7 border-white/35 bg-transparent px-2.5 text-[12px] font-semibold text-white hover:bg-white/15 hover:text-white disabled:opacity-40">
                    <XCircle /> Reject
                  </Button>
                </span>
              </Tooltip>
              {currentItem && (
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
                    disabled={!canApprove || !canSubmitBodyArticle || !canSubmitFabricArticle || pendingSelectedKeys.length === 0}
                    className="h-7 border-none bg-white px-3 text-[12px] font-bold text-slate-800 shadow-sm hover:bg-slate-100 disabled:bg-white/20 disabled:text-white/50">
                    <CheckCircle2 /> Save &amp; Submit
                    {approveBlockedReasons.length > 0 && <span className="ml-1 text-[10px] text-amber-200">⚠ {approveBlockedReasons.length}</span>}
                  </Button>
                </span>
              </Tooltip>
            </div>
          </div>
        </div>
      </div>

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
        <ListComponent
          items={currentItem ? [currentItem] : []}
          majorCategory={currentItem?.majorCategory || ''}
          loading={false}
          selectedRowKeys={selectedRowKeys}
          onSelectionChange={setSelectedRowKeys}
          onCreateFabricArticle={item => setConfirmDialog({ kind: 'createFabric', item })}
          onCreateBodyArticle={item => setConfirmDialog({ kind: 'createBody', item })}
          onModify={async (row, changes) => {
            if (!changes || Object.keys(changes).length === 0) return;

            // Same mandatory checks as Save & Submit.
            const mergedItem = { ...row, ...(changes as any) };
            const missing = getMissingMandatoryFields(mergedItem, isFGMode);
            if (!mergedItem.vendorCode) missing.unshift('VENDOR CODE');
            // Same dropdown-value check too: every value shown, changed or not.
            const majCat = (mergedItem.majorCategory || '').trim();
            if (majCat) await preloadGMGridFor(majCat);
            if (majCat && !getCachedGMGrid(majCat)) {
              message.error('Could not load the dropdown lists. Please try again.');
              throw new Error('GM grid not loaded');
            }
            const invalid = getInvalidGMDropdownValues(mergedItem);
            if (missing.length > 0 || invalid.length > 0) {
              const articleId = mergedItem.sapArticleId || mergedItem.articleNumber || mergedItem.id;
              setInfoDialog({ kind: 'mandatoryMissing', modify: true, errors: [{ articleId, missing, invalid }] });
              throw new Error('Fields need correction');
            }

            const token = localStorage.getItem('authToken');
            const authJson = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
            const readErr = async (r: Response, fallback: string) => {
              try {
                const p = await r.json();
                let m = p?.error || fallback;
                if (p?.details?.length) m += ': ' + (p.details as any[]).map((d: any) => d.message).join('; ');
                return m;
              } catch { return fallback; }
            };
            const fail = (m: string): never => { message.error(m); throw new Error(m); };

            // DB save — after SAP was patched, or straight away when nothing goes to SAP.
            const saveDb = async (successMsg: string) => {
              const dbRes = await fetch(`${APP_CONFIG.api.baseURL}${itemsBaseEndpoint}/${row.id}/modify`, {
                method: 'POST', headers: authJson, body: JSON.stringify({ changes }),
              });
              if (!dbRes.ok) fail(await readErr(dbRes, 'SAP updated but failed to save to database'));
              const saved = await dbRes.json();
              setItems(prev => {
                const idx = prev.findIndex(i => i.id === row.id);
                if (idx === -1) return prev;
                const copy = [...prev];
                copy[idx] = { ...copy[idx], ...saved, mcCode: saved.mcCode || inferMcCode(saved.majorCategory) || copy[idx].mcCode || '' };
                return copy;
              });
              message.success(successMsg);
            };

            const ivMatnr = String(row.articleNumber ?? '').padStart(18, '0');
            let ivChanges = buildGmIvChanges(row, changes as Record<string, unknown>);

            // Checks before SAP is touched: price rights, GRC / stock / Pre-PO / PO lock, GM grid,
            // earlier change still waiting.
            const valRes = await fetch(`${APP_CONFIG.api.baseURL}${itemsBaseEndpoint}/${row.id}/validate-modify`, {
              method: 'POST', headers: authJson, body: JSON.stringify({ changes }),
            });
            if (!valRes.ok) fail(await readErr(valRes, 'Validation failed'));
            // SAP already holds the new MRP → leave FREE_CHAR out (each write adds a VKP0 set).
            const val = await valRes.json().catch(() => ({}));
            const sapAlready: string[] = Array.isArray(val?.sapAlready) ? val.sapAlready : [];
            if (sapAlready.length > 0 && ivChanges) {
              ivChanges = ivChanges.split('|').filter(t => !sapAlready.includes(t.split('=')[0])).join('|');
            }

            // Only DB fields changed (buying type, description) → no SAP call.
            if (!ivChanges) { await saveDb('Changes saved to database'); return; }

            // SAP can outlive Cloudflare's 100 s (524) and still finish — park it, don't fail.
            const sapCtrl = new AbortController();
            const sapTimer = window.setTimeout(() => sapCtrl.abort(), 115_000);
            let r: Response | null = null;
            let sapTimedOut = false;
            try {
              r = await fetch('https://sap-api.v2retail.net/api/rfc/proxy?env=prod', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-RFC-Key': 'v2-rfc-proxy-2026' },
                body: JSON.stringify({ bapiname: 'Z_ART_PATCH_RFC_V69', IV_MATNR: ivMatnr, IV_CHANGES: ivChanges, IV_TEST_MODE: '' }),
                signal: sapCtrl.signal,
              });
              if (r.status === 524 || r.status === 504) sapTimedOut = true;
            } catch {
              sapTimedOut = true; // aborted, or Cloudflare's 524 page without CORS headers
            } finally {
              window.clearTimeout(sapTimer);
            }
            if (sapTimedOut || !r) {
              const pendRes = await fetch(`${APP_CONFIG.api.baseURL}${itemsBaseEndpoint}/${row.id}/modify-pending`, {
                method: 'POST', headers: authJson, body: JSON.stringify({ changes, ivChanges }),
              });
              const pend = await pendRes.json().catch(() => ({}));
              if (!pendRes.ok) fail(pend?.error || 'SAP did not answer in time, and the change could not be queued for checking');
              const artNo = row.articleNumber || '';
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
            const proxyMsg: string = body?.message || body?.error || body?.MESSAGE || '';
            if (!(r.ok || proxyMsg.toLowerCase().includes('rfc executed successfully'))) {
              fail(body?.error || body?.message || 'Failed to modify article in SAP');
            }
            let evJson: any = body.EV_JSON ?? {};
            if (typeof evJson === 'string') { try { evJson = JSON.parse(evJson); } catch { evJson = {}; } }
            const exReturn = body.EX_RETURN ?? {};
            if (evJson.ok === false && Array.isArray(evJson.plan)) {
              const bad = (evJson.plan as any[]).filter((p) => p.status && p.status !== 'PLANNED');
              if (bad.length > 0) {
                fail(`SAP did not accept: ${bad.map((p) => `${p.fn} (${p.status === 'NOT_IN_CLASS' ? "not in the article's class" : p.msg || p.status})`).join(', ')}`);
              }
            }
            if (evJson.ok === false && Array.isArray(evJson.bret) && evJson.bret.length > 0) {
              fail(`SAP: ${(evJson.bret as any[]).map((b) => b.m).filter(Boolean).join('; ')}`);
            }
            if (exReturn.TYPE === 'E' || exReturn.TYPE === 'A' || (exReturn.TYPE !== 'S' && evJson.ok === false)) {
              fail(exReturn.MESSAGE || evJson.err || evJson.message || 'SAP modification failed');
            }
            await saveDb('Article modified in SAP and database');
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
                It will show in GM New Articles again.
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
        </DialogContent>
      </Dialog>

      {/* Info dialog */}
      <Dialog open={!!infoDialog} onOpenChange={o => !o && setInfoDialog(null)}>
        <DialogContent className="max-w-[600px]">
          {infoDialog?.kind === 'mandatoryMissing' && (
            <>
              <DialogHeader><DialogTitle>
                {`Cannot ${infoDialog.modify ? 'Modify' : 'Submit'} — ${
                  !infoDialog.errors.some(e => e.invalid?.length) ? 'Mandatory Fields Missing'
                    : !infoDialog.errors.some(e => e.missing.length) ? 'Values Not in Dropdown'
                    : 'Fields Need Correction'}`}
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
                              <span className="block text-[11px] text-slate-600">Allowed: {allowedText(v.allowed)}</span>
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
                  ? infoDialog.failures.map((f, i) => (
                      <div key={i} className="mb-2 rounded bg-red-50 px-3 py-2 text-[13px] text-red-700">
                        {f.displayError && <div className="mb-1.5 text-[14px] font-semibold leading-relaxed">{f.displayError}</div>}
                        <div className={f.displayError ? 'text-xs opacity-80' : ''}>{f.displayError ? `SAP message: ${f.message}` : f.message}</div>
                      </div>
                    ))
                  : <div className="rounded bg-red-50 px-2 py-1.5 text-[13px] text-red-700">SAP rejected the article. Check the ⚠ SAP Error banner on the article card below.</div>
                }
                {infoDialog.failures.some((f) => !f.displayError) && (
                  <div className="mt-3 text-xs text-muted-foreground">Please check the article details and try approving again.</div>
                )}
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
