import { useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs, { type Dayjs } from 'dayjs';
import { Copy, Plus, Trash2, X } from 'lucide-react';
import { Button, DatePicker, Dialog, DialogContent, DialogTitle, Input } from '@/shared/components/ui-tw';
import { message } from '@/lib/message';
import {
  createExpenseAddRequest,
  createExpenseBulkEditRequest,
  createExpenseChangeRequest,
  getExpenseColumnOptions,
  getExpenseRowsByColumn,
  getExpenseTablePendingRows,
} from '../../../services/adminApi';
import { ExistingValuePicker } from './RowChangeRequestDialog';
import { SegmentRangeEditor, segmentLines, type RangeEdits } from './SegmentRangeEditor';

/**
 * "Edit Major Category Segment" for Segment Master (2026-12-30). Same layout as
 * "Add New Attributes Values" (AddGridRowsDialog): one card per major category,
 * each showing its current E / V / P / SP ranges to edit. Only changed segments
 * are sent, all of them as ONE request.
 */

interface Block {
  id: number;
  mc: string;
  edits: RangeEdits;
  /** Set when the typed major category is not in the master and is added as new. */
  asNew: boolean;
  subDivision: string;
}

interface Props {
  tableKey: string;
  title: string;
  onClose: () => void;
  onSubmitted: () => void;
}

const MAX_SEGMENTS = 200;
const norm = (s: string) => s.trim().toUpperCase();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const emptyBlock = (id: number): Block => ({ id, mc: '', edits: {}, asNew: false, subDivision: '' });

const ICON_BTN =
  'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100';
const TEXT_BTN =
  'inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-semibold text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800';

export function EditSegmentRangesDialog({ tableKey, title, onClose, onSubmitted }: Props) {
  const queryClient = useQueryClient();
  const nextId = useRef(2);
  const [blocks, setBlocks] = useState<Block[]>([emptyBlock(1)]);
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
  const { data: pending = {} } = useQuery({
    queryKey: ['expense-table-pending-rows', tableKey],
    queryFn: () => getExpenseTablePendingRows(tableKey),
    staleTime: 30_000,
  });

  /** The major category as the master spells it, or null when it is not there. */
  const knownMc = (b: Block) => (b.mc.trim() ? mcOptions.find((o) => norm(o) === norm(b.mc)) ?? null : null);
  const picked = [...new Set(blocks.map(knownMc).filter((m): m is string => !!m))];
  const rowQueries = useQueries({
    queries: picked.map((mc) => ({
      queryKey: ['segment-ranges', mc],
      queryFn: () => getExpenseRowsByColumn(tableKey, 'major_category', mc, true),
      staleTime: 0,
    })),
  });

  const views = blocks.map((b, i) => {
    const known = knownMc(b);
    const repeated = !!b.mc.trim() && blocks.slice(0, i).some((x) => norm(x.mc) === norm(b.mc));
    const q = known ? rowQueries[picked.indexOf(known)] : undefined;
    const rows = q?.data ?? [];
    const isNew = !known && b.asNew;
    const ready = !repeated && ((!!known && !!q?.data) || isNew);
    const lines = ready ? segmentLines(rows, b.edits, pending) : [];
    return {
      block: b,
      name: known ?? norm(b.mc),
      known: !!known,
      isNew,
      repeated,
      rows,
      ready,
      loading: !!known && !repeated && !q?.data && !q?.isError,
      failed: !!known && !repeated && !!q?.isError && !q?.data,
      lines,
      changed: lines.filter((l) => l.changed),
    };
  });
  const changedCount = views.reduce((n, v) => n + v.changed.length, 0);
  const changedMcs = views.filter((v) => v.changed.length > 0).length;
  const dirty = !!reason.trim() || blocks.some((b) => b.mc.trim());

  const setBlock = (id: number, change: (b: Block) => Block) => setBlocks((prev) => prev.map((b) => (b.id === id ? change(b) : b)));

  const submit = async () => {
    for (const v of views) {
      if (!v.block.mc.trim()) continue; // untouched card
      if (v.repeated) return message.warning(`${v.name} is added twice. Remove one of them.`);
      if (!v.known && !v.isNew) return message.warning(`${v.name} is not in Segment Master. Pick one from the list, or add it as new.`);
      if (v.loading) return message.warning(`${v.name} is still loading. Try again in a moment.`);
      if (v.failed) return message.warning(`The ranges of ${v.name} did not load. Remove it and pick it again.`);
      const bad = v.changed.find((l) => l.error);
      if (bad) return message.warning(`${v.name} ${bad.type}: ${bad.error}`);
      if (v.isNew && !v.block.subDivision.trim()) return message.warning(`Pick the Sub Division of ${v.name}.`);
      if (v.isNew && v.changed.length === 0) return message.warning(`Enter at least one range for ${v.name}, or remove it.`);
    }
    if (changedCount === 0) return message.warning('Change the Min or Max of at least one segment.');
    if (changedCount > MAX_SEGMENTS) return message.warning(`At most ${MAX_SEGMENTS} segments per request.`);
    if (!reason.trim()) return message.warning('Please explain why you are making this change.');
    if (dueDate?.isBefore(dayjs().startOf('day'))) return message.warning('The "needed by" date cannot be in the past.');

    const meta = { reason: reason.trim(), dueDate: dueDate?.format('YYYY-MM-DD') };
    const items = views.flatMap((v) => v.changed.map((line) => ({ v, line, min: Number(line.value.min), max: Number(line.value.max) })));
    const subDivisionOf = (v: (typeof views)[number]) => (v.isNew ? norm(v.block.subDivision) : v.rows[0]?.sub_division);

    setSubmitting(true);
    try {
      if (items.length === 1) {
        // A single segment stays an ordinary edit / add request.
        const [{ v, line, min, max }] = items;
        if (line.id) {
          const changes: Record<string, any> = {};
          if (min !== Number(line.current.min) || line.current.min === '') changes.min = min;
          if (max !== Number(line.current.max) || line.current.max === '') changes.max = max;
          await createExpenseChangeRequest(tableKey, line.id, { ...meta, changes });
        } else {
          await createExpenseAddRequest(tableKey, {
            ...meta,
            values: { sub_division: subDivisionOf(v), major_category: v.name, segment_type: line.type, min, max },
          });
        }
      } else {
        await createExpenseBulkEditRequest(tableKey, {
          ...meta,
          rows: items.map(({ v, line, min, max }) => ({
            id: line.id,
            major_category: v.name,
            segment_type: line.type,
            min,
            max,
            ...(v.isNew ? { sub_division: subDivisionOf(v) } : {}),
          })),
        });
      }
      message.success(`1 request sent for approval (${plural(items.length, 'segment')}).`);
      onSubmitted();
    } catch (err: any) {
      message.error(err?.response?.data?.error || 'Failed to submit the request.');
      queryClient.invalidateQueries({ queryKey: ['expense-table-pending-rows', tableKey] });
      queryClient.invalidateQueries({ queryKey: ['segment-ranges'] });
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
            <div className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-300">Edit Major Category Segment</div>
            <DialogTitle className="mt-0.5 text-[18px] font-bold text-white">{title}</DialogTitle>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} disabled={submitting} className="rounded-lg p-2 text-slate-300 hover:bg-white/10 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-[420px] flex-1 space-y-3.5 overflow-y-auto px-6 py-4">
          {views.map((v, i) => {
            const b = v.block;
            const prev = views[i - 1];
            const notFound = !!b.mc.trim() && !mcLoading && !v.known && !v.isNew && !v.repeated;
            const canCopy = v.ready && !!prev?.ready && v.changed.length === 0 && prev.lines.some((l) => l.value.min && l.value.max);
            return (
              <section key={b.id} aria-label={v.name || `Major category ${i + 1}`} className="rounded-xl border border-slate-300 px-3.5 py-3 dark:border-slate-600">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <div className="w-full sm:w-[230px]">
                    <ExistingValuePicker
                      value={b.mc}
                      onChange={(mc) => setBlock(b.id, (x) => ({ ...x, mc: mc.toUpperCase(), ...(norm(mc) === norm(x.mc) ? {} : { edits: {}, asNew: false, subDivision: '' }) }))}
                      options={mcOptions}
                      loading={mcLoading}
                      placeholder="Pick major category"
                      noMatchText="Not in Segment Master yet."
                    />
                  </div>
                  <span className="flex flex-wrap items-center gap-x-2 text-[12.5px] text-slate-500">
                    {v.repeated ? (
                      <span className="font-semibold text-amber-700 dark:text-amber-400">Already added above</span>
                    ) : notFound ? (
                      <>
                        <span className="font-semibold text-amber-700 dark:text-amber-400">Not in Segment Master</span>
                        <button type="button" className={TEXT_BTN} onClick={() => setBlock(b.id, (x) => ({ ...x, asNew: true }))}>
                          <Plus className="h-3.5 w-3.5" /> Add as new
                        </button>
                      </>
                    ) : v.isNew ? (
                      <span className="font-semibold text-amber-700 dark:text-amber-400">New major category</span>
                    ) : v.ready ? (
                      <>
                        {v.rows[0]?.sub_division && <span>{String(v.rows[0].sub_division)}</span>}
                        <span>{v.changed.length === 0 ? 'No changes' : `${plural(v.changed.length, 'segment')} changed: ${v.changed.map((l) => l.type).join(', ')}`}</span>
                      </>
                    ) : null}
                  </span>
                  <span className="ml-auto flex items-center">
                    {canCopy && (
                      <button
                        type="button"
                        className={TEXT_BTN}
                        onClick={() => setBlock(b.id, (x) => ({ ...x, edits: Object.fromEntries(prev.lines.filter((l) => l.value.min && l.value.max).map((l) => [l.type, l.value])) }))}
                      >
                        <Copy className="h-3.5 w-3.5" /> Copy ranges from {prev.name}
                      </button>
                    )}
                    {blocks.length > 1 && (
                      <button type="button" className={ICON_BTN} aria-label={`Remove ${v.name || 'this card'}`} title="Remove this major category" onClick={() => setBlocks((p) => p.filter((x) => x.id !== b.id))}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </span>
                </div>

                {v.isNew && (
                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                    <div className="w-full sm:w-[230px]">
                      <ExistingValuePicker
                        value={b.subDivision}
                        onChange={(s) => setBlock(b.id, (x) => ({ ...x, subDivision: s.toUpperCase() }))}
                        options={subDivOptions}
                        loading={subDivLoading}
                        placeholder="Pick sub division"
                      />
                    </div>
                    <span className="text-[12.5px] text-slate-500">Fill the segments it needs. Empty ones are not added.</span>
                  </div>
                )}
                {v.loading && <p className="pt-3 text-[13px] text-slate-500">Loading current ranges…</p>}
                {v.failed && <p className="pt-3 text-[12.5px] font-semibold text-red-700 dark:text-red-400">Could not load its ranges. Remove it and pick it again.</p>}
                {v.ready && (
                  <div className="mt-3">
                    <SegmentRangeEditor lines={v.lines} onChange={(type, value) => setBlock(b.id, (x) => ({ ...x, edits: { ...x.edits, [type]: value } }))} />
                  </div>
                )}
              </section>
            );
          })}

          <button
            type="button"
            onClick={() => setBlocks((p) => [...p, emptyBlock(nextId.current++)])}
            className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-dashed border-slate-400 text-[13px] font-semibold text-slate-800 hover:border-slate-600 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" /> Add another major category
          </button>

          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px]">
            <label className="space-y-1.5">
              <span className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-300">Reason (one for all changes) <span className="text-red-500">*</span></span>
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Why do these ranges need to change?"
                className="bg-white text-[13.5px] focus-visible:border-slate-600 focus-visible:ring-2 focus-visible:ring-slate-900/10 dark:bg-slate-900"
              />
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
            <b className="text-slate-900 dark:text-slate-100">{plural(changedCount, 'segment')} changed</b>
            {changedMcs > 0 && <> in {plural(changedMcs, 'major category', 'major categories')}</>}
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
