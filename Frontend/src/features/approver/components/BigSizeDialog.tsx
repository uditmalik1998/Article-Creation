import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Copy, Loader2, Lock, RotateCcw, Trash2, X } from 'lucide-react';
import { Dialog, DialogContent } from '@/shared/components/ui-tw';
import { cn } from '@/lib/utils';
import { APP_CONFIG } from '../../../constants/app/config';
import type { ApproverItem } from '../types';

// Big Size articles (FG New page, MENS / LADIES).
// 2026-12-15 — design "Option B" (canvas https://claude.ai/artifact/XU7opceVk6yTmtDzFNzkFh):
// cost + MRP per Big size; sizes with the same price are joined into one Big Size article
// (at most 2 price groups → at most 2 copies). A size without a cost is left out.
// Each copy = POST /duplicate { bigSize, sizes } and only gets variants for its sizes.

type BigMc = { bigMajCat: string; found: boolean; active: boolean; subDiv: string | null; mcCode: string | null };
type SegRange = { segment_type: string; min: number; max: number };
type Row = { cost: string; mrp: string };
type Group = { key: string; letter: string; cost: number; mrp: number; sizes: string[]; segment: string | null; markdown: number };

const MAX_GROUPS = 2;

export function isBigSizeMajorCategory(majorCategory?: string | null) {
  return /^B-/i.test((majorCategory ?? '').trim());
}
export function isBigSizeDivision(division?: string | null) {
  const d = (division ?? '').trim().toUpperCase();
  return d === 'MENS' || d === 'LADIES';
}

// Same FG MRP rule as OTH GRID-1: markdown (MRP − cost) ÷ MRP must stay 15%–50%.
const round2 = (n: number) => Math.round(n * 100) / 100;
const mrpRange = (rate: number) => ({ min: Math.ceil((rate / 0.85) * 100) / 100, max: round2(rate / 0.5) });
const fmtRs = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const num = (s: string) => (s.trim() === '' ? NaN : Number(s));
const cleanNum = (v: string) => v.replace(/[^0-9.]/g, '');

