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
import { clearArticleDrafts } from '../components/cardDrafts';
import { ArticleSpecCard, ArticleSpecRow } from '@/shared/components/articles/ArticleSpecCard';
import { ArticleCardGrid, ARTICLE_CARD_GRID_CLASS, GroupByControl, useArticleGroupBy, useArticleView, ViewControl } from '@/shared/components/articles/ArticleCardGrid';
import { DatePresetFilter, DivisionTabs, divisionOption, ResetFiltersButton, SapSyncChips } from '@/shared/components/articles/ArticleFilters';
import { ArticleListHeader } from '@/shared/components/articles/ArticleListHeader';
import { APP_CONFIG } from '../../../constants/app/config';
import { cannotApproveType } from '../../../shared/utils/articleTypeAccess';
import { SIMPLIFIED_HIERARCHY } from '../../extraction/components/SimplifiedCategorySelector';
import { getMcCodeByMajorCategory, MAJOR_CATEGORY_ALLOWED_VALUES } from '../../../data/majorCategoryMcCodeMap';
import { exportToExcel } from '../../../shared/utils/export/extractionExport';
import { formatDivisionLabel } from '../../../shared/utils/ui/formatters';
import type { DetailFilters, DetailNavigationState } from './ArticleDetailPage';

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

// creator_user / modify_user JSON ([{name, email}]) → "Name (email), Name (email)" for Excel.
const formatEditors = (v: unknown): string =>
  Array.isArray(v)
    ? v.map((e: any) => (e?.name ? `${e.name} (${e?.email ?? ''})` : String(e?.email ?? ''))).filter(Boolean).join(', ')
    : '';

export const SIMPLE_APPROVER_EXPORT_HEADERS = [
    'Article Number', 'Division', 'Sub Division', 'Major Category', 'MC Code', 'Status',
    'Vendor Name', 'Vendor Code', 'Design Number', 'PPT Number', 'Article Description',
    'Reference Article Number', 'Reference Article Description',
    'Body Article Number', 'Fabric Article Number',
    'Season', 'HSN Tax Code',
    'Year', 'Article Type',
    'Rate', 'MRP',
    'M_FAB_MAIN_MVGR_1', 'M_FAB_MAIN_MVGR_2', 'M_WEAVE_01', 'M_WEAVE_02', 'M_YARN',
    'M_COMPOSITION', 'M_COUNT', 'M_CONSTRUCTION', 'M_LYCRA', 'M_FINISH', 'M_GSM',
    'M_OUNZ', 'M_WIDTH', 'M_FAB_DIV', 'M_FAB_VDR', 'SHADE', 'WEIGHT',
    'M_BODY_STYLE', 'M_COLLAR_TYPE', 'M_COLLAR_STYLE', 'M_NECK_TYPE', 'M_NECK_STYLE',
    'M_PLACKET', 'M_BLT_TYPE', 'M_BLT_STYLE', 'M_SLEEVES_MAIN_STYLE', 'M_SLEEVE_FOLD',
    'M_BTM_FOLD', 'M_NO_OF_POCKET', 'M_POCKET', 'M_EXTRA_POCKET', 'M_FIT', 'M_LENGTH',
    'M_DC_STYLE', 'M_DC_SHAPE', 'M_BTN_TYPE', 'M_BTN_CLR', 'M_ZIP_TYPE', 'M_ZIP_COL',
    'M_PATCH_STYLE', 'M_PATCHE_TYPE', 'M_HTRF_TYPE', 'M_HTRF_STYLE',
    'M_PRINT_TYPE', 'M_PRINT_STYLE', 'M_PRINT_PLACEMENT', 'M_EMB_TYPE',
    'M_EMBROIDERY_STYLE', 'M_EMB_PLACEMENT', 'M_WASH',
    'M_IMP_ATBT', 'M_AGE_GROUP', 'ARTICLE FASHION TYPE', 'SEGMENT',
    'Extracted By', 'Created Date',
] as const;

const VARIANT_EXTRA_HEADERS = ['Row Type', 'Parent Article Number', 'Variant Size', 'Variant Color', 'SAP Article ID'] as const;

