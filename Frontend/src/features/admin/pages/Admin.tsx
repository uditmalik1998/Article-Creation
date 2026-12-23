import { useEffect, useState, useCallback, useRef } from 'react';
import { JumpNav, MasterDataCard, MasterGroup, PipelineRow, SectionHeading, SLATE_PRIMARY_BTN } from '../components/DashboardParts';
import { useNavigate } from 'react-router-dom';
import { WeaveWiseMcSection } from '../components/WeaveWiseMcSection';
import dayjs, { type Dayjs } from 'dayjs';
import {
  CheckCircle2,
  RotateCw,
  DollarSign,
  ImageIcon,
  Eye,
  FileText,
  RefreshCw,
  Search,
  Inbox,
  Download,
  ClipboardList,
  History,
} from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  DataTable,
  DatePicker,
  Descriptions,
  Empty,
  Input,
  Popconfirm,
  Progress,
  Spinner,
  Statistic,
  type DataTableColumn,
} from '@/shared/components/ui-tw';
import { message } from '@/lib/message';
import { BackendApiService } from '../../../services/api/backendApi';
import { APP_CONFIG } from '../../../constants/app/config';
import { downloadFgFabricMapping, getFgFabricMapping } from '../../../services/adminApi';

const api = new BackendApiService();

interface VendorSyncResult {
  upserted: number;
  pages: number;
  durationMs: number;
  startedAt: string;
  error?: string;
}
interface VendorMasterStatus {
  count: number;
  lastSyncedAt: string | null;
  inProgress?: boolean;
  lastResult?: VendorSyncResult | null;
}

interface SnowflakeSyncRun {
  status: string; // OK | OK_COUNT_DIFF | FAIL
  runStarted: string | null;
  runFinished: string | null;
  changedRows: number | null;
  deletedRows: number | null;
  supabaseApproved: number | null;
  snowflakeRows: number | null;
  message: string | null;
  triggeredBy: string | null;
  source: string | null;
}
interface SnowflakeSyncStatus {
  configured: boolean;
  inProgress: boolean;
  lastRun: SnowflakeSyncRun | null;
  lastOk: SnowflakeSyncRun | null;
}

interface MajCatGridMeta {
  uploadedAt?: string;
  fileName?: string;
  totalRows?: number;
  skippedRows?: number;
  inactiveSkipped?: number;
  categoriesCount?: number;
  attributesCount?: number;
  totalValues?: number;
}

interface MandatoryGridMeta {
  uploadedAt?: string;
  fileName?: string;
  totalRows?: number;
  skippedRows?: number;
  categoriesCount?: number;
  attributesCount?: number;
  activeMappings?: number;
  totalMappings?: number;
  totalValues?: number;
}

interface SizeMasterMeta {
  uploadedAt?: string;
  fileName?: string;
  total?: number;
  active?: number;
  categories?: number;
  skipped?: number;
}

interface SetMcMasterMeta {
  uploadedAt?: string;
  fileName?: string;
  total?: number;
  sets?: number;
  activeSets?: number;
  parts?: number;
  missingHsn?: number;
}

interface GmSizeMasterMeta {
  uploadedAt?: string;
  fileName?: string;
  total?: number;
  categories?: number;
  divisions?: number;
}

interface ColorMasterMeta {
  uploadedAt?: string;
  fileName?: string;
  total?: number;
  fathers?: number;
  codes?: number;
  skipped?: number;
}

interface FabricArticleDataMeta {
  uploadedAt?: string;
  fileName?: string;
  total?: number;
  synced?: number;
  pending?: number;
  skipped?: number;
}

interface FabricArticleMasterMeta {
  uploadedAt?: string;
  fileName?: string;
  total?: number;
  categories?: number;
  skipped?: number;
  duplicates?: number;
}

interface FabricGridMeta {
  uploadedAt?: string;
  fileName?: string;
  total?: number;
  characteristics?: number;
  skipped?: number;
}

interface BodyArticleDataMeta {
  uploadedAt?: string;
  fileName?: string;
  total?: number;
  bodyArticles?: number;
  inserted?: number;
  updated?: number;
  skipped?: number;
  truncated?: number;
}

interface BroaderMenuMeta {
  uploadedAt?: string;
  fileName?: string;
  sheet?: string;
  total?: number;
  majCats?: number;
  subCats?: number;
  active?: number;
  lastUpload?: string;
  inserted?: number;
  updated?: number;
  skipped?: number;
  truncated?: number;
  duplicates?: number;
  unmappedValues?: number;
  missingColumns?: string[];
}

interface BasicAccessoriesMeta {
  total?: number;
  categories?: number;
  components?: number;
  withCost?: number;
  updated?: number;
  skipped?: number;
  lastUpdated?: string;
}

interface CmpCostMasterMeta {
  total?: number;
  categories?: number;
  skipped?: number;
  lastUpdated?: string;
}

interface BasicTrimMasterMeta {
  total?: number;
  attributes?: number;
  skipped?: number;
  lastUpdated?: string;
}

interface MvgrMappingMeta {
  total?: number;
  mvgr1Count?: number;
  skipped?: number;
  lastUpdated?: string;
}

interface SegmentMasterMeta {
  total?: number;
  categories?: number;
  skipped?: number;
  lastUpdated?: string;
}

interface GmGridMeta {
  uploadedAt?: string;
  fileName?: string;
  totalRows?: number;
  skippedRows?: number;
  categoriesCount?: number;
  familyCodesCount?: number;
  totalValues?: number;
}

interface GmMctMeta {
  uploadedAt?: string;
  fileName?: string;
  totalRows?: number;
  skippedRows?: number;
  categoriesCount?: number;
  familyCodesCount?: number;
}

/** Master-data upload cards on this page (Attributes 7, GM 3, Fabric & body 6, Precise 3, Costs and Broader Menu 3). */
const MASTER_DATA_COUNT = 23;

interface PipelineStatusData {
  PENDING: number;
  PROCESSING: number;
  COMPLETED: number;
  FAILED: number;
  PERM_FAILED: number;
  total: number;
}

interface TestApiResult {
  // date-mode fields
  after_date?: string;
  total_from_api?: number;
  date_filtered?: number;
  matched?: number;
  // ppt-mode fields
  ppt_no?: string;
  // shared
  inserted: number;
  skipped: number;
  errors: number;
  message?: string;
}

const RAW_ARTICLES_MIN_DATE = dayjs('2026-05-27');

// Rows per API call for the Detailed Image Expenses table.
const DETAILED_CHUNK = 250;

