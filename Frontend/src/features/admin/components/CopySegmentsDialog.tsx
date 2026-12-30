import { useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs, { type Dayjs } from 'dayjs';
import { ArrowRight, Plus, Trash2, X } from 'lucide-react';
import { Button, DatePicker, Dialog, DialogContent, DialogTitle, Input } from '@/shared/components/ui-tw';
import { message } from '@/lib/message';
import { createExpenseBulkAddRequest, getExpenseColumnOptions, getExpenseRowsByColumn } from '../../../services/adminApi';
import { ExistingValuePicker } from './RowChangeRequestDialog';
import { CopySegmentRanges, copySegmentLines, type RangeEdits } from './SegmentRangeEditor';

/**
 * "Copy major category" for Segment Master (2026-12-30): one card per copy
 * (copy from → new major category), as many as needed, all sent as ONE bulk-add
 * request. Same layout as EditSegmentRangesDialog. The other tables use
 * CopyMajorCategoryDialog.
 */

interface CopyCard {
  id: number;
  source: string;
  target: string;
  /** null = the source's own sub division. */
  subDivision: string | null;
  edits: RangeEdits;
  excluded: string[];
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
const emptyCard = (id: number): CopyCard => ({ id, source: '', target: '', subDivision: null, edits: {}, excluded: [] });
const LABEL = 'text-[12px] font-semibold text-slate-700 dark:text-slate-300';
const FIELD = 'bg-white text-[13.5px] focus-visible:border-slate-600 focus-visible:ring-2 focus-visible:ring-slate-900/10 dark:bg-slate-900';

export function CopySegmentsDialog({ tableKey, title, onClose, onSubmitted }: Props) {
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
    const lines = source && sq?.data ? copySegmentLines(rows, card.edits, (t) => card.excluded.includes(t), tq?.data ?? []) : [];
    return {
      card,
      source,
      target,
      targetExists: !!existing,
      sameAsSource: !!source && !!target && norm(source) === norm(target),
      repeated: !!target && cards.slice(0, i).some((c) => norm(c.target) === norm(target)),
      rows,
      lines,
      loading: [sq, tq].some((q) => q && !q.data && !q.isError),
      failed: [sq, tq].some((q) => q && q.isError && !q.data),
      subDivision: card.subDivision ?? String(rows[0]?.sub_division ?? ''),
      included: lines.filter((l) => l.included),
    };
  });
  type View = (typeof views)[number];
  const isEmpty = (v: View) => !v.card.source.trim() && !v.card.target.trim();
  const counted = views.filter((v) => v.target && v.included.length > 0);
  const rowCount = counted.reduce((n, v) => n + v.included.length, 0);
  const dirty = !!reason.trim() || views.some((v) => !isEmpty(v));

  const setCard = (id: number, change: Partial<CopyCard> | ((c: CopyCard) => Partial<CopyCard>)) =>
    setCards((prev) => prev.map((c) => (c.id === id ? { ...c, ...(typeof change === 'function' ? change(c) : change) } : c)));

  const submit = async () => {
    const filled = views.filter((v) => !isEmpty(v));
    if (filled.length === 0) return message.warning('Pick the major category to copy from.');
    for (const v of filled) {
      const name = v.target || v.source || norm(v.card.source);
      if (!v.source) return message.warning(v.card.source.trim() ? `${norm(v.card.source)} is not in Segment Master. Pick one from the list.` : `Pick what to copy ${name} from.`);
      if (!v.target) return message.warning(`Type the new major category name for ${v.source}.`);
      if (v.sameAsSource) return message.warning(`${name}: the new major category must be different from the one you copy.`);
      if (v.repeated) return message.warning(`${name} is used twice. Each copy needs its own name.`);
      if (v.loading) return message.warning(`${name} is still loading. Try again in a moment.`);
      if (v.failed) return message.warning(`${name}: the ranges did not load. Remove it and pick it again.`);
      if (v.included.length === 0) return message.warning(`${name}: tick at least one segment, or remove this copy.`);
      const bad = v.included.find((l) => l.error);
      if (bad) return message.warning(`${name} ${bad.type}: ${bad.error}`);
      if (!v.subDivision.trim()) return message.warning(`Type the Sub Division of ${name}.`);
    }
    if (!reason.trim()) return message.warning('Please explain why you are adding these rows.');
    if (dueDate?.isBefore(dayjs().startOf('day'))) return message.warning('The "needed by" date cannot be in the past.');

    // Each new row = its source row with the new name, sub division and any changed range.
    const rows = filled.flatMap((v) =>
      v.included.map((l) => ({
        ...v.rows.find((r) => norm(String(r.segment_type ?? '')) === l.type),
        major_category: v.target,
        sub_division: v.subDivision.trim(),
        ...(l.changed ? { min: Number(l.value.min), max: Number(l.value.max) } : {}),
      }))
    );

    setSubmitting(true);
    try {
      const res = await createExpenseBulkAddRequest(tableKey, {
        rows,
        reason: reason.trim(),
        dueDate: dueDate?.format('YYYY-MM-DD'),
        label: `${shortList(filled.map((v) => v.target))} — copied from ${shortList([...new Set(filled.map((v) => v.source as string))])} (${plural(rows.length, 'row')})`,
      });
      const left = res.skipped.alreadyInTable + res.skipped.duplicatesInBatch;
      message.success(`1 request sent for approval (${plural(res.rowCount, 'row')}${left ? `, ${left} already existed and were left out` : ''}).`);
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
                      onChange={(s) => setCard(v.card.id, (c) => ({ source: s.toUpperCase(), ...(norm(s) === norm(c.source) ? {} : { edits: {}, excluded: [], subDivision: null }) }))}
                      options={mcOptions}
                      loading={mcLoading}
                      placeholder="Pick major category"
                      noMatchText="Not in Segment Master."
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
                      <span className="block text-[12px] font-semibold text-amber-700 dark:text-amber-400">Already exists. Only segments it does not have are added.</span>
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
              {v.loading && <p className="pt-3 text-[13px] text-slate-500">Loading ranges…</p>}
              {v.failed && <p className="pt-3 text-[12.5px] font-semibold text-red-700 dark:text-red-400">Could not load the ranges. Remove this copy and pick it again.</p>}
              {!v.loading && !v.failed && v.lines.length > 0 && (
                <div className="mt-3 space-y-3">
                  <label className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className={LABEL}>Sub Division <span className="font-normal text-slate-500">(for the new one)</span></span>
                    <Input value={v.subDivision} onChange={(e) => setCard(v.card.id, { subDivision: e.target.value.toUpperCase() })} className={`${FIELD} w-36`} />
                  </label>
                  <CopySegmentRanges
                    lines={v.lines}
                    source={v.source ?? ''}
                    target={v.target}
                    onToggle={(t) => setCard(v.card.id, (c) => ({ excluded: c.excluded.includes(t) ? c.excluded.filter((x) => x !== t) : [...c.excluded, t] }))}
                    onChange={(t, value) => setCard(v.card.id, (c) => ({ edits: { ...c.edits, [t]: value } }))}
                  />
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
          <p className="text-[12px] text-slate-500">Nothing changes until every approval stage signs off. Approvers can change or take out single segments before they approve.</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 border-t border-slate-200 bg-slate-50 px-6 py-3 dark:border-slate-700 dark:bg-slate-900/60">
          <span className="mr-auto text-[13px] text-slate-600 dark:text-slate-300" aria-live="polite">
            <b className="text-slate-900 dark:text-slate-100">{plural(rowCount, 'new row')}</b>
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