function mapVariantExportRow(row: any): Record<string, string | number | undefined> {
  const rawDate = row.approvedAt ? new Date(row.approvedAt) : null;
  const formattedDate = rawDate && !Number.isNaN(rawDate.getTime()) ? rawDate.toLocaleDateString('en-GB') : '';
  return {
    'Article Number': row.articleNumber || '',
    Division: row.division || '',
    'Sub Division': row.subDivision || '',
    'Major Category': row.majorCategory || '',
    'MC Code': row.mcCode || '',
    Status: row.approvalStatus || '',
    'Vendor Name': row.vendorName || '',
    'Vendor Code': row.vendorCode || '',
    'Design Number': row.designNumber || '',
    'PPT Number': row.pptNumber || '',
    'Article Description': row.articleDescription || '',
    'Reference Article Number': row.referenceArticleNumber || '',
    'Reference Article Description': row.referenceArticleDescription || '',
    'Body Article Number': row.bodyArticle || '',
    'Fabric Article Number': row.fabricArticleNumber || '',
    Season: row.season || '',
    'HSN Tax Code': row.hsnTaxCode || '',
    Year: row.year || '',
    Rate: row.rate == null ? undefined : Number(row.rate),
    MRP: row.mrp == null ? undefined : Number(row.mrp),
    M_FAB_MAIN_MVGR_1: row.mainMvgr || '',
    M_FAB_MAIN_MVGR_2: row.fabricMainMvgr || '',
    M_WEAVE_01: row.weave || '',
    M_WEAVE_02: row.mFab2 || '',
    M_YARN: row.yarn1 || '',
    M_COMPOSITION: row.composition || '',
    M_COUNT: row.fCount || '',
    M_CONSTRUCTION: row.fConstruction || '',
    M_LYCRA: row.lycra || '',
    M_FINISH: row.finish || '',
    M_GSM: row.gsm || '',
    M_OUNZ: row.fOunce || '',
    M_WIDTH: row.fWidth || '',
    M_FAB_DIV: row.fabDiv || '',
    M_FAB_VDR: row.fabVdr || '',
    SHADE: row.shade || '',
    WEIGHT: row.weight || '',
    M_BODY_STYLE: row.pattern || '',
    M_COLLAR_TYPE: row.collar || '',
    M_COLLAR_STYLE: row.collarStyle || '',
    M_NECK_TYPE: row.neck || '',
    M_NECK_STYLE: row.neckDetails || '',
    M_PLACKET: row.placket || '',
    M_BLT_TYPE: row.fatherBelt || '',
    M_BLT_STYLE: row.childBelt || '',
    M_SLEEVES_MAIN_STYLE: row.sleeve || '',
    M_SLEEVE_FOLD: row.sleeveFold || '',
    M_BTM_FOLD: row.bottomFold || '',
    M_NO_OF_POCKET: row.noOfPocket || '',
    M_POCKET: row.pocketType || '',
    M_EXTRA_POCKET: row.extraPocket || '',
    M_FIT: row.fit || '',
    M_LENGTH: row.length || '',
    M_DC_STYLE: row.drawcord || '',
    M_DC_SHAPE: row.dcShape || '',
    M_BTN_TYPE: row.button || '',
    M_BTN_CLR: row.btnColour || '',
    M_ZIP_TYPE: row.zipper || '',
    M_ZIP_COL: row.zipColour || '',
    M_PATCH_STYLE: row.patchesType || '',
    M_PATCHE_TYPE: row.patches || '',
    M_HTRF_TYPE: row.htrfType || '',
    M_HTRF_STYLE: row.htrfStyle || '',
    M_PRINT_TYPE: row.printType || '',
    M_PRINT_STYLE: row.printStyle || '',
    M_PRINT_PLACEMENT: row.printPlacement || '',
    M_EMB_TYPE: row.embroidery || '',
    M_EMBROIDERY_STYLE: row.embroideryType || '',
    M_EMB_PLACEMENT: row.embPlacement || '',
    M_WASH: row.wash || '',
    M_IMP_ATBT: row.impAtrbt2 || '',
    M_AGE_GROUP: row.ageGroup || '',
    'ARTICLE FASHION TYPE': row.articleFashionType || '',
    SEGMENT: row.segment || '',
    'Extracted By': row.userName || '',
    'Created Date': formattedDate,
    'Approved By Name': row.approver?.name || '',
    'Approved By Email': row.approver?.email || '',
    'Row Type': row._rowType || '',
    'Parent Article Number': row._parentArticleNumber || '',
    'Variant Size': row.variantSize || '',
    'Variant Color': row.variantColor || '',
    'SAP Article ID': row.sapArticleId || '',
  };
}

const PAGE_SIZE = 50;

interface ApproverDashboardProps {
  pathType?: 'old' | 'new' | 'rejected' | 'created';
  baseRoute?: string;
  presentationsType?: string;
}

