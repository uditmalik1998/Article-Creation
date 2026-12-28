import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate, useSearchParams, useLocation } from 'react-router-dom';
import dayjs from 'dayjs';
import { Search, ChevronDown } from 'lucide-react';
import type { Dayjs } from 'dayjs';
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/shared/components/ui-tw';
import { message } from '@/lib/message';
import { cn } from '@/lib/utils';
import type { ApproverItem } from '../types';
import { ArticleSpecCard, ArticleSpecRow } from '@/shared/components/articles/ArticleSpecCard';
import { ArticleCardGrid, ARTICLE_CARD_GRID_CLASS, GroupByControl, useArticleGroupBy, useArticleView, ViewControl } from '@/shared/components/articles/ArticleCardGrid';
import { DatePresetFilter, DivisionTabs, divisionOption, ResetFiltersButton, SapSyncChips } from '@/shared/components/articles/ArticleFilters';
import { ArticleListHeader } from '@/shared/components/articles/ArticleListHeader';
import { APP_CONFIG } from '../../../constants/app/config';
import { SIMPLIFIED_HIERARCHY } from '../../extraction/components/SimplifiedCategorySelector';
import { getMcCodeByMajorCategory, MAJOR_CATEGORY_ALLOWED_VALUES } from '../../../data/majorCategoryMcCodeMap';
import { exportToExcel, excelLink, type ExportDataItem } from '../../../shared/utils/export/extractionExport';
import { formatDivisionLabel } from '../../../shared/utils/ui/formatters';
import type { DetailFilters, DetailNavigationState } from './FabricArticleDetailPage';

const inferMcCode = (majorCategory?: string | null) => getMcCodeByMajorCategory(majorCategory);

const normalizeText = (value?: string | null): string => String(value || '').trim().toUpperCase();

const getDivisionVariants = (value?: string | null): string[] => {
  const parts = String(value || '').split(/[;,|]+/).map(normalizeText).filter(Boolean);
  const canonical = parts.map(n => {
    if (n === 'MEN' || n === 'MENS') return 'MENS';
    if (n === 'LADIES' || n === 'WOMEN' || n === 'WOMAN') return 'LADIES';
    if (n === 'KID' || n === 'KIDS') return 'KIDS';
    return n;
  });
  return Array.from(new Set(canonical));
};

const getSubDivisionVariants = (value?: string | null): string[] =>
  Array.from(new Set(String(value || '').split(/[;,|]+/).map(normalizeText).filter(Boolean)));

const getSubDivisionOptions = (division?: string): string[] => {
  if (!division) return [];
  if (division.match(/LADIES|WOMEN/i)) return SIMPLIFIED_HIERARCHY['Ladies'];
  if (division.match(/KIDS/i)) return SIMPLIFIED_HIERARCHY['Kids'];
  if (division.match(/MEN/i)) return SIMPLIFIED_HIERARCHY['MENS'];
  return [];
};

export const SIMPLE_APPROVER_EXPORT_HEADERS = [
    'Fabric Article Number', 'Fabric Article Description', 'Photo HL',
    'Division', 'Sub Division', 'Major Category', 'MC Description',
    'Status', 'SAP Sync Status',
    'Vendor Name', 'Vendor Code', 'Design Number', 'SEGMENT',
    'M_FAB_DIV', 'M_YARN', 'M_FAB_MAIN_MVGR_1', 'M_FAB_MAIN_MVGR_2',
    'M_CONSTRUCTION', 'M_OUNZ', 'M_WIDTH', 'M_WEAVE_02',
    'M_COUNT', 'M_WEAVE_01', 'M_COMPOSITION', 'M_FINISH', 'M_GSM', 'M_LYCRA',
    'Fabric Rate', 'V2 Fabric Rate', 'Value Add Cost',
    'Article Fashion Type', 'Source', 'Created Date',
] as const;

// Created › All download: column order of the Ram sir article-master sheet (row 4), with
// Photo HL kept after the description; columns not in that sheet go at the end.
const CREATED_ALL_EXPORT_HEADERS = [
    'Division', 'Sub Division', 'Major Category',
    'Fabric Article Number', 'Fabric Article Description', 'Photo HL',
    'MC Description', 'Vendor Name', 'Vendor Code', 'Design Number', 'SEGMENT', 'Status',
    'M_FAB_DIV', 'M_YARN', 'M_FAB_MAIN_MVGR_1', 'M_FAB_MAIN_MVGR_2',
    'M_CONSTRUCTION', 'M_OUNZ', 'M_WIDTH', 'M_WEAVE_02',
    'M_COUNT', 'M_WEAVE_01', 'M_COMPOSITION', 'M_FINISH', 'M_GSM', 'M_LYCRA',
    'Fabric Rate', 'V2 Fabric Rate', 'Value Add Cost', 'Article Fashion Type',
    'Source', 'Created Date', 'Approved By',
];

// Fabric variants are colour-only: no Variant Size; no Parent column (the GENERIC row above is the parent) — 2026-12-16.
const VARIANT_EXTRA_HEADERS =['Row Type', 'Variant Color', 'SAP Article ID'] as const;

