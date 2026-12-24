import { useMemo, useState } from 'react';
import { History, Loader2 } from 'lucide-react';
import {
  Button, Dialog, DialogContent, Input,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/shared/components/ui-tw';
import { message } from '@/lib/message';
import { APP_CONFIG } from '../../../constants/app/config';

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
  approvalStatus: 'Approval Status', gmArticleNumber: 'GM Article Number', imageUrl: 'Image', uom: 'UOM',
};

// Field label for the history list: known label, else GM / Fabric attribute columns as their
// SAP name (gmBrand → GM_BRAND, mFabMainMvgr1 → M_FAB_MAIN_MVGR_1), else camelCase split into
// words (preciseConsumptionMeter → Precise Consumption Meter).
export const historyFieldLabel = (field: string) => {
  if (FIELD_LABELS[field]) return FIELD_LABELS[field];
  if (/^(gm|m(?!Btn))[A-Z]/.test(field)) {
    return field.replace(/([a-z])([A-Z0-9])/g, '$1_$2').toUpperCase();
  }
  return field.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());
};

/** History button of the article page headers (FG, GM, Fabric) and its change-history dialog. */
export function ArticleHistoryButton({ endpoint }: { endpoint: string }) {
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

  const openHistory = async () => {
    setHistoryOpen(true);
    setHistoryLoading(true);
    setHistoryRecords([]);
    setHistorySearch('');
    setHistoryUserFilter('__ALL__');
    setHistoryStageFilter('__ALL__');
    try {
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}${endpoint}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!r.ok) throw new Error('Failed');
      setHistoryRecords(await r.json());
    } catch { message.error('Failed to load history'); }
    finally { setHistoryLoading(false); }
  };

  return (
    <>
      <button
        onClick={openHistory}
        title="View change history"
        className="group flex h-8 items-center gap-1.5 rounded-md px-2.5 text-[12.5px] font-semibold text-slate-200 transition-colors hover:bg-white/10 hover:text-white"
      >
        <History className="h-3.5 w-3.5 transition-transform group-hover:rotate-12" />
        <span>History</span>
      </button>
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
    </>
  );
}