export function BigSizeDialog({
  open,
  item,
  onClose,
  onCreated,
  onDecline,
  submitMode = false,
  fromCreated = false,
  existingBigs = [],
  beforeCreate,
}: {
  open: boolean;
  item: ApproverItem | null;
  onClose: () => void;
  onCreated: (newIds: string[]) => void;
  // Save & Submit flow: the user may decline Big Size and submit the base alone (2026-12-15).
  onDecline?: () => void;
  // Opened from Save & Submit (2026-12-14): the copies keep colours + Body / Fabric links,
  // get their variants, and the submit of all continues right after (no success screen).
  submitMode?: boolean;
  beforeCreate?: () => Promise<void>;
  // Opened on the Created page (2026-12-15): the base is already in SAP. The copies keep
  // colours / links / variants and wait on the New page to be submitted.
  fromCreated?: boolean;
  // Big Size articles this base already has (2026-12-15): their sizes are locked, and only
  // the free slot(s) of the 2 can be used for the remaining sizes.
  existingBigs?: ApproverItem[];
}) {
  const [bigMc, setBigMc] = useState<BigMc | null>(null);
  const [loadingMc, setLoadingMc] = useState(false);
  const [mcLoadError, setMcLoadError] = useState(false);
  const [sizes, setSizes] = useState<string[]>([]);
  const [loadingSizes, setLoadingSizes] = useState(false);
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [bulkCost, setBulkCost] = useState('');
  const [bulkMrp, setBulkMrp] = useState('');
  const [segRanges, setSegRanges] = useState<SegRange[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Groups already created in this dialog (a retry after a partial failure skips them).
  const [created, setCreated] = useState<Record<string, string>>({});
  const [doneIds, setDoneIds] = useState<string[] | null>(null);

  const division = (item?.division ?? '').trim().toUpperCase();
  const currentMc = (item?.majorCategory ?? '').trim();
  const expectedBig = currentMc ? `B-${currentMc}` : '';
  const baseRate = Number(item?.rate);
  const baseMrp = Number(item?.mrp);

  // Sizes already in a Big Size article of this base → that article (letter by creation order).
  const taken = useMemo(() => {
    const m = new Map<string, { letter: string; big: ApproverItem }>();
    existingBigs.forEach((b, i) => {
      (b.bigSizeSizes ?? '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean)
        .forEach((sz) => m.set(sz, { letter: String.fromCharCode(65 + i), big: b }));
    });
    return m;
  }, [existingBigs]);
  const takenOf = (s: string) => taken.get(s.trim().toUpperCase());
  const maxGroups = Math.max(0, MAX_GROUPS - existingBigs.length);

  // Big size major category is fixed: "B-" + this article's major category.
  useEffect(() => {
    if (!open) return;
    setBigMc(null); setMcLoadError(false); setSizes([]); setRows({}); setTicked(new Set());
    setBulkCost(''); setBulkMrp(''); setError(null); setCreated({}); setDoneIds(null);
    if (!division || !currentMc) return;
    let cancelled = false;
    setLoadingMc(true);
    const token = localStorage.getItem('authToken');
    fetch(
      `${APP_CONFIG.api.baseURL}/user/big-size-major-category?division=${encodeURIComponent(division)}&majorCategory=${encodeURIComponent(currentMc)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
      .then((r) => r.json())
      .then((p) => { if (cancelled) return; if (!p?.success || !p.data) throw new Error('lookup failed'); setBigMc(p.data as BigMc); })
      .catch(() => !cancelled && setMcLoadError(true))
      .finally(() => !cancelled && setLoadingMc(false));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, division, currentMc]);

  const majCat = bigMc?.found && bigMc.active ? bigMc.bigMajCat : '';

  // Sizes of the Big size major category; every size starts at the base article's cost and MRP.
  useEffect(() => {
    if (!open || !majCat) return;
    let cancelled = false;
    setLoadingSizes(true);
    const token = localStorage.getItem('authToken');
    fetch(`${APP_CONFIG.api.baseURL}/approver/sizes-for-majcat/${encodeURIComponent(majCat)}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json())
      .then((p) => {
        if (cancelled) return;
        const list: string[] = Array.isArray(p?.sizes) ? p.sizes : [];
        setSizes(list);
        const c = Number.isFinite(baseRate) && baseRate > 0 ? String(baseRate) : '';
        const m = Number.isFinite(baseMrp) && baseMrp > 0 ? String(baseMrp) : '';
        setRows(Object.fromEntries(list.map((s) => {
          const t = takenOf(s);
          return [s, t ? { cost: String(Number(t.big.rate ?? 0) || ''), mrp: String(Number(t.big.mrp ?? 0) || '') } : { cost: c, mrp: m }];
        })));
      })
      .catch(() => !cancelled && setSizes([]))
      .finally(() => !cancelled && setLoadingSizes(false));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, majCat]);

  // Segment ranges of the BASE major category (Segment Master has no B- rows).
  useEffect(() => {
    if (!open || !currentMc) { setSegRanges([]); return; }
    let cancelled = false;
    const token = localStorage.getItem('authToken');
    fetch(`${APP_CONFIG.api.baseURL}/article-config/segment-ranges?majorCategory=${encodeURIComponent(currentMc)}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.json())
      .then((p) => { if (!cancelled) setSegRanges((p?.data ?? []).map((x: any) => ({ segment_type: String(x.segment_type), min: Number(x.min), max: Number(x.max) }))); })
      .catch(() => !cancelled && setSegRanges([]));
    return () => { cancelled = true; };
  }, [open, currentMc]);

  const baseSegment = (item?.segment ?? '').toString().trim() || null;

  // Per-size check + price groups (sizes with the same cost and MRP form one article).
  const { rowInfo, groups, problems, leftOut } = useMemo(() => {
    const rowInfo: Record<string, { included: boolean; bad: string | null; badField: 'cost' | 'mrp' | null; markdown: number | null; letter: string | null; locked?: boolean }> = {};
    // A Big size can't be cheaper than the base article (2026-12-15).
    const minCost = Number.isFinite(baseRate) && baseRate > 0 ? baseRate : 0;
    const minMrp = Number.isFinite(baseMrp) && baseMrp > 0 ? baseMrp : 0;
    const byKey = new Map<string, Group>();
    const problems: string[] = [];
    const leftOut: string[] = [];
    for (const s of sizes) {
      const r = rows[s] ?? { cost: '', mrp: '' };
      const c = num(r.cost); const m = num(r.mrp);
      const t = takenOf(s);
      if (t) {
        rowInfo[s] = { included: false, bad: null, badField: null, markdown: c > 0 && m > 0 ? ((m - c) / m) * 100 : null, letter: t.letter, locked: true };
        continue;
      }
      if (r.cost.trim() === '') { rowInfo[s] = { included: false, bad: null, badField: null, markdown: null, letter: null }; leftOut.push(s); continue; }
      let bad: string | null = null;
      let badField: 'cost' | 'mrp' | null = null;
      if (!(c > 0)) { bad = 'Cost must be more than 0'; badField = 'cost'; }
      else if (c < minCost) { bad = `Cost can't be below the base cost ${fmtRs(minCost)}`; badField = 'cost'; }
      else if (!(m > 0)) { bad = 'MRP is required'; badField = 'mrp'; }
      else if (m < minMrp) { bad = `MRP can't be below the base MRP ${fmtRs(minMrp)}`; badField = 'mrp'; }
      else { const rg = mrpRange(c); if (m < rg.min || m > rg.max) { bad = `MRP must be ${fmtRs(rg.min)} – ${fmtRs(rg.max)} (15%–50% markdown)`; badField = 'mrp'; } }
      const markdown = c > 0 && m > 0 ? ((m - c) / m) * 100 : null;
      rowInfo[s] = { included: true, bad, badField, markdown, letter: null };
      if (bad) { problems.push(`${s}: ${bad}`); continue; }
      const key = `${round2(c)}|${round2(m)}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          key, letter: '', cost: round2(c), mrp: round2(m), sizes: [], markdown: markdown ?? 0,
          segment: segRanges.find((x) => m >= x.min && m <= x.max)?.segment_type ?? baseSegment,
        });
      }
      byKey.get(key)!.sizes.push(s);
    }
    const groups = [...byKey.values()];
    // New articles continue the letters after the existing ones (Big A made → this is Big B).
    groups.forEach((g, i) => { g.letter = String.fromCharCode(65 + existingBigs.length + i); g.sizes.forEach((s) => { rowInfo[s].letter = g.letter; }); });
    return { rowInfo, groups, problems, leftOut };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sizes, rows, segRanges, baseSegment, baseRate, baseMrp, taken]);

  const freeSizes = sizes.filter((s) => !takenOf(s));
  const tooMany = groups.length > maxGroups;
  const blocked = !loadingMc && (mcLoadError || !bigMc || !bigMc.found || !bigMc.active);
  const canSubmit = !!majCat && !loadingSizes && freeSizes.length > 0 && groups.length > 0 && !tooMany && problems.length === 0 && !saving;

  const setRow = (s: string, patch: Partial<Row>) => setRows((p) => ({ ...p, [s]: { ...(p[s] ?? { cost: '', mrp: '' }), ...patch } }));
  // Trash icon: leave the size out (no cost → not created). Undo icon: back at the base price.
  const leaveOut = (s: string) => {
    setRow(s, { cost: '' });
    setTicked((p) => { if (!p.has(s)) return p; const n = new Set(p); n.delete(s); return n; });
  };
  const restore = (s: string) => setRow(s, {
    cost: Number.isFinite(baseRate) && baseRate > 0 ? String(baseRate) : '',
    mrp: Number.isFinite(baseMrp) && baseMrp > 0 ? String(baseMrp) : '',
  });
  const toggle = (s: string) => takenOf(s) ? undefined : setTicked((p) => { const n = new Set(p); if (n.has(s)) n.delete(s); else n.add(s); return n; });
  const applyBulk = () => {
    if (ticked.size === 0) return;
    setRows((p) => { const n = { ...p }; ticked.forEach((s) => { n[s] = { cost: bulkCost, mrp: bulkMrp }; }); return n; });
    setTicked(new Set());
  };

  const submit = async () => {
    if (!item || !canSubmit) return;
    setSaving(true);
    setError(null);
    const made = { ...created };
    try {
      if (beforeCreate && Object.keys(made).length === 0) await beforeCreate();
      const token = localStorage.getItem('authToken');
      for (const g of groups) {
        const sig = `${g.key}|${g.sizes.join(',')}`;
        if (made[sig]) continue;
        const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${item.id}/duplicate`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ bigSize: true, majorCategory: majCat, rate: g.cost, mrp: g.mrp, sizes: g.sizes, ...(submitMode || fromCreated ? { keepLinks: true } : {}) }),
        });
        const p = await r.json().catch(() => null);
        if (!r.ok || !p?.id) throw new Error(`Big ${g.letter} (${g.sizes.join(', ')}): ${p?.error || 'could not be created'}`);
        made[sig] = p.id;
        setCreated({ ...made });
      }
      const ids = Object.values(made);
      if (submitMode) { onCreated(ids); return; }
      setDoneIds(ids);
    } catch (e) {
      const n = Object.keys(made).length;
      const msg = e instanceof Error ? e.message : 'Could not create the Big Size article';
      setError(n > 0 ? `${msg}. ${n} Big Size article${n > 1 ? 's were' : ' was'} already created — fix this and click again to make the rest.` : msg);
    } finally {
      setSaving(false);
    }
  };

  const inputCls = 'h-8 w-full rounded-md border border-slate-300 bg-white px-2 text-[13.5px] font-semibold text-slate-900 outline-none focus:border-slate-700 focus:ring-[3px] focus:ring-slate-700/15 disabled:bg-slate-50 disabled:text-slate-400';
  const gridCols = 'grid grid-cols-[32px_56px_1fr_1fr_74px_80px_30px] items-center gap-2';
  const letterCls = (l: string | null) => (l === 'A' ? 'bg-slate-800 text-white' : l === 'B' ? 'bg-slate-500 text-white' : l ? 'bg-amber-500 text-white' : 'bg-slate-100 text-slate-500');
  const n = groups.length;
  const createLabel = submitMode
    ? (n ? `Create ${n} & Submit ${n + 1}` : 'Create & Submit')
    : (n ? `Create ${n} Big Size article${n === 1 ? '' : 's'}` : 'Create Big Size');

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="w-[600px] max-w-[95vw] gap-0 overflow-hidden rounded-[14px] border-0 bg-white p-0 font-sans shadow-[0_24px_60px_rgba(15,23,42,0.35)] [&>button]:hidden">
        {/* Header */}
        <div className="flex items-start gap-3 border-b border-slate-200 px-[22px] py-[18px]">
          <div className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[10px] bg-slate-800 text-white">
            <Copy className="h-[18px] w-[18px]" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="m-0 text-[17px] font-bold text-slate-900">Big Size articles</h2>
            <p className="mt-[3px] text-[13px] leading-snug text-slate-600">
              Set cost and MRP per size. Sizes with the same price are joined into one Big Size article (at most {MAX_GROUPS}).
              {submitMode ? ' They are submitted together with this article.' : ''}
              {fromCreated ? ' They copy this article\'s colours and links, and wait on the New page to be submitted.' : ''}
            </p>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} disabled={saving}
            className="flex h-[30px] w-[30px] items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800">
            <X className="h-4 w-4" />
          </button>
        </div>

        {doneIds ? (
          <>
            <div className="flex flex-col items-center gap-2 px-[22px] py-8 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-100 text-emerald-700"><Check className="h-5 w-5" /></div>
              <div className="text-[15px] font-bold text-slate-900">{doneIds.length} Big Size article{doneIds.length > 1 ? 's' : ''} created</div>
              <div className="text-[13px] text-slate-600">
                {groups.map((g) => `Big ${g.letter}: ${g.sizes.join(', ')} at ${fmtRs(g.cost)} / ${fmtRs(g.mrp)}`).join(' · ')}
                <br />{fromCreated ? 'Now in New Articles as PENDING with this article\'s colours — open it and Save & Submit.' : 'Now in New Articles as PENDING. Colours added on each use only its sizes.'}
              </div>
            </div>
            <div className="flex justify-end gap-2.5 border-t border-slate-200 bg-slate-50 px-[22px] py-3.5">
              <button type="button" onClick={onClose} className="h-[38px] rounded-lg border border-slate-300 bg-white px-4 text-[13px] font-semibold text-slate-700 hover:bg-slate-100">Stay here</button>
              <button type="button" onClick={() => onCreated(doneIds)} className="h-[38px] rounded-lg bg-slate-800 px-[18px] text-[13px] font-semibold text-white hover:bg-slate-900">Open Big {groups[0]?.letter ?? 'A'}</button>
            </div>
          </>
        ) : (
          <>
            <div className="flex max-h-[68vh] flex-col gap-3 overflow-y-auto px-[22px] py-4">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-[10px] border border-slate-200 bg-slate-50 px-3 py-2.5 text-[13px] text-slate-700">
                <span className="font-semibold text-slate-900">Base</span>
                <span>{[item?.designNumber, item?.majorCategory, Number.isFinite(baseRate) && baseRate > 0 ? `Cost ${fmtRs(baseRate)}` : null, Number.isFinite(baseMrp) && baseMrp > 0 ? `MRP ${fmtRs(baseMrp)}` : null].filter(Boolean).join(' · ')}</span>
                {majCat && (
                  <span className="ml-auto flex items-center gap-1.5 font-semibold text-slate-900">
                    <Lock className="h-3.5 w-3.5 text-slate-400" />{majCat}{bigMc?.mcCode ? <span className="font-normal text-slate-500">· {bigMc.mcCode}</span> : null}
                  </span>
                )}
              </div>

              {loadingMc || (!!majCat && loadingSizes) ? (
                <div className="flex h-24 items-center justify-center gap-2 text-[13px] text-slate-500"><Loader2 className="h-4 w-4 animate-spin" /> Loading {expectedBig} sizes…</div>
              ) : blocked ? (
                <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-[13px] text-amber-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <span>
                    {mcLoadError ? 'Could not check the Big size major category. Close and try again.'
                      : bigMc?.found ? <><b>{bigMc.bigMajCat}</b> is inactive. Activate it in the Major Category master first.</>
                      : <>First add the Big size major category <b>{expectedBig}</b> to the Major Category master.</>}
                  </span>
                </div>
              ) : sizes.length === 0 ? (
                <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-[13px] text-amber-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                  <span>No sizes are set for <b>{majCat}</b> in the Size Master. Add them first.</span>
                </div>
              ) : (
                <>
                  {ticked.size > 0 && (
                    <div className="flex flex-wrap items-center gap-2 rounded-[10px] bg-slate-800 px-2.5 py-2 text-[12.5px] text-white">
                      <span className="font-bold">{ticked.size} size{ticked.size > 1 ? 's' : ''} ticked</span>
                      <span className="text-slate-300">Same price:</span>
                      <input aria-label="Cost for ticked sizes" placeholder="Cost" inputMode="decimal" value={bulkCost} onChange={(e) => setBulkCost(cleanNum(e.target.value))}
                        className="h-7 w-24 rounded-md border border-white bg-white px-2 text-[13px] font-semibold text-slate-900 outline-none placeholder:font-normal placeholder:text-slate-400 focus:ring-2 focus:ring-white/40" />
                      <input aria-label="MRP for ticked sizes" placeholder="MRP" inputMode="decimal" value={bulkMrp} onChange={(e) => setBulkMrp(cleanNum(e.target.value))}
                        onKeyDown={(e) => { if (e.key === 'Enter') applyBulk(); }}
                        className="h-7 w-24 rounded-md border border-white bg-white px-2 text-[13px] font-semibold text-slate-900 outline-none placeholder:font-normal placeholder:text-slate-400 focus:ring-2 focus:ring-white/40" />
                      <button type="button" onClick={applyBulk} className="ml-auto h-7 rounded-md bg-white px-3 text-[12.5px] font-bold text-slate-900 hover:bg-slate-100">Apply</button>
                    </div>
                  )}

                  <div className="overflow-hidden rounded-xl border border-slate-200">
                    <div className={cn(gridCols, 'bg-slate-100 px-3 py-2 text-[11px] font-bold uppercase tracking-[0.05em] text-slate-500')}>
                      <span>Pick</span><span>Size</span><span>Cost ₹</span><span>MRP ₹</span><span>Markdown</span><span>Article</span><span className="sr-only">Remove</span>
                    </div>
                    {sizes.map((s) => {
                      const r = rows[s] ?? { cost: '', mrp: '' };
                      const info = rowInfo[s];
                      if (info?.locked) {
                        const t = takenOf(s)!;
                        return (
                          <div key={s} className={cn(gridCols, 'border-t border-slate-200 bg-slate-50 px-3 py-1.5')}
                            title={`Already in Big ${t.letter} (${t.big.approvalStatus || 'PENDING'})`}>
                            <input type="checkbox" aria-label={`Size ${s} is already in Big ${t.letter}`} disabled checked={false} readOnly className="h-4 w-4 cursor-not-allowed opacity-40" />
                            <span className="text-[14px] font-bold text-slate-400">{s}</span>
                            <input aria-label={`Cost for ${s}`} value={r.cost} disabled readOnly className={inputCls} />
                            <input aria-label={`MRP for ${s}`} value={r.mrp} disabled readOnly className={inputCls} />
                            <span className="text-[12.5px] text-slate-400">{info.markdown != null ? `${info.markdown.toFixed(1)}%` : '—'}</span>
                            <span className="flex items-center gap-1 justify-self-start rounded-full bg-slate-200 px-2 py-0.5 text-[11.5px] font-bold text-slate-600">
                              <Check className="h-3 w-3" /> Big {t.letter}
                            </span>
                            <span className="flex h-7 w-7 items-center justify-center text-slate-400" aria-hidden><Lock className="h-3.5 w-3.5" /></span>
                          </div>
                        );
                      }
                      return (
                        <div key={s} className={cn(gridCols, 'border-t border-slate-200 px-3 py-1.5', ticked.has(s) ? 'bg-slate-100' : !info?.included && 'bg-slate-50/70')}>
                          <input type="checkbox" aria-label={`Tick size ${s}`} checked={ticked.has(s)} onChange={() => toggle(s)} className="h-4 w-4 accent-slate-800" />
                          <span className={cn('text-[14px] font-bold', info?.included ? 'text-slate-900' : 'text-slate-400')}>{s}</span>
                          <input aria-label={`Cost for ${s}`} inputMode="decimal" placeholder="Left out" value={r.cost} onChange={(e) => setRow(s, { cost: cleanNum(e.target.value) })}
                            className={cn(inputCls, info?.badField === 'cost' && 'border-red-400 focus:border-red-500 focus:ring-red-500/15')} />
                          <input aria-label={`MRP for ${s}`} inputMode="decimal" value={r.mrp} disabled={!r.cost.trim()} onChange={(e) => setRow(s, { mrp: cleanNum(e.target.value) })}
                            className={cn(inputCls, info?.badField === 'mrp' && 'border-red-400 focus:border-red-500 focus:ring-red-500/15')} />
                          <span className={cn('text-[12.5px]', info?.bad ? 'font-semibold text-red-600' : 'text-slate-600')} title={info?.bad ?? undefined}>
                            {info?.bad ? `Check ${info.badField === 'cost' ? 'cost' : 'MRP'}` : info?.markdown != null ? `${info.markdown.toFixed(1)}%` : '—'}
                          </span>
                          <span className={cn('justify-self-start rounded-full px-2 py-0.5 text-[11.5px] font-bold', letterCls(info?.letter ?? null))}>
                            {info?.letter ? `Big ${info.letter}` : info?.included ? '—' : 'Left out'}
                          </span>
                          {info?.included ? (
                            <button type="button" onClick={() => leaveOut(s)} aria-label={`Leave out size ${s}`} title={`Leave out size ${s}`}
                              className="flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-red-50 hover:text-red-600">
                              <Trash2 className="h-4 w-4" />
                            </button>
                          ) : (
                            <button type="button" onClick={() => restore(s)} aria-label={`Add size ${s} back`} title={`Add size ${s} back at the base price`}
                              className="flex h-7 w-7 items-center justify-center rounded-md text-slate-400 hover:bg-slate-200 hover:text-slate-800">
                              <RotateCcw className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  {problems.length > 0 ? (
                    <div className="text-[12px] text-red-600">{problems.join(' · ')}.</div>
                  ) : (
                    <div className="text-[12px] text-slate-500">
                      {existingBigs.length > 0 && <>Greyed sizes are already in a Big Size article and can&apos;t be changed here. {maxGroups > 0 ? `${maxGroups} Big Size article slot left for the other sizes. ` : ''}</>}
                      Use the bin (or clear the cost) to leave a size out. Tick sizes to give them one price. Cost and MRP can&apos;t be below the base ({Number.isFinite(baseRate) && baseRate > 0 ? fmtRs(baseRate) : '—'} / {Number.isFinite(baseMrp) && baseMrp > 0 ? fmtRs(baseMrp) : '—'}); MRP must give a 15%–50% markdown.
                    </div>
                  )}

                  {n > 0 && (
                    <div className="flex flex-col gap-2">
                      <span className="text-[12px] font-bold uppercase tracking-[0.06em] text-slate-500">Will create</span>
                      <div className="grid grid-cols-3 gap-2">
                        <div className="rounded-[10px] border border-slate-200 bg-slate-50 px-3 py-2 text-[12.5px] leading-snug text-slate-600">
                          <b className="block text-[13px] text-slate-900">Base · {currentMc}</b>Normal sizes
                        </div>
                        {existingBigs.map((b, i) => (
                          <div key={b.id} className="rounded-[10px] border border-dashed border-slate-300 bg-slate-50 px-3 py-2 text-[12.5px] leading-snug text-slate-500">
                            <b className="block text-[13px] text-slate-600">Big {String.fromCharCode(65 + i)} · {(b.bigSizeSizes ?? '').split(',').join(', ')}</b>
                            Already made{b.rate != null && b.mrp != null ? ` · ${fmtRs(Number(b.rate))} / ${fmtRs(Number(b.mrp))}` : ''}
                          </div>
                        ))}
                        {groups.map((g) => (
                          <div key={g.key} className={cn('rounded-[10px] border-[1.5px] px-3 py-2 text-[12.5px] leading-snug text-slate-600', g.letter === 'A' ? 'border-slate-800' : g.letter === 'B' ? 'border-slate-500' : 'border-amber-500')}>
                            <b className="block text-[13px] text-slate-900">Big {g.letter} · {g.sizes.join(', ')}</b>
                            {fmtRs(g.cost)} / {fmtRs(g.mrp)}{g.segment ? ` · Seg ${g.segment}` : ''}
                          </div>
                        ))}
                      </div>
                      {leftOut.length > 0 && <div className="text-[12px] text-slate-500">Size {leftOut.join(', ')} {leftOut.length > 1 ? 'are' : 'is'} left out — not created.</div>}
                    </div>
                  )}
                  {tooMany && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">
                      {n} different prices — {existingBigs.length ? `only ${maxGroups} more Big Size article${maxGroups === 1 ? '' : 's'} (at most ${MAX_GROUPS} per article)` : `at most ${MAX_GROUPS} Big Size articles`}. Give more sizes the same cost and MRP, or clear a size&apos;s cost to leave it out.
                    </div>
                  )}
                  {freeSizes.length === 0 && (
                    <div className="text-[12.5px] text-amber-700">Every Big size is already in a Big Size article — nothing left to create.</div>
                  )}
                  {freeSizes.length > 0 && n === 0 && problems.length === 0 && (
                    <div className="text-[12.5px] text-amber-700">Every size is left out — enter a cost for at least one size{submitMode ? ', or submit without Big Size' : ''}.</div>
                  )}
                </>
              )}

              {error && <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</div>}
            </div>

            <div className="flex items-center gap-2.5 border-t border-slate-200 bg-slate-50 px-[22px] py-3.5">
              {submitMode && onDecline && (
                <button type="button" onClick={onDecline} disabled={saving || Object.keys(created).length > 0}
                  className="h-[38px] rounded-lg border border-slate-300 bg-white px-3.5 text-[13px] font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-45">
                  No Big Size — submit base only
                </button>
              )}
              <span className="flex-1" />
              <button type="button" onClick={onClose} disabled={saving}
                className="h-[38px] rounded-lg px-3 text-[13px] font-semibold text-slate-600 hover:bg-slate-100">
                Cancel
              </button>
              <button type="button" onClick={submit} disabled={!canSubmit}
                className="flex h-[38px] items-center gap-2 rounded-lg bg-slate-800 px-[18px] text-[13px] font-semibold text-white hover:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-45">
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                {createLabel}
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