function mapVariantExportRow(row: any): ExportDataItem {
  const rawDate = row.createdAt ? new Date(row.createdAt) : null;
  const formattedDate = rawDate && !Number.isNaN(rawDate.getTime()) ? rawDate.toLocaleDateString('en-GB') : '';
  return {
    'Fabric Article Number':      row.fabricArticleNumber || '',
    'Fabric Article Description': row.fabricArticleDescription || '',
    'Photo HL':                   excelLink(row.imageUrl),
    Division:                     row.division || '',
    'Sub Division':               row.subDivision || '',
    'Major Category':             row.majorCategory || '',
    'MC Description':             row.mcDescription || '',
    Status:                       row.approvalStatus || '',
    'SAP Sync Status':            row.sapSyncStatus || '',
    'Vendor Name':                row.vendorName || '',
    'Vendor Code':                row.vendorCode || '',
    'Design Number':              row.designNumber || '',
    SEGMENT:                      row.segment || '',
    M_FAB_DIV:                    row.fabDiv || '',
    M_YARN:                       row.yarn1 || '',
    M_FAB_MAIN_MVGR_1:            row.mainMvgr || '',
    M_FAB_MAIN_MVGR_2:            row.fabricMainMvgr || '',
    M_CONSTRUCTION:               row.fConstruction || '',
    M_OUNZ:                       row.fOunce || '',
    M_WIDTH:                      row.fWidth || '',
    M_WEAVE_02:                   row.mFab2 || '',
    M_COUNT:                      row.fCount || '',
    M_WEAVE_01:                   row.weave || '',
    M_COMPOSITION:                row.composition || '',
    M_FINISH:                     row.finish || '',
    M_GSM:                        row.gsm || '',
    M_LYCRA:                      row.lycra || '',
    'Fabric Rate':                row.fabricRate == null ? undefined : Number(row.fabricRate),
    'V2 Fabric Rate':             row.v2FabricRate == null ? undefined : Number(row.v2FabricRate),
    'Value Add Cost':             row.valueAddCost == null ? undefined : Number(row.valueAddCost),
    'Article Fashion Type':       row.articleFashionType || '',
    Source:                       row.source || '',
    'Created Date':               formattedDate,
    'Row Type':                   row._rowType || '',
    'Variant Color':              row.variantColor || '',
    'SAP Article ID':             row.sapArticleId || '',
  };
}

// Download file names: Fabric-Article-<Tab>[-Variants|-Selected][-<division>]-<date>.xlsx
const fabricExportFileLabel = (pathType?: string) =>
  pathType === 'old' ? 'Fabric-Article-Old' : pathType === 'new' ? 'Fabric-Article-New'
  : pathType === 'rejected' ? 'Fabric-Article-Rejected' : pathType === 'created' ? 'Fabric-Article-Created'
  : pathType === 'failed' ? 'Fabric-Article-Failed' : 'Fabric-Article';
const fabricExportDivLabel = (division: string) =>
  division !== 'ALL' ? `-${division.replace(/\s+/g, '-')}` : '';

const PAGE_SIZE = 50;

interface ApproverDashboardProps {
  pathType?: 'old' | 'new' | 'rejected' | 'created' | 'failed';
}