export default function Admin() {
  const navigate = useNavigate();
  // FG -> Fabric mapping card (read live from FG articles, nothing to upload).
  const [fgFabricTotal, setFgFabricTotal] = useState<number | null>(null);
  const [fgFabricLoading, setFgFabricLoading] = useState(false);
  const loadFgFabricStatus = useCallback(async (fresh = false) => {
    setFgFabricLoading(true);
    try {
      const r = await getFgFabricMapping('', 1, 10, fresh);
      setFgFabricTotal(r.total);
    } catch {
      setFgFabricTotal(null);
    } finally {
      setFgFabricLoading(false);
    }
  }, []);
  useEffect(() => {
    loadFgFabricStatus();
  }, [loadFgFabricStatus]);
  const downloadFgFabric = async () => {
    try {
      const blob = await downloadFgFabricMapping('');
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `FG_FABRIC_MAPPING_${dayjs().format('YYYY-MM-DD')}.xlsx`;
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (err: any) {
      message.error(err?.message || 'Could not download the FG to fabric mapping.');
    }
  };
  const [expenseData, setExpenseData] = useState<any>(null);
  const [imageData, setImageData] = useState<any>(null);
  const [detailedExpenses, setDetailedExpenses] = useState<any[]>([]);
  // Detailed Image Expenses: rows come 250 per API call; the next 250 load only when
  // the pager moves past what is already loaded.
  const [detailedTotal, setDetailedTotal] = useState(0);
  const [detailedPage, setDetailedPage] = useState(1);
  const [detailedPageSize, setDetailedPageSize] = useState(20);
  const [detailedLoadingMore, setDetailedLoadingMore] = useState(false);
  const detailedFetchingRef = useRef(false);
  const [loading, setLoading] = useState(false);
  // Vendor
  const [vendorStatus, setVendorStatus] = useState<VendorMasterStatus | null>(null);
  const [vendorStatusLoading, setVendorStatusLoading] = useState(false);
  const [vendorSyncing, setVendorSyncing] = useState(false);
  // Snowflake flat sync
  const [snowflakeStatus, setSnowflakeStatus] = useState<SnowflakeSyncStatus | null>(null);
  const [snowflakeStatusLoading, setSnowflakeStatusLoading] = useState(false);
  const [snowflakeSyncing, setSnowflakeSyncing] = useState(false);

  // raw_articles pipeline (test API)
  const [testFetchMode, setTestFetchMode] = useState<'date' | 'ppt'>('date');
  const [testAfterDate, setTestAfterDate] = useState<Dayjs | null>(RAW_ARTICLES_MIN_DATE);
  const [testPptInput, setTestPptInput] = useState('');
  const [testFetching, setTestFetching] = useState(false);
  const [testResult, setTestResult] = useState<TestApiResult | null>(null);
  const [testError, setTestError] = useState<string | null>(null);
  const [pipelineStatus, setPipelineStatus] = useState<PipelineStatusData | null>(null);
  const [pipelineStatusLoading, setPipelineStatusLoading] = useState(false);
  const [extractionRunning, setExtractionRunning] = useState(false);
  const [extractionMessage, setExtractionMessage] = useState<string | null>(null);

  const [fabricRawStatus, setFabricRawStatus] = useState<{ PENDING: number; PROCESSING: number; COMPLETED: number; FAILED: number; total: number } | null>(null);
  const [fabricRawStatusLoading, setFabricRawStatusLoading] = useState(false);
  const [fabricRawRunning, setFabricRawRunning] = useState(false);
  const [fabricRawMessage, setFabricRawMessage] = useState<string | null>(null);

  const [gmRawStatus, setGmRawStatus] = useState<{ PENDING: number; PROCESSING: number; COMPLETED: number; FAILED: number; total: number } | null>(null);
  const [gmRawStatusLoading, setGmRawStatusLoading] = useState(false);
  const [gmRawRunning, setGmRawRunning] = useState(false);
  const [gmRawMessage, setGmRawMessage] = useState<string | null>(null);

  // Maj-Cat Grid
  const [majCatGridMeta, setMajCatGridMeta] = useState<MajCatGridMeta | null>(null);
  const [majCatGridStatusLoading, setMajCatGridStatusLoading] = useState(false);
  const [majCatGridUploading, setMajCatGridUploading] = useState(false);
  const [majCatGridProgress, setMajCatGridProgress] = useState<number>(0);
  const [majCatJobPhase, setMajCatJobPhase] = useState<string>('');
  const majCatFileRef = useRef<HTMLInputElement | null>(null);
  const majCatPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // Mandatory Grid
  const [mandatoryGridMeta, setMandatoryGridMeta] = useState<MandatoryGridMeta | null>(null);
  const [mandatoryGridStatusLoading, setMandatoryGridStatusLoading] = useState(false);
  const [mandatoryGridUploading, setMandatoryGridUploading] = useState(false);
  const [mandatoryGridProgress, setMandatoryGridProgress] = useState<number>(0);
  const mandatoryFileRef = useRef<HTMLInputElement | null>(null);

  // Size Master (maj_cat_sizes)
  const [sizeMasterMeta, setSizeMasterMeta] = useState<SizeMasterMeta | null>(null);
  const [sizeMasterStatusLoading, setSizeMasterStatusLoading] = useState(false);
  const [sizeMasterUploading, setSizeMasterUploading] = useState(false);
  const [sizeMasterProgress, setSizeMasterProgress] = useState<number>(0);
  const sizeFileRef = useRef<HTMLInputElement | null>(null);
  const [setMcMasterMeta, setSetMcMasterMeta] = useState<SetMcMasterMeta | null>(null);
  const [setMcMasterStatusLoading, setSetMcMasterStatusLoading] = useState(false);
  const [setMcMasterUploading, setSetMcMasterUploading] = useState(false);
  const setMcFileRef = useRef<HTMLInputElement | null>(null);

  // GM Size Master (gm_size_master)
  const [gmSizeMasterMeta, setGmSizeMasterMeta] = useState<GmSizeMasterMeta | null>(null);
  const [gmSizeMasterStatusLoading, setGmSizeMasterStatusLoading] = useState(false);
  const [gmSizeMasterUploading, setGmSizeMasterUploading] = useState(false);
  const [gmSizeMasterProgress, setGmSizeMasterProgress] = useState<number>(0);
  const gmSizeMasterFileRef = useRef<HTMLInputElement | null>(null);

  // Color Master (color_master)
  const [colorMasterMeta, setColorMasterMeta] = useState<ColorMasterMeta | null>(null);
  const [colorMasterStatusLoading, setColorMasterStatusLoading] = useState(false);
  const [colorMasterUploading, setColorMasterUploading] = useState(false);
  const [colorMasterProgress, setColorMasterProgress] = useState<number>(0);
  const colorFileRef = useRef<HTMLInputElement | null>(null);

  // Fabric Article Data (fabric_article_data)
  const [fabricArticleDataMeta, setFabricArticleDataMeta] = useState<FabricArticleDataMeta | null>(null);
  const [fabricArticleDataStatusLoading, setFabricArticleDataStatusLoading] = useState(false);
  const [fabricArticleDataUploading, setFabricArticleDataUploading] = useState(false);
  const [fabricArticleDataProgress, setFabricArticleDataProgress] = useState<number>(0);
  const fabricArticleDataFileRef = useRef<HTMLInputElement | null>(null);
  // Result of the last upload: counts + the rows that were not uploaded (with reasons).
  const [fabricArticleDataResult, setFabricArticleDataResult] = useState<{
    fileName: string; inserted: number; updated: number;
    rejected: Array<{
      row: number; fabricArticleNumber: string; reasons: string[];
      badColumns?: string[]; values?: Record<string, string>;
    }>;
    columns: Array<{ header: string; mand: boolean }>;
  } | null>(null);

  // Fabric Article Master (fabric_article_master)
  const [fabricArticleMasterMeta, setFabricArticleMasterMeta] = useState<FabricArticleMasterMeta | null>(null);
  const [fabricArticleMasterStatusLoading, setFabricArticleMasterStatusLoading] = useState(false);
  const [fabricArticleMasterUploading, setFabricArticleMasterUploading] = useState(false);
  const [fabricArticleMasterProgress, setFabricArticleMasterProgress] = useState<number>(0);
  const fabricArticleFileRef = useRef<HTMLInputElement | null>(null);

  // Fabric Grid Values (fabric_maj_cat_grid_values)
  const [fabricGridMeta, setFabricGridMeta] = useState<FabricGridMeta | null>(null);
  const [fabricGridStatusLoading, setFabricGridStatusLoading] = useState(false);
  const [fabricGridUploading, setFabricGridUploading] = useState(false);
  const [fabricGridProgress, setFabricGridProgress] = useState<number>(0);
  const fabricGridFileRef = useRef<HTMLInputElement | null>(null);

  // Body Article Data (body_article_data)
  const [bodyArticleDataMeta, setBodyArticleDataMeta] = useState<BodyArticleDataMeta | null>(null);
  const [bodyArticleDataStatusLoading, setBodyArticleDataStatusLoading] = useState(false);
  const [bodyArticleDataUploading, setBodyArticleDataUploading] = useState(false);
  const [bodyArticleDataProgress, setBodyArticleDataProgress] = useState<number>(0);
  const bodyArticleDataFileRef = useRef<HTMLInputElement | null>(null);
  const [broaderMenuMeta, setBroaderMenuMeta] = useState<BroaderMenuMeta | null>(null);
  const [broaderMenuStatusLoading, setBroaderMenuStatusLoading] = useState(false);
  const [broaderMenuUploading, setBroaderMenuUploading] = useState(false);
  const [broaderMenuProgress, setBroaderMenuProgress] = useState<number>(0);
  const broaderMenuFileRef = useRef<HTMLInputElement | null>(null);

  // Segment Master (maj_cat_segment)
  const [segmentMasterMeta, setSegmentMasterMeta] = useState<SegmentMasterMeta | null>(null);
  const [segmentMasterStatusLoading, setSegmentMasterStatusLoading] = useState(false);
  const [segmentMasterUploading, setSegmentMasterUploading] = useState(false);
  const [segmentMasterProgress, setSegmentMasterProgress] = useState<number>(0);
  const segmentFileRef = useRef<HTMLInputElement | null>(null);
  const [mvgrMappingMeta, setMvgrMappingMeta] = useState<MvgrMappingMeta | null>(null);
  const [mvgrMappingStatusLoading, setMvgrMappingStatusLoading] = useState(false);
  const [mvgrMappingUploading, setMvgrMappingUploading] = useState(false);
  const [mvgrMappingProgress, setMvgrMappingProgress] = useState<number>(0);
  const mvgrMappingFileRef = useRef<HTMLInputElement | null>(null);

  // Basic Accessories (basic_trim_cost_master + basic_trim_cost_component)
  const [basicAccessoriesMeta, setBasicAccessoriesMeta] = useState<BasicAccessoriesMeta | null>(null);
  const [basicAccessoriesStatusLoading, setBasicAccessoriesStatusLoading] = useState(false);
  const [basicAccessoriesUploading, setBasicAccessoriesUploading] = useState(false);
  const [basicAccessoriesProgress, setBasicAccessoriesProgress] = useState<number>(0);
  const basicAccessoriesFileRef = useRef<HTMLInputElement | null>(null);

  // CMP Cost Master (rough_cmp_cost_master)
  const [cmpCostMasterMeta, setCmpCostMasterMeta] = useState<CmpCostMasterMeta | null>(null);
  const [cmpCostMasterStatusLoading, setCmpCostMasterStatusLoading] = useState(false);
  const [cmpCostMasterUploading, setCmpCostMasterUploading] = useState(false);
  const [cmpCostMasterProgress, setCmpCostMasterProgress] = useState<number>(0);
  const cmpCostMasterFileRef = useRef<HTMLInputElement | null>(null);

  // Basic Trim Master (basic_trim_master)
  const [basicTrimMasterMeta, setBasicTrimMasterMeta] = useState<BasicTrimMasterMeta | null>(null);
  const [basicTrimMasterStatusLoading, setBasicTrimMasterStatusLoading] = useState(false);
  const [basicTrimMasterUploading, setBasicTrimMasterUploading] = useState(false);
  const [basicTrimMasterProgress, setBasicTrimMasterProgress] = useState<number>(0);
  const basicTrimMasterFileRef = useRef<HTMLInputElement | null>(null);

  // National Grid Master
  const [nationalGridTotal, setNationalGridTotal] = useState<number | null>(null);
  const [nationalGridStatusLoading, setNationalGridStatusLoading] = useState(false);
  const [nationalGridUploading, setNationalGridUploading] = useState(false);
  const [nationalGridProgress, setNationalGridProgress] = useState<number>(0);
  const nationalGridFileRef = useRef<HTMLInputElement | null>(null);

  // Body Fabric Consumption
  const [bodyFabConsTotal, setBodyFabConsTotal] = useState<{ total: number; categories: number } | null>(null);
  const [bodyFabConsStatusLoading, setBodyFabConsStatusLoading] = useState(false);
  const [bodyFabConsUploading, setBodyFabConsUploading] = useState(false);
  const [bodyFabConsProgress, setBodyFabConsProgress] = useState<number>(0);
  const bodyFabConsFileRef = useRef<HTMLInputElement | null>(null);

  // Precise Body Article Consumption
  const [preciseBodyArticleTotal, setPreciseBodyArticleTotal] = useState<{ total: number; categories: number } | null>(null);
  const [preciseBodyArticleStatusLoading, setPreciseBodyArticleStatusLoading] = useState(false);
  const [preciseBodyArticleUploading, setPreciseBodyArticleUploading] = useState(false);
  const [preciseBodyArticleProgress, setPreciseBodyArticleProgress] = useState<number>(0);
  const preciseBodyArticleFileRef = useRef<HTMLInputElement | null>(null);

  // Precise Fabric Article Data (precise_fabric_article_data)
  const [preciseFabricArticleMeta, setPreciseFabricArticleMeta] = useState<{ total: number; lastUpdated: string | null } | null>(null);
  const [preciseFabricArticleStatusLoading, setPreciseFabricArticleStatusLoading] = useState(false);
  const [preciseFabricArticleUploading, setPreciseFabricArticleUploading] = useState(false);
  const [preciseFabricArticleProgress, setPreciseFabricArticleProgress] = useState<number>(0);
  const preciseFabricArticleFileRef = useRef<HTMLInputElement | null>(null);

  // Value Addition Accessories Cost
  const [vaacTotal, setVaacTotal] = useState<{ total: number; categories: number } | null>(null);
  const [vaacStatusLoading, setVaacStatusLoading] = useState(false);
  const [vaacUploading, setVaacUploading] = useState(false);
  const [vaacProgress, setVaacProgress] = useState<number>(0);
  const vaacFileRef = useRef<HTMLInputElement | null>(null);

  const [mcdTotal, setMcdTotal] = useState<{ total: number; categories: number } | null>(null);
  const [mcdStatusLoading, setMcdStatusLoading] = useState(false);
  const [mcdUploading, setMcdUploading] = useState(false);
  const [mcdProgress, setMcdProgress] = useState<number>(0);
  const mcdFileRef = useRef<HTMLInputElement | null>(null);

  // GM Major Category Details (gm_major_category_details)
  const [gmMctMeta, setGmMctMeta] = useState<GmMctMeta | null>(null);
  const [gmMctStatusLoading, setGmMctStatusLoading] = useState(false);
  const [gmMctUploading, setGmMctUploading] = useState(false);
  const [gmMctProgress, setGmMctProgress] = useState<number>(0);
  const [gmMctJobPhase, setGmMctJobPhase] = useState<string>('');
  const gmMctFileRef = useRef<HTMLInputElement | null>(null);
  const gmMctPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // GM Major Category Grid (gm_major_category_grid_values)
  const [gmGridMeta, setGmGridMeta] = useState<GmGridMeta | null>(null);
  const [gmGridStatusLoading, setGmGridStatusLoading] = useState(false);
  const [gmGridUploading, setGmGridUploading] = useState(false);
  const [gmGridProgress, setGmGridProgress] = useState<number>(0);
  const [gmGridJobPhase, setGmGridJobPhase] = useState<string>('');
  const gmGridFileRef = useRef<HTMLInputElement | null>(null);
  const gmGridPollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  // ─────────────────────────────── Vendor ───────────────────────────────
  const loadVendorStatus = useCallback(async () => {
    setVendorStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/vendor-master/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load vendor master status');
      setVendorStatus(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load vendor master status');
    } finally {
      setVendorStatusLoading(false);
    }
  }, []);

  const runVendorSync = async () => {
    setVendorSyncing(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/vendor-master/sync`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Vendor master sync failed');
      message.info('Vendor master sync started — polling for completion…');

      // Poll status every 4s until inProgress flips to false
      const poll = async () => {
        const token = localStorage.getItem('authToken');
        const statusRes = await fetch(`${APP_CONFIG.api.baseURL}/admin/vendor-master/status`, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        const statusData = await statusRes.json();
        if (statusData.success) {
          setVendorStatus(statusData.data);
          if (statusData.data.inProgress) {
            setTimeout(poll, 4000);
          } else {
            setVendorSyncing(false);
            const result = statusData.data.lastResult;
            if (result?.error) {
              message.error(`Sync failed: ${result.error}`);
            } else if (result) {
              message.success(`Sync complete — ${result.upserted.toLocaleString()} records updated in ${result.pages} pages`);
            }
          }
        } else {
          setVendorSyncing(false);
        }
      };
      setTimeout(poll, 4000);
    } catch (err: any) {
      message.error(err?.message || 'Vendor master sync failed');
      setVendorSyncing(false);
    }
  };

  // ─────────────────────────────── Snowflake ───────────────────────────────
  /** Parses an API reply. When the backend is down, Cloudflare answers with an HTML error page
   * (502 / 520-530), not JSON: say that plainly instead of "Unexpected token '<'". */
  const readSnowflakeReply = async (res: Response) => {
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(
        `The Article Creation server is not responding (HTTP ${res.status}). ` +
        'Nothing was sent to Snowflake. Try again in a few minutes.');
    }
  };

  const loadSnowflakeStatus = useCallback(async (quiet = false) => {
    setSnowflakeStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/snowflake-sync/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await readSnowflakeReply(res);
      if (!res.ok) throw new Error(data.error || 'Failed to load Snowflake sync status');
      setSnowflakeStatus(data.data);
      return data.data as SnowflakeSyncStatus;
    } catch (err: any) {
      if (!quiet) message.error(err?.message || 'Failed to load Snowflake sync status');
      return null;
    } finally {
      setSnowflakeStatusLoading(false);
    }
  }, []);

  const runSnowflakeSync = async () => {
    setSnowflakeSyncing(true);
    const startedAt = Date.now();
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/snowflake-sync/sync`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await readSnowflakeReply(res);
      if (!res.ok) throw new Error(data.error || 'Snowflake sync failed');
      message.info('Snowflake sync started — polling for completion…');

      // Poll every 5s until the server reports it is no longer running. A status call that
      // fails (server restarting / 502) is retried a few times before giving up.
      let pollFailures = 0;
      const poll = async () => {
        const status = await loadSnowflakeStatus(true);
        if (!status) {
          if (++pollFailures <= 6) { setTimeout(poll, 10000); return; }
          setSnowflakeSyncing(false);
          message.error('Lost contact with the Article Creation server while the sync was running. Check the last run below once it is back.');
          return;
        }
        pollFailures = 0;
        if (status.inProgress) {
          setTimeout(poll, 5000);
          return;
        }
        setSnowflakeSyncing(false);
        const run = status?.lastRun;
        if (!run || !run.runStarted || new Date(run.runStarted).getTime() < startedAt - 60_000) return;
        if (run.status === 'FAIL') {
          message.error(`Snowflake sync failed: ${run.message ?? 'unknown error'}`);
        } else {
          message.success(`Snowflake sync complete — ${(run.changedRows ?? 0).toLocaleString('en-IN')} rows sent, ${(run.deletedRows ?? 0).toLocaleString('en-IN')} removed`);
        }
      };
      setTimeout(poll, 5000);
    } catch (err: any) {
      message.error(err?.message || 'Snowflake sync failed');
      setSnowflakeSyncing(false);
    }
  };

  // ─────────────────────────────── raw_articles Pipeline ───────────────────────────────
  const loadPipelineStatus = useCallback(async () => {
    setPipelineStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/test-api/pipeline-status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load pipeline status');
      setPipelineStatus(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load pipeline status');
    } finally {
      setPipelineStatusLoading(false);
    }
  }, []);

  const loadFabricRawStatus = useCallback(async () => {
    setFabricRawStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/test-api/fabric-raw-pipeline-status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load fabric raw pipeline status');
      setFabricRawStatus(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load fabric raw pipeline status');
    } finally {
      setFabricRawStatusLoading(false);
    }
  }, []);

  const triggerFabricRawProcessing = async () => {
    setFabricRawRunning(true);
    setFabricRawMessage(null);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/test-api/run-fabric-raw-processing`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start processing');
      setFabricRawMessage(data.message);
      message.success(data.message);
      let polls = 0;
      const pollInterval = setInterval(async () => {
        polls++;
        await loadFabricRawStatus();
        if (polls >= 12) clearInterval(pollInterval);
      }, 5000);
    } catch (err: any) {
      message.error(err?.message || 'Failed to start processing');
    } finally {
      setFabricRawRunning(false);
    }
  };

  const loadGmRawStatus = useCallback(async () => {
    setGmRawStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/test-api/gm-raw-pipeline-status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load GM raw pipeline status');
      setGmRawStatus(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load GM raw pipeline status');
    } finally {
      setGmRawStatusLoading(false);
    }
  }, []);

  const triggerGmRawProcessing = async () => {
    setGmRawRunning(true);
    setGmRawMessage(null);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/test-api/run-gm-raw-processing`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start processing');
      setGmRawMessage(data.message);
      message.success(data.message);
      let polls = 0;
      const pollInterval = setInterval(async () => {
        polls++;
        await loadGmRawStatus();
        if (polls >= 12) clearInterval(pollInterval);
      }, 5000);
    } catch (err: any) {
      message.error(err?.message || 'Failed to start processing');
    } finally {
      setGmRawRunning(false);
    }
  };

  const runTestApiFetch = async () => {
    if (testFetchMode === 'date') {
      if (!testAfterDate) {
        message.warning('Select a date first');
        return;
      }
    } else {
      if (!testPptInput.trim()) {
        message.warning('Enter a PPT number first (e.g. PRES-00831)');
        return;
      }
    }

    setTestFetching(true);
    setTestResult(null);
    setTestError(null);
    try {
      const token = localStorage.getItem('authToken');
      let url: string;
      let body: object;

      if (testFetchMode === 'date') {
        url = `${APP_CONFIG.api.baseURL}/test-api/fetch-presentation`;
        body = { after_date: testAfterDate!.format('YYYY-MM-DD') };
      } else {
        url = `${APP_CONFIG.api.baseURL}/test-api/fetch-by-ppt`;
        body = { ppt_no: testPptInput.trim().toUpperCase() };
      }

      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to fetch presentations');
      setTestResult(data);
      message.success(`${data.inserted} new row(s) saved to raw_articles`);
      loadPipelineStatus();
    } catch (err: any) {
      setTestError(err?.message || 'Failed to fetch presentations');
      message.error(err?.message || 'Failed to fetch presentations');
    } finally {
      setTestFetching(false);
    }
  };

  const triggerExtraction = async () => {
    setExtractionRunning(true);
    setExtractionMessage(null);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/test-api/run-extraction`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to start extraction');
      setExtractionMessage(data.message);
      message.success(data.message);
      let polls = 0;
      const pollInterval = setInterval(async () => {
        polls++;
        await loadPipelineStatus();
        if (polls >= 12) clearInterval(pollInterval);
      }, 15000);
    } catch (err: any) {
      message.error(err?.message || 'Failed to start extraction');
    } finally {
      setExtractionRunning(false);
    }
  };

  // ─────────────────────────────── Maj-Cat Grid ───────────────────────────────
  const downloadMajCatGridData = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/majcat-grid/download`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => {
        if (!r.ok) throw new Error('Download failed');
        return r.blob();
      })
      .then((blob) => {
        const today = new Date().toISOString().slice(0, 10);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `MAJ_CAT_GRID_${today}.xlsx`;
        a.click();
      })
      .catch(() => message.error('Failed to download major category grid data'));
  };

  const downloadMajCatTemplate = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/majcat-grid/template`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((res) => res.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'MAJ_CAT_GRID_TEMPLATE.xlsx';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(a.href);
      })
      .catch(() => message.error('Failed to download template'));
  };

  const loadMajCatGridStatus = useCallback(async () => {
    setMajCatGridStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/majcat-grid/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load grid status');
      setMajCatGridMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load maj-cat grid status');
    } finally {
      setMajCatGridStatusLoading(false);
    }
  }, []);

  const handleMajCatGridUpload = async (file: File) => {
    // Clear any previous poll
    if (majCatPollRef.current) { clearInterval(majCatPollRef.current); majCatPollRef.current = null; }

    setMajCatGridUploading(true);
    setMajCatGridProgress(2);
    setMajCatJobPhase('Uploading file…');

    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);

      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/majcat-grid/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');

      // Server accepted — now poll for job completion
      const { jobId } = data;
      setMajCatJobPhase('Queued — waiting for processing…');

      const poll = async () => {
        try {
          const sr = await fetch(`${APP_CONFIG.api.baseURL}/admin/majcat-grid/upload-status/${jobId}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          });
          const sdata = await sr.json();
          if (!sr.ok || !sdata.success) return;

          setMajCatGridProgress(sdata.progress ?? 0);
          setMajCatJobPhase(sdata.phase || '');

          if (sdata.status === 'DONE') {
            clearInterval(majCatPollRef.current!);
            majCatPollRef.current = null;
            message.success(`Grid uploaded — ${(sdata.meta?.totalRows ?? 0).toLocaleString()} rows across ${sdata.meta?.categoriesCount ?? 0} major categories`);
            setMajCatGridMeta(sdata.meta as MajCatGridMeta);
            setMajCatGridUploading(false);
            setTimeout(() => { setMajCatGridProgress(0); setMajCatJobPhase(''); }, 1500);
            if (majCatFileRef.current) majCatFileRef.current.value = '';
          } else if (sdata.status === 'FAILED') {
            clearInterval(majCatPollRef.current!);
            majCatPollRef.current = null;
            message.error(sdata.error || 'Upload failed during processing');
            setMajCatGridUploading(false);
            setTimeout(() => { setMajCatGridProgress(0); setMajCatJobPhase(''); }, 1500);
            if (majCatFileRef.current) majCatFileRef.current.value = '';
          }
        } catch { /* network blip — keep polling */ }
      };

      poll(); // immediate first check
      majCatPollRef.current = setInterval(poll, 2500);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
      setMajCatGridUploading(false);
      setMajCatGridProgress(0);
      setMajCatJobPhase('');
      if (majCatFileRef.current) majCatFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Mandatory Grid ───────────────────────────────
  const loadMandatoryGridStatus = useCallback(async () => {
    setMandatoryGridStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/mandatory-grid/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load mandatory grid status');
      setMandatoryGridMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load mandatory grid status');
    } finally {
      setMandatoryGridStatusLoading(false);
    }
  }, []);

  const downloadMandatoryTemplate = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/mandatory-grid/template`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'mandatory-grid-template.xlsx';
        a.click();
      })
      .catch(() => message.error('Failed to download template'));
  };

  const downloadMandatoryGridData = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/mandatory-grid/download`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => {
        if (!r.ok) throw new Error('Download failed');
        return r.blob();
      })
      .then((blob) => {
        const today = new Date().toISOString().slice(0, 10);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `MANDATORY_GRID_DATA_${today}.xlsx`;
        a.click();
      })
      .catch(() => message.error('Failed to download mandatory grid data'));
  };

  const handleMandatoryGridUpload = async (file: File) => {
    setMandatoryGridUploading(true);
    setMandatoryGridProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setMandatoryGridProgress((prev) => Math.min(prev + 3, 90));
      }, 800);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/mandatory-grid/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setMandatoryGridProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setMandatoryGridMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setMandatoryGridUploading(false);
      setTimeout(() => setMandatoryGridProgress(0), 1500);
      if (mandatoryFileRef.current) mandatoryFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── GM Major Category Details ───────────────────────────────
  const downloadGMMctData = () => {
    const token = localStorage.getItem('authToken');
    fetch(`${APP_CONFIG.api.baseURL}/admin/gm-mct/download`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((r) => { if (!r.ok) throw new Error('Download failed'); return r.blob(); })
      .then((blob) => {
        const today = new Date().toISOString().slice(0, 10);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `GM_MCT_${today}.xlsx`;
        a.click();
      })
      .catch(() => message.error('Failed to download GM major category details data'));
  };

  const downloadGMMctTemplate = () => {
    const token = localStorage.getItem('authToken');
    fetch(`${APP_CONFIG.api.baseURL}/admin/gm-mct/template`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'GM_MCT_TEMPLATE.xlsx';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(a.href);
      })
      .catch(() => message.error('Failed to download GM MCT template'));
  };

  const loadGMMctStatus = useCallback(async () => {
    setGmMctStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/gm-mct/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load GM MCT status');
      setGmMctMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load GM major category details status');
    } finally {
      setGmMctStatusLoading(false);
    }
  }, []);

  const handleGMMctUpload = async (file: File) => {
    if (gmMctPollRef.current) { clearInterval(gmMctPollRef.current); gmMctPollRef.current = null; }

    setGmMctUploading(true);
    setGmMctProgress(2);
    setGmMctJobPhase('Uploading file…');

    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);

      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/gm-mct/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');

      const { jobId } = data;
      setGmMctJobPhase('Queued — waiting for processing…');

      const poll = async () => {
        try {
          const sr = await fetch(`${APP_CONFIG.api.baseURL}/admin/gm-mct/upload-status/${jobId}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          });
          const sdata = await sr.json();
          if (!sr.ok || !sdata.success) return;

          setGmMctProgress(sdata.progress ?? 0);
          setGmMctJobPhase(sdata.phase || '');

          if (sdata.status === 'DONE') {
            clearInterval(gmMctPollRef.current!);
            gmMctPollRef.current = null;
            message.success(`GM MCT uploaded — ${(sdata.meta?.totalRows ?? 0).toLocaleString()} rows across ${sdata.meta?.categoriesCount ?? 0} major categories`);
            setGmMctMeta(sdata.meta as GmMctMeta);
            setGmMctUploading(false);
            setTimeout(() => { setGmMctProgress(0); setGmMctJobPhase(''); }, 1500);
            if (gmMctFileRef.current) gmMctFileRef.current.value = '';
          } else if (sdata.status === 'FAILED') {
            clearInterval(gmMctPollRef.current!);
            gmMctPollRef.current = null;
            message.error(sdata.error || 'Upload failed during processing');
            setGmMctUploading(false);
            setTimeout(() => { setGmMctProgress(0); setGmMctJobPhase(''); }, 1500);
            if (gmMctFileRef.current) gmMctFileRef.current.value = '';
          }
        } catch { /* network blip — keep polling */ }
      };

      poll();
      gmMctPollRef.current = setInterval(poll, 2500);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
      setGmMctUploading(false);
      setGmMctProgress(0);
      setGmMctJobPhase('');
      if (gmMctFileRef.current) gmMctFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── GM Major Category Grid ───────────────────────────────
  const downloadGMGridData = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/gm-grid/download`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => {
        if (!r.ok) throw new Error('Download failed');
        return r.blob();
      })
      .then((blob) => {
        const today = new Date().toISOString().slice(0, 10);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `GM_GRID_${today}.xlsx`;
        a.click();
      })
      .catch(() => message.error('Failed to download GM grid data'));
  };

  const downloadGMGridTemplate = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/gm-grid/template`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'GM_GRID_TEMPLATE.xlsx';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(a.href);
      })
      .catch(() => message.error('Failed to download GM grid template'));
  };

  const loadGMGridStatus = useCallback(async () => {
    setGmGridStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/gm-grid/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load GM grid status');
      setGmGridMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load GM grid status');
    } finally {
      setGmGridStatusLoading(false);
    }
  }, []);

  const handleGMGridUpload = async (file: File) => {
    if (gmGridPollRef.current) { clearInterval(gmGridPollRef.current); gmGridPollRef.current = null; }

    setGmGridUploading(true);
    setGmGridProgress(2);
    setGmGridJobPhase('Uploading file…');

    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);

      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/gm-grid/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');

      const { jobId } = data;
      setGmGridJobPhase('Queued — waiting for processing…');

      const poll = async () => {
        try {
          const sr = await fetch(`${APP_CONFIG.api.baseURL}/admin/gm-grid/upload-status/${jobId}`, {
            headers: token ? { Authorization: `Bearer ${token}` } : {},
          });
          const sdata = await sr.json();
          if (!sr.ok || !sdata.success) return;

          setGmGridProgress(sdata.progress ?? 0);
          setGmGridJobPhase(sdata.phase || '');

          if (sdata.status === 'DONE') {
            clearInterval(gmGridPollRef.current!);
            gmGridPollRef.current = null;
            message.success(`GM grid uploaded — ${(sdata.meta?.totalRows ?? 0).toLocaleString()} rows across ${sdata.meta?.categoriesCount ?? 0} major categories`);
            setGmGridMeta(sdata.meta as GmGridMeta);
            setGmGridUploading(false);
            setTimeout(() => { setGmGridProgress(0); setGmGridJobPhase(''); }, 1500);
            if (gmGridFileRef.current) gmGridFileRef.current.value = '';
          } else if (sdata.status === 'FAILED') {
            clearInterval(gmGridPollRef.current!);
            gmGridPollRef.current = null;
            message.error(sdata.error || 'Upload failed during processing');
            setGmGridUploading(false);
            setTimeout(() => { setGmGridProgress(0); setGmGridJobPhase(''); }, 1500);
            if (gmGridFileRef.current) gmGridFileRef.current.value = '';
          }
        } catch { /* network blip — keep polling */ }
      };

      poll();
      gmGridPollRef.current = setInterval(poll, 2500);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
      setGmGridUploading(false);
      setGmGridProgress(0);
      setGmGridJobPhase('');
      if (gmGridFileRef.current) gmGridFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Size Master ───────────────────────────────
  const loadSizeMasterStatus = useCallback(async () => {
    setSizeMasterStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/size-master/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load size master status');
      setSizeMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load size master status');
    } finally {
      setSizeMasterStatusLoading(false);
    }
  }, []);

  const downloadSizeMasterTemplate = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/size-master/template`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'SIZE_MASTER_TEMPLATE.xlsx';
        a.click();
      })
      .catch(() => message.error('Failed to download template'));
  };

  const downloadSizeMasterData = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/size-master/download`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => {
        if (!r.ok) throw new Error('Download failed');
        return r.blob();
      })
      .then((blob) => {
        const today = new Date().toISOString().slice(0, 10);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `SIZE_MASTER_${today}.xlsx`;
        a.click();
      })
      .catch(() => message.error('Failed to download size master data'));
  };

  const handleSizeMasterUpload = async (file: File) => {
    setSizeMasterUploading(true);
    setSizeMasterProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setSizeMasterProgress((prev) => Math.min(prev + 5, 90));
      }, 500);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/size-master/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setSizeMasterProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setSizeMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setSizeMasterUploading(false);
      setTimeout(() => setSizeMasterProgress(0), 1500);
      if (sizeFileRef.current) sizeFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Set MC Master ───────────────────────────────
  const loadSetMcMasterStatus = useCallback(async () => {
    setSetMcMasterStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/set-mc-master/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load Set MC Master status');
      setSetMcMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load Set MC Master status');
    } finally {
      setSetMcMasterStatusLoading(false);
    }
  }, []);

  const downloadSetMcMasterFile = (path: 'template' | 'download', filename: string) => {
    const token = localStorage.getItem('authToken');
    return fetch(`${APP_CONFIG.api.baseURL}/admin/set-mc-master/${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => {
        if (!r.ok) throw new Error('Download failed');
        return r.blob();
      })
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
      })
      .catch(() => message.error('Failed to download the Set MC Master'));
  };

  const handleSetMcMasterUpload = async (file: File) => {
    setSetMcMasterUploading(true);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/set-mc-master/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      const data = await res.json();
      if (!res.ok) {
        // A rejected file lists its problems (row numbers); nothing was saved.
        const problems: string[] = Array.isArray(data.problems) ? data.problems : [];
        throw new Error([data.error || 'Upload failed', ...problems.slice(0, 5)].join(' — '));
      }
      message.success(data.message);
      setSetMcMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed', 12);
    } finally {
      setSetMcMasterUploading(false);
      if (setMcFileRef.current) setMcFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── GM Size Master ─────────────────────────────
  const loadGmSizeMasterStatus = useCallback(async () => {
    setGmSizeMasterStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/gm-size-master/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load GM size master status');
      setGmSizeMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load GM size master status');
    } finally {
      setGmSizeMasterStatusLoading(false);
    }
  }, []);

  const handleGmSizeMasterUpload = async (file: File) => {
    setGmSizeMasterUploading(true);
    setGmSizeMasterProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setGmSizeMasterProgress((prev) => Math.min(prev + 8, 90));
      }, 400);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/gm-size-master/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setGmSizeMasterProgress(100);
      const data = await res.json();
      if (!res.ok) {
        const problems: string[] = Array.isArray(data.problems) ? data.problems : [];
        throw new Error([data.error || 'Upload failed', ...problems.slice(0, 5)].join(' — '));
      }
      message.success(data.message);
      setGmSizeMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setGmSizeMasterUploading(false);
      setTimeout(() => setGmSizeMasterProgress(0), 1500);
      if (gmSizeMasterFileRef.current) gmSizeMasterFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Color Master ───────────────────────────────
  const loadColorMasterStatus = useCallback(async () => {
    setColorMasterStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/color-master/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load color master status');
      setColorMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load color master status');
    } finally {
      setColorMasterStatusLoading(false);
    }
  }, []);

  const downloadColorMasterTemplate = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/color-master/template`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'COLOR_MASTER_TEMPLATE.xlsx';
        a.click();
      })
      .catch(() => message.error('Failed to download template'));
  };

  const downloadColorMasterData = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/color-master/download`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => {
        if (!r.ok) throw new Error('Download failed');
        return r.blob();
      })
      .then((blob) => {
        const today = new Date().toISOString().slice(0, 10);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `COLOR_MASTER_${today}.xlsx`;
        a.click();
      })
      .catch(() => message.error('Failed to download color master data'));
  };

  const handleColorMasterUpload = async (file: File) => {
    setColorMasterUploading(true);
    setColorMasterProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setColorMasterProgress((prev) => Math.min(prev + 5, 90));
      }, 500);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/color-master/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setColorMasterProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setColorMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setColorMasterUploading(false);
      setTimeout(() => setColorMasterProgress(0), 1500);
      if (colorFileRef.current) colorFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Fabric Article Data ────────────────────────
  const loadFabricArticleDataStatus = useCallback(async () => {
    setFabricArticleDataStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/fabric-article-data/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load fabric article data status');
      setFabricArticleDataMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load fabric article data status');
    } finally {
      setFabricArticleDataStatusLoading(false);
    }
  }, []);

  const downloadFabricArticleDataTemplate = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/fabric-article-data/template`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'FABRIC_ARTICLE_DATA_TEMPLATE.xlsx';
        a.click();
      })
      .catch(() => message.error('Failed to download template'));
  };

  // Error Excel for the not-uploaded rows: "Row in your file" + "What to fix",
  // then the template columns with the row's values. Cells to fix are red, so
  // the user can correct them and upload this same file again.
  const downloadFabricArticleDataErrors = async () => {
    const result = fabricArticleDataResult;
    if (!result || result.rejected.length === 0) return;
    try {
      const ExcelJS = (await import('exceljs')).default;
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('FABRIC ARTICLE DATA');
      const cols = result.columns.length
        ? result.columns
        : Object.keys(result.rejected[0]?.values ?? {}).map((h) => ({ header: h, mand: false }));
      const LEAD = 2; // "Row in your file", "What to fix"

      ws.getCell('A1').value = `Rows not uploaded — ${result.rejected.length} of them. Fix the red cells and upload this file again.`;
      ws.getCell('A1').font = { bold: true, size: 13, color: { argb: 'FFC00000' } };
      ws.getCell('A2').value = `From: ${result.fileName}`;
      ws.getCell('A2').font = { italic: true, size: 10, color: { argb: 'FF64748B' } };

      cols.forEach((c, i) => {
        if (!c.mand) return;
        const cell = ws.getRow(3).getCell(LEAD + i + 1);
        cell.value = 'mand';
        cell.font = { bold: true, color: { argb: 'FFC00000' } };
        cell.alignment = { horizontal: 'center' };
      });

      const header = ws.getRow(4);
      ['Row in your file', 'What to fix', ...cols.map((c) => c.header)].forEach((h, i) => {
        const cell = header.getCell(i + 1);
        cell.value = h;
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: i < LEAD ? 'FFC00000' : 'FF1E293B' } };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
      });

      result.rejected.forEach((r, idx) => {
        const row = ws.getRow(5 + idx);
        row.getCell(1).value = r.row;
        row.getCell(2).value = r.reasons.map((x, k) => (r.reasons.length > 1 ? `${k + 1}. ${x}` : x)).join('\n');
        row.getCell(2).alignment = { wrapText: true, vertical: 'top' };
        row.getCell(2).font = { color: { argb: 'FFC00000' } };
        const bad = new Set(r.badColumns ?? []);
        cols.forEach((c, i) => {
          const cell = row.getCell(LEAD + i + 1);
          cell.value = r.values?.[c.header] ?? '';
          cell.alignment = { vertical: 'top' };
          if (bad.has(c.header)) {
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFC7CE' } };
            cell.font = { bold: true, color: { argb: 'FF9C0006' } };
          }
        });
      });

      ws.columns = [{ width: 10 }, { width: 60 }, ...cols.map(() => ({ width: 20 }))];
      ws.views = [{ state: 'frozen', xSplit: 2, ySplit: 4 }];

      const buf = await wb.xlsx.writeBuffer();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
      const base = result.fileName.replace(/\.xlsx?$/i, '');
      a.download = `${base}-NOT-UPLOADED-${new Date().toISOString().split('T')[0]}.xlsx`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    } catch {
      message.error('Failed to build the error Excel');
    }
  };

  const handleFabricArticleDataUpload = async (file: File) => {
    setFabricArticleDataUploading(true);
    setFabricArticleDataProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setFabricArticleDataProgress((prev) => Math.min(prev + 5, 90));
      }, 500);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/fabric-article-data/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setFabricArticleDataProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      const d = data.data || {};
      setFabricArticleDataResult({
        fileName: d.fileName || file.name, inserted: d.inserted ?? 0, updated: d.updated ?? 0,
        rejected: Array.isArray(d.rejected) ? d.rejected : [],
        columns: Array.isArray(d.columns) ? d.columns : [],
      });
      if ((d.notUploaded ?? 0) > 0) message.warning(data.message);
      else message.success(data.message);
      loadFabricArticleDataStatus();
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setFabricArticleDataUploading(false);
      setTimeout(() => setFabricArticleDataProgress(0), 1500);
      if (fabricArticleDataFileRef.current) fabricArticleDataFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Fabric Article Master ──────────────────────
  const loadFabricArticleMasterStatus = useCallback(async () => {
    setFabricArticleMasterStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/fabric-article-master/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load fabric article master status');
      setFabricArticleMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load fabric article master status');
    } finally {
      setFabricArticleMasterStatusLoading(false);
    }
  }, []);

  const downloadFabricArticleMasterData = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/fabric-article-master/download`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => {
        if (!r.ok) throw new Error('Download failed');
        return r.blob();
      })
      .then((blob) => {
        const today = new Date().toISOString().slice(0, 10);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `FABRIC_MAJOR_CATEGORY_${today}.xlsx`;
        a.click();
      })
      .catch(() => message.error('Failed to download fabric major category data'));
  };

  const downloadFabricArticleMasterTemplate = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/fabric-article-master/template`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'FABRIC_MAJOR_CATEGORY_TEMPLATE.xlsx';
        a.click();
      })
      .catch(() => message.error('Failed to download template'));
  };

  const handleFabricArticleMasterUpload = async (file: File) => {
    setFabricArticleMasterUploading(true);
    setFabricArticleMasterProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setFabricArticleMasterProgress((prev) => Math.min(prev + 5, 90));
      }, 500);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/fabric-article-master/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setFabricArticleMasterProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      // Repeated rows were left out → show it as a warning so the lower count is explained.
      if ((data.data?.duplicates ?? 0) > 0) message.warning(data.message);
      else message.success(data.message);
      setFabricArticleMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setFabricArticleMasterUploading(false);
      setTimeout(() => setFabricArticleMasterProgress(0), 1500);
      if (fabricArticleFileRef.current) fabricArticleFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Fabric Grid Values ─────────────────────────
  const loadFabricGridStatus = useCallback(async () => {
    setFabricGridStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/fabric-grid-values/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load fabric grid values status');
      setFabricGridMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load fabric grid values status');
    } finally {
      setFabricGridStatusLoading(false);
    }
  }, []);

  const downloadFabricGridFile = (path: 'download' | 'template', fileName: string) => {
    const token = localStorage.getItem('authToken');
    return fetch(`${APP_CONFIG.api.baseURL}/admin/fabric-grid-values/${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((r) => {
        if (!r.ok) throw new Error('Download failed');
        return r.blob();
      })
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = fileName;
        a.click();
      })
      .catch(() => message.error(path === 'template' ? 'Failed to download template' : 'Failed to download fabric grid values'));
  };
  const downloadFabricGridData = () =>
    downloadFabricGridFile('download', `FABRIC_GRID_VALUES_${new Date().toISOString().slice(0, 10)}.xlsx`);
  const downloadFabricGridTemplate = () => downloadFabricGridFile('template', 'FABRIC_GRID_VALUES_TEMPLATE.xlsx');

  const handleFabricGridUpload = async (file: File) => {
    setFabricGridUploading(true);
    setFabricGridProgress(0);
    const progressInterval = setInterval(() => {
      setFabricGridProgress((prev) => Math.min(prev + 10, 90));
    }, 300);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/fabric-grid-values/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      setFabricGridProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setFabricGridMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      clearInterval(progressInterval);
      setFabricGridUploading(false);
      setTimeout(() => setFabricGridProgress(0), 1500);
      if (fabricGridFileRef.current) fabricGridFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Body Article Data ──────────────────────────
  const loadBodyArticleDataStatus = useCallback(async () => {
    setBodyArticleDataStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/body-article-data/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load body article data status');
      setBodyArticleDataMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load body article data status');
    } finally {
      setBodyArticleDataStatusLoading(false);
    }
  }, []);

  const downloadBodyArticleDataTemplate = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/body-article-data/template`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'BODY_ARTICLE_DATA_TEMPLATE.xlsx';
        a.click();
      })
      .catch(() => message.error('Failed to download template'));
  };

  const handleBodyArticleDataUpload = async (file: File) => {
    setBodyArticleDataUploading(true);
    setBodyArticleDataProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setBodyArticleDataProgress((prev) => Math.min(prev + 5, 90));
      }, 500);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/body-article-data/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setBodyArticleDataProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setBodyArticleDataMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setBodyArticleDataUploading(false);
      setTimeout(() => setBodyArticleDataProgress(0), 1500);
      if (bodyArticleDataFileRef.current) bodyArticleDataFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Broader Menu ───────────────────────────────
  const loadBroaderMenuStatus = useCallback(async () => {
    setBroaderMenuStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/broader-menu/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load broader menu status');
      setBroaderMenuMeta((prev) => ({ ...prev, ...data.data }));
    } catch (err: any) {
      message.error(err?.message || 'Failed to load broader menu status');
    } finally {
      setBroaderMenuStatusLoading(false);
    }
  }, []);

  const downloadBroaderMenuTemplate = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/broader-menu/template`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'BROADER_MENU_TEMPLATE.xlsx';
        a.click();
      })
      .catch(() => message.error('Failed to download template'));
  };

  const handleBroaderMenuUpload = async (file: File) => {
    setBroaderMenuUploading(true);
    setBroaderMenuProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setBroaderMenuProgress((prev) => Math.min(prev + 5, 90));
      }, 500);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/broader-menu/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setBroaderMenuProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setBroaderMenuMeta(data.data);
      // Refresh the derived counts (maj cats / sub cats / active) the upload
      // response doesn't carry.
      await loadBroaderMenuStatus();
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setBroaderMenuUploading(false);
      setTimeout(() => setBroaderMenuProgress(0), 1500);
      if (broaderMenuFileRef.current) broaderMenuFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Segment Master ─────────────────────────────
  const loadSegmentMasterStatus = useCallback(async () => {
    setSegmentMasterStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/segment-master/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load segment master status');
      setSegmentMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load segment master status');
    } finally {
      setSegmentMasterStatusLoading(false);
    }
  }, []);

  const downloadSegmentMasterTemplate = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/segment-master/template`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'SEGMENT_MASTER_TEMPLATE.xlsx';
        a.click();
      })
      .catch(() => message.error('Failed to download template'));
  };

  const exportSegmentMaster = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/segment-master/export`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'SEGMENT_MASTER_EXPORT.xlsx';
        a.click();
      })
      .catch(() => message.error('Failed to export segment master'));
  };

  const handleSegmentMasterUpload = async (file: File) => {
    setSegmentMasterUploading(true);
    setSegmentMasterProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setSegmentMasterProgress((prev) => Math.min(prev + 5, 90));
      }, 500);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/segment-master/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setSegmentMasterProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setSegmentMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setSegmentMasterUploading(false);
      setTimeout(() => setSegmentMasterProgress(0), 1500);
      if (segmentFileRef.current) segmentFileRef.current.value = '';
    }
  };

  // ─────────────────────────── Fabric Main MVGR Mapping ───────────────────────────
  const loadMvgrMappingStatus = useCallback(async () => {
    setMvgrMappingStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/fabric-main-mvgr-mapping/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load MVGR mapping status');
      setMvgrMappingMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load MVGR mapping status');
    } finally {
      setMvgrMappingStatusLoading(false);
    }
  }, []);

  const downloadMvgrMappingFile = (path: 'template' | 'export', filename: string) => {
    const token = localStorage.getItem('authToken');
    return fetch(`${APP_CONFIG.api.baseURL}/admin/fabric-main-mvgr-mapping/${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = filename;
        a.click();
      })
      .catch(() => message.error(path === 'template' ? 'Failed to download template' : 'Failed to export MVGR mapping'));
  };

  const handleMvgrMappingUpload = async (file: File) => {
    setMvgrMappingUploading(true);
    setMvgrMappingProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setMvgrMappingProgress((prev) => Math.min(prev + 5, 90));
      }, 500);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/fabric-main-mvgr-mapping/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setMvgrMappingProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setMvgrMappingMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setMvgrMappingUploading(false);
      setTimeout(() => setMvgrMappingProgress(0), 1500);
      if (mvgrMappingFileRef.current) mvgrMappingFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Basic Accessories ──────────────────────────────
  const loadBasicAccessoriesStatus = useCallback(async () => {
    setBasicAccessoriesStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/basic-accessories/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load basic accessories status');
      setBasicAccessoriesMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load basic accessories status');
    } finally {
      setBasicAccessoriesStatusLoading(false);
    }
  }, []);

  const downloadBasicAccessoriesFile = (kind: 'template' | 'export') => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/basic-accessories/${kind}`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = kind === 'template' ? 'PACKAGING_MASTER_TEMPLATE.xlsx' : 'BASIC_ACCESSORIES_EXPORT.xlsx';
        a.click();
      })
      .catch(() => message.error(kind === 'template' ? 'Failed to download template' : 'Failed to export basic accessories'));
  };

  const handleBasicAccessoriesUpload = async (file: File) => {
    setBasicAccessoriesUploading(true);
    setBasicAccessoriesProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setBasicAccessoriesProgress((prev) => Math.min(prev + 5, 90));
      }, 500);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/basic-accessories/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setBasicAccessoriesProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setBasicAccessoriesMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setBasicAccessoriesUploading(false);
      setTimeout(() => setBasicAccessoriesProgress(0), 1500);
      if (basicAccessoriesFileRef.current) basicAccessoriesFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── CMP Cost Master ─────────────────────────────
  const loadCmpCostMasterStatus = useCallback(async () => {
    setCmpCostMasterStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/cmp-cost-master/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load CMP cost master status');
      setCmpCostMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load CMP cost master status');
    } finally {
      setCmpCostMasterStatusLoading(false);
    }
  }, []);

  const downloadCmpCostMasterFile = (kind: 'template' | 'export') => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/cmp-cost-master/${kind}`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = kind === 'template' ? 'CMP_COST_MASTER_TEMPLATE.xlsx' : 'CMP_COST_MASTER_EXPORT.xlsx';
        a.click();
      })
      .catch(() => message.error(kind === 'template' ? 'Failed to download template' : 'Failed to export CMP cost master'));
  };

  const handleCmpCostMasterUpload = async (file: File) => {
    setCmpCostMasterUploading(true);
    setCmpCostMasterProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setCmpCostMasterProgress((prev) => Math.min(prev + 5, 90));
      }, 500);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/cmp-cost-master/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setCmpCostMasterProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setCmpCostMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setCmpCostMasterUploading(false);
      setTimeout(() => setCmpCostMasterProgress(0), 1500);
      if (cmpCostMasterFileRef.current) cmpCostMasterFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Basic Trim Master ───────────────────────────────
  const loadBasicTrimMasterStatus = useCallback(async () => {
    setBasicTrimMasterStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/basic-trim-master/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load basic trim master status');
      setBasicTrimMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load basic trim master status');
    } finally {
      setBasicTrimMasterStatusLoading(false);
    }
  }, []);

  const downloadBasicTrimMasterFile = (kind: 'template' | 'export') => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/basic-trim-master/${kind}`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = kind === 'template' ? 'BASIC_TRIM_MASTER_TEMPLATE.xlsx' : 'BASIC_TRIM_MASTER_EXPORT.xlsx';
        a.click();
      })
      .catch(() => message.error(kind === 'template' ? 'Failed to download template' : 'Failed to export basic trim master'));
  };

  const handleBasicTrimMasterUpload = async (file: File) => {
    setBasicTrimMasterUploading(true);
    setBasicTrimMasterProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setBasicTrimMasterProgress((prev) => Math.min(prev + 5, 90));
      }, 500);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/basic-trim-master/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setBasicTrimMasterProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setBasicTrimMasterMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setBasicTrimMasterUploading(false);
      setTimeout(() => setBasicTrimMasterProgress(0), 1500);
      if (basicTrimMasterFileRef.current) basicTrimMasterFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── National Grid Master ───────────────────────────────
  const downloadNationalGridData = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/national-grid/download`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => {
        if (!r.ok) throw new Error('Download failed');
        return r.blob();
      })
      .then((blob) => {
        const today = new Date().toISOString().slice(0, 10);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `NATIONAL_GRID_${today}.xlsx`;
        a.click();
      })
      .catch(() => message.error('Failed to download national grid data'));
  };

  const downloadNationalGridTemplate = async () => {
    try {
      const xlsx = await import('xlsx');

      // Vertical format matching NATIONAL_GRID_VERTICAL_SEQUENCED.xlsx
      // Row 1: title, Row 2: blank, Row 3: headers, Row 4: blank, Row 5+: data
      const headers = ['F_GRD_SR', 'F_GRID_NM', 'CHILD_GRID_SR NO', 'M_GRID_NM', 'G_CHILD_SR NO', 'G_CHILD_GRID_VAL', 'FULL FORM', 'GRID_STATUS'];

      const title  = ['', 'MDM NATIONAL GRID - VERTICAL SEQUENCED', '', '', '', '', '', ''];
      const blank  = ['', '', '', '', '', '', '', ''];
      const sample = [
        ['1', 'FAB', '1.01', 'M_FAB_DIV', '1.01.01', 'K',   'KNIT',   'ACT'],
        ['1', 'FAB', '1.01', 'M_FAB_DIV', '1.01.02', 'W',   'WOVEN',  'ACT'],
        ['1', 'FAB', '1.01', 'M_FAB_DIV', '1.01.03', 'DNM', 'DENIM',  'ACT'],
        ['2', 'FAB', '1.02', 'M_YARN',    '1.02.01', 'C',   'COTTON', 'ACT'],
        ['2', 'FAB', '1.02', 'M_YARN',    '1.02.02', 'P',   'POLYESTER', 'ACT'],
      ];
      // 15 empty rows after samples
      const emptyRows = Array.from({ length: 15 }, () => Array(8).fill(''));

      const aoa = [title, blank, headers, blank, ...sample, ...emptyRows];
      const ws = xlsx.utils.aoa_to_sheet(aoa);
      ws['!cols'] = [{ wch: 10 }, { wch: 12 }, { wch: 16 }, { wch: 26 }, { wch: 14 }, { wch: 22 }, { wch: 32 }, { wch: 14 }];

      const wb = xlsx.utils.book_new();
      xlsx.utils.book_append_sheet(wb, ws, 'NATIONAL_GRID_SEQ');
      xlsx.writeFile(wb, 'NATIONAL_GRID_TEMPLATE.xlsx');
    } catch {
      message.error('Failed to generate template');
    }
  };

  const loadNationalGridStatus = useCallback(async () => {
    setNationalGridStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/national-grid?limit=1`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load national grid status');
      setNationalGridTotal(data.total ?? 0);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load national grid status');
    } finally {
      setNationalGridStatusLoading(false);
    }
  }, []);

  const handleNationalGridUpload = async (file: File) => {
    if (!file.name.match(/\.(xlsx|xls)$/i)) {
      message.error('Please select an Excel file (.xlsx or .xls)');
      return;
    }
    setNationalGridUploading(true);
    setNationalGridProgress(10);
    try {
      const xlsx = await import('xlsx');
      const buf  = await file.arrayBuffer();
      const wb   = xlsx.read(buf, { type: 'array' });
      const ws   = wb.Sheets[wb.SheetNames[0]];

      // Read as 2D array to detect format
      const aoa = xlsx.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' }) as string[][];
      setNationalGridProgress(30);

      type GridRow = { attributeName: string; code: string; fullForm: string | null };
      const rows: GridRow[] = [];
      let skipped = 0;

      // Detect VERTICAL format: Row 3 (index 2) contains M_GRID_NM and G_CHILD_GRID_VAL headers
      const row3Headers = (aoa[2] || []).map((v) => String(v).trim().toUpperCase());
      const isVertical = row3Headers.includes('M_GRID_NM') && row3Headers.includes('G_CHILD_GRID_VAL');

      // Detect BASE_HORIZONTAL format: Row 4 (index 3) col 0 is a real SAP attribute key
      const SKIP = new Set(['VALUE', 'FULL FORM', 'STATUS', 'DIV', 'OK', 'IMP ATBT', 'AGE GROUP', '']);
      const row4 = (aoa[3] || []).map((v) => String(v).trim());
      const isBaseHorizontal = !isVertical && row4.length > 0 && !!row4[0] && !SKIP.has(row4[0]) && !SKIP.has(row4[0].toUpperCase());

      if (isVertical) {
        // Vertical format: headers in Row 3 (index 2), data from Row 5 (index 4)
        const attrIdx   = row3Headers.indexOf('M_GRID_NM');
        const codeIdx   = row3Headers.indexOf('G_CHILD_GRID_VAL');
        const formIdx   = row3Headers.indexOf('FULL FORM');
        const statusIdx = row3Headers.indexOf('GRID_STATUS');

        for (let r = 4; r < aoa.length; r++) {
          const row = aoa[r];
          const attributeName = String(row[attrIdx] ?? '').trim();
          const code          = String(row[codeIdx] ?? '').trim();
          const fullForm      = formIdx >= 0 ? String(row[formIdx] ?? '').trim() || null : null;
          const status        = statusIdx >= 0 ? String(row[statusIdx] ?? '').trim().toUpperCase() : 'ACT';
          if (!attributeName || !code) { skipped++; continue; }
          if (status && status !== 'ACT') { skipped++; continue; } // skip inactive
          rows.push({ attributeName, code, fullForm });
        }
      } else if (isBaseHorizontal) {
        // BASE_HORIZONTAL: discover block starts from Row 4, data from Row 6+
        const blocks: { colIdx: number; attributeName: string }[] = [];
        const seen = new Set<string>();
        for (let c = 0; c < row4.length; c++) {
          const v = row4[c];
          if (v && !SKIP.has(v) && !SKIP.has(v.toUpperCase()) && !seen.has(v)) {
            blocks.push({ colIdx: c, attributeName: v });
            seen.add(v);
          }
        }
        for (let r = 5; r < aoa.length; r++) {
          const row = aoa[r];
          for (const { colIdx, attributeName } of blocks) {
            const code     = String(row[colIdx + 1] ?? '').trim();
            const fullForm = String(row[colIdx + 2] ?? '').trim() || null;
            if (!code) continue;
            rows.push({ attributeName, code, fullForm });
          }
        }
      } else {
        // Simple column format: attribute_name | code | full_form
        const raw = xlsx.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });
        if (raw.length === 0) { message.warning('No rows found in file.'); return; }

        const hdrKeys  = Object.keys(raw[0]).map((h) => h.trim().toLowerCase().replace(/\s+/g, '_'));
        const origKeys = Object.keys(raw[0]);
        const findCol  = (aliases: string[]) => {
          const idx = hdrKeys.findIndex((h) => aliases.includes(h));
          return idx >= 0 ? origKeys[idx] : null;
        };
        const attrCol = findCol(['attribute_name', 'attributename', 'attribute', 'attr', 'sapkey', 'm_grid_nm']);
        const codeCol = findCol(['code', 'value', 'val', 'g_child_grid_val']);
        const formCol = findCol(['full_form', 'fullform', 'description', 'desc', 'full form']);

        if (!attrCol || !codeCol) {
          message.error('File must have "M_GRID_NM" and "G_CHILD_GRID_VAL" columns (or "attribute_name" and "code").');
          return;
        }
        for (const row of raw) {
          const attributeName = String(row[attrCol] ?? '').trim();
          const code          = String(row[codeCol] ?? '').trim();
          const fullForm      = formCol ? String(row[formCol] ?? '').trim() || null : null;
          if (!attributeName || !code) { skipped++; continue; }
          rows.push({ attributeName, code, fullForm });
        }
      }

      if (rows.length === 0) { message.warning(`No valid rows found (${skipped} empty rows skipped).`); return; }
      setNationalGridProgress(70);

      // POST to backend
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/national-grid/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ rows }),
      });
      setNationalGridProgress(95);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Import failed');
      message.success(`${data.upserted} rows upserted${skipped ? ` (${skipped} empty rows skipped)` : ''}.`);
      await loadNationalGridStatus();
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setNationalGridUploading(false);
      setTimeout(() => setNationalGridProgress(0), 1500);
      if (nationalGridFileRef.current) nationalGridFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Body Fabric Consumption ───────────────────────────────
  const loadBodyFabConsStatus = useCallback(async () => {
    setBodyFabConsStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/body-fabric-consumption/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load status');
      setBodyFabConsTotal(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load body fabric consumption status');
    } finally {
      setBodyFabConsStatusLoading(false);
    }
  }, []);

  const downloadBodyFabConsTemplate = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/body-fabric-consumption/template`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => {
        if (!r.ok) throw new Error('Download failed');
        return r.blob();
      })
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'ROUGH-FAB_CONSUMPTION_MASTER_TEMPLATE.xlsx';
        a.click();
      })
      .catch(() => message.error('Failed to download template'));
  };

  const downloadBodyFabConsData = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/body-fabric-consumption/download`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => {
        if (!r.ok) throw new Error('Download failed');
        return r.blob();
      })
      .then((blob) => {
        const today = new Date().toISOString().slice(0, 10);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `ROUGH-FAB_CONSUMPTION_MASTER_${today}.xlsx`;
        a.click();
      })
      .catch(() => message.error('Failed to download body fabric consumption data'));
  };

  const handleBodyFabConsUpload = async (file: File) => {
    setBodyFabConsUploading(true);
    setBodyFabConsProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setBodyFabConsProgress((prev) => Math.min(prev + 5, 90));
      }, 400);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/body-fabric-consumption/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setBodyFabConsProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setBodyFabConsTotal(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setBodyFabConsUploading(false);
      setTimeout(() => setBodyFabConsProgress(0), 1500);
      if (bodyFabConsFileRef.current) bodyFabConsFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Precise Body Article Consumption ─────────────
  const loadPreciseBodyArticleStatus = useCallback(async () => {
    setPreciseBodyArticleStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/precise-body-article/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load status');
      setPreciseBodyArticleTotal(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load precise body article status');
    } finally {
      setPreciseBodyArticleStatusLoading(false);
    }
  }, []);

  const downloadPreciseBodyArticleTemplate = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/precise-body-article/template`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => { if (!r.ok) throw new Error('Download failed'); return r.blob(); })
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'PRECISE_BODY_ARTICLE_TEMPLATE.xlsx';
        a.click();
      })
      .catch(() => message.error('Failed to download template'));
  };

  const downloadPreciseBodyArticleData = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/precise-body-article/download`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => { if (!r.ok) throw new Error('Download failed'); return r.blob(); })
      .then((blob) => {
        const today = new Date().toISOString().slice(0, 10);
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `PRECISE_BODY_ARTICLE_${today}.xlsx`;
        a.click();
      })
      .catch(() => message.error('Failed to download precise body article data'));
  };

  const handlePreciseBodyArticleUpload = async (file: File) => {
    setPreciseBodyArticleUploading(true);
    setPreciseBodyArticleProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setPreciseBodyArticleProgress((prev) => Math.min(prev + 5, 90));
      }, 400);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/precise-body-article/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setPreciseBodyArticleProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setPreciseBodyArticleTotal(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setPreciseBodyArticleUploading(false);
      setTimeout(() => setPreciseBodyArticleProgress(0), 1500);
      if (preciseBodyArticleFileRef.current) preciseBodyArticleFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Precise Fabric Article Data ─────────────────
  const loadPreciseFabricArticleStatus = useCallback(async () => {
    setPreciseFabricArticleStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/precise-fabric-article-data/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load status');
      setPreciseFabricArticleMeta(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load precise fabric article data status');
    } finally {
      setPreciseFabricArticleStatusLoading(false);
    }
  }, []);

  const downloadPreciseFabricArticleFile = async (kind: 'template' | 'export') => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/precise-fabric-article-data/${kind}`;
    try {
      const res = await fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) throw new Error('Download failed');
      const blob = await res.blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = kind === 'template'
        ? 'PRECISE_FABRIC_ARTICLE_DATA_TEMPLATE.xlsx'
        : `PRECISE_FABRIC_ARTICLE_DATA_${new Date().toISOString().slice(0, 10)}.xlsx`;
      a.click();
    } catch {
      message.error(kind === 'template' ? 'Failed to download template' : 'Failed to export precise fabric article data');
    }
  };

  const handlePreciseFabricArticleUpload = async (file: File) => {
    setPreciseFabricArticleUploading(true);
    setPreciseFabricArticleProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const interval = setInterval(() => setPreciseFabricArticleProgress((p) => Math.min(p + 5, 90)), 300);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/precise-fabric-article-data/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(interval);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      setPreciseFabricArticleProgress(100);
      message.success(`Uploaded ${data.data?.inserted ?? 0} rows to precise_fabric_article_data`);
      await loadPreciseFabricArticleStatus();
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setPreciseFabricArticleUploading(false);
      setTimeout(() => setPreciseFabricArticleProgress(0), 1500);
      if (preciseFabricArticleFileRef.current) preciseFabricArticleFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Value Addition Accessories Cost ──────────────
  const loadVaacStatus = useCallback(async () => {
    setVaacStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/value-addition-accessories-cost/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load status');
      setVaacTotal(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load value addition accessories cost status');
    } finally {
      setVaacStatusLoading(false);
    }
  }, []);

  const downloadVaacTemplate = () => {
    const token = localStorage.getItem('authToken');
    fetch(`${APP_CONFIG.api.baseURL}/admin/value-addition-accessories-cost/template`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((r) => { if (!r.ok) throw new Error('Download failed'); return r.blob(); })
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'VAL_ADD_ACC_COST_TEMPLATE.xlsx';
        a.click();
      })
      .catch(() => message.error('Failed to download template'));
  };

  const downloadVaacData = () => {
    const token = localStorage.getItem('authToken');
    fetch(`${APP_CONFIG.api.baseURL}/admin/value-addition-accessories-cost/download`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then((r) => { if (!r.ok) throw new Error('Download failed'); return r.blob(); })
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `VAL_ADD_ACC_COST_${new Date().toISOString().slice(0, 10)}.xlsx`;
        a.click();
      })
      .catch(() => message.error('Failed to download value addition accessories cost data'));
  };

  const handleVaacUpload = async (file: File) => {
    setVaacUploading(true);
    setVaacProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setVaacProgress((prev) => Math.min(prev + 5, 90));
      }, 400);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/value-addition-accessories-cost/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setVaacProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(data.message);
      setVaacTotal(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setVaacUploading(false);
      setTimeout(() => setVaacProgress(0), 1500);
      if (vaacFileRef.current) vaacFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Major Category Details ───────────────────────
  const loadMcdStatus = useCallback(async () => {
    setMcdStatusLoading(true);
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/major-category-details/status`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to load status');
      setMcdTotal(data.data);
    } catch (err: any) {
      message.error(err?.message || 'Failed to load status');
    } finally {
      setMcdStatusLoading(false);
    }
  }, []);

  const downloadMcdTemplate = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/major-category-details/template`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = 'MAJOR_CATEGORY_DETAILS_TEMPLATE.xlsx';
        a.click();
      })
      .catch(() => message.error('Download failed'));
  };

  const downloadMcdData = () => {
    const token = localStorage.getItem('authToken');
    const url = `${APP_CONFIG.api.baseURL}/admin/major-category-details/download`;
    return fetch(url, { headers: token ? { Authorization: `Bearer ${token}` } : {} })
      .then((r) => r.blob())
      .then((blob) => {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `MAJOR_CATEGORY_DETAILS_${new Date().toISOString().slice(0, 10)}.xlsx`;
        a.click();
      })
      .catch(() => message.error('Download failed'));
  };

  const handleMcdUpload = async (file: File) => {
    setMcdUploading(true);
    setMcdProgress(0);
    try {
      const token = localStorage.getItem('authToken');
      const formData = new FormData();
      formData.append('file', file);
      const progressInterval = setInterval(() => {
        setMcdProgress((prev) => Math.min(prev + 5, 90));
      }, 400);
      const res = await fetch(`${APP_CONFIG.api.baseURL}/admin/major-category-details/upload`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });
      clearInterval(progressInterval);
      setMcdProgress(100);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Upload failed');
      message.success(`Uploaded ${data.data?.inserted ?? 0} rows successfully`);
      loadMcdStatus();
    } catch (err: any) {
      message.error(err?.message || 'Upload failed');
    } finally {
      setMcdUploading(false);
      setTimeout(() => setMcdProgress(0), 1500);
      if (mcdFileRef.current) mcdFileRef.current.value = '';
    }
  };

  // ─────────────────────────────── Boot ───────────────────────────────
  useEffect(() => {
    loadData();
    loadVendorStatus();
    loadSnowflakeStatus();
    loadMajCatGridStatus();
    loadMandatoryGridStatus();
    loadSizeMasterStatus();
    loadSetMcMasterStatus();
    loadGmSizeMasterStatus();
    loadColorMasterStatus();
    loadFabricArticleDataStatus();
    loadFabricArticleMasterStatus();
    loadFabricGridStatus();
    loadBodyArticleDataStatus();
    loadBroaderMenuStatus();
    loadSegmentMasterStatus();
    loadMvgrMappingStatus();
    loadBasicAccessoriesStatus();
    loadCmpCostMasterStatus();
    loadNationalGridStatus();
    loadPipelineStatus();
    loadFabricRawStatus();
    loadGmRawStatus();
    loadBodyFabConsStatus();
    loadPreciseBodyArticleStatus();
    loadBasicTrimMasterStatus();
    loadPreciseFabricArticleStatus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadVendorStatus, loadSnowflakeStatus, loadMajCatGridStatus, loadMandatoryGridStatus, loadSizeMasterStatus, loadSetMcMasterStatus, loadGmSizeMasterStatus, loadColorMasterStatus, loadFabricArticleDataStatus, loadFabricArticleMasterStatus, loadFabricGridStatus, loadBodyArticleDataStatus, loadBroaderMenuStatus, loadSegmentMasterStatus, loadMvgrMappingStatus, loadBasicAccessoriesStatus, loadCmpCostMasterStatus, loadNationalGridStatus, loadPipelineStatus, loadFabricRawStatus, loadGmRawStatus, loadBodyFabConsStatus, loadPreciseBodyArticleStatus, loadBasicTrimMasterStatus, loadPreciseFabricArticleStatus]);

  const loadData = async () => {
    setLoading(true);
    try {
      const [expenses, images, detailed] = await Promise.all([
        api.getExpenseAnalytics(),
        api.getImageUsageAnalytics(),
        api.getDetailedExpenses({ limit: DETAILED_CHUNK }),
      ]);
      setExpenseData(expenses);
      setImageData(images);
      setDetailedExpenses(detailed.rows);
      setDetailedTotal(detailed.total);
      setDetailedPage(1);
    } catch (error) {
      message.error('Failed to load admin data');
      console.error('Error loading admin data:', error);
    } finally {
      setLoading(false);
    }
  };

  // Pager moved: if the new page needs rows not loaded yet, fetch the next 250-row
  // chunk(s) from offset = rows already loaded, then show the page.
  const handleDetailedPageChange = async (page: number, pageSize: number) => {
    setDetailedPage(page);
    setDetailedPageSize(pageSize);
    const needed = Math.min(page * pageSize, detailedTotal);
    if (needed <= detailedExpenses.length || detailedFetchingRef.current) return;
    detailedFetchingRef.current = true;
    setDetailedLoadingMore(true);
    try {
      let loaded = detailedExpenses;
      while (loaded.length < needed) {
        const chunk = await api.getDetailedExpenses({ limit: DETAILED_CHUNK, offset: loaded.length });
        if (chunk.rows.length === 0) break;
        loaded = [...loaded, ...chunk.rows];
        setDetailedTotal(chunk.total);
      }
      setDetailedExpenses(loaded);
    } catch (error) {
      message.error('Failed to load more expense rows');
      console.error('Error loading more detailed expenses:', error);
    } finally {
      detailedFetchingRef.current = false;
      setDetailedLoadingMore(false);
    }
  };

  const expenseColumns: DataTableColumn<any>[] = [
    { title: 'Status', dataIndex: 'status', key: 'status' },
    { title: 'Count', dataIndex: 'count', key: 'count' },
    {
      title: 'Total Cost',
      key: 'costPrice',
      render: (_v, record) => `$${record.totalCostPrice?.toFixed(2) || '0.00'}`,
    },
  ];

  const detailedExpenseColumns: DataTableColumn<any>[] = [
    {
      title: 'Image',
      key: 'image',
      width: 80,
      align: 'center',
      render: (_v, record) =>
        record.imageUrl ? (
          <Button variant="link" size="icon" onClick={() => window.open(record.imageUrl, '_blank')} title="View image">
            <Eye />
          </Button>
        ) : (
          <span className="text-muted-foreground">—</span>
        ),
    },
    {
      title: 'Article',
      dataIndex: 'imageName',
      key: 'imageName',
      render: (imageName: string, record) => record.articleNumber || imageName || '—',
    },
    {
      title: 'Input Tokens',
      dataIndex: 'inputTokens',
      key: 'inputTokens',
      align: 'right',
      render: (val: number) => val?.toLocaleString() || '0',
    },
    {
      title: 'Output Tokens',
      dataIndex: 'outputTokens',
      key: 'outputTokens',
      align: 'right',
      render: (val: number) => val?.toLocaleString() || '0',
    },
    {
      title: 'Total Tokens',
      key: 'totalTokens',
      align: 'right',
      render: (_v, record) => ((record.inputTokens || 0) + (record.outputTokens || 0)).toLocaleString(),
    },
    {
      title: 'Cost',
      dataIndex: 'cost',
      key: 'cost',
      align: 'right',
      render: (val: number) => `$${val?.toFixed(4) || '0.0000'}`,
    },
  ];

  const statusBreakdownData = expenseData?.statusBreakdown
    ? Object.entries(expenseData.statusBreakdown).map(([status, data]: [string, any]) => ({
        key: status,
        status,
        count: data.count,
        totalCostPrice: data.totalCostPrice,
        totalSellingPrice: data.totalSellingPrice,
      }))
    : [];

  return (
    <div className="page-scroll-enabled p-3">
      {/* ─── Header ─── */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-4 rounded-2xl bg-slate-800 px-6 py-4 text-white shadow-lg">
        <h1 className="m-0 text-xl font-bold text-white">Admin Dashboard</h1>
        {/* Section links (design option B) — replaces the old "On this page" side box. */}
        <JumpNav
          items={[
            { id: 'pipelines', label: 'Pipelines', count: 3 },
            { id: 'vendor', label: 'Vendor sync' },
            { id: 'snowflake', label: 'Snowflake sync' },
            { id: 'masters', label: 'Master data', count: MASTER_DATA_COUNT },
            { id: 'analytics', label: 'Analytics' },
            { id: 'weave-wise-mc', label: 'Weave Wise MC' },
          ]}
        />
        <div className="flex flex-wrap gap-2">
          <Button
            onClick={() => navigate('/admin/expense-change-requests')}
            variant="outline"
            className="border-white/30 bg-white/10 text-white hover:bg-white/20 hover:text-white"
          >
            <ClipboardList />
            Change Requests
          </Button>
          <Button
            onClick={() => navigate('/admin/expense-audit-log')}
            variant="outline"
            className="border-white/30 bg-white/10 text-white hover:bg-white/20 hover:text-white"
            title="Every request raised, every stage action, and every write to a master table"
          >
            <History />
            Audit Log
          </Button>
          <Button onClick={loadData} disabled={loading} className="bg-white font-bold text-slate-800 hover:bg-slate-100">
            <RotateCw className={loading ? 'animate-spin' : ''} />
            Refresh
          </Button>
        </div>
      </div>

      <Spinner spinning={loading}>
        <div className="flex flex-col gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-5">
        <section id="pipelines" className="scroll-mt-3 overflow-hidden rounded-xl border border-border bg-card">
          <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3">
            <h2 className="m-0 text-[17px] font-bold">Pipelines</h2>
            <Button
              size="sm"
              variant="outline"
              onClick={() => { loadPipelineStatus(); loadFabricRawStatus(); loadGmRawStatus(); }}
              disabled={pipelineStatusLoading || fabricRawStatusLoading || gmRawStatusLoading}
            >
              <RotateCw className={pipelineStatusLoading || fabricRawStatusLoading || gmRawStatusLoading ? 'animate-spin' : ''} />
              Refresh status
            </Button>
          </div>
          <PipelineRow
            name="raw_articles"
            counts={pipelineStatus}
            loading={pipelineStatusLoading}
            onView={() => navigate('/admin/expense/raw-articles')}
            runAction={pipelineStatus ? (
              <Popconfirm
                                  title="Run VLM Extraction?"
                                  description="This will process up to 10 PENDING/FAILED rows, run VLM on each image, and push results to extraction_results_flat. Runs in background."
                                  onConfirm={triggerExtraction}
                                  okText="Yes, run now"
                                  cancelText="Cancel"
                                  disabled={pipelineStatus.PENDING + pipelineStatus.FAILED === 0}
                                >
                                  <Button
                                    disabled={extractionRunning || pipelineStatus.PENDING + pipelineStatus.FAILED === 0}
                                    size="sm"
              className={SLATE_PRIMARY_BTN}
                                  >
                                    <RefreshCw className={extractionRunning ? 'animate-spin' : ''} />
                                    {extractionRunning
                                      ? 'Starting...'
                                      : `Run Extraction (${pipelineStatus.PENDING + pipelineStatus.FAILED} queued)`}
                                  </Button>
                                </Popconfirm>
            ) : null}
            message={extractionMessage && <Alert type="info" showIcon message={extractionMessage} />}
          />
          <PipelineRow
            name="fabric_raw_data"
            counts={fabricRawStatus}
            loading={fabricRawStatusLoading}
            onView={() => navigate('/admin/expense/fabric-article-data')}
            runAction={fabricRawStatus ? (
              <Popconfirm
                                title="Run Fabric Raw Processing?"
                                description="This will process up to 20 PENDING rows: upload images to R2 and save records to fabric_article_data. Runs in background."
                                onConfirm={triggerFabricRawProcessing}
                                okText="Yes, run now"
                                cancelText="Cancel"
                                disabled={fabricRawStatus.PENDING === 0}
                              >
                                <Button
                                  disabled={fabricRawRunning || fabricRawStatus.PENDING === 0}
                                  size="sm"
              className={SLATE_PRIMARY_BTN}
                                >
                                  <RefreshCw className={fabricRawRunning ? 'animate-spin' : ''} />
                                  {fabricRawRunning
                                    ? 'Starting...'
                                    : `Run Processing (${fabricRawStatus.PENDING} queued)`}
                                </Button>
                              </Popconfirm>
            ) : null}
            message={fabricRawMessage && <Alert type="info" showIcon message={fabricRawMessage} />}
          />
          <PipelineRow
            name="gm_raw_data"
            counts={gmRawStatus}
            loading={gmRawStatusLoading}
            onView={() => navigate('/gm-article')}
            runAction={gmRawStatus ? (
              <Popconfirm
                                title="Run GM Raw Processing?"
                                description="This will process up to 20 PENDING rows: upload images to R2 and save records to gm_article_data. Runs in background."
                                onConfirm={triggerGmRawProcessing}
                                okText="Yes, run now"
                                cancelText="Cancel"
                                disabled={gmRawStatus.PENDING === 0}
                              >
                                <Button
                                  disabled={gmRawRunning || gmRawStatus.PENDING === 0}
                                  size="sm"
              className={SLATE_PRIMARY_BTN}
                                >
                                  <RefreshCw className={gmRawRunning ? 'animate-spin' : ''} />
                                  {gmRawRunning
                                    ? 'Starting...'
                                    : `Run Processing (${gmRawStatus.PENDING} queued)`}
                                </Button>
                              </Popconfirm>
            ) : null}
            message={gmRawMessage && <Alert type="info" showIcon message={gmRawMessage} />}
          />
          <div className="border-t border-border bg-muted/30 px-5 py-4">
            <div className="mb-2 text-[13px] font-semibold">Fetch SRM presentations → raw_articles</div>
            <div>
              <div className="mb-2 text-[13px] font-semibold">Fetch Presentations to raw_articles</div>
              <div className="mb-2.5 text-xs text-muted-foreground">
                Saves SRM presentations to <code className="rounded bg-muted px-1 py-0.5">raw_articles</code> as <strong>PENDING</strong> — no VLM triggered.
                {testFetchMode === 'date' && (
                  <span className="ml-1.5 text-amber-700 dark:text-amber-400">
                    ⚠ Only dates on or after <strong>27 May 2026</strong> allowed.
                  </span>
                )}
              </div>

              {/* Mode toggle */}
              <div className="mb-3 flex gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  className={testFetchMode === 'date' ? SLATE_PRIMARY_BTN : undefined}
                  onClick={() => {
                    setTestFetchMode('date');
                    setTestResult(null);
                    setTestError(null);
                  }}
                >
                  By Date
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  className={testFetchMode === 'ppt' ? SLATE_PRIMARY_BTN : undefined}
                  onClick={() => {
                    setTestFetchMode('ppt');
                    setTestResult(null);
                    setTestError(null);
                  }}
                >
                  By PPT Number
                </Button>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {testFetchMode === 'date' ? (
                  <DatePicker
                    value={testAfterDate}
                    onChange={(val) => {
                      // enforce cutoff client-side too
                      if (val && val.isBefore(RAW_ARTICLES_MIN_DATE, 'day')) {
                        setTestAfterDate(RAW_ARTICLES_MIN_DATE);
                      } else {
                        setTestAfterDate(val);
                      }
                      setTestResult(null);
                      setTestError(null);
                    }}
                    placeholder="Received on or after"
                    className="max-w-[200px]"
                    disabled={testFetching}
                  />
                ) : (
                  <Input
                    placeholder="e.g. PRES-00831"
                    value={testPptInput}
                    onChange={(e) => {
                      setTestPptInput(e.target.value.toUpperCase());
                      setTestResult(null);
                      setTestError(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') runTestApiFetch();
                    }}
                    className="max-w-[200px] font-mono font-semibold"
                    disabled={testFetching}
                  />
                )}
                <Button
                  onClick={runTestApiFetch}
                  disabled={testFetching || (testFetchMode === 'date' ? !testAfterDate : !testPptInput.trim())}
                  variant="outline"
                  className="border-slate-800 font-semibold text-slate-800 dark:border-slate-200 dark:text-slate-200"
                >
                  <Search className={testFetching ? 'animate-spin' : ''} />
                  {testFetching ? 'Fetching...' : 'Fetch to Raw Articles'}
                </Button>
              </div>
            </div>

            {testError && (
              <Alert type="error" showIcon className="mt-2.5" message="Error" description={testError} />
            )}

            {testResult && (
              <Alert
                type={testResult.errors > 0 ? 'warning' : (testResult.matched ?? testResult.inserted) === 0 ? 'info' : 'success'}
                showIcon
                className="mt-2.5"
                message={
                  testFetchMode === 'date' ? (
                    <span>
                      Results for <strong>{testResult.after_date}</strong> onwards
                      <span className="ml-2 text-xs font-normal text-muted-foreground">
                        · {(testResult.total_from_api ?? 0).toLocaleString()} total from API · {(testResult.date_filtered ?? 0).toLocaleString()} too old ·{' '}
                        <strong>{(testResult.matched ?? 0).toLocaleString()}</strong> matched
                      </span>
                    </span>
                  ) : (
                    <span>
                      Results for <strong>{testResult.ppt_no}</strong> · <strong>{testResult.matched ?? 0}</strong> rows in SRM API
                    </span>
                  )
                }
                description={
                  <div className="mt-1 flex flex-wrap gap-3">
                    <span>
                      <strong className="text-emerald-600">{testResult.inserted}</strong> new rows inserted (PENDING)
                    </span>
                    <span className="text-muted-foreground">·</span>
                    <span>
                      <strong>{testResult.skipped}</strong> already existed (skipped)
                    </span>
                    {testResult.errors > 0 && (
                      <>
                        <span className="text-muted-foreground">·</span>
                        <span>
                          <strong className="text-rose-600">{testResult.errors}</strong> errors
                        </span>
                      </>
                    )}
                    {testResult.message && (
                      <span className="italic text-muted-foreground">{testResult.message}</span>
                    )}
                  </div>
                }
              />
            )}
          </div>
        </section>

        <section id="vendor" className="scroll-mt-3 rounded-xl border border-border bg-card px-5 py-4">
          <Spinner spinning={vendorStatusLoading}>
            <div className="flex flex-wrap items-center gap-x-7 gap-y-3">
              <div className="flex min-w-[180px] flex-col">
                <h2 className="m-0 text-[17px] font-bold">Vendor master sync</h2>
                <span className="text-[12.5px] text-muted-foreground">Daily at 11:00 AM and 3:00 PM IST</span>
              </div>
              {vendorStatus ? (
                <>
                  <div className="flex flex-col">
                    <span className="text-[12px] text-muted-foreground">Records</span>
                    <strong className="text-[15px] tabular-nums">{vendorStatus.count.toLocaleString('en-IN')}</strong>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-[12px] text-muted-foreground">Last sync</span>
                    <strong className="text-[15px]">
                      {vendorStatus.lastSyncedAt
                        ? new Date(vendorStatus.lastSyncedAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST'
                        : 'Never'}
                    </strong>
                  </div>
                  <div className="flex min-w-0 flex-col" title="v2srm Supabase · public.vendors (from SAP) — 11:00 and 15:00 IST">
                    <span className="text-[12px] text-muted-foreground">Source</span>
                    <span className="truncate font-mono text-[12.5px]">v2srm vendors</span>
                  </div>
                </>
              ) : (
                <span className="text-[13px] text-muted-foreground">Could not load vendor master status</span>
              )}
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => navigate('/admin/expense/vendor-master')}>
                  <Eye />
                  View data
                </Button>
                <Button size="icon" variant="ghost" className="h-8 w-8" onClick={loadVendorStatus} disabled={vendorStatusLoading} aria-label="Refresh vendor sync status" title="Refresh status">
                  <RotateCw className={vendorStatusLoading ? 'animate-spin' : ''} />
                </Button>
                <Popconfirm
                  title="Trigger Vendor Master Sync?"
                  description="Fetch all vendors from v2srm and upsert into master_vendor_details. This may take a minute."
                  onConfirm={runVendorSync}
                  okText="Yes, sync now"
                  cancelText="Cancel"
                >
                  <Button size="sm" disabled={vendorSyncing} className={SLATE_PRIMARY_BTN}>
                    <RefreshCw className={vendorSyncing ? 'animate-spin' : ''} />
                    {vendorSyncing ? 'Syncing...' : 'Sync Now'}
                  </Button>
                </Popconfirm>
              </div>
            </div>
            {vendorStatus?.inProgress && (
              <div className="mt-2 flex items-center gap-1.5 text-[13px] text-blue-700 dark:text-blue-300">
                <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Sync in progress…
              </div>
            )}
            {vendorStatus?.lastResult && (
              <div className="mt-2 text-[12.5px]">
                <span className="text-muted-foreground">Last run: </span>
                {vendorStatus.lastResult.error ? (
                  <span className="font-mono text-red-700 dark:text-red-400">Failed — {vendorStatus.lastResult.error}</span>
                ) : (
                  <span className="text-green-800 dark:text-green-400">
                    {vendorStatus.lastResult.upserted.toLocaleString('en-IN')} records in {vendorStatus.lastResult.pages} pages ({(vendorStatus.lastResult.durationMs / 1000).toFixed(1)}s)
                  </span>
                )}
              </div>
            )}
          </Spinner>
        </section>

        <section id="snowflake" className="scroll-mt-3 rounded-xl border border-border bg-card px-5 py-4">
          <Spinner spinning={snowflakeStatusLoading}>
            <div className="flex flex-wrap items-center gap-x-7 gap-y-3">
              <div className="flex min-w-[180px] flex-col">
                <h2 className="m-0 text-[17px] font-bold">Snowflake sync</h2>
                <span className="text-[12.5px] text-muted-foreground">Daily at 12:00 AM IST · changed rows only</span>
              </div>
              {snowflakeStatus && !snowflakeStatus.configured ? (
                <span className="text-[13px] text-muted-foreground">Not configured on this server (SNOWFLAKE_* env vars)</span>
              ) : snowflakeStatus ? (
                <>
                  <div className="flex flex-col">
                    <span className="text-[12px] text-muted-foreground">Rows</span>
                    <strong className="text-[15px] tabular-nums">
                      {snowflakeStatus.lastOk?.snowflakeRows != null ? snowflakeStatus.lastOk.snowflakeRows.toLocaleString('en-IN') : '—'}
                    </strong>
                  </div>
                  <div className="flex flex-col">
                    <span className="text-[12px] text-muted-foreground">Last sync</span>
                    <strong className="text-[15px]">
                      {snowflakeStatus.lastOk?.runFinished
                        ? new Date(snowflakeStatus.lastOk.runFinished).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST'
                        : 'Never'}
                    </strong>
                  </div>
                  <div className="flex min-w-0 flex-col" title="Supabase extraction_results_flat (APPROVED) → Snowflake">
                    <span className="text-[12px] text-muted-foreground">Target</span>
                    <span className="truncate font-mono text-[12.5px]">BRONZE.ARTICLE_CREATION_EXTRACTION_RESULTS_FLAT</span>
                  </div>
                </>
              ) : (
                <span className="text-[13px] text-muted-foreground">Could not load Snowflake sync status</span>
              )}
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <Button size="icon" variant="ghost" className="h-8 w-8" onClick={() => loadSnowflakeStatus()} disabled={snowflakeStatusLoading} aria-label="Refresh Snowflake sync status" title="Refresh status">
                  <RotateCw className={snowflakeStatusLoading ? 'animate-spin' : ''} />
                </Button>
                <Popconfirm
                  title="Sync to Snowflake now?"
                  description="Send APPROVED articles added or changed since the last sync to Snowflake, and remove ones no longer approved. Usually under a minute."
                  onConfirm={runSnowflakeSync}
                  okText="Yes, sync now"
                  cancelText="Cancel"
                  disabled={!snowflakeStatus?.configured}
                >
                  <Button size="sm" disabled={snowflakeSyncing || !!snowflakeStatus?.inProgress || !snowflakeStatus?.configured} className={SLATE_PRIMARY_BTN}>
                    <RefreshCw className={snowflakeSyncing || snowflakeStatus?.inProgress ? 'animate-spin' : ''} />
                    {snowflakeSyncing || snowflakeStatus?.inProgress ? 'Syncing...' : 'Sync Now'}
                  </Button>
                </Popconfirm>
              </div>
            </div>
            {snowflakeStatus?.inProgress && (
              <div className="mt-2 flex items-center gap-1.5 text-[13px] text-blue-700 dark:text-blue-300">
                <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Sync in progress…
              </div>
            )}
            {snowflakeStatus?.lastRun && (
              <div className="mt-2 text-[12.5px]">
                <span className="text-muted-foreground">Last run: </span>
                {snowflakeStatus.lastRun.status === 'FAIL' ? (
                  <span className="font-mono text-red-700 dark:text-red-400">Failed — {snowflakeStatus.lastRun.message}</span>
                ) : (
                  <span className="text-green-800 dark:text-green-400">
                    {(snowflakeStatus.lastRun.changedRows ?? 0).toLocaleString('en-IN')} rows sent, {(snowflakeStatus.lastRun.deletedRows ?? 0).toLocaleString('en-IN')} removed
                    {snowflakeStatus.lastRun.runStarted && snowflakeStatus.lastRun.runFinished &&
                      ` (${((new Date(snowflakeStatus.lastRun.runFinished).getTime() - new Date(snowflakeStatus.lastRun.runStarted).getTime()) / 1000).toFixed(1)}s)`}
                    {snowflakeStatus.lastRun.status === 'OK_COUNT_DIFF' && ' · counts differ slightly, next run will catch up'}
                  </span>
                )}
                {snowflakeStatus.lastRun.runFinished && (
                  <span className="text-muted-foreground">
                    {' · '}{new Date(snowflakeStatus.lastRun.runFinished).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST
                    {snowflakeStatus.lastRun.triggeredBy && ` · by ${snowflakeStatus.lastRun.triggeredBy.replace(/^admin:/, '')}`}
                    {snowflakeStatus.lastRun.source && ` · ${snowflakeStatus.lastRun.source}`}
                  </span>
                )}
              </div>
            )}
          </Spinner>
        </section>

        <section id="masters" className="scroll-mt-3 flex flex-col gap-3">
          <SectionHeading title="Master data uploads" meta={`${MASTER_DATA_COUNT} datasets`} />
          <MasterGroup title="FG Attributes & Grid" count={8} notUploaded={((mvgrMappingMeta ? (mvgrMappingMeta.total ?? 0) : null) === 0 ? 1 : 0) + ((majCatGridMeta ? (majCatGridMeta.totalRows ?? majCatGridMeta.totalValues ?? 0) : null) === 0 ? 1 : 0) + ((sizeMasterMeta ? (sizeMasterMeta.total ?? 0) : null) === 0 ? 1 : 0) + ((colorMasterMeta ? (colorMasterMeta.total ?? 0) : null) === 0 ? 1 : 0) + ((mandatoryGridMeta ? (mandatoryGridMeta.totalRows ?? 0) : null) === 0 ? 1 : 0) + ((mcdTotal ? mcdTotal.total : null) === 0 ? 1 : 0) + ((nationalGridTotal) === 0 ? 1 : 0) + ((segmentMasterMeta ? (segmentMasterMeta.total ?? 0) : null) === 0 ? 1 : 0)}>
            <MasterDataCard
              title="FG Major Category Grid Values"
              description="Dropdown Values"
              rows={majCatGridMeta ? (majCatGridMeta.totalRows ?? majCatGridMeta.totalValues ?? 0) : null}
              lastUpload={majCatGridMeta?.uploadedAt ?? null}
              loading={majCatGridStatusLoading}
              busy={majCatGridUploading}
              onView={() => navigate('/admin/expense/major-category-grid')}
              onDownload={downloadMajCatGridData}
              onTemplate={downloadMajCatTemplate}
              onRefresh={loadMajCatGridStatus}
              details={
                <>
                  {majCatGridMeta ? (
                    <Descriptions bordered>
                      <Descriptions.Item label="Last Upload">
                        {majCatGridMeta.uploadedAt
                          ? new Date(majCatGridMeta.uploadedAt).toLocaleString('en-IN', {
                              timeZone: 'Asia/Kolkata',
                              dateStyle: 'medium',
                              timeStyle: 'short',
                            }) + ' IST'
                          : <span className="text-muted-foreground">Unknown</span>}
                      </Descriptions.Item>
                      <Descriptions.Item label="File">
                        <span className="font-mono text-xs">{majCatGridMeta.fileName || '—'}</span>
                      </Descriptions.Item>
                      <Descriptions.Item label="Major Categories">
                        <Badge variant="info">{(majCatGridMeta.categoriesCount ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Attribute Slots">
                        <Badge variant="secondary">{(majCatGridMeta.attributesCount ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Data Rows Parsed">
                        <Badge variant="success">{(majCatGridMeta.totalRows ?? majCatGridMeta.totalValues ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Rows Skipped">
                        <Badge variant={(majCatGridMeta.skippedRows ?? 0) > 0 ? 'warning' : 'secondary'}>
                          {(majCatGridMeta.skippedRows ?? 0).toLocaleString()}
                        </Badge>
                      </Descriptions.Item>
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No grid uploaded yet"
                      description="Upload ALL_300_GRIDS_SEQUENCED.xlsx to enable major-category-scoped dropdown filtering in the Approver page."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Grid Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Upload <strong>ALL_300_GRIDS_SEQUENCED.xlsx</strong> — columns A (Major Category), E (Attribute), G (Allowed Value). Parsing ~318k rows may take 30–60 seconds.
                    </div>

                    <input
                      ref={majCatFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleMajCatGridUpload(file);
                      }}
                    />

                    {majCatGridUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          {majCatJobPhase || 'Processing…'}
                        </div>
                        <Progress value={majCatGridProgress} />
                        <div className="mt-1 text-[11px] text-muted-foreground">{majCatGridProgress}% complete</div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => majCatFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="Size Master"
              description="Sizes per Major Category"
              rows={sizeMasterMeta ? (sizeMasterMeta.total ?? 0) : null}
              lastUpload={sizeMasterMeta?.uploadedAt ?? null}
              loading={sizeMasterStatusLoading}
              busy={sizeMasterUploading}
              onView={() => navigate('/admin/expense/size-master')}
              onDownload={downloadSizeMasterData}
              onTemplate={downloadSizeMasterTemplate}
              onRefresh={loadSizeMasterStatus}
              details={
                <>
                  {sizeMasterMeta && (sizeMasterMeta.total ?? 0) > 0 ? (
                    <Descriptions bordered>
                      {sizeMasterMeta.uploadedAt && (
                        <Descriptions.Item label="Last Upload">
                          {new Date(sizeMasterMeta.uploadedAt).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
                          }) + ' IST'}
                        </Descriptions.Item>
                      )}
                      {sizeMasterMeta.fileName && (
                        <Descriptions.Item label="File">
                          <span className="font-mono text-xs">{sizeMasterMeta.fileName}</span>
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="Major Categories">
                        <Badge variant="info">{(sizeMasterMeta.categories ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Total Rows">
                        <Badge variant="secondary">{(sizeMasterMeta.total ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Active (ACT)">
                        <Badge variant="success">{(sizeMasterMeta.active ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      {sizeMasterMeta.skipped != null && (
                        <Descriptions.Item label="Rows Skipped">
                          <Badge variant={(sizeMasterMeta.skipped ?? 0) > 0 ? 'warning' : 'secondary'}>
                            {(sizeMasterMeta.skipped ?? 0).toLocaleString()}
                          </Badge>
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No size master uploaded yet"
                      description="Upload the SIZE MASTER Excel (sheet COMPILE, columns: DIV, SUB-DIV, MC_CD, MC_DESC, SIZE, SIZE ST) to populate major-category-wise sizes."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Size Master Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Sheet <strong>COMPILE</strong>, headers in row 3, data from row 5 — columns
                      A (DIV), B (SUB-DIV), C (MC_CD), D (MC_DESC), E (SIZE), F (SIZE ST). Replaces the entire table.
                    </div>

                    <input
                      ref={sizeFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleSizeMasterUpload(file);
                      }}
                    />

                    {sizeMasterUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel & replacing table...
                        </div>
                        <Progress value={sizeMasterProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => sizeFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="Set MC Master"
              description="SAP S- MCs of set articles (parent + allowed parts)"
              rows={setMcMasterMeta ? (setMcMasterMeta.total ?? 0) : null}
              lastUpload={setMcMasterMeta?.uploadedAt ?? null}
              loading={setMcMasterStatusLoading}
              busy={setMcMasterUploading}
              onDownload={() => downloadSetMcMasterFile('download', `SET_MC_MASTER_${new Date().toISOString().slice(0, 10)}.xlsx`)}
              onTemplate={() => downloadSetMcMasterFile('template', 'SET_MC_MASTER_TEMPLATE.xlsx')}
              onRefresh={loadSetMcMasterStatus}
              details={
                setMcMasterMeta && (setMcMasterMeta.total ?? 0) > 0 ? (
                  <Descriptions bordered>
                    <Descriptions.Item label="Set Categories">
                      <Badge variant="info">{(setMcMasterMeta.activeSets ?? 0).toLocaleString()} active / {(setMcMasterMeta.sets ?? 0).toLocaleString()}</Badge>
                    </Descriptions.Item>
                    <Descriptions.Item label="Allowed Parts">
                      <Badge variant="secondary">{(setMcMasterMeta.parts ?? 0).toLocaleString()}</Badge>
                    </Descriptions.Item>
                    <Descriptions.Item label="Active rows without HSN">
                      <Badge variant={(setMcMasterMeta.missingHsn ?? 0) > 0 ? 'warning' : 'success'}>
                        {(setMcMasterMeta.missingHsn ?? 0).toLocaleString()}
                      </Badge>
                    </Descriptions.Item>
                  </Descriptions>
                ) : (
                  <Alert
                    type="warning"
                    showIcon
                    message="No Set MC Master uploaded yet"
                    description="Until it is uploaded no category is a set: set articles cannot be linked or submitted."
                  />
                )
              }
              upload={
                <div className="rounded-md border border-border p-4">
                  <div className="mb-1 font-semibold">Upload Set MC Master Excel</div>
                  <div className="mb-3 text-xs text-muted-foreground">
                    Sheet <strong>SET_MC_MASTER</strong>, headers in row 3, data from row 5 — SET_MAJ_CAT, ROW_TYPE (PARENT / PART),
                    PART_POSITION, PART_MAJ_CAT, S_MC_CODE, S_MC_DES, DIV, SUB_DIV, HSN_CODE, STATUS (ACT / INACT).
                    SET_MAJ_CAT is the S- set category (e.g. S-JB_B_SUIT_SL): only S- categories get the set flow, the plain
                    category stays a normal article. PART_MAJ_CAT is the part&apos;s normal category.
                    Replaces the entire table; a file with any invalid row is rejected.
                  </div>
                  <input
                    ref={setMcFileRef}
                    type="file"
                    accept=".xlsx,.xls"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) handleSetMcMasterUpload(file);
                    }}
                  />
                  {setMcMasterUploading ? (
                    <div className="text-[13px] text-slate-600 dark:text-slate-300">
                      <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                      Checking the file & replacing the table...
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setMcFileRef.current?.click()}
                      className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                    >
                      <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                      <p className="text-[13px]">
                        Click to upload <strong>.xlsx</strong> file
                      </p>
                      <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                    </button>
                  )}
                </div>
              }
            />
            <MasterDataCard
              title="Color Master"
              description="Father / Child Colours"
              rows={colorMasterMeta ? (colorMasterMeta.total ?? 0) : null}
              lastUpload={colorMasterMeta?.uploadedAt ?? null}
              loading={colorMasterStatusLoading}
              busy={colorMasterUploading}
              onView={() => navigate('/admin/expense/color-master')}
              onDownload={downloadColorMasterData}
              onTemplate={downloadColorMasterTemplate}
              onRefresh={loadColorMasterStatus}
              details={
                <>
                  {colorMasterMeta && (colorMasterMeta.total ?? 0) > 0 ? (
                    <Descriptions bordered>
                      {colorMasterMeta.uploadedAt && (
                        <Descriptions.Item label="Last Upload">
                          {new Date(colorMasterMeta.uploadedAt).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
                          }) + ' IST'}
                        </Descriptions.Item>
                      )}
                      {colorMasterMeta.fileName && (
                        <Descriptions.Item label="File">
                          <span className="font-mono text-xs">{colorMasterMeta.fileName}</span>
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="Father Colours">
                        <Badge variant="info">{(colorMasterMeta.fathers ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Total Colours">
                        <Badge variant="secondary">{(colorMasterMeta.total ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      {colorMasterMeta.skipped != null && (
                        <Descriptions.Item label="Rows Skipped">
                          <Badge variant={(colorMasterMeta.skipped ?? 0) > 0 ? 'warning' : 'secondary'}>
                            {(colorMasterMeta.skipped ?? 0).toLocaleString()}
                          </Badge>
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No color master uploaded yet"
                      description="Upload the COLOR CHART MASTER Excel (columns FATHER COLOR, CHILD COLOR, SAP CREATE OLD) to populate the Add Color dropdown."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Color Master Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Columns <strong>FATHER COLOR</strong>, <strong>CHILD COLOR</strong> and
                      {' '}<strong>SAP CREATE OLD</strong> (matched by header name; other columns ignored).
                      Replaces the entire table. Duplicate SAP codes are skipped.
                    </div>

                    <input
                      ref={colorFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleColorMasterUpload(file);
                      }}
                    />

                    {colorMasterUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel & replacing table...
                        </div>
                        <Progress value={colorMasterProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => colorFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="Mandatory Grid"
              description="Field Visibility per Major Category"
              rows={mandatoryGridMeta ? (mandatoryGridMeta.totalRows ?? 0) : null}
              lastUpload={mandatoryGridMeta?.uploadedAt ?? null}
              loading={mandatoryGridStatusLoading}
              busy={mandatoryGridUploading}
              onView={() => navigate('/admin/expense/mandatory-grid')}
              onDownload={downloadMandatoryGridData}
              onTemplate={downloadMandatoryTemplate}
              onRefresh={loadMandatoryGridStatus}
              details={
                <>
                  {mandatoryGridMeta ? (
                    <Descriptions bordered>
                      <Descriptions.Item label="Last Upload">
                        {mandatoryGridMeta.uploadedAt
                          ? new Date(mandatoryGridMeta.uploadedAt).toLocaleString('en-IN', {
                              timeZone: 'Asia/Kolkata',
                              dateStyle: 'medium',
                              timeStyle: 'short',
                            }) + ' IST'
                          : <span className="text-muted-foreground">Unknown</span>}
                      </Descriptions.Item>
                      <Descriptions.Item label="File">
                        <span className="font-mono text-xs">{mandatoryGridMeta.fileName || '—'}</span>
                      </Descriptions.Item>
                      <Descriptions.Item label="Excel Rows (Major Cat.)">
                        <Badge variant="info">{(mandatoryGridMeta.categoriesCount ?? mandatoryGridMeta.totalRows ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="SAP Key Columns">
                        <Badge variant="secondary">{(mandatoryGridMeta.attributesCount ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Visible Fields (1s in Excel)">
                        <Badge variant="success" title="Count of (major_category × SAP_key) cells marked 1 = visible in article card">
                          {(mandatoryGridMeta.activeMappings ?? mandatoryGridMeta.totalValues ?? 0).toLocaleString()}
                        </Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Rows Skipped">
                        <Badge variant={(mandatoryGridMeta.skippedRows ?? 0) > 0 ? 'warning' : 'secondary'}>
                          {(mandatoryGridMeta.skippedRows ?? 0).toLocaleString()}
                        </Badge>
                      </Descriptions.Item>
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No mandatory grid uploaded yet"
                      description="Upload MANDATORY GRID DATA.xlsx — Row 3: SAP keys, Row 4: labels, Row 6+: data rows (1 = visible, 0/empty = hidden)."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Mandatory Grid Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Upload <strong>MANDATORY GRID DATA.xlsx</strong> — Row 3 has SAP keys, Row 4 has labels, Row 5 is empty, Row 6+ are data rows (1 = active/visible, 0 or empty = hidden).
                    </div>

                    <input
                      ref={mandatoryFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleMandatoryGridUpload(file);
                      }}
                    />

                    {mandatoryGridUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel... please wait
                        </div>
                        <Progress value={mandatoryGridProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => mandatoryFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="FG Major Category Details"
              rows={mcdTotal ? mcdTotal.total : null}
              loading={mcdStatusLoading}
              busy={mcdUploading}
              onDownload={downloadMcdData}
              onTemplate={downloadMcdTemplate}
              onRefresh={loadMcdStatus}
              details={
                <>
                  {mcdTotal && mcdTotal.total > 0 ? (
                    <Descriptions bordered>
                      <Descriptions.Item label="Total Rows">
                        <Badge variant="success">{mcdTotal.total.toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Major Categories">
                        {mcdTotal.categories.toLocaleString()}
                      </Descriptions.Item>
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No major category details loaded"
                      description="Upload MAJOR CATEGORY DETAILS Excel. Columns: SEG, DIV, SUB DIV, MAJ CAT, MC CODE, MC DES, HSN CODE, MC STATUS. Data starts at row 4. Replaces the entire table."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Major Category Details Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Columns: <strong>SEG</strong>, <strong>DIV</strong>, <strong>SUB DIV</strong>, <strong>MAJ CAT</strong>, <strong>MC CODE</strong>, <strong>MC DES</strong>, <strong>HSN CODE</strong>, <strong>MC STATUS</strong>.{' '}
                      <strong className="text-destructive">Replaces entire table.</strong>
                    </div>
                    <input
                      ref={mcdFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleMcdUpload(file);
                      }}
                    />
                    {mcdUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel &amp; replacing table...
                        </div>
                        <Progress value={mcdProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => mcdFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="National Grid"
              description="Attribute Values"
              rows={nationalGridTotal}
              loading={nationalGridStatusLoading}
              busy={nationalGridUploading}
              onView={() => navigate('/admin/expense/national-grid')}
              onDownload={downloadNationalGridData}
              onTemplate={downloadNationalGridTemplate}
              onRefresh={loadNationalGridStatus}
              details={
                <>
                  {nationalGridTotal !== null && nationalGridTotal > 0 ? (
                    <Descriptions bordered>
                      <Descriptions.Item label="Total (attribute, code) pairs">
                        <Badge variant="success">{nationalGridTotal.toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Usage">
                        Validated on every article modify before SAP &amp; DB update.
                      </Descriptions.Item>
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No national grid data loaded"
                      description="Upload an Excel with columns attribute_name, code, full_form to populate the validation table. The template below shows the expected format."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload National Grid Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Accepts the vertical sequenced format — columns <strong>M_GRID_NM</strong>, <strong>G_CHILD_GRID_VAL</strong>, <strong>FULL FORM</strong>, <strong>GRID_STATUS</strong>.
                      Only <code>ACT</code> rows are imported. <strong className="text-destructive">Uploading replaces the entire table.</strong>
                    </div>

                    <input
                      ref={nationalGridFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleNationalGridUpload(file);
                      }}
                    />

                    {nationalGridUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing &amp; importing rows...
                        </div>
                        <Progress value={nationalGridProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => nationalGridFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="Segment Master"
              description="Price Segments per Major Category"
              rows={segmentMasterMeta ? (segmentMasterMeta.total ?? 0) : null}
              lastUpload={segmentMasterMeta?.lastUpdated ?? null}
              loading={segmentMasterStatusLoading}
              busy={segmentMasterUploading}
              onView={() => navigate('/admin/expense/segment-master')}
              onDownload={exportSegmentMaster}
              onTemplate={downloadSegmentMasterTemplate}
              onRefresh={loadSegmentMasterStatus}
              details={
                <>
                  {segmentMasterMeta && (segmentMasterMeta.total ?? 0) > 0 ? (
                    <Descriptions bordered>
                      {segmentMasterMeta.lastUpdated && (
                        <Descriptions.Item label="Last Updated">
                          {new Date(segmentMasterMeta.lastUpdated).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
                          }) + ' IST'}
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="Major Categories">
                        <Badge variant="info">{(segmentMasterMeta.categories ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Total Rows">
                        <Badge variant="success">{(segmentMasterMeta.total ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      {segmentMasterMeta.skipped != null && (segmentMasterMeta.skipped ?? 0) > 0 && (
                        <Descriptions.Item label="Rows Skipped">
                          <Badge variant="warning">{(segmentMasterMeta.skipped ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No segment master data"
                      description="Upload the Segment Master Excel (columns: SUB-DIVISION, MAJOR-CATEGORY, SEGMENT_TYPE, MIN, MAX). When MAX = ABOVE, that segment gets max=999999 and further segments for that MC are dropped."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Segment Master Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Columns: <strong>SUB-DIVISION, MAJOR-CATEGORY, SEGMENT_TYPE, MIN, MAX</strong>. When MAX = <code>ABOVE</code>, max becomes 999999 and subsequent segments for that MC are dropped. <strong className="text-destructive">Replaces entire table.</strong>
                    </div>

                    <input
                      ref={segmentFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleSegmentMasterUpload(file);
                      }}
                    />

                    {segmentMasterUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel &amp; replacing table...
                        </div>
                        <Progress value={segmentMasterProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => segmentFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="Fabric Main MVGR Mapping"
              description="MVGR-1 → MVGR-2 codes with full forms"
              rows={mvgrMappingMeta ? (mvgrMappingMeta.total ?? 0) : null}
              lastUpload={mvgrMappingMeta?.lastUpdated ?? null}
              loading={mvgrMappingStatusLoading}
              busy={mvgrMappingUploading}
              onView={() => navigate('/admin/expense/fabric-main-mvgr-mapping')}
              onDownload={() => downloadMvgrMappingFile('export', 'FABRIC_MAIN_MVGR_MAPPING_EXPORT.xlsx')}
              onTemplate={() => downloadMvgrMappingFile('template', 'FABRIC_MAIN_MVGR_MAPPING_TEMPLATE.xlsx')}
              onRefresh={loadMvgrMappingStatus}
              details={
                <>
                  {mvgrMappingMeta && (mvgrMappingMeta.total ?? 0) > 0 ? (
                    <Descriptions bordered>
                      {mvgrMappingMeta.lastUpdated && (
                        <Descriptions.Item label="Last Updated">
                          {new Date(mvgrMappingMeta.lastUpdated).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
                          }) + ' IST'}
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="MVGR-1 Codes">
                        <Badge variant="info">{(mvgrMappingMeta.mvgr1Count ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="MVGR-2 Codes (rows)">
                        <Badge variant="success">{(mvgrMappingMeta.total ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      {(mvgrMappingMeta.skipped ?? 0) > 0 && (
                        <Descriptions.Item label="Rows Skipped">
                          <Badge variant="warning">{(mvgrMappingMeta.skipped ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No MVGR mapping data"
                      description="Upload the MVGR mapping Excel (columns: MVGR-1, MVGR-1 FULL FORM, MVGR-2, MVGR-2 FULL FORM)."
                    />
                  )}
                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Fabric Main MVGR Mapping Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Columns: <strong>MVGR-1, MVGR-1 FULL FORM, MVGR-2, MVGR-2 FULL FORM</strong> (the original "MVGR1 AND MVGR2 MAPPING" sheet works too). Each MVGR-2 is one row; a repeated MVGR-2 keeps the last. <strong className="text-destructive">Replaces entire table.</strong>
                    </div>

                    <input
                      ref={mvgrMappingFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleMvgrMappingUpload(file);
                      }}
                    />

                    {mvgrMappingUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel &amp; replacing table...
                        </div>
                        <Progress value={mvgrMappingProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => mvgrMappingFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>
                </>
              }
            />
          </MasterGroup>
          <MasterGroup title="GM" count={3} notUploaded={((gmMctMeta ? (gmMctMeta.totalRows ?? 0) : null) === 0 ? 1 : 0) + ((gmGridMeta ? (gmGridMeta.totalRows ?? gmGridMeta.totalValues ?? 0) : null) === 0 ? 1 : 0) + ((gmSizeMasterMeta ? (gmSizeMasterMeta.total ?? 0) : null) === 0 ? 1 : 0)}>
            <MasterDataCard
              title="GM Major Category Details"
              rows={gmMctMeta ? (gmMctMeta.totalRows ?? 0) : null}
              lastUpload={gmMctMeta?.uploadedAt ?? null}
              loading={gmMctStatusLoading}
              busy={gmMctUploading}
              onDownload={downloadGMMctData}
              onTemplate={downloadGMMctTemplate}
              onRefresh={loadGMMctStatus}
              details={
                <>
                  {gmMctMeta && (gmMctMeta.totalRows ?? 0) > 0 ? (
                    <Descriptions bordered>
                      <Descriptions.Item label="Last Upload">
                        {gmMctMeta.uploadedAt
                          ? new Date(gmMctMeta.uploadedAt).toLocaleString('en-IN', {
                              timeZone: 'Asia/Kolkata',
                              dateStyle: 'medium',
                              timeStyle: 'short',
                            }) + ' IST'
                          : <span className="text-muted-foreground">Unknown</span>}
                      </Descriptions.Item>
                      <Descriptions.Item label="File">
                        <span className="font-mono text-xs">{gmMctMeta.fileName || '—'}</span>
                      </Descriptions.Item>
                      <Descriptions.Item label="Major Categories">
                        <Badge variant="info">{(gmMctMeta.categoriesCount ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Family Codes">
                        <Badge variant="secondary">{(gmMctMeta.familyCodesCount ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Total Rows">
                        <Badge variant="success">{(gmMctMeta.totalRows ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Rows Skipped">
                        <Badge variant={(gmMctMeta.skippedRows ?? 0) > 0 ? 'warning' : 'secondary'}>
                          {(gmMctMeta.skippedRows ?? 0).toLocaleString()}
                        </Badge>
                      </Descriptions.Item>
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No GM major category details uploaded yet"
                      description="Upload the GM MCT Excel to populate the GM article hierarchy (division → sub-division → major category) and family code mappings."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload GM MCT Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Columns: <strong>seg, div, sub_div, maj_cat_nm</strong> (required), mc_cd, maj_cat_desc, mj_status, archetype, archetype_nm, family_code, family_name, status. Row 1 = headers, data from Row 2. Replaces the entire table.
                    </div>

                    <input
                      ref={gmMctFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleGMMctUpload(file);
                      }}
                    />

                    {gmMctUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          {gmMctJobPhase || 'Processing…'}
                        </div>
                        <Progress value={gmMctProgress} />
                        <div className="mt-1 text-[11px] text-muted-foreground">{gmMctProgress}% complete</div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => gmMctFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="GM Major Category Grid Values"
              rows={gmGridMeta ? (gmGridMeta.totalRows ?? gmGridMeta.totalValues ?? 0) : null}
              lastUpload={gmGridMeta?.uploadedAt ?? null}
              loading={gmGridStatusLoading}
              busy={gmGridUploading}
              onDownload={downloadGMGridData}
              onTemplate={downloadGMGridTemplate}
              onRefresh={loadGMGridStatus}
              details={
                <>
                  {gmGridMeta ? (
                    <Descriptions bordered>
                      <Descriptions.Item label="Last Upload">
                        {gmGridMeta.uploadedAt
                          ? new Date(gmGridMeta.uploadedAt).toLocaleString('en-IN', {
                              timeZone: 'Asia/Kolkata',
                              dateStyle: 'medium',
                              timeStyle: 'short',
                            }) + ' IST'
                          : <span className="text-muted-foreground">Unknown</span>}
                      </Descriptions.Item>
                      <Descriptions.Item label="File">
                        <span className="font-mono text-xs">{gmGridMeta.fileName || '—'}</span>
                      </Descriptions.Item>
                      <Descriptions.Item label="Major Categories">
                        <Badge variant="info">{(gmGridMeta.categoriesCount ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Family Codes">
                        <Badge variant="secondary">{(gmGridMeta.familyCodesCount ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Data Rows">
                        <Badge variant="success">{(gmGridMeta.totalRows ?? gmGridMeta.totalValues ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Rows Skipped">
                        <Badge variant={(gmGridMeta.skippedRows ?? 0) > 0 ? 'warning' : 'secondary'}>
                          {(gmGridMeta.skippedRows ?? 0).toLocaleString()}
                        </Badge>
                      </Descriptions.Item>
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No GM grid uploaded yet"
                      description="Upload the GM major category grid Excel to enable attribute dropdowns on the GM Article new article page."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload GM Grid Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Columns: <strong>div, sub_div, seg, maj_cat_nm</strong> (required), <strong>family_code</strong> (required), mandatory, family_name, status, <strong>grid_val</strong> (required), uom. Row 1 = title, Row 2 = headers, data from Row 3.
                    </div>

                    <input
                      ref={gmGridFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleGMGridUpload(file);
                      }}
                    />

                    {gmGridUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          {gmGridJobPhase || 'Processing…'}
                        </div>
                        <Progress value={gmGridProgress} />
                        <div className="mt-1 text-[11px] text-muted-foreground">{gmGridProgress}% complete</div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => gmGridFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="GM Size Master"
              rows={gmSizeMasterMeta ? (gmSizeMasterMeta.total ?? 0) : null}
              lastUpload={gmSizeMasterMeta?.uploadedAt ?? null}
              loading={gmSizeMasterStatusLoading}
              busy={gmSizeMasterUploading}
              onDownload={() => {
                const token = localStorage.getItem('authToken');
                fetch(`${APP_CONFIG.api.baseURL}/admin/gm-size-master/download`, {
                  headers: token ? { Authorization: `Bearer ${token}` } : {},
                }).then((r) => r.blob()).then((blob) => {
                  const a = document.createElement('a');
                  a.href = URL.createObjectURL(blob);
                  a.download = `GM_SIZE_MASTER_${new Date().toISOString().slice(0, 10)}.xlsx`;
                  a.click();
                }).catch(() => message.error('Failed to download GM size master data'));
              }}
              onTemplate={() => {
                const token = localStorage.getItem('authToken');
                fetch(`${APP_CONFIG.api.baseURL}/admin/gm-size-master/template`, {
                  headers: token ? { Authorization: `Bearer ${token}` } : {},
                }).then((r) => r.blob()).then((blob) => {
                  const a = document.createElement('a');
                  a.href = URL.createObjectURL(blob);
                  a.download = 'GM_SIZE_MASTER_TEMPLATE.xlsx';
                  a.click();
                }).catch(() => message.error('Failed to download template'));
              }}
              onRefresh={loadGmSizeMasterStatus}
              details={
                <>
                  {gmSizeMasterMeta && (gmSizeMasterMeta.total ?? 0) > 0 ? (
                    <Descriptions bordered>
                      <Descriptions.Item label="Last Upload">
                        {gmSizeMasterMeta.uploadedAt
                          ? new Date(gmSizeMasterMeta.uploadedAt).toLocaleString('en-IN', {
                              timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
                            }) + ' IST'
                          : <span className="text-muted-foreground">Unknown</span>}
                      </Descriptions.Item>
                      <Descriptions.Item label="File">
                        <span className="font-mono text-xs">{gmSizeMasterMeta.fileName || '—'}</span>
                      </Descriptions.Item>
                      <Descriptions.Item label="Total Sizes">
                        <Badge variant="success">{(gmSizeMasterMeta.total ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Major Categories">
                        <Badge variant="info">{(gmSizeMasterMeta.categories ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Divisions">
                        <Badge variant="secondary">{(gmSizeMasterMeta.divisions ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No GM size master uploaded yet"
                      description="Upload the GM Size Master Excel to define valid sizes per GM major category."
                    />
                  )}
                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload GM Size Master Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Sheet: <strong>SIZE MASTER</strong>. Columns: SEG, DIV, SUB-DIV, MAJCAT (required), MAJOR_CATEGORY_STATUS, SIZE (required). Headers row 3, data from row 6. Upload replaces the entire table.
                    </div>
                    <input
                      ref={gmSizeMasterFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleGmSizeMasterUpload(file);
                      }}
                    />
                    {gmSizeMasterUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Uploading…
                        </div>
                        <Progress value={gmSizeMasterProgress} />
                        <div className="mt-1 text-[11px] text-muted-foreground">{gmSizeMasterProgress}% complete</div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => gmSizeMasterFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">Click to upload <strong>.xlsx</strong> file</p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>
                </>
              }
            />
          </MasterGroup>
          <MasterGroup title="Fabric & body" count={7} notUploaded={((fabricArticleDataMeta ? (fabricArticleDataMeta.total ?? 0) : null) === 0 ? 1 : 0) + ((fabricArticleMasterMeta ? (fabricArticleMasterMeta.total ?? 0) : null) === 0 ? 1 : 0) + ((fabricGridMeta ? (fabricGridMeta.total ?? 0) : null) === 0 ? 1 : 0) + ((bodyFabConsTotal ? bodyFabConsTotal.total : null) === 0 ? 1 : 0) + ((bodyArticleDataMeta ? (bodyArticleDataMeta.total ?? 0) : null) === 0 ? 1 : 0) + ((cmpCostMasterMeta ? (cmpCostMasterMeta.total ?? 0) : null) === 0 ? 1 : 0)}>
            <MasterDataCard
              title="Fabric Article Data"
              description="Bulk Insert"
              rows={fabricArticleDataMeta ? (fabricArticleDataMeta.total ?? 0) : null}
              lastUpload={fabricArticleDataMeta?.uploadedAt ?? null}
              loading={fabricArticleDataStatusLoading}
              busy={fabricArticleDataUploading}
              onView={() => navigate('/admin/expense/fabric-article-data')}
              onTemplate={downloadFabricArticleDataTemplate}
              onRefresh={loadFabricArticleDataStatus}
              details={
                <>
                  {fabricArticleDataMeta && (fabricArticleDataMeta.total ?? 0) > 0 ? (
                    <Descriptions bordered>
                      {fabricArticleDataMeta.uploadedAt && (
                        <Descriptions.Item label="Last Upload">
                          {new Date(fabricArticleDataMeta.uploadedAt).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
                          }) + ' IST'}
                        </Descriptions.Item>
                      )}
                      {fabricArticleDataMeta.fileName && (
                        <Descriptions.Item label="File">
                          <span className="font-mono text-xs">{fabricArticleDataMeta.fileName}</span>
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="Total Rows">
                        <Badge variant="secondary">{(fabricArticleDataMeta.total ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Synced">
                        <Badge variant="success">{(fabricArticleDataMeta.synced ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Pending">
                        <Badge variant="warning">{(fabricArticleDataMeta.pending ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      {fabricArticleDataMeta.skipped != null && (
                        <Descriptions.Item label="Rows Skipped">
                          <Badge variant={(fabricArticleDataMeta.skipped ?? 0) > 0 ? 'warning' : 'secondary'}>
                            {(fabricArticleDataMeta.skipped ?? 0).toLocaleString()}
                          </Badge>
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No fabric article data uploaded yet"
                      description="Download the Template, fill it (columns marked mand are required) and upload. Rows are saved as UPLOADER fabric articles."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Fabric Article Data Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Use the <strong>Template</strong> format (headers in row 4, data from row 5). Rows are saved as
                      type <strong>UPLOADER</strong>; an existing UPLOADER Fabric Article Number is <strong>updated</strong>.
                      Rows with a blank mandatory column or a value not in Fabric Grid Values are <strong>not uploaded</strong>.
                    </div>

                    <input
                      ref={fabricArticleDataFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleFabricArticleDataUpload(file);
                      }}
                    />

                    {fabricArticleDataUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel & inserting records...
                        </div>
                        <Progress value={fabricArticleDataProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => fabricArticleDataFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}

                    {fabricArticleDataResult && !fabricArticleDataUploading && (
                      <div className="mt-3 rounded-md border border-border">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-3 py-2 text-[12.5px]">
                          <span className="truncate font-mono text-[11px] text-muted-foreground">{fabricArticleDataResult.fileName}</span>
                          <span>Inserted <strong>{fabricArticleDataResult.inserted}</strong></span>
                          <span>Updated <strong>{fabricArticleDataResult.updated}</strong></span>
                          <span className={fabricArticleDataResult.rejected.length ? 'font-semibold text-red-700 dark:text-red-400' : ''}>
                            Not uploaded <strong>{fabricArticleDataResult.rejected.length}</strong>
                          </span>
                          {fabricArticleDataResult.rejected.length > 0 && (
                            <button
                              type="button"
                              onClick={downloadFabricArticleDataErrors}
                              className="ml-auto flex h-7 items-center gap-1.5 rounded-md bg-slate-900 px-3 text-[12px] font-semibold text-white transition-colors hover:bg-slate-700"
                            >
                              <Download className="h-3.5 w-3.5" />
                              Download errors ({fabricArticleDataResult.rejected.length})
                            </button>
                          )}
                        </div>
                        {fabricArticleDataResult.rejected.length > 0 && (
                          <div className="max-h-72 overflow-auto">
                            <table className="w-full text-left text-[12px]">
                              <thead className="sticky top-0 bg-slate-50 text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                                <tr>
                                  <th className="px-3 py-1.5">Excel row</th>
                                  <th className="px-3 py-1.5">Fabric Article Number</th>
                                  <th className="px-3 py-1.5">Why not uploaded</th>
                                </tr>
                              </thead>
                              <tbody>
                                {fabricArticleDataResult.rejected.map((r) => (
                                  <tr key={r.row} className="border-t border-border align-top">
                                    <td className="px-3 py-1.5 font-mono">{r.row}</td>
                                    <td className="px-3 py-1.5 font-mono">{r.fabricArticleNumber || '—'}</td>
                                    <td className="px-3 py-1.5">{r.reasons.join('; ')}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="Fabric Major Category"
              description="Fabric Hierarchy"
              rows={fabricArticleMasterMeta ? (fabricArticleMasterMeta.total ?? 0) : null}
              lastUpload={fabricArticleMasterMeta?.uploadedAt ?? null}
              loading={fabricArticleMasterStatusLoading}
              busy={fabricArticleMasterUploading}
              onView={() => navigate('/admin/expense/fabric-article-master')}
              onDownload={downloadFabricArticleMasterData}
              onTemplate={downloadFabricArticleMasterTemplate}
              onRefresh={loadFabricArticleMasterStatus}
              details={
                <>
                  {fabricArticleMasterMeta && (fabricArticleMasterMeta.total ?? 0) > 0 ? (
                    <Descriptions bordered>
                      {fabricArticleMasterMeta.uploadedAt && (
                        <Descriptions.Item label="Last Upload">
                          {new Date(fabricArticleMasterMeta.uploadedAt).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
                          }) + ' IST'}
                        </Descriptions.Item>
                      )}
                      {fabricArticleMasterMeta.fileName && (
                        <Descriptions.Item label="File">
                          <span className="font-mono text-xs">{fabricArticleMasterMeta.fileName}</span>
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="Major Categories">
                        <Badge variant="info">{(fabricArticleMasterMeta.categories ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Total Rows">
                        <Badge variant="secondary">{(fabricArticleMasterMeta.total ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      {fabricArticleMasterMeta.skipped != null && (
                        <Descriptions.Item label="Rows Skipped">
                          <Badge variant={(fabricArticleMasterMeta.skipped ?? 0) > 0 ? 'warning' : 'secondary'}>
                            {(fabricArticleMasterMeta.skipped ?? 0).toLocaleString()}
                          </Badge>
                        </Descriptions.Item>
                      )}
                      {(fabricArticleMasterMeta.duplicates ?? 0) > 0 && (
                        <Descriptions.Item label="Repeated Rows">
                          <Badge variant="warning">{(fabricArticleMasterMeta.duplicates ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No fabric major categories uploaded yet"
                      description="Upload the Fabric Major Category Excel (columns: SEG, DIV, SUB DIV, MAJ CAT, MC CODE, MC DES, STATUS, HSN CD, ART_TYPE) to populate fabric hierarchy dropdowns."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Fabric Major Category Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Sheet <strong>HIERARCHY MASTER</strong> (or first sheet), the template or the downloaded data file —
                      columns: SEG, DIV, SUB DIV, MAJ CAT, MC CODE, MC DES, STATUS, HSN CD, ART_TYPE. Replaces the entire table; repeated rows are added once.
                    </div>

                    <input
                      ref={fabricArticleFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleFabricArticleMasterUpload(file);
                      }}
                    />

                    {fabricArticleMasterUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel & replacing table...
                        </div>
                        <Progress value={fabricArticleMasterProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => fabricArticleFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="Fabric Grid Values"
              description="FAB Dropdown Values"
              rows={fabricGridMeta ? (fabricGridMeta.total ?? 0) : null}
              lastUpload={fabricGridMeta?.uploadedAt ?? null}
              loading={fabricGridStatusLoading}
              busy={fabricGridUploading}
              onView={() => navigate('/admin/expense/fabric-grid-values')}
              onDownload={downloadFabricGridData}
              onTemplate={downloadFabricGridTemplate}
              onRefresh={loadFabricGridStatus}
              details={
                <>
                  {fabricGridMeta && (fabricGridMeta.total ?? 0) > 0 ? (
                    <Descriptions bordered>
                      {fabricGridMeta.uploadedAt && (
                        <Descriptions.Item label="Last Upload">
                          {new Date(fabricGridMeta.uploadedAt).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
                          }) + ' IST'}
                        </Descriptions.Item>
                      )}
                      {fabricGridMeta.fileName && (
                        <Descriptions.Item label="File">
                          <span className="font-mono text-xs">{fabricGridMeta.fileName}</span>
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="Characteristics">
                        <Badge variant="info">{(fabricGridMeta.characteristics ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Total Values">
                        <Badge variant="secondary">{(fabricGridMeta.total ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      {fabricGridMeta.skipped != null && (
                        <Descriptions.Item label="Rows Skipped">
                          <Badge variant={(fabricGridMeta.skipped ?? 0) > 0 ? 'warning' : 'secondary'}>
                            {(fabricGridMeta.skipped ?? 0).toLocaleString()}
                          </Badge>
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No fabric grid values uploaded yet"
                      description="Upload the Fabric Grid Values Excel (columns: CHARACTERISTIC, CODE, FULL FORM) to fill the Fabric FAB dropdowns (M_FAB_DIV, M_YARN, M_COMPOSITION, …)."
                    />
                  )}
                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Fabric Grid Values Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Sheet <strong>FABRIC GRID VALUES</strong> (or first sheet), headers in row 3, data from row 5 —
                      columns: CHARACTERISTIC, CODE, FULL FORM. Replaces the entire table; a file with no valid rows is rejected.
                    </div>

                    <input
                      ref={fabricGridFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleFabricGridUpload(file);
                      }}
                    />

                    {fabricGridUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel & replacing table...
                        </div>
                        <Progress value={fabricGridProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => fabricGridFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>
                </>
              }
            />
            <MasterDataCard
              title="Rough Body Fabric Consumption"
              rows={bodyFabConsTotal ? bodyFabConsTotal.total : null}
              loading={bodyFabConsStatusLoading}
              busy={bodyFabConsUploading}
              onDownload={downloadBodyFabConsData}
              onTemplate={downloadBodyFabConsTemplate}
              onRefresh={loadBodyFabConsStatus}
              details={
                <>
                  {bodyFabConsTotal && bodyFabConsTotal.total > 0 ? (
                    <Descriptions bordered>
                      <Descriptions.Item label="Total Rows">
                        <Badge variant="success">{bodyFabConsTotal.total.toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Major Categories">
                        {bodyFabConsTotal.categories.toLocaleString()}
                      </Descriptions.Item>
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No rough body fabric consumption data loaded"
                      description="Upload ROUGH-FAB CONSUMPTION MASTER Excel. Reads columns: DIV, SUB DIV, MAJ CAT, FAB_WIDTH, FAB CONSUMPTION, GSM. All other columns are ignored. Replaces the entire table."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload FAB CONSUMPTION MASTER Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Columns used: <strong>DIV</strong>, <strong>SUB DIV</strong>, <strong>MAJ CAT</strong>, <strong>FAB_WIDTH</strong>, <strong>FAB CONSUMPTION</strong>, <strong>GSM</strong>.
                      All other size/age columns are ignored. <strong className="text-destructive">Replaces entire table.</strong>
                    </div>

                    <input
                      ref={bodyFabConsFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleBodyFabConsUpload(file);
                      }}
                    />

                    {bodyFabConsUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel &amp; replacing table...
                        </div>
                        <Progress value={bodyFabConsProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => bodyFabConsFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="Body Article Data"
              description="Bulk Update"
              rows={bodyArticleDataMeta ? (bodyArticleDataMeta.total ?? 0) : null}
              lastUpload={bodyArticleDataMeta?.uploadedAt ?? null}
              loading={bodyArticleDataStatusLoading}
              busy={bodyArticleDataUploading}
              onView={() => navigate('/admin/expense/body-article-data')}
              onTemplate={downloadBodyArticleDataTemplate}
              onRefresh={loadBodyArticleDataStatus}
              details={
                <>
                  {bodyArticleDataMeta && (bodyArticleDataMeta.total ?? 0) > 0 ? (
                    <Descriptions bordered>
                      {bodyArticleDataMeta.uploadedAt && (
                        <Descriptions.Item label="Last Upload">
                          {new Date(bodyArticleDataMeta.uploadedAt).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
                          }) + ' IST'}
                        </Descriptions.Item>
                      )}
                      {bodyArticleDataMeta.fileName && (
                        <Descriptions.Item label="File">
                          <span className="font-mono text-xs">{bodyArticleDataMeta.fileName}</span>
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="Body Articles">
                        <Badge variant="info">{(bodyArticleDataMeta.bodyArticles ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Total Rows">
                        <Badge variant="secondary">{(bodyArticleDataMeta.total ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      {bodyArticleDataMeta.inserted != null && (
                        <Descriptions.Item label="Rows Inserted">
                          <Badge variant="secondary">{(bodyArticleDataMeta.inserted ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                      {bodyArticleDataMeta.updated != null && (
                        <Descriptions.Item label="Rows Updated">
                          <Badge variant="secondary">{(bodyArticleDataMeta.updated ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                      {bodyArticleDataMeta.skipped != null && (
                        <Descriptions.Item label="Rows Skipped">
                          <Badge variant={(bodyArticleDataMeta.skipped ?? 0) > 0 ? 'warning' : 'secondary'}>
                            {(bodyArticleDataMeta.skipped ?? 0).toLocaleString()}
                          </Badge>
                        </Descriptions.Item>
                      )}
                      {bodyArticleDataMeta.truncated != null && (
                        <Descriptions.Item label="Values Truncated">
                          <Badge variant={(bodyArticleDataMeta.truncated ?? 0) > 0 ? 'warning' : 'secondary'}>
                            {(bodyArticleDataMeta.truncated ?? 0).toLocaleString()}
                          </Badge>
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No body article data uploaded yet"
                      description="Upload the Body Article Data Excel (Division/Sub Division/Major Category/MC Code, Body Article Number/Description, construction attributes, CMTP_COST, CMP_COST, FAB_CONS, WIDTH) to populate body article master data."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Body Article Data Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Sheet <strong>BODY UPLOADER FORMAT</strong> (or first sheet), headers in row 3, data from row 5 —
                      Division, Sub Division, Major Category, MC Code, Body Article Number, Description, construction attributes, CMTP_COST, CMP_COST, FAB_CONS, WIDTH.
                      Rows matching an existing Body Article Number are updated, others are inserted; approval/SAP-sync data is untouched.
                      Text values over 100 characters (255 for Description) are truncated to fit.
                    </div>

                    <input
                      ref={bodyArticleDataFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleBodyArticleDataUpload(file);
                      }}
                    />

                    {bodyArticleDataUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel & updating table...
                        </div>
                        <Progress value={bodyArticleDataProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => bodyArticleDataFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="Rough CMP Cost Master"
              description="SAM Breakdown &amp; CMP Cost per Major Category"
              rows={cmpCostMasterMeta ? (cmpCostMasterMeta.total ?? 0) : null}
              lastUpload={cmpCostMasterMeta?.lastUpdated ?? null}
              loading={cmpCostMasterStatusLoading}
              busy={cmpCostMasterUploading}
              onView={() => navigate('/admin/expense/cmp-cost-master')}
              onDownload={() => downloadCmpCostMasterFile('export')}
              onTemplate={() => downloadCmpCostMasterFile('template')}
              onRefresh={loadCmpCostMasterStatus}
              details={
                <>
                  {cmpCostMasterMeta && (cmpCostMasterMeta.total ?? 0) > 0 ? (
                    <Descriptions bordered>
                      {cmpCostMasterMeta.lastUpdated && (
                        <Descriptions.Item label="Last Updated">
                          {new Date(cmpCostMasterMeta.lastUpdated).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
                          }) + ' IST'}
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="Major Categories">
                        <Badge variant="info">{(cmpCostMasterMeta.categories ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Total Rows">
                        <Badge variant="success">{(cmpCostMasterMeta.total ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      {cmpCostMasterMeta.skipped != null && (cmpCostMasterMeta.skipped ?? 0) > 0 && (
                        <Descriptions.Item label="Rows Skipped">
                          <Badge variant="warning">{(cmpCostMasterMeta.skipped ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No Rough CMP cost master data"
                      description="Upload the Rough CMP Cost Excel (row 1 = title, row 2 = headers: DIV, SUB_DIV, MAJ_CAT, CUTTING SAM, CUTTING VAL, STITCHING SAM, STITCHING VAL, IRONING SAM, IRONING VAL, FINISHING SAM, FINISHING VAL, CMP COST). Upserts by DIV + SUB_DIV + MAJ_CAT."
                    />
                  )}
                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Rough CMP Cost Master Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Row 1: title. Row 2: headers (<strong>DIV, SUB_DIV, MAJ_CAT, CUTTING SAM, CUTTING VAL, STITCHING SAM, STITCHING VAL, IRONING SAM, IRONING VAL, FINISHING SAM, FINISHING VAL, CMP COST</strong>). Row 3+: data.{' '}
                      <strong>Upserts by DIV + SUB_DIV + MAJ_CAT</strong> — combinations not in the file are left untouched.
                    </div>

                    <input
                      ref={cmpCostMasterFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleCmpCostMasterUpload(file);
                      }}
                    />

                    {cmpCostMasterUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel &amp; updating CMP costs...
                        </div>
                        <Progress value={cmpCostMasterProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => cmpCostMasterFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>
                </>
              }
            />
            <MasterDataCard
              title="FG to Fabric Mapping"
              description="Approved FG article no. and its fabric article no."
              rowsLabel="FG articles"
              rows={fgFabricTotal}
              loading={fgFabricLoading}
              onView={() => navigate('/admin/fg-fabric-mapping')}
              onDownload={downloadFgFabric}
              onRefresh={() => loadFgFabricStatus(true)}
            />
          </MasterGroup>
          <MasterGroup title="Precise" count={3} notUploaded={((preciseBodyArticleTotal ? preciseBodyArticleTotal.total : null) === 0 ? 1 : 0) + ((basicTrimMasterMeta ? (basicTrimMasterMeta.total ?? 0) : null) === 0 ? 1 : 0) + ((preciseFabricArticleMeta ? preciseFabricArticleMeta.total : null) === 0 ? 1 : 0)}>
            <MasterDataCard
              title="Precise Body Article Data"
              rows={preciseBodyArticleTotal ? preciseBodyArticleTotal.total : null}
              loading={preciseBodyArticleStatusLoading}
              busy={preciseBodyArticleUploading}
              onView={() => navigate('/admin/expense/precise-body-article')}
              onDownload={downloadPreciseBodyArticleData}
              onTemplate={downloadPreciseBodyArticleTemplate}
              onRefresh={loadPreciseBodyArticleStatus}
              details={
                <>
                  {preciseBodyArticleTotal && preciseBodyArticleTotal.total > 0 ? (
                    <Descriptions bordered>
                      <Descriptions.Item label="Total Rows">
                        <Badge variant="success">{preciseBodyArticleTotal.total.toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Major Categories">
                        {preciseBodyArticleTotal.categories.toLocaleString()}
                      </Descriptions.Item>
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No precise body article data loaded"
                      description="Upload the body article consumption Excel (COMPILE SHEET format). Headers at row 4, data from row 6. Replaces the entire table."
                    />
                  )}
                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Precise Body Article Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Uses the <strong>COMPILE SHEET OF BODY FAB CONSUMPTION</strong> format — headers at row 4, data from row 6.
                      Columns: DIVISION, SUB_DIVISION, MAJOR_CATEGORY, MACRO BODY DESCRIPTION, MICRO BODY ARTICLE NUMBER,
                      construction attributes (M_NECK_TYPE … BODY STYLE), CMP cost columns, and 39 width-in-inch fabric consumption columns.
                      <strong className="text-destructive"> Replaces entire table.</strong>
                    </div>

                    <input
                      ref={preciseBodyArticleFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handlePreciseBodyArticleUpload(file);
                      }}
                    />

                    {preciseBodyArticleUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel &amp; replacing table...
                        </div>
                        <Progress value={preciseBodyArticleProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => preciseBodyArticleFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>
                </>
              }
            />
            <MasterDataCard
              title="Precise Basic Trim Master"
              description="BT-1 / BT-2 Trim Costs per Attribute &amp; Type"
              rows={basicTrimMasterMeta ? (basicTrimMasterMeta.total ?? 0) : null}
              lastUpload={basicTrimMasterMeta?.lastUpdated ?? null}
              loading={basicTrimMasterStatusLoading}
              busy={basicTrimMasterUploading}
              onView={() => navigate('/admin/expense/basic-trim-master')}
              onDownload={() => downloadBasicTrimMasterFile('export')}
              onTemplate={() => downloadBasicTrimMasterFile('template')}
              onRefresh={loadBasicTrimMasterStatus}
              details={
                <>
                  {basicTrimMasterMeta && (basicTrimMasterMeta.total ?? 0) > 0 ? (
                    <Descriptions bordered>
                      {basicTrimMasterMeta.lastUpdated && (
                        <Descriptions.Item label="Last Updated">
                          {new Date(basicTrimMasterMeta.lastUpdated).toLocaleString('en-IN', {
                            dateStyle: 'medium', timeStyle: 'short',
                          })}
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="Attribute Names">
                        <Badge variant="info">{(basicTrimMasterMeta.attributes ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Total Rows">
                        <Badge variant="success">{(basicTrimMasterMeta.total ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      {basicTrimMasterMeta.skipped != null && (basicTrimMasterMeta.skipped ?? 0) > 0 && (
                        <Descriptions.Item label="Skipped">
                          <Badge variant="warning">{(basicTrimMasterMeta.skipped ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No basic trim master data loaded"
                      description="Upload an Excel with columns: ATTRIBUTE_NAME, TYPE, BT-1, BT-2. Row 3 = headers, data from row 4. Upserts by (ATTRIBUTE_NAME, TYPE)."
                    />
                  )}
                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Basic Trim Master Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Row 3: headers (<strong>ATTRIBUTE NAME, TYPE, BT-1</strong>). Row 4+: data.{' '}
                      <strong>Upserts by (ATTRIBUTE_NAME + TYPE)</strong> — existing rows are updated, new rows are inserted.
                    </div>

                    <input
                      ref={basicTrimMasterFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleBasicTrimMasterUpload(file);
                      }}
                    />

                    {basicTrimMasterUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Uploading &amp; upserting rows...
                        </div>
                        <Progress value={basicTrimMasterProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => basicTrimMasterFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>
                </>
              }
            />
            <MasterDataCard
              title="Precise Fabric Article Data"
              rows={preciseFabricArticleMeta ? preciseFabricArticleMeta.total : null}
              lastUpload={preciseFabricArticleMeta?.lastUpdated ?? null}
              loading={preciseFabricArticleStatusLoading}
              busy={preciseFabricArticleUploading}
              onView={() => navigate('/admin/expense/precise-fabric-article-data')}
              onDownload={() => downloadPreciseFabricArticleFile('export')}
              onTemplate={() => downloadPreciseFabricArticleFile('template')}
              onRefresh={loadPreciseFabricArticleStatus}
              details={
                <>
                  {preciseFabricArticleMeta && preciseFabricArticleMeta.total > 0 ? (
                    <Descriptions bordered>
                      {preciseFabricArticleMeta.lastUpdated && (
                        <Descriptions.Item label="Last Updated">
                          {new Date(preciseFabricArticleMeta.lastUpdated).toLocaleString('en-IN', {
                            dateStyle: 'medium', timeStyle: 'short',
                          })}
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="Total Rows">
                        <Badge variant="success">{preciseFabricArticleMeta.total.toLocaleString()}</Badge>
                      </Descriptions.Item>
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No precise fabric article data loaded"
                      description="Upload the FABRIC ARTICLE DATA MASTER Excel. Headers are auto-detected. Replaces the entire table."
                    />
                  )}
                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Precise Fabric Article Data Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Uses the <strong>FABRIC ARTICLE DATA MASTER</strong> format. Headers are auto-detected (looks for <strong>FABRIC ARTICLE NUMBER</strong> column).
                      Columns: FABRIC ARTICLE NUMBER, FABRIC ARTICLE DESCRIPTION, DIVISION, SUB DIVISION, MAJOR CATEGORY, VENDOR NAME, VENDOR CODE, FABRIC RATE, M_FAB_DIV … M_LYCRA.
                      <strong className="text-destructive"> Replaces entire table.</strong>
                    </div>

                    <input
                      ref={preciseFabricArticleFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handlePreciseFabricArticleUpload(file);
                      }}
                    />

                    {preciseFabricArticleUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel &amp; replacing table...
                        </div>
                        <Progress value={preciseFabricArticleProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => preciseFabricArticleFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>
                </>
              }
            />
          </MasterGroup>
          <MasterGroup title="Costs and Broader Menu" count={3} notUploaded={((vaacTotal ? vaacTotal.total : null) === 0 ? 1 : 0) + ((basicAccessoriesMeta ? (basicAccessoriesMeta.total ?? 0) : null) === 0 ? 1 : 0) + ((broaderMenuMeta ? (broaderMenuMeta.total ?? 0) : null) === 0 ? 1 : 0)}>
            <MasterDataCard
              title="Value Addition Accessories Cost"
              rows={vaacTotal ? vaacTotal.total : null}
              loading={vaacStatusLoading}
              busy={vaacUploading}
              onDownload={downloadVaacData}
              onTemplate={downloadVaacTemplate}
              onRefresh={loadVaacStatus}
              details={
                <>
                  {vaacTotal && vaacTotal.total > 0 ? (
                    <Descriptions bordered>
                      <Descriptions.Item label="Total Rows">
                        <Badge variant="success">{vaacTotal.total.toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Major Categories">
                        {vaacTotal.categories.toLocaleString()}
                      </Descriptions.Item>
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No value addition accessories cost data loaded"
                      description="Upload VAL ADD ACC MASTER Excel. Columns: DIV, SUB DIV, MAJ CAT + 7 accessory types (Button, Zipper, Velcro, Patch, Label, Elastic, Others) × 3 cols each. Replaces the entire table."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload VAL ADD ACC MASTER Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Columns used: <strong>DIV</strong>, <strong>SUB DIV</strong>, <strong>MAJ CAT</strong> + 7 accessory cost columns.{' '}
                      <strong className="text-destructive">Replaces entire table.</strong>
                    </div>

                    <input
                      ref={vaacFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleVaacUpload(file);
                      }}
                    />

                    {vaacUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel &amp; replacing table...
                        </div>
                        <Progress value={vaacProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => vaacFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="Basic Accessories"
              description="Trims &amp; Packaging Cost per Major Category"
              rows={basicAccessoriesMeta ? (basicAccessoriesMeta.total ?? 0) : null}
              lastUpload={basicAccessoriesMeta?.lastUpdated ?? null}
              loading={basicAccessoriesStatusLoading}
              busy={basicAccessoriesUploading}
              onView={() => navigate('/admin/expense/basic-accessories')}
              onDownload={() => downloadBasicAccessoriesFile('export')}
              onTemplate={() => downloadBasicAccessoriesFile('template')}
              onRefresh={loadBasicAccessoriesStatus}
              details={
                <>
                  {basicAccessoriesMeta && (basicAccessoriesMeta.total ?? 0) > 0 ? (
                    <Descriptions bordered>
                      {basicAccessoriesMeta.lastUpdated && (
                        <Descriptions.Item label="Last Updated">
                          {new Date(basicAccessoriesMeta.lastUpdated).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
                          }) + ' IST'}
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="Major Categories">
                        <Badge variant="info">{(basicAccessoriesMeta.categories ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      <Descriptions.Item label="Accessory Rows">
                        <Badge variant="success">{(basicAccessoriesMeta.components ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      {basicAccessoriesMeta.withCost != null && (
                        <Descriptions.Item label="With Basic &amp; Trims Cost">
                          <Badge variant="info">{(basicAccessoriesMeta.withCost ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                      {basicAccessoriesMeta.updated != null && (
                        <Descriptions.Item label="Updated in Last Upload">
                          <Badge variant="success">{(basicAccessoriesMeta.updated ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                      {basicAccessoriesMeta.skipped != null && (basicAccessoriesMeta.skipped ?? 0) > 0 && (
                        <Descriptions.Item label="Rows Skipped">
                          <Badge variant="warning">{(basicAccessoriesMeta.skipped ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No basic accessories data"
                      description={'Upload the "MAJ CAT WISE BASIC ACCESSORIES DETAILS" workbook — sheets "ACC LIST" (Button, Zipper, Elastic, Lace, Draw Cord, Hook & Loop, Interlining) and "Packaging Master" (Poly Bag, Price Tag, Kimball Tag, Hanger, Tissue Paper, Carton), each with PER PC CONSUMPTION (QTY), RATE and VALUE per major category.'}
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Basic Accessories Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Sheets: <strong>ACC LIST</strong> + <strong>Packaging Master</strong>, headers on row 3 starting at column C
                      (DIV, SUB DIV, MAJ CAT, then QTY / RATE / VALUE per accessory). Download the template for the exact layout.{' '}
                      <strong>Updates by MAJ CAT</strong> — categories not in the file are left untouched.
                    </div>

                    <input
                      ref={basicAccessoriesFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleBasicAccessoriesUpload(file);
                      }}
                    />

                    {basicAccessoriesUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel &amp; updating accessories...
                        </div>
                        <Progress value={basicAccessoriesProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => basicAccessoriesFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
            <MasterDataCard
              title="Broader Menu"
              description="Merchandising Master"
              rows={broaderMenuMeta ? (broaderMenuMeta.total ?? 0) : null}
              lastUpload={broaderMenuMeta?.uploadedAt ?? null}
              loading={broaderMenuStatusLoading}
              busy={broaderMenuUploading}
              onView={() => navigate('/admin/expense/broader-menu')}
              onTemplate={downloadBroaderMenuTemplate}
              onRefresh={loadBroaderMenuStatus}
              details={
                <>
                  {broaderMenuMeta && (broaderMenuMeta.total ?? 0) > 0 ? (
                    <Descriptions bordered>
                      {(broaderMenuMeta.uploadedAt || broaderMenuMeta.lastUpload) && (
                        <Descriptions.Item label="Last Upload">
                          {new Date((broaderMenuMeta.uploadedAt || broaderMenuMeta.lastUpload)!).toLocaleString('en-IN', {
                            timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short',
                          }) + ' IST'}
                        </Descriptions.Item>
                      )}
                      {broaderMenuMeta.fileName && (
                        <Descriptions.Item label="File">
                          <span className="font-mono text-xs">{broaderMenuMeta.fileName}</span>
                        </Descriptions.Item>
                      )}
                      <Descriptions.Item label="Total MC Codes">
                        <Badge variant="info">{(broaderMenuMeta.total ?? 0).toLocaleString()}</Badge>
                      </Descriptions.Item>
                      {broaderMenuMeta.active != null && (
                        <Descriptions.Item label="Active MCs">
                          <Badge variant="success">{(broaderMenuMeta.active ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                      {broaderMenuMeta.majCats != null && (
                        <Descriptions.Item label="Major Categories">
                          <Badge variant="secondary">{(broaderMenuMeta.majCats ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                      {broaderMenuMeta.subCats != null && (
                        <Descriptions.Item label="Sub Categories">
                          <Badge variant="secondary">{(broaderMenuMeta.subCats ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                      {broaderMenuMeta.inserted != null && (
                        <Descriptions.Item label="Rows Inserted">
                          <Badge variant="secondary">{(broaderMenuMeta.inserted ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                      {broaderMenuMeta.updated != null && (
                        <Descriptions.Item label="Rows Updated">
                          <Badge variant="secondary">{(broaderMenuMeta.updated ?? 0).toLocaleString()}</Badge>
                        </Descriptions.Item>
                      )}
                      {broaderMenuMeta.skipped != null && (
                        <Descriptions.Item label="Rows Skipped">
                          <Badge variant={(broaderMenuMeta.skipped ?? 0) > 0 ? 'warning' : 'secondary'}>
                            {(broaderMenuMeta.skipped ?? 0).toLocaleString()}
                          </Badge>
                        </Descriptions.Item>
                      )}
                      {broaderMenuMeta.duplicates != null && (
                        <Descriptions.Item label="Duplicate MC CDs">
                          <Badge variant={(broaderMenuMeta.duplicates ?? 0) > 0 ? 'warning' : 'secondary'}>
                            {(broaderMenuMeta.duplicates ?? 0).toLocaleString()}
                          </Badge>
                        </Descriptions.Item>
                      )}
                      {broaderMenuMeta.truncated != null && (
                        <Descriptions.Item label="Values Truncated">
                          <Badge variant={(broaderMenuMeta.truncated ?? 0) > 0 ? 'warning' : 'secondary'}>
                            {(broaderMenuMeta.truncated ?? 0).toLocaleString()}
                          </Badge>
                        </Descriptions.Item>
                      )}
                      {(broaderMenuMeta.unmappedValues ?? 0) > 0 && (
                        <Descriptions.Item label="Not Imported">
                          <Badge variant="warning">
                            {(broaderMenuMeta.unmappedValues ?? 0).toLocaleString()} value(s) in unmapped columns
                          </Badge>
                        </Descriptions.Item>
                      )}
                    </Descriptions>
                  ) : (
                    <Alert
                      type="warning"
                      showIcon
                      message="No broader menu data uploaded yet"
                      description="Upload the BROADER MENU workbook to populate the merchandising master — one row per MC CD with its SEG / DIV / SUB_DIV / MAJ_CAT / SUB_CAT hierarchy, status flags, pack sizes and fixture densities."
                    />
                  )}

                </>
              }
              upload={
                <>
                  <div className="rounded-md border border-border p-4">
                    <div className="mb-1 font-semibold">Upload Broader Menu Excel</div>
                    <div className="mb-3 text-xs text-muted-foreground">
                      Sheet <strong>BM-H</strong> (or first sheet), headers in row 3, data from row 5. Columns are
                      matched <strong>by header name</strong>, so the original workbook can be uploaded unchanged —
                      its 84-column per-store density block is simply ignored. <strong>MC CD</strong> is the key:
                      an existing code is updated, a new one is inserted, and an upload never deletes rows.
                    </div>

                    <input
                      ref={broaderMenuFileRef}
                      type="file"
                      accept=".xlsx,.xls"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) handleBroaderMenuUpload(file);
                      }}
                    />

                    {broaderMenuUploading ? (
                      <div>
                        <div className="mb-2 text-[13px] text-slate-600 dark:text-slate-300">
                          <RefreshCw className="mr-1.5 inline-block h-3.5 w-3.5 animate-spin" />
                          Parsing Excel &amp; updating table...
                        </div>
                        <Progress value={broaderMenuProgress} />
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => broaderMenuFileRef.current?.click()}
                        className="flex w-full flex-col items-center justify-center rounded-md border-2 border-dashed border-border bg-muted/30 px-4 py-6 transition-colors hover:border-slate-400 hover:bg-slate-50 dark:hover:bg-slate-500/10"
                      >
                        <Inbox className="mb-2 h-8 w-8 text-slate-600 dark:text-slate-300" />
                        <p className="text-[13px]">
                          Click to upload <strong>.xlsx</strong> file
                        </p>
                        <p className="text-[11px] text-muted-foreground">Only Excel files. Max 50 MB.</p>
                      </button>
                    )}
                  </div>

                </>
              }
            />
          </MasterGroup>
        </section>

        <section id="analytics" className="flex scroll-mt-3 flex-col">
          <SectionHeading title="Analytics" />
          <div className="h-3" />
        {/* Expense and Image Analytics Row */}
        <div className="mb-6 grid grid-cols-1 gap-4 md:grid-cols-2">
          <Card className="glass card-3d rounded-2xl border border-white/60">
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-base">Expense Overview</CardTitle>
              <DollarSign className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              {expenseData ? (
                <Statistic
                  title="Total Cost Price"
                  value={expenseData.totalCostPrice}
                  prefix="$"
                  valueStyle={{ color: '#FF6F61' }}
                />
              ) : (
                <Empty description="No expense data available" />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between">
              <CardTitle className="text-base">Image Usage Overview</CardTitle>
              <ImageIcon className="h-4 w-4 text-muted-foreground" />
            </CardHeader>
            <CardContent>
              {imageData ? (
                <div className="grid grid-cols-2 gap-4">
                  <Statistic title="Total Images Used" value={imageData.totalImages} valueStyle={{ color: '#FF6F61' }} />
                  <Statistic title="Unique Images" value={imageData.uniqueImages} valueStyle={{ color: '#FFA62B' }} />
                  <Statistic
                    title="Images with Costs"
                    value={expenseData?.totalJobsWithCosts || 0}
                    valueStyle={{ color: '#1f2937' }}
                  />
                  <Statistic
                    title="Avg Images/Day"
                    value={imageData.averageImagesPerDay}
                    valueStyle={{ color: '#10b981' }}
                  />
                </div>
              ) : (
                <Empty description="No image data available" />
              )}
            </CardContent>
          </Card>
        </div>

        {/* Detailed Tables */}
        <Card className="mb-6 mt-6 glass rounded-2xl border border-white/60">
          <CardHeader>
            <CardTitle className="text-base">Expense Breakdown</CardTitle>
          </CardHeader>
          <CardContent>
            {statusBreakdownData.length > 0 ? (
              <DataTable
                columns={expenseColumns}
                dataSource={statusBreakdownData}
                pagination={false}
                size="small"
                rowKey="key"
              />
            ) : (
              <Empty description="No expense data available" className="py-10" />
            )}
          </CardContent>
        </Card>

        <Card className="mb-6 glass rounded-2xl border border-white/60">
          <CardHeader>
            <CardTitle className="text-base">Detailed Image Expenses</CardTitle>
          </CardHeader>
          <CardContent>
            {detailedExpenses.length > 0 ? (
              <DataTable
                columns={detailedExpenseColumns}
                dataSource={detailedExpenses.slice((detailedPage - 1) * detailedPageSize, detailedPage * detailedPageSize)}
                loading={detailedLoadingMore}
                pagination={{
                  current: detailedPage,
                  pageSize: detailedPageSize,
                  total: detailedTotal, // server-paged mode: pager counts all rows, not just the loaded ones
                  showSizeChanger: true,
                  onChange: handleDetailedPageChange,
                }}
                size="small"
                rowKey="key"
                scroll={{ x: 800 }}
              />
            ) : (
              <Empty description="No detailed expense data available" className="py-10" />
            )}
          </CardContent>
        </Card>

        </section>

        <WeaveWiseMcSection />
          </div>
        </div>
      </Spinner>
    </div>
  );
}
