import { useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs, { type Dayjs } from 'dayjs';
import { Copy, Plus, Trash2, X } from 'lucide-react';
import { Button, DatePicker, Dialog, DialogContent, DialogTitle, Input } from '@/shared/components/ui-tw';
import { message } from '@/lib/message';
import { compareSizes } from '../../approver/components/VariantGrid';
import { createExpenseBulkAddRequest, getExpenseColumnOptions, getExpenseRowsByColumn } from '../../../services/adminApi';
import { ValueChips, valuesOf } from './AddGridRowsDialog';
import { ExistingValuePicker } from './RowChangeRequestDialog';

/**
 * "Add Sizes" for Size Master (2026-12-30): one card per major category, any
 * number of new sizes in each, all sent as ONE bulk-add request. Division, Sub
 * Division and MC Code come from the sizes the major category already has; they
 * are only asked for when it has none yet. Same layout as AddGridRowsDialog.
 */

interface SizeCard {
  id: number;
  mc: string;
  values: string[];
  /** Typed but not yet turned into a chip; counted and submitted like one. */
  draft: string;
  status: 'ACT' | 'INACT';
  /** Only used for a major category that is not in Size Master yet. */
  division: string;
  subDivision: string;
  mcCode: string;
}

interface Props {
  tableKey: string;
  title: string;
  onClose: () => void;
  onSubmitted: () => void;
}

export const DIVISIONS = ['MENS', 'LADIES', 'KIDS'];
const norm = (s: string) => s.trim().toUpperCase();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const emptyCard = (id: number): SizeCard => ({ id, mc: '', values: [], draft: '', status: 'ACT', division: '', subDivision: '', mcCode: '' });
const asLine = (c: SizeCard) => ({ id: c.id, attribute: 'size', values: c.values, draft: c.draft });
const LABEL = 'text-[12px] font-semibold text-slate-700 dark:text-slate-300';
const FIELD = 'bg-white text-[13.5px] focus-visible:border-slate-600 focus-visible:ring-2 focus-visible:ring-slate-900/10 dark:bg-slate-900';

/** Small two- or three-way switch, one option pressed. */
export function Choice({ label, options, value, onChange }: { label: string; options: readonly string[]; value: string; onChange: (v: string) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex h-9 rounded-lg border border-slate-300 bg-slate-100 p-0.5 dark:border-slate-600 dark:bg-slate-800">
      {options.map((o) => (
        <button
          key={o}
          type="button"
          aria-pressed={value === o}
          onClick={() => onChange(o)}
          className={`rounded-md px-2.5 text-[12px] font-semibold ${value === o ? 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300'}`}
        >
          {o}
        </button>
      ))}
    </div>
  );
}

export function AddSizesDialog({ tableKey, title, onClose, onSubmitted }: Props) {
  const queryClient = useQueryClient();
  const nextId = useRef(2);
  const [cards, setCards] = useState<SizeCard[]>([emptyCard(1)]);
  const [reason, setReason] = useState('');
  const [dueDate, setDueDate] = useState<Dayjs | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const optionsOf = (column: string) => ({
    queryKey: ['expense-column-options', tableKey, column],
    queryFn: () => getExpenseColumnOptions(tableKey, column),
    staleTime: 5 * 60_000,
  });
  const { data: mcOptions = [], isLoading: mcLoading, isSuccess: mcReady } = useQuery(optionsOf('major_category'));
  const { data: subDivOptions = [], isLoading: subDivLoading } = useQuery(optionsOf('sub_division'));
  const { data: sizeOptions = [] } = useQuery(optionsOf('size'));
  const knownSizes = new Set(sizeOptions.map(norm));

  const known = (name: string) => (name.trim() ? mcOptions.find((o) => norm(o) === norm(name)) ?? null : null);
  const picked = [...new Set(cards.map((c) => known(c.mc)).filter((m): m is string => !!m))];
  const rowQueries = useQueries({
    queries: picked.map((mc) => ({
      queryKey: ['expense-rows-by', tableKey, 'major_category', mc],
      queryFn: () => getExpenseRowsByColumn(tableKey, 'major_category', mc),
      staleTime: 0,
    })),
  });

  const views = cards.map((card, i) => {
    const mc = known(card.mc);
    const q = mc ? rowQueries[picked.indexOf(mc)] : undefined;
    const rows = q?.data ?? [];
    const has = new Set(rows.map((r) => norm(String(r.size ?? ''))));
    const typed = valuesOf(asLine(card));
    const isNew = !!card.mc.trim() && mcReady && !mc;
    const from = rows[0] ?? {};
    return {
      card,
      name: mc ?? norm(card.mc),
      isNew,
      repeated: !!card.mc.trim() && cards.slice(0, i).some((c) => norm(c.mc) === norm(card.mc)),
      loading: !!q && !q.data && !q.isError,
      failed: !!q && q.isError && !q.data,
      existing: rows
        .map((r) => ({ size: String(r.size ?? ''), inactive: norm(String(r.status ?? '')) === 'INACT' }))
        .sort((a, b) => compareSizes(a.size, b.size)),
      has,
      typed,
      fresh: typed.filter((v) => !has.has(v)),
      unknown: typed.filter((v) => knownSizes.size > 0 && !knownSizes.has(v)),
      base: isNew
        ? { division: card.division, sub_division: norm(card.subDivision), mc_code: card.mcCode.trim() }
        : { division: String(from.division ?? ''), sub_division: String(from.sub_division ?? ''), mc_code: String(from.mc_code ?? '') },
    };
  });
  type View = (typeof views)[number];
  const isEmpty = (v: View) => !v.name && v.typed.length === 0;
  const counted = views.filter((v) => v.name && !v.repeated && !v.loading && v.fresh.length > 0);
  const rowCount = counted.reduce((n, v) => n + v.fresh.length, 0);
  const leftOut = views.reduce((n, v) => n + (v.repeated ? 0 : v.typed.length - v.fresh.length), 0);
  const dirty = !!reason.trim() || views.some((v) => !isEmpty(v));

  const setCard = (id: number, change: (c: SizeCard) => Partial<SizeCard>) => setCards((prev) => prev.map((c) => (c.id === id ? { ...c, ...change(c) } : c)));

  const submit = async () => {
    const filled = views.filter((v) => !isEmpty(v));
    if (filled.length === 0) return message.warning('Pick a major category and add at least one size.');
    for (const v of filled) {
      if (!v.name) return message.warning(`Pick the major category for ${v.typed.join(', ')}.`);
      if (v.repeated) return message.warning(`${v.name} is added twice. Put all its sizes in one card.`);
      if (v.loading || !mcReady) return message.warning(`${v.name} is still loading. Try again in a moment.`);
      if (v.failed) return message.warning(`${v.name}: its sizes did not load. Remove it and pick it again.`);
      if (v.typed.length === 0) return message.warning(`Add a size for ${v.name}, or remove that card.`);
      if (v.fresh.length === 0) return message.warning(`${v.name} already has ${v.typed.join(', ')}. Add another size, or remove that card.`);
      if (!v.base.division) return message.warning(`Pick the Division of ${v.name}.`);
      if (!v.base.sub_division) return message.warning(`Pick the Sub Division of ${v.name}.`);
    }
    const divisions = [...new Set(filled.map((v) => norm(v.base.division)))];
    if (divisions.length > 1) return message.warning(`These major categories belong to different divisions (${divisions.join(', ')}). Send one request for each division.`);
    if (!reason.trim()) return message.warning('Please explain why you are adding these sizes.');
    if (dueDate?.isBefore(dayjs().startOf('day'))) return message.warning('The "needed by" date cannot be in the past.');

    const rows = filled.flatMap((v) => v.fresh.map((size) => ({ ...v.base, major_category: v.name, size, status: v.card.status })));
    const names = filled.map((v) => v.name);
    setSubmitting(true);
    try {
      const res = await createExpenseBulkAddRequest(tableKey, {
        rows,
        reason: reason.trim(),
        dueDate: dueDate?.format('YYYY-MM-DD'),
        label: `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` +${names.length - 3} more` : ''} (${plural(rows.length, 'new size')})`,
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
            <div className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-300">Add Sizes</div>
            <DialogTitle className="mt-0.5 text-[18px] font-bold text-white">{title}</DialogTitle>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} disabled={submitting} className="rounded-lg p-2 text-slate-300 hover:bg-white/10 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-[420px] flex-1 space-y-3.5 overflow-y-auto px-6 py-4">
          {views.map((v, i) => {
            const { card } = v;
            const prev = views[i - 1];
            const canCopy = !!prev && prev.typed.length > 0 && v.typed.length === 0;
            return (
              <section key={card.id} aria-label={v.name || `Major category ${i + 1}`} className="space-y-3 rounded-xl border border-slate-300 px-3.5 py-3 dark:border-slate-600">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <div className="w-full sm:w-[230px]">
                    <ExistingValuePicker
                      value={card.mc}
                      onChange={(s) => setCard(card.id, () => ({ mc: s.toUpperCase() }))}
                      options={mcOptions}
                      loading={mcLoading}
                      placeholder="Pick major category"
                    />
                  </div>
                  <span className={`text-[12.5px] ${v.repeated ? 'font-semibold text-red-700 dark:text-red-400' : v.isNew ? 'font-semibold text-amber-700 dark:text-amber-400' : 'text-slate-500'}`}>
                    {v.repeated
                      ? 'Already added above'
                      : v.isNew
                        ? 'Not in Size Master yet, will be added as new'
                        : [v.base.division, v.base.sub_division, v.base.mc_code && `MC ${v.base.mc_code}`].filter(Boolean).join(' · ')}
                  </span>
                  <span className="ml-auto flex items-center">
                    {canCopy && (
                      <button
                        type="button"
                        onClick={() => setCard(card.id, () => ({ values: prev.typed, draft: '' }))}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-semibold text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800"
                      >
                        <Copy className="h-3.5 w-3.5" /> Copy sizes from {prev.name || 'the card above'}
                      </button>
                    )}
                    {cards.length > 1 && (
                      <button
                        type="button"
                        aria-label={`Remove ${v.name || 'this card'}`}
                        title="Remove this major category"
                        onClick={() => setCards((p) => p.filter((c) => c.id !== card.id))}
                        className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </span>
                </div>

                {v.isNew && !v.repeated && (
                  <div className="flex flex-wrap items-end gap-3">
                    <div className="space-y-1">
                      <span className={`${LABEL} block`}>Division <span className="text-red-500">*</span></span>
                      <Choice label="Division" options={DIVISIONS} value={card.division} onChange={(d) => setCard(card.id, () => ({ division: d }))} />
                    </div>
                    <div className="w-44 space-y-1">
                      <span className={LABEL}>Sub Division <span className="text-red-500">*</span></span>
                      <ExistingValuePicker value={card.subDivision} onChange={(s) => setCard(card.id, () => ({ subDivision: s.toUpperCase() }))} options={subDivOptions} loading={subDivLoading} placeholder="Pick sub division" />
                    </div>
                    <label className="w-40 space-y-1">
                      <span className={LABEL}>MC Code</span>
                      <Input value={card.mcCode} onChange={(e) => setCard(card.id, () => ({ mcCode: e.target.value }))} className={FIELD} />
                    </label>
                  </div>
                )}

                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-[240px] flex-1 space-y-1.5">
                    <ValueChips line={asLine(card)} existing={v.has} placeholder="Type sizes, e.g. 3XL, 4XL" onChange={(change) => setCard(card.id, (c) => { const l = change(asLine(c)); return { values: l.values, draft: l.draft }; })} />
                    {v.failed ? (
                      <p className="text-[12px] font-semibold text-red-700 dark:text-red-400">Could not load its sizes. Remove this card and pick it again.</p>
                    ) : v.loading ? (
                      <p className="text-[12px] text-slate-500">Loading current sizes…</p>
                    ) : v.existing.length > 0 && !v.repeated ? (
                      <div className="flex flex-wrap items-center gap-1 text-[12px] text-slate-500">
                        <span className="mr-0.5">Already has:</span>
                        {v.existing.map((e) => (
                          <span key={e.size} className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                            {e.size}{e.inactive && ' (INACT)'}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    {v.unknown.length > 0 && (
                      <p className="text-[12px] font-semibold text-amber-700 dark:text-amber-400">
                        Check: {v.unknown.join(', ')} {v.unknown.length === 1 ? 'is' : 'are'} not used by any major category yet. Make sure the spelling is right.
                      </p>
                    )}
                  </div>
                  <Choice label={`Status of the new sizes${v.name ? ` for ${v.name}` : ''}`} options={['ACT', 'INACT']} value={card.status} onChange={(s) => setCard(card.id, () => ({ status: s as SizeCard['status'] }))} />
                </div>
              </section>
            );
          })}

          <button
            type="button"
            onClick={() => setCards((p) => [...p, emptyCard(nextId.current++)])}
            className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-dashed border-slate-400 text-[13px] font-semibold text-slate-800 hover:border-slate-600 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" /> Add another major category
          </button>

          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px]">
            <label className="space-y-1.5">
              <span className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-300">Reason (one for all sizes) <span className="text-red-500">*</span></span>
              <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why are these sizes needed?" className={FIELD} />
            </label>
            <div className="space-y-1.5">
              <span className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-300">Needed by <span className="font-normal text-slate-500">(optional)</span></span>
              <DatePicker value={dueDate} onChange={setDueDate} />
            </div>
          </div>
          <p className="text-[12px] text-slate-500">Nothing changes until every approval stage signs off. Approvers can take out single sizes before they approve.</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 border-t border-slate-200 bg-slate-50 px-6 py-3 dark:border-slate-700 dark:bg-slate-900/60">
          <span className="mr-auto text-[13px] text-slate-600 dark:text-slate-300" aria-live="polite">
            <b className="text-slate-900 dark:text-slate-100">{plural(rowCount, 'new size')}</b>
            {counted.length > 0 && <> in {plural(counted.length, 'major category', 'major categories')}</>}
            {leftOut > 0 && <span className="text-amber-700 dark:text-amber-400"> · {leftOut} already there, left out</span>}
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
