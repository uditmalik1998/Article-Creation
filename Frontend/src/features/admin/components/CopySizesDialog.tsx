import { useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs, { type Dayjs } from 'dayjs';
import { ArrowRight, Check, Plus, Trash2, X } from 'lucide-react';
import { Button, DatePicker, Dialog, DialogContent, DialogTitle, Input } from '@/shared/components/ui-tw';
import { message } from '@/lib/message';
import { compareSizes } from '../../approver/components/VariantGrid';
import { createExpenseBulkAddRequest, getExpenseColumnOptions, getExpenseRowsByColumn } from '../../../services/adminApi';
import { ValueChips, valuesOf } from './AddGridRowsDialog';
import { Choice, DIVISIONS } from './AddSizesDialog';
import { ExistingValuePicker } from './RowChangeRequestDialog';

/**
 * "Copy major category" for Size Master (2026-12-30): one card per copy (copy
 * from → new major category), as many as needed, all sent as ONE bulk-add
 * request. Source sizes can be unticked and more sizes typed in. Same layout as
 * CopySegmentsDialog.
 */

type Carry = { division: string; sub_division: string; mc_code: string };

interface CopyCard {
  id: number;
  source: string;
  target: string;
  /** Fields changed from what the source has. */
  carry: Partial<Carry>;
  excluded: string[];
  /** Sizes typed in that the source does not have. */
  extra: string[];
  draft: string;
}

interface Props {
  tableKey: string;
  title: string;
  onClose: () => void;
  onSubmitted: () => void;
}

const norm = (s: string) => s.trim().toUpperCase();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const shortList = (names: string[]) => `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` +${names.length - 3} more` : ''}`;
const emptyCard = (id: number): CopyCard => ({ id, source: '', target: '', carry: {}, excluded: [], extra: [], draft: '' });
const asLine = (c: CopyCard) => ({ id: c.id, attribute: 'size', values: c.extra, draft: c.draft });
const LABEL = 'text-[12px] font-semibold text-slate-700 dark:text-slate-300';
const FIELD = 'bg-white text-[13.5px] focus-visible:border-slate-600 focus-visible:ring-2 focus-visible:ring-slate-900/10 dark:bg-slate-900';

export function CopySizesDialog({ tableKey, title, onClose, onSubmitted }: Props) {
  const queryClient = useQueryClient();
  const nextId = useRef(2);
  const [cards, setCards] = useState<CopyCard[]>([emptyCard(1)]);
  const [reason, setReason] = useState('');
  const [dueDate, setDueDate] = useState<Dayjs | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const { data: mcOptions = [], isLoading: mcLoading } = useQuery({
    queryKey: ['expense-column-options', tableKey, 'major_category'],
    queryFn: () => getExpenseColumnOptions(tableKey, 'major_category'),
    staleTime: 5 * 60_000,
  });
  const { data: subDivOptions = [], isLoading: subDivLoading } = useQuery({
    queryKey: ['expense-column-options', tableKey, 'sub_division'],
    queryFn: () => getExpenseColumnOptions(tableKey, 'sub_division'),
    staleTime: 5 * 60_000,
  });
  const { data: sizeOptions = [] } = useQuery({
    queryKey: ['expense-column-options', tableKey, 'size'],
    queryFn: () => getExpenseColumnOptions(tableKey, 'size'),
    staleTime: 5 * 60_000,
  });
  const knownSizes = new Set(sizeOptions.map(norm));
  const known = (name: string) => (name.trim() ? mcOptions.find((o) => norm(o) === norm(name)) ?? null : null);

  // Rows of every source, and of every target that already exists.
  const needed = [...new Set(cards.flatMap((c) => [known(c.source), known(c.target)]).filter((m): m is string => !!m))];
  const rowQueries = useQueries({
    queries: needed.map((mc) => ({
      queryKey: ['expense-rows-by', tableKey, 'major_category', mc],
      queryFn: () => getExpenseRowsByColumn(tableKey, 'major_category', mc),
      staleTime: 0,
    })),
  });

  const views = cards.map((card, i) => {
    const source = known(card.source);
    const existing = known(card.target);
    const target = existing ?? norm(card.target);
    const sq = source ? rowQueries[needed.indexOf(source)] : undefined;
    const tq = existing ? rowQueries[needed.indexOf(existing)] : undefined;
    const rows = sq?.data ?? [];
    const inTarget = new Set((tq?.data ?? []).map((r) => norm(String(r.size ?? ''))));
    const sizes = rows
      .map((r) => ({ row: r, size: norm(String(r.size ?? '')) }))
      .filter((x) => x.size)
      .sort((a, b) => compareSizes(a.size, b.size))
      .map((x) => ({ ...x, taken: inTarget.has(x.size), on: !inTarget.has(x.size) && !card.excluded.includes(x.size) }));
    const extra = valuesOf(asLine(card)).filter((v) => !inTarget.has(v) && !sizes.some((x) => x.size === v));
    // A target that already exists keeps its own division / sub division / MC code.
    const from = tq?.data?.[0] ?? rows[0] ?? {};
    const own = (k: keyof Carry) => (existing ? undefined : card.carry[k]) ?? String(from[k] ?? '');
    return {
      card,
      source,
      target,
      targetExists: !!existing,
      sameAsSource: !!source && !!target && norm(source) === norm(target),
      repeated: !!target && cards.slice(0, i).some((c) => norm(c.target) === norm(target)),
      rows,
      inTarget,
      sizes,
      extra,
      unknown: extra.filter((v) => knownSizes.size > 0 && !knownSizes.has(v)),
      loading: [sq, tq].some((q) => q && !q.data && !q.isError),
      failed: [sq, tq].some((q) => q && q.isError && !q.data),
      carry: { division: own('division'), sub_division: own('sub_division'), mc_code: own('mc_code') },
      count: source ? sizes.filter((x) => x.on).length + extra.length : 0,
    };
  });
  type View = (typeof views)[number];
  const isEmpty = (v: View) => !v.card.source.trim() && !v.card.target.trim();
  const counted = views.filter((v) => v.target && v.count > 0);
  const rowCount = counted.reduce((n, v) => n + v.count, 0);
  const dirty = !!reason.trim() || views.some((v) => !isEmpty(v));

  const setCard = (id: number, change: Partial<CopyCard> | ((c: CopyCard) => Partial<CopyCard>)) =>
    setCards((prev) => prev.map((c) => (c.id === id ? { ...c, ...(typeof change === 'function' ? change(c) : change) } : c)));

  const submit = async () => {
    const filled = views.filter((v) => !isEmpty(v));
    if (filled.length === 0) return message.warning('Pick the major category to copy from.');
    for (const v of filled) {
      const name = v.target || v.source || norm(v.card.source);
      if (!v.source) return message.warning(v.card.source.trim() ? `${norm(v.card.source)} is not in Size Master. Pick one from the list.` : `Pick what to copy ${name} from.`);
      if (!v.target) return message.warning(`Type the new major category name for ${v.source}.`);
      if (v.sameAsSource) return message.warning(`${name}: the new major category must be different from the one you copy.`);
      if (v.repeated) return message.warning(`${name} is used twice. Each copy needs its own name.`);
      if (v.loading) return message.warning(`${name} is still loading. Try again in a moment.`);
      if (v.failed) return message.warning(`${name}: the sizes did not load. Remove it and pick it again.`);
      if (v.count === 0) return message.warning(`${name}: pick at least one size it does not have yet, or remove this copy.`);
      if (!v.carry.division.trim()) return message.warning(`Pick the Division of ${name}.`);
      if (!v.carry.sub_division.trim()) return message.warning(`Pick the Sub Division of ${name}.`);
    }
    const divisions = [...new Set(filled.map((v) => norm(v.carry.division)))];
    if (divisions.length > 1) return message.warning(`These major categories belong to different divisions (${divisions.join(', ')}). Send one request for each division.`);
    if (!reason.trim()) return message.warning('Please explain why you are adding these rows.');
    if (dueDate?.isBefore(dayjs().startOf('day'))) return message.warning('The "needed by" date cannot be in the past.');

    // Each new row = its source row with the new name and fields; typed sizes start as ACT.
    const rows = filled.flatMap((v) => {
      const base = { division: v.carry.division.trim(), sub_division: v.carry.sub_division.trim(), mc_code: v.carry.mc_code.trim(), major_category: v.target };
      return [...v.sizes.filter((x) => x.on).map((x) => ({ ...x.row, ...base })), ...v.extra.map((size) => ({ ...base, size, status: 'ACT' }))];
    });

    setSubmitting(true);
    try {
      const res = await createExpenseBulkAddRequest(tableKey, {
        rows,
        reason: reason.trim(),
        dueDate: dueDate?.format('YYYY-MM-DD'),
        label: `${shortList(filled.map((v) => v.target))} — copied from ${shortList([...new Set(filled.map((v) => v.source as string))])} (${plural(rows.length, 'size')})`,
      });
      const left = res.skipped.alreadyInTable + res.skipped.duplicatesInBatch;
      message.success(`1 request sent for approval (${plural(res.rowCount, 'size')}${left ? `, ${left} already existed and were left out` : ''}).`);
      onSubmitted();
    } catch (err: any) {
      message.error(err?.response?.data?.error || 'Failed to submit the request.');
      queryClient.invalidateQueries({ queryKey: ['expense-rows-by', tableKey] });
    } finally {
      setSubmitting(false);
    }
  };

  // A stray click or Esc must not throw away a half-filled form.
  const keepIfDirty = (e: Event) => {
    if (dirty) e.preventDefault();
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !submitting) onClose(); }}>
      <DialogContent
        showClose={false}
        aria-describedby={undefined}
        onInteractOutside={keepIfDirty}
        onEscapeKeyDown={keepIfDirty}
        className="flex max-h-[92vh] max-w-[800px] flex-col gap-0 overflow-hidden p-0"
      >
        <div className="flex items-start justify-between gap-3 bg-slate-800 px-6 py-4 text-white">
          <div className="min-w-0">
            <div className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-300">Copy Major Category</div>
            <DialogTitle className="mt-0.5 text-[18px] font-bold text-white">{title}</DialogTitle>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} disabled={submitting} className="rounded-lg p-2 text-slate-300 hover:bg-white/10 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-[420px] flex-1 space-y-3.5 overflow-y-auto px-6 py-4">
          {views.map((v, i) => (
            <section key={v.card.id} aria-label={v.target || `Copy ${i + 1}`} className="rounded-xl border border-slate-300 px-3.5 py-3 dark:border-slate-600">
              <div className="flex items-start gap-3">
                <div className="grid min-w-0 flex-1 gap-3 sm:grid-cols-[minmax(0,1fr)_16px_minmax(0,1fr)]">
                  <div className="space-y-1">
                    <span className={LABEL}>Copy from</span>
                    <ExistingValuePicker
                      value={v.card.source}
                      onChange={(s) => setCard(v.card.id, (c) => ({ source: s.toUpperCase(), ...(norm(s) === norm(c.source) ? {} : { excluded: [], carry: {}, extra: [], draft: '' }) }))}
                      options={mcOptions}
                      loading={mcLoading}
                      placeholder="Pick major category"
                      noMatchText="Not in Size Master."
                    />
                  </div>
                  <ArrowRight className="mt-8 hidden h-4 w-4 text-slate-400 sm:block" aria-hidden="true" />
                  <label className="space-y-1">
                    <span className={LABEL}>New major category</span>
                    <Input value={v.card.target} onChange={(e) => setCard(v.card.id, { target: e.target.value.toUpperCase() })} placeholder="e.g. YB_T_SHIRT_PN_FS" className={FIELD} />
                    {v.sameAsSource ? (
                      <span className="block text-[12px] font-semibold text-red-700 dark:text-red-400">Same as the one you copy from</span>
                    ) : v.repeated ? (
                      <span className="block text-[12px] font-semibold text-red-700 dark:text-red-400">Already used above</span>
                    ) : v.targetExists ? (
                      <span className="block text-[12px] font-semibold text-amber-700 dark:text-amber-400">Already exists. Only sizes it does not have are added.</span>
                    ) : null}
                  </label>
                </div>
                {cards.length > 1 && (
                  <button
                    type="button"
                    aria-label={`Remove ${v.target || v.source || 'this copy'}`}
                    title="Remove this copy"
                    onClick={() => setCards((p) => p.filter((c) => c.id !== v.card.id))}
                    className="mt-6 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                )}
              </div>
              {v.loading && <p className="pt-3 text-[13px] text-slate-500">Loading sizes…</p>}
              {v.failed && <p className="pt-3 text-[12.5px] font-semibold text-red-700 dark:text-red-400">Could not load the sizes. Remove this copy and pick it again.</p>}
              {!v.loading && !v.failed && v.sizes.length > 0 && (
                <div className="mt-3 space-y-3">
                  {v.targetExists ? (
                    <p className="text-[12.5px] text-slate-500">{[v.carry.division, v.carry.sub_division, v.carry.mc_code && `MC ${v.carry.mc_code}`].filter(Boolean).join(' · ')}</p>
                  ) : (
                    <div className="flex flex-wrap items-start gap-3">
                      <div className="space-y-1">
                        <span className={`${LABEL} block`}>Division</span>
                        <Choice label="Division" options={DIVISIONS} value={norm(v.carry.division)} onChange={(d) => setCard(v.card.id, (c) => ({ carry: { ...c.carry, division: d } }))} />
                      </div>
                      <div className="w-44 space-y-1">
                        <span className={LABEL}>Sub Division</span>
                        <ExistingValuePicker value={v.carry.sub_division} onChange={(x) => setCard(v.card.id, (c) => ({ carry: { ...c.carry, sub_division: x.toUpperCase() } }))} options={subDivOptions} loading={subDivLoading} placeholder="Pick sub division" />
                      </div>
                      <label className="w-44 space-y-1">
                        <span className={LABEL}>MC Code</span>
                        <Input value={v.carry.mc_code} onChange={(e) => setCard(v.card.id, (c) => ({ carry: { ...c.carry, mc_code: e.target.value } }))} className={FIELD} />
                        {v.carry.mc_code.trim() && v.carry.mc_code.trim() === String(v.rows[0]?.mc_code ?? '') && (
                          <span className="block text-[12px] font-semibold text-amber-700 dark:text-amber-400">Same as {v.source}. Change it if needed.</span>
                        )}
                      </label>
                    </div>
                  )}
                  <div className="space-y-1.5">
                    <span className={`${LABEL} block`}>Sizes <span className="font-normal text-slate-500">(untick what the new one should not have)</span></span>
                    <div className="flex flex-wrap gap-2">
                      {v.sizes.map((x) => (
                        <button
                          key={x.size}
                          type="button"
                          aria-pressed={x.on}
                          disabled={x.taken}
                          onClick={() => setCard(v.card.id, (c) => ({ excluded: c.excluded.includes(x.size) ? c.excluded.filter((y) => y !== x.size) : [...c.excluded, x.size] }))}
                          className={`inline-flex h-8 items-center gap-2 rounded-lg border px-2.5 text-[13px] font-semibold ${
                            x.taken
                              ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200'
                              : x.on
                                ? 'border-slate-300 bg-white text-slate-900 hover:border-slate-500 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100'
                                : 'border-slate-200 bg-slate-50 text-slate-500 line-through hover:border-slate-400 dark:border-slate-700 dark:bg-slate-800/50'
                          }`}
                        >
                          {!x.taken && (
                            <span aria-hidden="true" className={`flex h-4 w-4 items-center justify-center rounded border ${x.on ? 'border-slate-800 bg-slate-800 text-white dark:border-slate-200 dark:bg-slate-200 dark:text-slate-900' : 'border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-900'}`}>
                              {x.on && <Check className="h-3 w-3" strokeWidth={3} />}
                            </span>
                          )}
                          {x.size}
                          {x.taken && <span className="text-[11px] font-medium">already there</span>}
                        </button>
                      ))}
                    </div>
                    <ValueChips
                      line={asLine(v.card)}
                      existing={v.inTarget}
                      placeholder="More sizes (optional), e.g. 3XL, 4XL"
                      onChange={(change) =>
                        setCard(v.card.id, (c) => {
                          const l = change(asLine(c));
                          // A size the source has is ticked again rather than added twice.
                          const again = l.values.filter((x) => v.sizes.some((y) => y.size === x));
                          return { extra: l.values.filter((x) => !again.includes(x)), draft: l.draft, excluded: c.excluded.filter((x) => !again.includes(x)) };
                        })
                      }
                    />
                    {v.unknown.length > 0 && (
                      <p className="text-[12px] font-semibold text-amber-700 dark:text-amber-400">
                        Check: {v.unknown.join(', ')} {v.unknown.length === 1 ? 'is' : 'are'} not used by any major category yet. Make sure the spelling is right.
                      </p>
                    )}
                  </div>
                </div>
              )}
            </section>
          ))}

          <button
            type="button"
            onClick={() => setCards((p) => [...p, emptyCard(nextId.current++)])}
            className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-dashed border-slate-400 text-[13px] font-semibold text-slate-800 hover:border-slate-600 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" /> Copy another major category
          </button>

          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px]">
            <label className="space-y-1.5">
              <span className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-300">Reason (one for all copies) <span className="text-red-500">*</span></span>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why are these major categories needed?" className={FIELD} />
            </label>
            <div className="space-y-1.5">
              <span className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-300">Needed by <span className="font-normal text-slate-500">(optional)</span></span>
              <DatePicker value={dueDate} onChange={setDueDate} />
            </div>
          </div>
          <p className="text-[12px] text-slate-500">Nothing changes until every approval stage signs off. Approvers can add or take out single sizes before they approve.</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 border-t border-slate-200 bg-slate-50 px-6 py-3 dark:border-slate-700 dark:bg-slate-900/60">
          <span className="mr-auto text-[13px] text-slate-600 dark:text-slate-300" aria-live="polite">
            <b className="text-slate-900 dark:text-slate-100">{plural(rowCount, 'new size')}</b>
            {counted.length > 0 && <> in {plural(counted.length, 'major category', 'major categories')}</>}
          </span>
          <Button variant="outline" onClick={onClose} disabled={submitting}>Cancel</Button>
          <Button onClick={submit} disabled={submitting} className="bg-slate-800 text-white hover:bg-slate-700 dark:bg-slate-200 dark:text-slate-900 dark:hover:bg-slate-300">
            {submitting ? 'Submitting…' : 'Submit for Approval'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
