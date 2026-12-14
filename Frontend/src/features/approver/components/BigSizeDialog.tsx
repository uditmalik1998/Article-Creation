import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Copy, Loader2, Lock, X } from 'lucide-react';
import { Dialog, DialogContent } from '@/shared/components/ui-tw';
import { cn } from '@/lib/utils';
import { APP_CONFIG } from '../../../constants/app/config';
import type { ApproverItem } from '../types';

// Big Size copy (FG New page, MENS / LADIES — design "Option A", 2026-12-09).
// Makes a PENDING copy of the article with every attribute and card; only the
// major category (with its sub-division / MC code), cost (rate) and MRP change; segment is
// re-fetched for the new major category and base colour starts empty.
// Variants are not copied — colours are added again with the new MC's sizes.

const COPIED = ['FAB', 'BODY', 'B TRIM', 'V. ADD', 'PKG COST', 'CMP COST', 'OTH GRID-1', 'Image', 'Vendor & design'];

type BigMc = { bigMajCat: string; found: boolean; active: boolean; subDiv: string | null; mcCode: string | null };

export function isBigSizeMajorCategory(majorCategory?: string | null) {
  return /^B-/i.test((majorCategory ?? '').trim());
}
type SegRange = { segment_type: string; min: number; max: number };

// Same FG MRP rule as OTH GRID-1: markdown (MRP − cost) ÷ MRP must stay 15%–50%;
// the suggested MRP is a 30% markdown rounded up to the next ₹25.
const round2 = (n: number) => Math.round(n * 100) / 100;
const mrpRange = (rate: number) => ({
  min: Math.ceil((rate / 0.85) * 100) / 100,
  max: round2(rate / 0.5),
});
const suggestMrp = (rate: number) => {
  const target = round2(rate / 0.7);
  const { min, max } = mrpRange(rate);
  const up = Math.ceil(target / 25) * 25;
  if (up <= max) return up;
  const down = Math.floor(target / 25) * 25;
  return down > 0 && down >= min ? down : target;
};
const fmtRs = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export function isBigSizeDivision(division?: string | null) {
  const d = (division ?? '').trim().toUpperCase();
  return d === 'MENS' || d === 'LADIES';
}