export default function ApproverDashboard({ pathType }: ApproverDashboardProps = {}) {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();

  // When returning from the detail page via its Back button, the filters that
  // were active when the card was opened are passed back in navigation state.
  // We seed the filter useStates from this so the list stays filtered (e.g. a
  // "MIX VENDOR" search) instead of resetting on Back.
  const restoredFilters = (location.state as { restoreFilters?: DetailFilters } | null)?.restoreFilters;

  const [items, setItems] = useState<ApproverItem[]>([]);
  const [loading, setLoading] = useState(false);
  // Read ?page=N from URL so Back-button navigation restores the correct page
  const [currentPage, setCurrentPage] = useState(() => {
    const p = parseInt(searchParams.get('page') || '1', 10);
    return Number.isFinite(p) && p > 0 ? p : 1;
  });
  const [totalCount, setTotalCount] = useState(0);
  const [user, setUser] = useState<any>(null);

  // Filters are seeded from the URL query string first (so browser back/forward,
  // hard refresh and shared links keep the filters), then from the detail page's
  // Back-button navigation state, then defaults.
  const seed = (key: keyof DetailFilters, fallback: string) =>
    searchParams.get(key as string) ?? restoredFilters?.[key] ?? fallback;

  const [searchText, setSearchText] = useState(() => seed('search', ''));
  const [divisionFilter, setDivisionFilter] = useState<string>(() => seed('division', 'ALL'));
  const [subDivisionFilter, setSubDivisionFilter] = useState<string>(() => seed('subDivision', 'ALL'));
  const [majorCategoryFilter, setMajorCategoryFilter] = useState<string>(() => seed('majorCategory', ''));
  // SAP sync-status filter (Created tab): ALL | SYNCED | PENDING | FAILED
  const [sapSyncFilter, setSapSyncFilter] = useState<string>('ALL');
  // Created tab "Uploader" toggle: on → fabric_article_type = UPLOADER rows (copied fabric
  // master); off → the normal SRM fabric articles.
  const [uploaderOn, setUploaderOn] = useState(() => searchParams.get('uploader') === '1');
  const dataSource = pathType === 'created' && uploaderOn ? 'UPLOADER' : 'SRM';
  const [dateRangeFilter, setDateRangeFilter] = useState<[Dayjs | null, Dayjs | null] | null>(() => {
    const start = searchParams.get('startDate') ?? restoredFilters?.startDate;
    const end = searchParams.get('endDate') ?? restoredFilters?.endDate;
    return start || end ? [start ? dayjs(start) : null, end ? dayjs(end) : null] : null;
  });
  const [exportingAll, setExportingAll] = useState(false);
  const [exportingWithVariants, setExportingWithVariants] = useState(false);
  // IDs of cards checked for selective export. Scoped to the current page only:
  // cleared on every fetch (pagination / filter change) so it never holds ids
  // that aren't currently rendered.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [groupBy, setGroupBy] = useArticleGroupBy('articleGroupBy:fabric', searchParams.get('groupBy'));
  const [view, setView] = useArticleView();
  // Bumped by Reset to remount the (uncontrolled) search input empty.
  const [searchKey, setSearchKey] = useState(0);

  // Combobox open/search state for the two searchable filter dropdowns
  const [subDivOpen, setSubDivOpen] = useState(false);
  const [subDivSearch, setSubDivSearch] = useState('');
  const [majCatOpen, setMajCatOpen] = useState(false);
  const [majCatSearch, setMajCatSearch] = useState('');

  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tracks whether this is the first fetch so we honour the ?page= from the URL
  const isInitialFetch = useRef(true);
  // Holds the latest data that handleCardClick needs, so the click handler can
  // stay referentially STABLE (deps: [navigate]) — this keeps the memoized
  // ArticleCards from re-rendering whenever filters/items change identity.
  const cardClickDataRef = useRef<any>(null);

  const userAssignedDivisions = useMemo(() => getDivisionVariants(user?.division), [user]);
  const userAssignedSubDivisions = useMemo(() => getSubDivisionVariants(user?.subDivision), [user]);
  // Unscoped roles (ADMIN, PD, PO_COMMITTEE) see all divisions → full division/sub-division filters.
  const isUnscoped = user?.role === 'ADMIN' || user?.role === 'PD' || user?.role === 'PO_COMMITTEE';
  const showDivisionFilter = !isUnscoped && userAssignedDivisions.length > 1;
  const showSubDivisionFilter = !isUnscoped && userAssignedSubDivisions.length > 1;

  const [fabHierarchy, setFabHierarchy] = useState<{
    divisions: string[];
    subDivsByDiv: Record<string, string[]>;
    majCatsBySubDiv: Record<string, string[]>;
    mcDesByMajCat: Record<string, string[]>;
  }>({ divisions: [], subDivsByDiv: {}, majCatsBySubDiv: {}, mcDesByMajCat: {} });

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



  const handleSearchChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value;
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    if (value === '') { setSearchText(''); return; }
    if (value.length < 3) return;
    searchDebounceRef.current = setTimeout(() => setSearchText(value), 700);
  }, []);

  const fetchItems = useCallback(
    async (page = 1) => {
      setLoading(true);
      setCurrentPage(page);
      // Selection is current-page-only: drop any checked cards when (re)fetching.
      setSelectedIds(new Set());
      try {
        const token = localStorage.getItem('authToken');
        const params = new URLSearchParams();
        params.set('page', String(page));
        params.set('limit', String(PAGE_SIZE));
        if (groupBy !== 'none') params.set('groupBy', groupBy);
        params.set('source', dataSource);
        if (pathType) params.set('pathType', pathType);
        if (divisionFilter !== 'ALL') params.set('division', divisionFilter);
        if (subDivisionFilter !== 'ALL') params.set('subDivision', subDivisionFilter);
        if (majorCategoryFilter) params.set('majorCategory', majorCategoryFilter);
        if (sapSyncFilter !== 'ALL') params.set('sapSyncStatus', sapSyncFilter);
        if (searchText) params.set('search', searchText);
        if (dateRangeFilter?.[0]) params.set('startDate', dateRangeFilter[0].startOf('day').toISOString());
        if (dateRangeFilter?.[1]) params.set('endDate', dateRangeFilter[1].endOf('day').toISOString());

        const response = await fetch(`${APP_CONFIG.api.baseURL}/approver/fabric-article-data?${params}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!response.ok) throw new Error('Failed to fetch items');
        const result = await response.json();
        const withMcCode = (result.data || []).map((item: ApproverItem) => ({
          ...item,
          mcCode: item.mcCode || inferMcCode(item.majorCategory),
        }));
        setItems(withMcCode);
        setTotalCount(result.meta?.total || 0);
      } catch {
        message.error('Failed to load items');
      } finally {
        setLoading(false);
      }
    },
    [divisionFilter, subDivisionFilter, majorCategoryFilter, sapSyncFilter, searchText, dateRangeFilter, pathType, groupBy, dataSource],
  );

  useEffect(() => {
    if (isInitialFetch.current) {
      isInitialFetch.current = false;
      // On mount honour the page from the URL (?page=N); filter changes always reset to 1
      fetchItems(currentPage);
    } else {
      fetchItems(1);
    }
  // currentPage intentionally omitted: only used on first mount via the ref guard
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fetchItems]);

  // Sync page + active filters → URL query string (separate from fetching so the
  // two don't interfere). Keeps browser back/forward, hard refresh and shared
  // links in step with the on-screen filters.
  useEffect(() => {
    setSearchParams(p => {
      const setOrDel = (key: string, val: string | null | undefined) => {
        if (val) p.set(key, val); else p.delete(key);
      };
      p.set('page', String(currentPage));
      setOrDel('search', searchText);
      setOrDel('division', divisionFilter !== 'ALL' ? divisionFilter : '');
      setOrDel('subDivision', subDivisionFilter !== 'ALL' ? subDivisionFilter : '');
      setOrDel('majorCategory', majorCategoryFilter);
      setOrDel('startDate', dateRangeFilter?.[0]?.toISOString());
      setOrDel('endDate', dateRangeFilter?.[1]?.toISOString());
      setOrDel('groupBy', groupBy !== 'none' ? groupBy : '');
      return p;
    }, { replace: true });
  // setSearchParams is stable; these drive the sync
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage, searchText, divisionFilter, subDivisionFilter, majorCategoryFilter, dateRangeFilter, groupBy]);

  // ─── Export ──────────────────────────────────────────────────────────────────

  const buildApproverExportData = useCallback((rows: ApproverItem[]) => {
    return rows.map((row: any) => {
      const rawDate = row.createdAt ? new Date(row.createdAt) : null;
      const formattedDate = rawDate && !Number.isNaN(rawDate.getTime()) ? rawDate.toLocaleDateString('en-GB') : '';
      return {
        'Fabric Article Number':      row.fabricArticleNumber || '',
        'Fabric Article Description': row.fabricArticleDescription || '',
        'Photo HL':                   excelLink(row.imageUrl),
        Division:                     row.division || '',
        'Sub Division':               row.subDivision || '',
        'Major Category':             row.majorCategory || '',
        'MC Description':             row.mcDescription || '',
        Status:                       row.approvalStatus || '',
        'SAP Sync Status':            row.sapSyncStatus || '',
        'Vendor Name':                row.vendorName || '',
        'Vendor Code':                row.vendorCode || '',
        'Design Number':              row.designNumber || '',
        SEGMENT:                      row.segment || '',
        M_FAB_DIV:                    row.fabDiv || '',
        M_YARN:                       row.yarn1 || '',
        M_FAB_MAIN_MVGR_1:            row.mainMvgr || '',
        M_FAB_MAIN_MVGR_2:            row.fabricMainMvgr || '',
        M_CONSTRUCTION:               row.fConstruction || '',
        M_OUNZ:                       row.fOunce || '',
        M_WIDTH:                      row.fWidth || '',
        M_WEAVE_02:                   row.mFab2 || '',
        M_COUNT:                      row.fCount || '',
        M_WEAVE_01:                   row.weave || '',
        M_COMPOSITION:                row.composition || '',
        M_FINISH:                     row.finish || '',
        M_GSM:                        row.gsm || '',
        M_LYCRA:                      row.lycra || '',
        'Fabric Rate':                row.fabricRate == null ? undefined : Number(row.fabricRate),
        'V2 Fabric Rate':             row.v2FabricRate == null ? undefined : Number(row.v2FabricRate),
        'Value Add Cost':             row.valueAddCost == null ? undefined : Number(row.valueAddCost),
        'Article Fashion Type':       row.articleFashionType || '',
        Source:                       row.source || '',
        'Created Date':               formattedDate,
        'Approved By':                row.approvedByName || '',
      } as ExportDataItem;
    });
  }, []);

  const exportHeaders = useMemo(() => [...SIMPLE_APPROVER_EXPORT_HEADERS], []);

  const handleExportAll = useCallback(async () => {
    setExportingAll(true);
    const loadingId = message.loading('Fetching all records for export…');
    try {
      const token = localStorage.getItem('authToken');
      const params = new URLSearchParams();
      params.set('source', dataSource);
      if (pathType) params.set('pathType', pathType);
      if (divisionFilter !== 'ALL') params.set('division', divisionFilter);
      if (subDivisionFilter !== 'ALL') params.set('subDivision', subDivisionFilter);
      if (majorCategoryFilter) params.set('majorCategory', majorCategoryFilter);
      if (searchText) params.set('search', searchText);
      if (dateRangeFilter?.[0]) params.set('startDate', dateRangeFilter[0].startOf('day').toISOString());
      if (dateRangeFilter?.[1]) params.set('endDate', dateRangeFilter[1].endOf('day').toISOString());

      const response = await fetch(`${APP_CONFIG.api.baseURL}/approver/fabric-article-data/export-all?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error('Export failed');
      const result = await response.json();
      const allRows = (result.data || []).map((item: ApproverItem) => ({
        ...item, mcCode: item.mcCode || inferMcCode(item.majorCategory),
      }));
      if (allRows.length === 0) {
        message.dismiss(loadingId);
        message.warning('No records found for the current filters');
        return;
      }
      const exportData = buildApproverExportData(allRows);
      const fileName = fabricExportFileLabel(pathType);
      const divLabel = fabricExportDivLabel(divisionFilter);
      // Created tab: Ram sir column order (no SAP Sync Status), Approved By at the end.
      const headers = pathType === 'created' ? CREATED_ALL_EXPORT_HEADERS : exportHeaders;
      await exportToExcel(exportData, headers, [], undefined, { fileBaseName: `${fileName}${divLabel}` });
      message.dismiss(loadingId);
      message.success(`Exported ${allRows.length} records`);
    } catch {
      message.dismiss(loadingId);
      message.error('Export failed. Please try again.');
    } finally {
      setExportingAll(false);
    }
  }, [divisionFilter, subDivisionFilter, majorCategoryFilter, searchText, dateRangeFilter, pathType, buildApproverExportData, exportHeaders, dataSource]);

  // ─── Export with variants (Created tab only) ──────────────────────────────────

  const handleExportWithVariants = useCallback(async () => {
    setExportingWithVariants(true);
    const loadingId = message.loading('Fetching articles with variants…');
    try {
      const token = localStorage.getItem('authToken');
      const params = new URLSearchParams();
      params.set('source', dataSource);
      params.set('pathType', 'created');
      // Generic rows each followed by their colour variants (2026-12-16 — this flag was missing,
      // so the button downloaded the same generic-only file as "All").
      params.set('withVariants', '1');
      if (divisionFilter !== 'ALL') params.set('division', divisionFilter);
      if (subDivisionFilter !== 'ALL') params.set('subDivision', subDivisionFilter);
      if (majorCategoryFilter) params.set('majorCategory', majorCategoryFilter);
      if (searchText) params.set('search', searchText);
      if (dateRangeFilter?.[0]) params.set('startDate', dateRangeFilter[0].startOf('day').toISOString());
      if (dateRangeFilter?.[1]) params.set('endDate', dateRangeFilter[1].endOf('day').toISOString());

      const response = await fetch(`${APP_CONFIG.api.baseURL}/approver/fabric-article-data/export-all?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error('Export failed');
      const result = await response.json();
      const allRows: any[] = result.data || [];
      if (allRows.length === 0) {
        message.dismiss(loadingId);
        message.warning('No records found for the current filters');
        return;
      }

      // Variant columns sit right after "Fabric Article Number" (2026-12-16).
      const fanIdx = exportHeaders.indexOf('Fabric Article Number');
      const variantHeaders = fanIdx >= 0
        ? [...exportHeaders.slice(0, fanIdx + 1), ...VARIANT_EXTRA_HEADERS, ...exportHeaders.slice(fanIdx + 1)]
        : [...VARIANT_EXTRA_HEADERS, ...exportHeaders];
      const exportData = allRows.map(mapVariantExportRow);

      const divLabel = fabricExportDivLabel(divisionFilter);
      await exportToExcel(exportData, variantHeaders, [], undefined, {
        fileBaseName: `Fabric-Article-Created-Variants${divLabel}`,
        // Variant rows in a light slate so they stand apart from their generic row.
        rowFill: (r) => (r['Row Type'] === 'VARIANT' ? 'FFEEF2F7' : undefined),
      });
      message.dismiss(loadingId);
      const vCount = Number(result.variantCount ?? allRows.filter((r) => r._rowType === 'VARIANT').length);
      message.success(`Exported ${allRows.length - vCount} articles + ${vCount} variants`);
    } catch {
      message.dismiss(loadingId);
      message.error('Export failed. Please try again.');
    } finally {
      setExportingWithVariants(false);
    }
  }, [divisionFilter, subDivisionFilter, majorCategoryFilter, searchText, dateRangeFilter, exportHeaders, dataSource]);

  // ─── Selective export ─────────────────────────────────────────────────────────

  // Stable (empty deps, functional update) so memoized ArticleCards don't
  // re-render just because this handler's identity changed.
  const toggleSelect = useCallback((item: ApproverItem) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  }, []);

  // A group's "Select all" / "Deselect all".
  const setSelection = useCallback((ids: string[], select: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => { if (select) next.add(id); else next.delete(id); });
      return next;
    });
  }, []);

  const hasActiveFilters = !!searchText
    || divisionFilter !== 'ALL'
    || subDivisionFilter !== 'ALL'
    || !!majorCategoryFilter
    || sapSyncFilter !== 'ALL'
    || !!dateRangeFilter?.[0]
    || !!dateRangeFilter?.[1];

  const resetFilters = useCallback(() => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    setSearchText('');
    setSearchKey((k) => k + 1);
    setDivisionFilter('ALL');
    setSubDivisionFilter('ALL');
    setMajorCategoryFilter('');
    setSapSyncFilter('ALL');
    setDateRangeFilter(null);
  }, [pathType]);

  const allOnPageSelected = items.length > 0 && items.every((i) => selectedIds.has(i.id));

  const toggleSelectAllOnPage = useCallback(() => {
    setSelectedIds((prev) => {
      const allSelected = items.length > 0 && items.every((i) => prev.has(i.id));
      return allSelected ? new Set() : new Set(items.map((i) => i.id));
    });
  }, [items]);

  const handleExportSelected = useCallback(async () => {
    const rows = items.filter((i) => selectedIds.has(i.id));
    if (rows.length === 0) {
      message.warning('No cards selected');
      return;
    }

    // Created tab: export selected records directly
    if (pathType === 'created') {
      const exportData = buildApproverExportData(rows);
      const divLabel = fabricExportDivLabel(divisionFilter);
      // Approved By (approver's name) after Created Date, as in the All download.
      await exportToExcel(exportData, [...exportHeaders, 'Approved By'], [], undefined, { fileBaseName: `Fabric-Article-Created-Selected${divLabel}` });
      message.success(`Exported ${rows.length} selected records`);
      return;
    }

    // All other tabs: export generics only (existing behaviour)
    const exportData = buildApproverExportData(rows);
    await exportToExcel(exportData, exportHeaders, [], undefined, {
      fileBaseName: `${fabricExportFileLabel(pathType)}-Selected${fabricExportDivLabel(divisionFilter)}`,
    });
    message.success(`Exported ${rows.length} selected records`);
  }, [items, selectedIds, buildApproverExportData, pathType, divisionFilter, exportHeaders]);

  // ─── Revert selected (Rejected fabric articles, ADMIN) — same as FG / GM ──────────────
  const canRevert = pathType === 'rejected' && user?.role === 'ADMIN';
  const [revertConfirmOpen, setRevertConfirmOpen] = useState(false);
  const [reverting, setReverting] = useState(false);
  const handleRevertSelected = useCallback(async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setReverting(true);
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/fabric-article-data/revert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids }),
      });
      const data = await r.json().catch(() => null);
      if (!r.ok) throw new Error(data?.error || 'Revert failed');
      const count = data?.count ?? ids.length;
      message.success(`Moved ${count} article${count !== 1 ? 's' : ''} back to New Articles`);
      setRevertConfirmOpen(false);
      fetchItems(currentPage); // also clears the selection
    } catch (e) {
      message.error(e instanceof Error ? e.message : 'Revert failed');
    } finally {
      setReverting(false);
    }
  }, [selectedIds, fetchItems, currentPage]);

  // ─── Card click ───────────────────────────────────────────────────────────────

  // Keep the ref pointed at the latest values every render (cheap, render-safe).
  cardClickDataRef.current = {
    items, currentPage, totalCount, divisionFilter, subDivisionFilter,
    majorCategoryFilter, searchText, dateRangeFilter, pathType, dataSource,
  };

  // Stable handler (deps: [navigate]) so memoized ArticleCards never re-render
  // just because this callback's identity changed.
  const handleCardClick = useCallback((item: ApproverItem, index: number) => {
    const d = cardClickDataRef.current;
    const effectiveStatus =
      d.pathType === 'new' ? 'PENDING' : d.pathType === 'rejected' ? 'REJECTED'
      : d.pathType === 'created' ? 'APPROVED' : 'PENDING';
    const filters: DetailFilters = {
      status: effectiveStatus,
      division: d.divisionFilter,
      subDivision: d.subDivisionFilter,
      majorCategory: d.majorCategoryFilter,
      source: d.dataSource,
      search: d.searchText,
      startDate: d.dateRangeFilter?.[0]?.toISOString(),
      endDate: d.dateRangeFilter?.[1]?.toISOString(),
      pathType: d.pathType,
    };
    const basePath =
      d.pathType === 'rejected' ? '/fabric-article/rejected'
      : d.pathType === 'created' ? '/fabric-article/created'
      : d.pathType === 'failed' ? '/fabric-article/failed'
      : '/fabric-article';
    const state: DetailNavigationState = {
      items: d.items, currentIndex: index, currentPage: d.currentPage,
      totalCount: d.totalCount, pathType: d.pathType, filters,
      listPage: d.currentPage,
    };
    navigate(`${basePath}/${item.id}`, { state });
  }, [navigate]);

  // ─── Render ───────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col">
      {/* Sticky top bar */}
      <div className="sticky top-0 z-30 mb-2 -mx-1 px-1 pt-1">
        <div className="overflow-hidden rounded-xl border border-white/60 bg-white/85 shadow-[var(--shadow-md)] backdrop-blur">
          {/* Header (design "Option C · two rows") — shared with the other article dashboards */}
          <ArticleListHeader
            title={pathType === 'old' ? 'Old Articles' : pathType === 'new' ? 'New Articles' : pathType === 'rejected' ? 'Rejected Articles' : pathType === 'created' ? 'Created Articles' : pathType === 'failed' ? 'Failed Creations' : 'Approver Dashboard'}
            scope={user?.division ? [formatDivisionLabel(user.division), user.subDivision].filter(Boolean).join(' · ') : null}
            totalCount={totalCount}
            divisionTabs={
              (showDivisionFilter || isUnscoped) ? (
                <DivisionTabs
                  value={divisionFilter}
                  onChange={(v) => { setDivisionFilter(v); setSubDivisionFilter('ALL'); setMajorCategoryFilter(''); }}
                  options={isUnscoped ? fabHierarchy.divisions.map(divisionOption) : userAssignedDivisions.map(divisionOption)}
                />
              ) : null
            }
            selectedCount={selectedIds.size}
            onClearSelection={() => setSelectedIds(new Set())}
            onExportSelected={handleExportSelected}
            onRevertSelected={canRevert ? () => setRevertConfirmOpen(true) : undefined}
            reverting={reverting}
            loading={loading}
            onRefresh={() => fetchItems(currentPage)}
            downloads={[
              { key: 'all', label: pathType === 'created' ? 'All' : `All ${totalCount.toLocaleString('en-IN')}`, onClick: handleExportAll, busy: exportingAll, show: true },
              { key: 'variants', label: 'With variants', onClick: handleExportWithVariants, busy: exportingWithVariants, show: pathType === 'created' },
            ].filter((d) => d.show)}
          />

          {/* Filter row */}
          <div className="border-t border-border/60 bg-gradient-to-b from-slate-50/40 to-transparent px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <Input
                key={searchKey}
                placeholder="Search article, vendor, design, PPT no..."
                defaultValue={searchText}
                onChange={handleSearchChange}
                allowClear
                onClear={() => setSearchText('')}
                className="!h-9 w-full text-[13px] sm:w-[260px] hover:border-slate-400 focus-within:border-slate-500 focus-within:ring-slate-400/25"
              />
              {(showSubDivisionFilter || isUnscoped) && (
                <Popover
                  open={subDivOpen}
                  onOpenChange={(o) => { setSubDivOpen(o); if (!o) setSubDivSearch(''); }}
                >
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className="flex h-9 w-[130px] items-center justify-between rounded-md border border-input bg-background px-2.5 text-[13px] hover:border-slate-400 focus-visible:outline-none focus-visible:border-slate-500 focus-visible:ring-[3px] focus-visible:ring-slate-400/25 data-[state=open]:border-slate-500 data-[state=open]:ring-[3px] data-[state=open]:ring-slate-400/25"
                    >
                      <span className="truncate text-left">
                        {subDivisionFilter === 'ALL' ? 'All Sub-Divs' : subDivisionFilter}
                      </span>
                      <ChevronDown className="ml-1 h-3 w-3 shrink-0 text-muted-foreground" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="w-48 p-0" align="start">
                    <div className="flex items-center border-b px-2 py-1.5">
                      <Search className="mr-1.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                      <input
                        autoFocus
                        value={subDivSearch}
                        onChange={(e) => setSubDivSearch(e.target.value)}
                        placeholder="Search sub-division..."
                        className="flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                      />
                    </div>
                    <div className="max-h-56 overflow-y-auto py-1">
                      {(() => {
                        const opts = isUnscoped
                          ? (divisionFilter !== 'ALL' && fabHierarchy.subDivsByDiv[divisionFilter]
                              ? fabHierarchy.subDivsByDiv[divisionFilter]
                              : Object.values(fabHierarchy.subDivsByDiv).flat())
                          : userAssignedSubDivisions;
                        const filtered = (['ALL'] as string[]).concat(opts)
                          .filter((sd) => sd === 'ALL' || sd.toLowerCase().includes(subDivSearch.toLowerCase()));
                        return filtered.length === 0
                          ? <div className="px-3 py-2 text-xs text-muted-foreground">No results</div>
                          : filtered.map((sd) => (
                            <button
                              key={sd}
                              type="button"
                              onClick={() => { setSubDivisionFilter(sd); setMajorCategoryFilter(''); setSubDivOpen(false); setSubDivSearch(''); }}
                              className={cn(
                                'w-full px-3 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground',
                                subDivisionFilter === sd && 'bg-accent font-medium',
                              )}
                            >
                              {sd === 'ALL' ? 'All Sub-Divs' : sd}
                            </button>
                          ));
                      })()}
                    </div>
                  </PopoverContent>
                </Popover>
              )}
              <Popover
                open={majCatOpen}
                onOpenChange={(o) => { setMajCatOpen(o); if (!o) setMajCatSearch(''); }}
              >
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    className="flex h-9 w-[170px] items-center justify-between rounded-md border border-input bg-background px-2.5 text-[13px] hover:border-slate-400 focus-visible:outline-none focus-visible:border-slate-500 focus-visible:ring-[3px] focus-visible:ring-slate-400/25 data-[state=open]:border-slate-500 data-[state=open]:ring-[3px] data-[state=open]:ring-slate-400/25"
                  >
                    <span className="truncate text-left">
                      {majorCategoryFilter || 'All Major Categories'}
                    </span>
                    <ChevronDown className="ml-1 h-3 w-3 shrink-0 text-muted-foreground" />
                  </button>
                </PopoverTrigger>
                <PopoverContent className="w-56 p-0" align="start">
                  <div className="flex items-center border-b px-2 py-1.5">
                    <Search className="mr-1.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <input
                      autoFocus
                      value={majCatSearch}
                      onChange={(e) => setMajCatSearch(e.target.value)}
                      placeholder="Search category..."
                      className="flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                    />
                  </div>
                  <div className="max-h-56 overflow-y-auto py-1">
                    {(() => {
                      // Source maj_cats from fabric_article_master, cascading from sub-div → div → all
                      let majCats: string[] = [];
                      if (subDivisionFilter !== 'ALL' && fabHierarchy.majCatsBySubDiv[subDivisionFilter]) {
                        majCats = fabHierarchy.majCatsBySubDiv[subDivisionFilter];
                      } else if (divisionFilter !== 'ALL' && fabHierarchy.subDivsByDiv[divisionFilter]) {
                        majCats = fabHierarchy.subDivsByDiv[divisionFilter]
                          .flatMap(sd => fabHierarchy.majCatsBySubDiv[sd] ?? []);
                      } else {
                        majCats = Object.values(fabHierarchy.majCatsBySubDiv).flat();
                      }
                      const unique = Array.from(new Set(majCats)).sort();
                      const filtered = unique.filter((v) => v.toLowerCase().includes(majCatSearch.toLowerCase()));
                      return (
                        <>
                          {!majCatSearch && (
                            <button
                              type="button"
                              onClick={() => { setMajorCategoryFilter(''); setMajCatOpen(false); setMajCatSearch(''); }}
                              className={cn(
                                'w-full px-3 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground',
                                !majorCategoryFilter && 'bg-accent font-medium',
                              )}
                            >
                              All Major Categories
                            </button>
                          )}
                          {filtered.map((v) => (
                            <button
                              key={v}
                              type="button"
                              onClick={() => { setMajorCategoryFilter(v); setMajCatOpen(false); setMajCatSearch(''); }}
                              className={cn(
                                'w-full px-3 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground',
                                majorCategoryFilter === v && 'bg-accent font-medium',
                              )}
                            >
                              {v}
                            </button>
                          ))}
                          {filtered.length === 0 && (
                            <div className="px-3 py-2 text-xs text-muted-foreground">No categories found</div>
                          )}
                        </>
                      );
                    })()}
                  </div>
                </PopoverContent>
              </Popover>
              <DatePresetFilter
                label={pathType === 'created' ? 'Approved' : 'Added'}
                value={dateRangeFilter}
                onChange={setDateRangeFilter}
              />
              <div className="flex-1" />
              <ViewControl value={view} onChange={setView} />
              <GroupByControl value={groupBy} onChange={setGroupBy} />
              <div className="flex basis-full flex-wrap items-center gap-2">
                {pathType === 'created' && <SapSyncChips value={sapSyncFilter} onChange={setSapSyncFilter} />}
                {pathType === 'created' && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={uploaderOn}
                    title="On: show UPLOADER fabric articles (copied fabric master). Off: normal SRM fabric articles."
                    onClick={() => setUploaderOn((v) => !v)}
                    className={cn(
                      'flex h-9 items-center gap-2 rounded-full border px-3 text-[13px] font-semibold transition-colors',
                      uploaderOn ? 'border-slate-800 bg-slate-800 text-white' : 'border-input bg-background text-slate-700 hover:border-slate-400',
                    )}
                  >
                    <span className={cn('relative h-4 w-7 rounded-full transition-colors', uploaderOn ? 'bg-white/30' : 'bg-slate-300')}>
                      <span className={cn('absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all', uploaderOn ? 'left-3.5' : 'left-0.5')} />
                    </span>
                    Uploader
                  </button>
                )}
                <div className="flex-1" />
                {hasActiveFilters && <ResetFiltersButton onClick={resetFilters} />}
                {items.length > 0 && (
                  <label className="flex h-9 cursor-pointer items-center gap-2 rounded-md border border-input bg-background px-3 text-[13px] text-foreground hover:border-slate-400">
                    <input
                      type="checkbox"
                      checked={allOnPageSelected}
                      onChange={toggleSelectAllOnPage}
                      className="h-4 w-4 cursor-pointer accent-slate-800"
                    />
                    Select page
                  </label>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Card grid */}
      {loading ? (
        <div className={cn(ARTICLE_CARD_GRID_CLASS, 'p-3')}>
          {Array.from({ length: 12 }).map((_, i) => (
            <div key={i} className="h-48 animate-pulse rounded-xl bg-muted" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="flex h-64 flex-col items-center justify-center gap-2 text-muted-foreground">
          <span className="text-4xl">📭</span>
          <span className="text-sm">No articles found</span>
        </div>
      ) : (
        <>
          <ArticleCardGrid
            items={items}
            groupBy={groupBy}
            selectedIds={selectedIds}
            onSetSelection={setSelection}
            renderCard={(item, index) => (
              <ArticleSpecCard key={item.id} item={item} index={index} onClick={handleCardClick} dateField={pathType === 'created' ? 'approvedAt' : 'createdAt'} selected={selectedIds.has(item.id)} onToggleSelect={toggleSelect} />
            )}
            view={view}
            dateField={pathType === 'created' ? 'approvedAt' : 'createdAt'}
            renderRow={(item, index) => (
              <ArticleSpecRow key={item.id} item={item} index={index} onClick={handleCardClick} dateField={pathType === 'created' ? 'approvedAt' : 'createdAt'} selected={selectedIds.has(item.id)} onToggleSelect={toggleSelect} />
            )}
          />
          {totalCount > PAGE_SIZE && (
            <div className="flex items-center justify-center gap-3 border-t py-3">
              <Button size="sm" variant="outline" disabled={currentPage === 1}
                onClick={() => fetchItems(currentPage - 1)}
                className="h-7 px-3 text-[12px]">
                ← Prev
              </Button>
              <span className="text-[12px] text-muted-foreground">
                Page {currentPage} of {Math.ceil(totalCount / PAGE_SIZE)} · {totalCount} articles
              </span>
              <Button size="sm" variant="outline" disabled={currentPage * PAGE_SIZE >= totalCount}
                onClick={() => fetchItems(currentPage + 1)}
                className="h-7 px-3 text-[12px]">
                Next →
              </Button>
            </div>
          )}
        </>
      )}

      <Dialog open={revertConfirmOpen} onOpenChange={(o) => { if (!reverting) setRevertConfirmOpen(o); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Revert selected articles</DialogTitle></DialogHeader>
          <p className="m-0 text-[13px] text-slate-600">
            Move {selectedIds.size} selected article{selectedIds.size !== 1 ? 's' : ''} back to pending? They show in Fabric New Articles again.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRevertConfirmOpen(false)} disabled={reverting}>Cancel</Button>
            <Button onClick={handleRevertSelected} disabled={reverting}>
              {reverting ? 'Reverting…' : `Revert ${selectedIds.size}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