export default function ApproverDashboard({ pathType, baseRoute = '/approver', presentationsType = 'FG Article' }: ApproverDashboardProps = {}) {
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
    searchParams.get(key) ?? restoredFilters?.[key] ?? fallback;

  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [searchText, setSearchText] = useState(() => seed('search', ''));
  const [divisionFilter, setDivisionFilter] = useState<string>(() => seed('division', 'ALL'));
  const [subDivisionFilter, setSubDivisionFilter] = useState<string>(() => seed('subDivision', 'ALL'));
  const [majorCategoryFilter, setMajorCategoryFilter] = useState<string>(() => seed('majorCategory', ''));
  const [sourceFilter, setSourceFilter] = useState<string>(() => seed('source', 'ALL'));
  // SAP sync-status filter (Created tab): ALL | SYNCED | PENDING | FAILED
  const [sapSyncFilter, setSapSyncFilter] = useState<string>('ALL');
  const [dateRangeFilter, setDateRangeFilter] = useState<[Dayjs | null, Dayjs | null] | null>(() => {
    const start = searchParams.get('startDate') ?? restoredFilters?.startDate;
    const end = searchParams.get('endDate') ?? restoredFilters?.endDate;
    return start || end ? [start ? dayjs(start) : null, end ? dayjs(end) : null] : null;
  });
  const [exportingAll, setExportingAll] = useState(false);
  const [exportingWithVariants, setExportingWithVariants] = useState(false);
  const [exportingRoughCosting, setExportingRoughCosting] = useState(false);
  const [exportingPreciseCosting, setExportingPreciseCosting] = useState(false);
  const [exportingSummaryCosting, setExportingSummaryCosting] = useState(false);
  // IDs of cards checked for selective export. Scoped to the current page only:
  // cleared on every fetch (pagination / filter change) so it never holds ids
  // that aren't currently rendered.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [groupBy, setGroupBy] = useArticleGroupBy(`articleGroupBy:${baseRoute}`, searchParams.get('groupBy'));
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

  useEffect(() => {
    const str = localStorage.getItem('user');
    if (str) { try { setUser(JSON.parse(str)); } catch { /* skip */ } }
  }, []);

  useEffect(() => {
    if (pathType === 'created') setStatusFilter('APPROVED');
  }, [pathType]);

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
        const effectiveStatus =
          pathType === 'new' ? 'PENDING'
          : pathType === 'rejected' ? 'REJECTED'
          : pathType === 'created' ? 'APPROVED'
          : statusFilter;
        params.set('status', effectiveStatus);
        if (divisionFilter !== 'ALL') params.set('division', divisionFilter);
        if (subDivisionFilter !== 'ALL') params.set('subDivision', subDivisionFilter);
        if (majorCategoryFilter) params.set('majorCategory', majorCategoryFilter);
        if (sourceFilter !== 'ALL') params.set('source', sourceFilter);
        if (sapSyncFilter !== 'ALL') params.set('sapSyncStatus', sapSyncFilter);
        if (searchText) params.set('search', searchText);
        if (dateRangeFilter?.[0]) params.set('startDate', dateRangeFilter[0].startOf('day').toISOString());
        if (dateRangeFilter?.[1]) params.set('endDate', dateRangeFilter[1].endOf('day').toISOString());
        if (pathType) params.set('pathType', pathType);
        params.set('presentationsType', presentationsType);
        if (groupBy !== 'none') params.set('groupBy', groupBy);

        const response = await fetch(`${APP_CONFIG.api.baseURL}/approver/items?${params}`, {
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
    [statusFilter, divisionFilter, subDivisionFilter, majorCategoryFilter, sourceFilter, sapSyncFilter, searchText, dateRangeFilter, pathType, groupBy],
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
      setOrDel('source', sourceFilter !== 'ALL' ? sourceFilter : '');
      setOrDel('startDate', dateRangeFilter?.[0]?.toISOString());
      setOrDel('endDate', dateRangeFilter?.[1]?.toISOString());
      setOrDel('groupBy', groupBy !== 'none' ? groupBy : '');
      return p;
    }, { replace: true });
  // setSearchParams is stable; these drive the sync
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentPage, searchText, divisionFilter, subDivisionFilter, majorCategoryFilter, sourceFilter, dateRangeFilter, groupBy]);

  // ─── Export ──────────────────────────────────────────────────────────────────

  const buildApproverExportData = useCallback((rows: ApproverItem[]) => {
    // The "Created Date" column must use the SAME field the backend filters on for
    // this tab — approvedAt (when the article was approved) on the Created tab, createdAt
    // (extraction date) everywhere else — so an export only contains the filtered range.
    const dateSource: 'createdAt' | 'approvedAt' = pathType === 'created' ? 'approvedAt' : 'createdAt';
    return rows.map((row) => {
      const rawDate = (row as any)[dateSource];
      const parsedDate = rawDate ? new Date(rawDate) : null;
      const formattedDate = parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate.toLocaleDateString('en-GB') : '';
      return {
        'Article Number': row.articleNumber || '', Division: row.division || '',
        'Sub Division': row.subDivision || '', 'Major Category': row.majorCategory || '',
        'MC Code': row.mcCode || '', Status: row.approvalStatus || '',
        'Vendor Name': row.vendorName || '', 'Vendor Code': row.vendorCode || '',
        'Design Number': row.designNumber || '', 'PPT Number': row.pptNumber || '',
        'Article Description': row.articleDescription || '',
        'Reference Article Number': row.referenceArticleNumber || '',
        'Reference Article Description': row.referenceArticleDescription || '',
        'Body Article Number': row.bodyArticle || '',
        'Fabric Article Number': row.fabricArticleNumber || '',
        Season: row.season || '', 'HSN Tax Code': row.hsnTaxCode || '',
        Year: row.year || '',
        Rate: row.rate == null ? undefined : Number(row.rate),
        MRP: row.mrp == null ? undefined : Number(row.mrp),
        M_FAB_MAIN_MVGR_1: row.mainMvgr || '', M_FAB_MAIN_MVGR_2: row.fabricMainMvgr || '',
        M_WEAVE_01: row.weave || '', M_WEAVE_02: row.mFab2 || '', M_YARN: row.yarn1 || '',
        M_COMPOSITION: row.composition || '', M_COUNT: row.fCount || '',
        M_CONSTRUCTION: row.fConstruction || '', M_LYCRA: row.lycra || '',
        M_FINISH: row.finish || '', M_GSM: row.gsm || '', M_OUNZ: row.fOunce || '',
        M_WIDTH: row.fWidth || '', M_FAB_DIV: row.fabDiv || '', M_FAB_VDR: (row as any).fabVdr || '',
        SHADE: row.shade || '', WEIGHT: row.weight || '',
        M_BODY_STYLE: row.pattern || '', M_COLLAR_TYPE: row.collar || '',
        M_COLLAR_STYLE: row.collarStyle || '', M_NECK_TYPE: row.neck || '',
        M_NECK_STYLE: row.neckDetails || '', M_PLACKET: row.placket || '',
        M_BLT_TYPE: row.fatherBelt || '', M_BLT_STYLE: row.childBelt || '',
        M_SLEEVES_MAIN_STYLE: row.sleeve || '', M_SLEEVE_FOLD: row.sleeveFold || '',
        M_BTM_FOLD: row.bottomFold || '', M_NO_OF_POCKET: row.noOfPocket || '',
        M_POCKET: row.pocketType || '', M_EXTRA_POCKET: row.extraPocket || '',
        M_FIT: row.fit || '', M_LENGTH: row.length || '',
        M_DC_STYLE: row.drawcord || '', M_DC_SHAPE: row.dcShape || '',
        M_BTN_TYPE: row.button || '', M_BTN_CLR: row.btnColour || '',
        M_ZIP_TYPE: row.zipper || '', M_ZIP_COL: row.zipColour || '',
        M_PATCH_STYLE: row.patchesType || '', M_PATCHE_TYPE: row.patches || '',
        M_HTRF_TYPE: row.htrfType || '', M_HTRF_STYLE: row.htrfStyle || '',
        M_PRINT_TYPE: row.printType || '', M_PRINT_STYLE: row.printStyle || '',
        M_PRINT_PLACEMENT: row.printPlacement || '', M_EMB_TYPE: row.embroidery || '',
        M_EMBROIDERY_STYLE: row.embroideryType || '', M_EMB_PLACEMENT: row.embPlacement || '',
        M_WASH: row.wash || '', M_IMP_ATBT: row.impAtrbt2 || '',
        M_AGE_GROUP: row.ageGroup || '', 'ARTICLE FASHION TYPE': row.articleFashionType || '',
        SEGMENT: row.segment || '', 'Extracted By': row.userName || '',
        'Created Date': formattedDate,
        // Created Articles tab only: who approved the article + who edited it
        // on the New page (creator_user) and the Created page (modify_user)
        ...(pathType === 'created' ? {
          'Approved By Name': row.approver?.name || '',
          'Approved By Email': row.approver?.email || '',
          creator_user: formatEditors((row as any).creatorUser),
          modify_user: formatEditors((row as any).modifyUser),
        } : {}),
      } as Record<string, string | number | undefined>;
    });
  }, [pathType]);

  // Created tab appends the two approver columns; every other tab uses the base set.
  const exportHeaders = useMemo(
    () => pathType === 'created'
      ? [...SIMPLE_APPROVER_EXPORT_HEADERS, 'Approved By Name', 'Approved By Email', 'creator_user', 'modify_user']
      : [...SIMPLE_APPROVER_EXPORT_HEADERS],
    [pathType],
  );

  const handleExportAll = useCallback(async () => {
    setExportingAll(true);
    const loadingId = message.loading('Fetching all records for export…');
    try {
      const token = localStorage.getItem('authToken');
      const params = new URLSearchParams();
      const effectiveStatus =
        pathType === 'new' ? 'PENDING' : pathType === 'rejected' ? 'REJECTED'
        : pathType === 'created' ? 'APPROVED' : statusFilter;
      params.set('status', effectiveStatus);
      if (divisionFilter !== 'ALL') params.set('division', divisionFilter);
      if (subDivisionFilter !== 'ALL') params.set('subDivision', subDivisionFilter);
      if (majorCategoryFilter) params.set('majorCategory', majorCategoryFilter);
      if (sourceFilter !== 'ALL') params.set('source', sourceFilter);
      if (searchText) params.set('search', searchText);
      if (dateRangeFilter?.[0]) params.set('startDate', dateRangeFilter[0].startOf('day').toISOString());
      if (dateRangeFilter?.[1]) params.set('endDate', dateRangeFilter[1].endOf('day').toISOString());
      if (pathType) params.set('pathType', pathType);
      params.set('presentationsType', 'FG Article');

      const response = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/export-all?${params}`, {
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
      const fileName =
        pathType === 'old' ? 'Old Articles' : pathType === 'new' ? 'New Articles'
        : pathType === 'rejected' ? 'Rejected Articles' : 'Articles';
      const divLabel = divisionFilter !== 'ALL' ? ` - ${divisionFilter}` : '';
      await exportToExcel(exportData, exportHeaders, [], `${fileName}${divLabel}`);
      message.dismiss(loadingId);
      message.success(`Exported ${allRows.length} records`);
    } catch {
      message.dismiss(loadingId);
      message.error('Export failed. Please try again.');
    } finally {
      setExportingAll(false);
    }
  }, [statusFilter, divisionFilter, subDivisionFilter, majorCategoryFilter, sourceFilter, searchText, dateRangeFilter, pathType, buildApproverExportData, exportHeaders]);

  // ─── Export with variants (Created tab only) ──────────────────────────────────

  const handleExportWithVariants = useCallback(async () => {
    setExportingWithVariants(true);
    const loadingId = message.loading('Fetching articles with variants…');
    try {
      const token = localStorage.getItem('authToken');
      const params = new URLSearchParams();
      params.set('status', 'APPROVED');
      if (divisionFilter !== 'ALL') params.set('division', divisionFilter);
      if (subDivisionFilter !== 'ALL') params.set('subDivision', subDivisionFilter);
      if (majorCategoryFilter) params.set('majorCategory', majorCategoryFilter);
      if (sourceFilter !== 'ALL') params.set('source', sourceFilter);
      if (searchText) params.set('search', searchText);
      if (dateRangeFilter?.[0]) params.set('startDate', dateRangeFilter[0].startOf('day').toISOString());
      if (dateRangeFilter?.[1]) params.set('endDate', dateRangeFilter[1].endOf('day').toISOString());
      params.set('pathType', 'created');
      params.set('presentationsType', 'FG Article');
      // Selected cards → export only those articles (with their variants).
      if (selectedIds.size > 0) params.set('ids', [...selectedIds].join(','));

      const response = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/export-all-with-variants?${params}`, {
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

      const variantHeaders = [...exportHeaders, ...VARIANT_EXTRA_HEADERS];
      const exportData = allRows.map(mapVariantExportRow);

      const divLabel = divisionFilter !== 'ALL' ? ` - ${divisionFilter}` : '';
      await exportToExcel(exportData, variantHeaders, [], `Created Articles - Variants${divLabel}`);
      message.dismiss(loadingId);
      message.success(`Exported ${allRows.length} rows`);
    } catch {
      message.dismiss(loadingId);
      message.error('Export failed. Please try again.');
    } finally {
      setExportingWithVariants(false);
    }
  }, [divisionFilter, subDivisionFilter, majorCategoryFilter, sourceFilter, searchText, dateRangeFilter, exportHeaders, selectedIds]);

  const handleRoughCostingExport = useCallback(async () => {
    setExportingRoughCosting(true);
    const loadingId = message.loading('Generating Rough Costing report…');
    try {
      const token = localStorage.getItem('authToken');
      const params = new URLSearchParams();
      params.set('pathType', 'created');
      if (divisionFilter !== 'ALL') params.set('division', divisionFilter);
      if (subDivisionFilter !== 'ALL') params.set('subDivision', subDivisionFilter);
      if (majorCategoryFilter) params.set('majorCategory', majorCategoryFilter);
      if (searchText) params.set('search', searchText);
      if (dateRangeFilter?.[0]) params.set('startDate', dateRangeFilter[0].startOf('day').toISOString());
      if (dateRangeFilter?.[1]) params.set('endDate', dateRangeFilter[1].endOf('day').toISOString());
      // Selected cards → export only those articles.
      if (selectedIds.size > 0) params.set('ids', [...selectedIds].join(','));

      const response = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/rough-costing-export?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error('Export failed');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Rough_Costing_${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      message.dismiss(loadingId);
      message.success('Rough Costing report downloaded');
    } catch {
      message.dismiss(loadingId);
      message.error('Failed to generate Rough Costing report. Please try again.');
    } finally {
      setExportingRoughCosting(false);
    }
  }, [divisionFilter, subDivisionFilter, majorCategoryFilter, searchText, dateRangeFilter, selectedIds]);

  const handlePreciseCostingExport = useCallback(async () => {
    setExportingPreciseCosting(true);
    const loadingId = message.loading('Generating Precise Costing report…');
    try {
      const token = localStorage.getItem('authToken');
      const params = new URLSearchParams();
      params.set('pathType', 'created');
      if (divisionFilter !== 'ALL') params.set('division', divisionFilter);
      if (subDivisionFilter !== 'ALL') params.set('subDivision', subDivisionFilter);
      if (majorCategoryFilter) params.set('majorCategory', majorCategoryFilter);
      if (searchText) params.set('search', searchText);
      if (dateRangeFilter?.[0]) params.set('startDate', dateRangeFilter[0].startOf('day').toISOString());
      if (dateRangeFilter?.[1]) params.set('endDate', dateRangeFilter[1].endOf('day').toISOString());
      // Selected cards → export only those articles.
      if (selectedIds.size > 0) params.set('ids', [...selectedIds].join(','));

      const response = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/precise-costing-export?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error('Export failed');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Precise_Costing_${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      message.dismiss(loadingId);
      message.success('Precise Costing report downloaded');
    } catch {
      message.dismiss(loadingId);
      message.error('Failed to generate Precise Costing report. Please try again.');
    } finally {
      setExportingPreciseCosting(false);
    }
  }, [divisionFilter, subDivisionFilter, majorCategoryFilter, searchText, dateRangeFilter, selectedIds]);

  const handleSummaryCostingExport = useCallback(async () => {
    setExportingSummaryCosting(true);
    const loadingId = message.loading('Generating Summary Costing report…');
    try {
      const token = localStorage.getItem('authToken');
      const params = new URLSearchParams();
      params.set('pathType', 'created');
      if (divisionFilter !== 'ALL') params.set('division', divisionFilter);
      if (subDivisionFilter !== 'ALL') params.set('subDivision', subDivisionFilter);
      if (majorCategoryFilter) params.set('majorCategory', majorCategoryFilter);
      if (searchText) params.set('search', searchText);
      if (dateRangeFilter?.[0]) params.set('startDate', dateRangeFilter[0].startOf('day').toISOString());
      if (dateRangeFilter?.[1]) params.set('endDate', dateRangeFilter[1].endOf('day').toISOString());
      // Selected cards → export only those articles.
      if (selectedIds.size > 0) params.set('ids', [...selectedIds].join(','));

      const response = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/summary-costing-export?${params}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error('Export failed');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Summary_Costing_${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      message.dismiss(loadingId);
      message.success('Summary Costing report downloaded');
    } catch {
      message.dismiss(loadingId);
      message.error('Failed to generate Summary Costing report. Please try again.');
    } finally {
      setExportingSummaryCosting(false);
    }
  }, [divisionFilter, subDivisionFilter, majorCategoryFilter, searchText, dateRangeFilter, selectedIds]);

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
    || sourceFilter !== 'ALL'
    || (pathType !== 'created' && statusFilter !== 'ALL')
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
    setSourceFilter('ALL');
    if (pathType !== 'created') setStatusFilter('ALL');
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

  // ─── Reject selected (New articles) ──────────────────────────────────────────
  const [rejectConfirmOpen, setRejectConfirmOpen] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const handleRejectSelected = useCallback(async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setRejecting(true);
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ ids }),
      });
      const data = await r.json().catch(() => null);
      if (!r.ok) throw new Error(data?.error || 'Rejection failed');
      message.success(`Rejected ${data?.count ?? ids.length} article${ids.length !== 1 ? 's' : ''}`);
      clearArticleDrafts(ids);
      setRejectConfirmOpen(false);
      fetchItems(currentPage); // also clears the selection
    } catch (e) {
      message.error(e instanceof Error ? e.message : 'Rejection failed');
    } finally {
      setRejecting(false);
    }
  }, [selectedIds, fetchItems, currentPage]);

  // ─── Revert selected (Rejected articles, ADMIN) ─────────────────────────────
  const canRevert = pathType === 'rejected' && user?.role === 'ADMIN';
  const [revertConfirmOpen, setRevertConfirmOpen] = useState(false);
  const [reverting, setReverting] = useState(false);
  const handleRevertSelected = useCallback(async () => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setReverting(true);
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/revert`, {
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

  const handleExportSelected = useCallback(async () => {
    const rows = items.filter((i) => selectedIds.has(i.id));
    if (rows.length === 0) {
      message.warning('No cards selected');
      return;
    }

    // Created tab: fetch and include variants for each selected article
    if (pathType === 'created') {
      const loadingId = message.loading('Fetching variants for selected articles…');
      try {
        const token = localStorage.getItem('authToken');
        const params = new URLSearchParams();
        params.set('pathType', 'created');
        params.set('presentationsType', presentationsType);
        params.set('status', 'APPROVED');
        params.set('ids', rows.map((r) => r.id).join(','));

        const response = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/export-all-with-variants?${params}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!response.ok) throw new Error('Export failed');
        const result = await response.json();
        const allRows: any[] = result.data || [];
        if (allRows.length === 0) {
          message.dismiss(loadingId);
          message.warning('No data found for selected articles');
          return;
        }

        const variantHeaders = [...exportHeaders, ...VARIANT_EXTRA_HEADERS];
        const divLabel = divisionFilter !== 'ALL' ? ` - ${divisionFilter}` : '';
        await exportToExcel(allRows.map(mapVariantExportRow), variantHeaders, [], `Created Articles${divLabel} - Selected`);
        message.dismiss(loadingId);
        message.success(`Exported ${allRows.length} rows (${rows.length} articles)`);
      } catch {
        message.dismiss(loadingId);
        message.error('Export failed. Please try again.');
      }
      return;
    }

    // All other tabs: export generics only (existing behaviour)
    const exportData = buildApproverExportData(rows);
    const fileName =
      pathType === 'old' ? 'Old Articles' : pathType === 'new' ? 'New Articles'
      : pathType === 'rejected' ? 'Rejected Articles' : 'Articles';
    const divLabel = divisionFilter !== 'ALL' ? ` - ${divisionFilter}` : '';
    await exportToExcel(exportData, exportHeaders, [], `${fileName}${divLabel} - Selected`);
    message.success(`Exported ${rows.length} selected records`);
  }, [items, selectedIds, buildApproverExportData, pathType, divisionFilter, exportHeaders]);

  // ─── Card click ───────────────────────────────────────────────────────────────

  // Keep the ref pointed at the latest values every render (cheap, render-safe).
  cardClickDataRef.current = {
    items, currentPage, totalCount, statusFilter, divisionFilter, subDivisionFilter,
    majorCategoryFilter, sourceFilter, searchText, dateRangeFilter, pathType, baseRoute,
  };

  // Stable handler (deps: [navigate]) so memoized ArticleCards never re-render
  // just because this callback's identity changed.
  const handleCardClick = useCallback((item: ApproverItem, index: number) => {
    const d = cardClickDataRef.current;
    const effectiveStatus =
      d.pathType === 'new' ? 'PENDING' : d.pathType === 'rejected' ? 'REJECTED'
      : d.pathType === 'created' ? 'APPROVED' : d.statusFilter;
    const filters: DetailFilters = {
      status: effectiveStatus,
      division: d.divisionFilter,
      subDivision: d.subDivisionFilter,
      majorCategory: d.majorCategoryFilter,
      source: d.sourceFilter,
      search: d.searchText,
      startDate: d.dateRangeFilter?.[0]?.toISOString(),
      endDate: d.dateRangeFilter?.[1]?.toISOString(),
      pathType: d.pathType,
    };
    const basePath =
      d.pathType === 'old' ? `${d.baseRoute}/old-articles`
      : d.pathType === 'rejected' ? `${d.baseRoute}/rejected`
      : d.pathType === 'created' ? `${d.baseRoute}/created`
      : d.baseRoute;
    const state: DetailNavigationState = {
      items: d.items, currentIndex: index, currentPage: d.currentPage,
      totalCount: d.totalCount, pathType: d.pathType, filters,
      listPage: d.currentPage,
    };
    navigate(`${basePath}/${item.id}`, { state });
  }, [navigate]);

  // ─── Render ───────────────────────────────────────────────────────────────────

  const pageTitle =
    pathType === 'old' ? 'Old Articles'
      : pathType === 'new' ? 'New Articles'
      : pathType === 'rejected' ? 'Rejected Articles'
      : pathType === 'created' ? 'Created Articles'
      : 'Approver Dashboard';

  return (
    <div className="flex flex-col">
      {/* Sticky top bar */}
      <div className="sticky top-0 z-30 mb-2 -mx-1 px-1 pt-1">
        <div className="overflow-hidden rounded-xl border border-white/60 bg-white/85 shadow-[var(--shadow-md)] backdrop-blur">
          {/* Header (design "Option C · two rows") — shared with the other article dashboards */}
          <ArticleListHeader
            title={pageTitle}
            scope={user?.division ? [formatDivisionLabel(user.division), user.subDivision].filter(Boolean).join(' · ') : null}
            totalCount={totalCount}
            divisionTabs={
              (showDivisionFilter || isUnscoped) ? (
                <DivisionTabs
                  value={divisionFilter}
                  onChange={(v) => { setDivisionFilter(v); setSubDivisionFilter('ALL'); }}
                  options={isUnscoped ? ['MEN', 'LADIES', 'KIDS'].map(divisionOption) : userAssignedDivisions.map(divisionOption)}
                />
              ) : null
            }
            selectedCount={selectedIds.size}
            onClearSelection={() => setSelectedIds(new Set())}
            onExportSelected={handleExportSelected}
            onRejectSelected={pathType === 'new' && !cannotApproveType(user, 'FG') ? () => setRejectConfirmOpen(true) : undefined}
            rejecting={rejecting}
            onRevertSelected={canRevert ? () => setRevertConfirmOpen(true) : undefined}
            reverting={reverting}
            loading={loading}
            onRefresh={() => fetchItems(currentPage)}
            downloads={[
              { key: 'all', label: pathType === 'created' ? 'All' : `All ${totalCount.toLocaleString('en-IN')}`, onClick: handleExportAll, busy: exportingAll, show: true },
              { key: 'variants', label: 'With variants', onClick: handleExportWithVariants, busy: exportingWithVariants, show: pathType === 'created' },
              { key: 'rough', label: 'Rough costing', onClick: handleRoughCostingExport, busy: exportingRoughCosting, show: pathType === 'created' },
              { key: 'precise', label: 'Precise costing', onClick: handlePreciseCostingExport, busy: exportingPreciseCosting, show: pathType === 'created' },
              { key: 'summary', label: 'Summary costing', onClick: handleSummaryCostingExport, busy: exportingSummaryCosting, show: pathType === 'created' },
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
              {pathType !== 'rejected' && pathType !== 'created' && pathType !== 'new' && (
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                  <SelectTrigger className="!h-9 w-[130px] text-[13px] hover:border-slate-400 focus-visible:border-slate-500 focus-visible:ring-[3px] focus-visible:ring-slate-400/25 data-[state=open]:border-slate-500 data-[state=open]:ring-[3px] data-[state=open]:ring-slate-400/25"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ALL">All Statuses</SelectItem>
                    <SelectItem value="PENDING">Pending</SelectItem>
                    <SelectItem value="APPROVED">Approved</SelectItem>
                    <SelectItem value="FAILED">Failed</SelectItem>
                  </SelectContent>
                </Select>
              )}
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
                      {(['ALL'] as string[])
                        .concat(
                          isUnscoped
                            ? getSubDivisionOptions(divisionFilter === 'ALL' ? undefined : divisionFilter).length > 0
                              ? getSubDivisionOptions(divisionFilter === 'ALL' ? undefined : divisionFilter)
                              : [...SIMPLIFIED_HIERARCHY['MENS'], ...SIMPLIFIED_HIERARCHY['Ladies'], ...SIMPLIFIED_HIERARCHY['Kids']]
                            : userAssignedSubDivisions,
                        )
                        .filter((sd) => sd === 'ALL' || sd.toLowerCase().includes(subDivSearch.toLowerCase()))
                        .map((sd) => (
                          <button
                            key={sd}
                            type="button"
                            onClick={() => {
                              setSubDivisionFilter(sd);
                              setMajorCategoryFilter('');
                              setSubDivOpen(false);
                              setSubDivSearch('');
                            }}
                            className={cn(
                              'w-full px-3 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground',
                              subDivisionFilter === sd && 'bg-accent font-medium',
                            )}
                          >
                            {sd === 'ALL' ? 'All Sub-Divs' : sd}
                          </button>
                        ))}
                      {(['ALL'] as string[])
                        .concat(
                          isUnscoped
                            ? getSubDivisionOptions(divisionFilter === 'ALL' ? undefined : divisionFilter).length > 0
                              ? getSubDivisionOptions(divisionFilter === 'ALL' ? undefined : divisionFilter)
                              : [...SIMPLIFIED_HIERARCHY['MENS'], ...SIMPLIFIED_HIERARCHY['Ladies'], ...SIMPLIFIED_HIERARCHY['Kids']]
                            : userAssignedSubDivisions,
                        )
                        .filter((sd) => sd === 'ALL' || sd.toLowerCase().includes(subDivSearch.toLowerCase()))
                        .length === 0 && (
                        <div className="px-3 py-2 text-xs text-muted-foreground">No results</div>
                      )}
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
                      const div = divisionFilter === 'ALL' ? '' : divisionFilter;
                      let prefixRegex: RegExp | null = null;
                      if (div.match(/MEN/i)) prefixRegex = /^M|^MW/i;
                      else if (div.match(/LADIES|WOMEN/i)) prefixRegex = /^L|^LW/i;
                      else if (div.match(/KIDS/i)) prefixRegex = /^(K|I|J|Y|G)/i;
                      const filtered = MAJOR_CATEGORY_ALLOWED_VALUES
                        .filter((v) => !prefixRegex || v.shortForm.match(prefixRegex))
                        .filter((v) => v.shortForm.toLowerCase().includes(majCatSearch.toLowerCase()));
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
                              key={v.shortForm}
                              type="button"
                              onClick={() => { setMajorCategoryFilter(v.shortForm); setMajCatOpen(false); setMajCatSearch(''); }}
                              className={cn(
                                'w-full px-3 py-1.5 text-left text-xs hover:bg-accent hover:text-accent-foreground',
                                majorCategoryFilter === v.shortForm && 'bg-accent font-medium',
                              )}
                            >
                              {v.shortForm}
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
              <Select value={sourceFilter} onValueChange={setSourceFilter}>
                <SelectTrigger className="!h-9 w-[110px] text-[13px] hover:border-slate-400 focus-visible:border-slate-500 focus-visible:ring-[3px] focus-visible:ring-slate-400/25 data-[state=open]:border-slate-500 data-[state=open]:ring-[3px] data-[state=open]:ring-slate-400/25"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="ALL">All Sources</SelectItem>
                  <SelectItem value="SRM">SRM</SelectItem>
                  <SelectItem value="WATCHER">Watcher</SelectItem>
                  <SelectItem value="USER">User</SelectItem>
                </SelectContent>
              </Select>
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

      <Dialog open={rejectConfirmOpen} onOpenChange={(o) => { if (!rejecting) setRejectConfirmOpen(o); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Reject selected articles</DialogTitle></DialogHeader>
          <p className="m-0 text-[13px] text-slate-600">
            Reject {selectedIds.size} selected article{selectedIds.size !== 1 ? 's' : ''}? They move to Rejected, along with their variants.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectConfirmOpen(false)} disabled={rejecting}>Cancel</Button>
            <Button variant="destructive" onClick={handleRejectSelected} disabled={rejecting}>
              {rejecting ? 'Rejecting…' : `Reject ${selectedIds.size}`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={revertConfirmOpen} onOpenChange={(o) => { if (!reverting) setRevertConfirmOpen(o); }}>
        <DialogContent className="max-w-md">
          <DialogHeader><DialogTitle>Revert selected articles</DialogTitle></DialogHeader>
          <p className="m-0 text-[13px] text-slate-600">
            Move {selectedIds.size} selected article{selectedIds.size !== 1 ? 's' : ''} back to pending? They show in New Articles again, along with their rejected variants.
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