export function BigSizeDialog({
  open,
  item,
  onClose,
  onCreated,
  submitMode = false,
  beforeCreate,
}: {
  open: boolean;
  item: ApproverItem | null;
  onClose: () => void;
  onCreated: (newId: string) => void;
  // Opened from Save & Submit (2026-12-14): the copy keeps colours + Body / Fabric links,
  // gets its variants, and the submit of both continues right after (no success screen).
  submitMode?: boolean;
  beforeCreate?: () => Promise<void>;
}) {
  const [bigMc, setBigMc] = useState<BigMc | null>(null);
  const [loadingMc, setLoadingMc] = useState(false);
  const [mcLoadError, setMcLoadError] = useState(false);
  const [cost, setCost] = useState('');
  const [mrp, setMrp] = useState('');
  const [mrpTouched, setMrpTouched] = useState(false);
  const [segRanges, setSegRanges] = useState<SegRange[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [createdId, setCreatedId] = useState<string | null>(null);

  const division = (item?.division ?? '').trim().toUpperCase();
  const currentMc = (item?.majorCategory ?? '').trim();
  const expectedBig = currentMc ? `B-${currentMc}` : '';

  // The Big size major category is fixed: "B-" + this article's major category (2026-12-10).
  useEffect(() => {
    if (!open) return;
    setBigMc(null);
    setMcLoadError(false);
    // Cost and MRP start from the base article (editable, still validated) — 2026-12-10.
    const baseRate = Number(item?.rate);
    const baseMrp = Number(item?.mrp);
    setCost(Number.isFinite(baseRate) && baseRate > 0 ? String(baseRate) : '');
    setMrp(Number.isFinite(baseMrp) && baseMrp > 0 ? String(baseMrp) : '');
    setMrpTouched(Number.isFinite(baseMrp) && baseMrp > 0);
    setError(null);
    setCreatedId(null);
    if (!division || !currentMc) return;
    let cancelled = false;
    setLoadingMc(true);
    const token = localStorage.getItem('authToken');
    fetch(
      `${APP_CONFIG.api.baseURL}/user/big-size-major-category?division=${encodeURIComponent(division)}&majorCategory=${encodeURIComponent(currentMc)}`,
      { headers: { Authorization: `Bearer ${token}` } },
    )
      .then((r) => r.json())
      .then((p) => {
        if (cancelled) return;
        if (!p?.success || !p.data) throw new Error('lookup failed');
        setBigMc(p.data as BigMc);
      })
      .catch(() => !cancelled && setMcLoadError(true))
      .finally(() => !cancelled && setLoadingMc(false));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, division, currentMc]);

  const majCat = bigMc?.found && bigMc.active ? bigMc.bigMajCat : '';
  const blocked = !loadingMc && (mcLoadError || !bigMc || !bigMc.found || !bigMc.active);

  // Segment ranges of the BASE major category (Segment Master has no B- rows) — 2026-12-10.
  useEffect(() => {
    if (!open || !currentMc) { setSegRanges([]); return; }
    let cancelled = false;
    const token = localStorage.getItem('authToken');
    fetch(`${APP_CONFIG.api.baseURL}/article-config/segment-ranges?majorCategory=${encodeURIComponent(currentMc)}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
      .then((r) => r.json())
      .then((p) => { if (!cancelled) setSegRanges((p?.data ?? []).map((x: any) => ({ segment_type: String(x.segment_type), min: Number(x.min), max: Number(x.max) }))); })
      .catch(() => !cancelled && setSegRanges([]));
    return () => { cancelled = true; };
  }, [open, currentMc]);

  const costNum = Number(cost);
  const costOk = cost.trim() !== '' && Number.isFinite(costNum) && costNum > 0;
  const mrpNum = Number(mrp);
  const range = costOk ? mrpRange(costNum) : null;
  const markdown = costOk && mrpNum > 0 ? ((mrpNum - costNum) / mrpNum) * 100 : null;
  const mrpOk = !!range && mrp.trim() !== '' && Number.isFinite(mrpNum) && mrpNum >= range.min && mrpNum <= range.max;
  const mrpError = costOk && mrp.trim() !== '' && !mrpOk && range
    ? `MRP must be ${fmtRs(range.min)} – ${fmtRs(range.max)} (15%–50% markdown)${markdown != null ? `, now ${markdown.toFixed(1)}%` : ''}.`
    : null;
  const baseSegment = (item?.segment ?? '').toString().trim() || null;
  const segment = mrpOk
    ? (segRanges.find((r) => mrpNum >= r.min && mrpNum <= r.max)?.segment_type ?? baseSegment)
    : null;
  const canSubmit = !!majCat && costOk && mrpOk && !saving;

  const onCost = (v: string) => {
    const clean = v.replace(/[^0-9.]/g, '');
    setCost(clean);
    const n = Number(clean);
    if (!mrpTouched) setMrp(clean && n > 0 ? String(suggestMrp(n)) : '');
  };
  const picked = bigMc;

  const submit = async () => {
    if (!item || !canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      if (beforeCreate) await beforeCreate();
      const token = localStorage.getItem('authToken');
      const r = await fetch(`${APP_CONFIG.api.baseURL}/approver/items/${item.id}/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ bigSize: true, majorCategory: majCat, rate: costNum, mrp: mrpNum, ...(submitMode ? { keepLinks: true } : {}) }),
      });
      const p = await r.json().catch(() => null);
      if (!r.ok || !p?.id) throw new Error(p?.error || 'Could not create the Big Size copy');
      if (submitMode) { onCreated(p.id); return; }
      setCreatedId(p.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not create the Big Size copy');
    } finally {
      setSaving(false);
    }
  };

  const fieldCls =
    'h-10 w-full rounded-lg border border-slate-300 bg-white px-3 text-[14px] font-medium text-slate-900 outline-none transition focus:border-slate-700 focus:ring-[3px] focus:ring-slate-700/15';

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent className="w-[520px] max-w-[95vw] gap-0 overflow-hidden rounded-[14px] border-0 bg-white p-0 font-sans shadow-[0_24px_60px_rgba(15,23,42,0.35)] [&>button]:hidden">
        {/* Header */}
        <div className="flex items-start gap-3 border-b border-slate-200 px-[22px] py-[18px]">
          <div className="flex h-[38px] w-[38px] shrink-0 items-center justify-center rounded-[10px] bg-slate-800 text-white">
            <Copy className="h-[18px] w-[18px]" />
          </div>
          <div className="min-w-0 flex-1">
            <h2 className="m-0 text-[17px] font-bold text-slate-900">
              {submitMode ? 'Big Size article needed to submit' : 'Create Big Size article'}
            </h2>
            <p className="mt-[3px] text-[13px] leading-snug text-slate-600">
              {submitMode
                ? 'Mens and Ladies articles are submitted with a Big Size copy. Check its cost and MRP — then both generic articles and their variants are created and sent together.'
                : 'A copy of this article is made with every attribute and card, under its Big size major category with a new cost and MRP.'}
            </p>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            disabled={saving}
            className="flex h-[30px] w-[30px] items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {createdId ? (
          <>
            <div className="flex flex-col items-center gap-2 px-[22px] py-8 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
                <Check className="h-5 w-5" />
              </div>
              <div className="text-[15px] font-bold text-slate-900">Big Size copy created</div>
              <div className="text-[13px] text-slate-600">
                {majCat}{picked?.mcCode ? ` · ${picked.mcCode}` : ''} · Cost {fmtRs(costNum)} · MRP {fmtRs(mrpNum)} — now in New Articles as PENDING.
                <br />Add its colours on the copy; they use this major category&apos;s sizes.
              </div>
            </div>
            <div className="flex justify-end gap-2.5 border-t border-slate-200 bg-slate-50 px-[22px] py-3.5">
              <button type="button" onClick={onClose}
                className="h-[38px] rounded-lg border border-slate-300 bg-white px-4 text-[13px] font-semibold text-slate-700 hover:bg-slate-100">
                Stay here
              </button>
              <button type="button" onClick={() => onCreated(createdId)}
                className="h-[38px] rounded-lg bg-slate-800 px-[18px] text-[13px] font-semibold text-white hover:bg-slate-900">
                Open the copy
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-col gap-4 px-[22px] py-[18px]">
              <div className="flex flex-wrap gap-x-2.5 gap-y-1 rounded-[10px] border border-slate-200 bg-slate-50 px-3 py-2.5 text-[13px] text-slate-700">
                <span className="font-semibold text-slate-900">Copying from</span>
                <span>
                  {[item?.designNumber, formatDiv(division), item?.majorCategory, item?.rate != null && item?.rate !== '' ? `Cost ₹${item.rate}` : null, item?.mrp != null && item?.mrp !== '' ? `MRP ₹${item.mrp}` : null]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>

              <div className="flex flex-col gap-1.5">
                <label className="text-[13px] font-semibold text-slate-900">Big size major category</label>
                {loadingMc ? (
                  <div className="flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 text-[13.5px] text-slate-500">
                    <Loader2 className="h-4 w-4 animate-spin" /> Looking up {expectedBig}…
                  </div>
                ) : majCat ? (
                  <div className="flex h-10 items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 text-[14px]">
                    <Lock className="h-3.5 w-3.5 text-slate-400" />
                    <span className="font-semibold text-slate-900">{majCat}</span>
                    {bigMc?.mcCode && <span className="text-slate-500">· {bigMc.mcCode}</span>}
                    {bigMc?.subDiv && <span className="ml-auto text-[12px] text-slate-500">{bigMc.subDiv}</span>}
                  </div>
                ) : (
                  <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2.5 text-[13px] text-amber-900">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                    <span>
                      {mcLoadError
                        ? 'Could not check the Big size major category. Close and try again.'
                        : bigMc?.found
                          ? <><b>{bigMc.bigMajCat}</b> is inactive. Activate it in the Major Category master first, then create the Big Size copy.</>
                          : <>First add the Big size major category <b>{expectedBig}</b> to the Major Category master, then create the Big Size copy.</>}
                    </span>
                  </div>
                )}
                {majCat && (
                  <span className="text-[12px] text-slate-500">Set from this article&apos;s major category ({currentMc}); it can&apos;t be changed.</span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="big-size-cost" className="text-[13px] font-semibold text-slate-900">
                    Cost (₹) <span className="text-amber-700">*</span>
                  </label>
                  <input
                    id="big-size-cost"
                    inputMode="decimal"
                    value={cost}
                    disabled={blocked || loadingMc}
                    onChange={(e) => onCost(e.target.value)}
                    placeholder="Cost"
                    className={cn(fieldCls, 'disabled:bg-slate-50 disabled:text-slate-400')}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="big-size-mrp" className="text-[13px] font-semibold text-slate-900">
                    MRP (₹) <span className="text-amber-700">*</span>
                  </label>
                  <input
                    id="big-size-mrp"
                    inputMode="decimal"
                    value={mrp}
                    disabled={!costOk || blocked}
                    onChange={(e) => { setMrpTouched(true); setMrp(e.target.value.replace(/[^0-9.]/g, '')); }}
                    onKeyDown={(e) => { if (e.key === 'Enter') submit(); }}
                    placeholder={costOk ? 'MRP' : 'Enter cost first'}
                    aria-invalid={!!mrpError}
                    className={cn(fieldCls, 'disabled:bg-slate-50 disabled:text-slate-400', mrpError && 'border-red-400 focus:border-red-500 focus:ring-red-500/15')}
                  />
                </div>
                <div className="col-span-2 -mt-1 text-[12px]">
                  {mrpError ? (
                    <span className="text-red-600">{mrpError}</span>
                  ) : range ? (
                    <span className="text-slate-500">
                      Allowed MRP {fmtRs(range.min)} – {fmtRs(range.max)} (15%–50% markdown)
                      {markdown != null && mrpOk ? <> · markdown <b className="text-slate-700">{markdown.toFixed(1)}%</b></> : null}
                    </span>
                  ) : (
                    <span className="text-slate-500">MRP is suggested from the cost (30% markdown, next ₹25) and must stay 15%–50%.</span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 rounded-[10px] border border-slate-200 px-3 py-2.5 text-[13px]">
                <span className="font-semibold text-slate-900">Segment</span>
                <span className="text-slate-400">·</span>
                {!majCat || !mrpOk ? (
                  <span className="text-slate-500">Set from {currentMc || 'the base major category'} once MRP is valid</span>
                ) : segment ? (
                  <>
                    <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[12px] font-bold text-white">{segment}</span>
                    <span className="text-[12px] text-slate-500">from {currentMc} at {fmtRs(mrpNum)}</span>
                  </>
                ) : (
                  <span className="text-amber-700">No Segment Master range for {currentMc} at {fmtRs(mrpNum)} — stays empty</span>
                )}
              </div>

              <div>
                <div className="mb-2 text-[12px] font-bold uppercase tracking-[0.06em] text-slate-500">Copied as is</div>
                <div className="flex flex-wrap gap-1.5">
                  {COPIED.map((c) => (
                    <span key={c} className="rounded-full border border-slate-200 bg-slate-100 px-2.5 py-1 text-[12px] font-semibold text-slate-700">
                      {c}
                    </span>
                  ))}
                </div>
                {submitMode ? (
                  <>
                    <p className="mt-2.5 text-[12px] text-slate-500">Colours are copied as variants with the sizes of {majCat || 'the Big size major category'}.</p>
                    <p className="mt-1 text-[12px] text-slate-500">Fabric Article No. and Body Article No. are copied too.</p>
                  </>
                ) : (
                  <>
                    <p className="mt-2.5 text-[12px] text-slate-500">Base colour starts empty — colours are re-added with the sizes of the Big size major category.</p>
                    <p className="mt-1 text-[12px] text-slate-500">Fabric Article No. and Body Article No. are not copied — link or create them again on the copy.</p>
                  </>
                )}
              </div>

              {error && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-[13px] text-red-700">{error}</div>
              )}
            </div>

            <div className="flex justify-end gap-2.5 border-t border-slate-200 bg-slate-50 px-[22px] py-3.5">
              <button type="button" onClick={onClose} disabled={saving}
                className="h-[38px] rounded-lg border border-slate-300 bg-white px-4 text-[13px] font-semibold text-slate-700 hover:bg-slate-100">
                Cancel
              </button>
              <button type="button" onClick={submit} disabled={!canSubmit}
                className="flex h-[38px] items-center gap-2 rounded-lg bg-slate-800 px-[18px] text-[13px] font-semibold text-white hover:bg-slate-900 disabled:cursor-not-allowed disabled:opacity-45">
                {saving && <Loader2 className="h-4 w-4 animate-spin" />}
                {submitMode ? 'Create Big Size & Submit both' : 'Create Big Size copy'}
              </button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function formatDiv(d: string) {
  return d ? d.charAt(0) + d.slice(1).toLowerCase() : '';
}
