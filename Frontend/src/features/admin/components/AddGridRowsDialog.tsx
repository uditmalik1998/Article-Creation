import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs, { type Dayjs } from 'dayjs';
import { Copy, Plus, Trash2, X } from 'lucide-react';
import { Button, DatePicker, Dialog, DialogContent, DialogTitle, Input } from '@/shared/components/ui-tw';
import { message } from '@/lib/message';
import { createExpenseBulkAddRequest, getExpenseColumnOptions, getExpenseRowsByColumn } from '../../../services/adminApi';
import { ExistingValuePicker } from './RowChangeRequestDialog';

/**
 * "Add New Attributes Values" for Major Category Grid Values (2026-12-28, design
 * option A). One block per major category, each with any number of attributes
 * and any number of new values per attribute. Everything goes out as ONE
 * bulk-add change request; values the major category already has are shown
 * and left out.
 */

interface Line {
  id: number;
  attribute: string;
  values: string[];
  /** Typed but not yet turned into a chip; counted and submitted like one. */
  draft: string;
}
interface Block {
  id: number;
  mc: string;
  lines: Line[];
}

interface Props {
  tableKey: string;
  title: string;
  onClose: () => void;
  onSubmitted: () => void;
}

const MAX_ROWS = 5000;
const norm = (s: string) => s.trim().toUpperCase();
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** A line's chips plus whatever is still being typed, without repeats. */
export const valuesOf = (l: Line): string[] => [...new Set([...l.values, ...l.draft.split(/[\n\r\t,]+/).map(norm)])].filter(Boolean);
const isFilled = (l: Line) => !!l.attribute.trim() || valuesOf(l).length > 0;
const emptyLine = (id: number): Line => ({ id, attribute: '', values: [], draft: '' });

/** Chips + free text. Enter, comma or leaving the box adds the value; a
 * pasted Excel column (lines / tabs / commas) adds them all. */
export function ValueChips({ line, existing, placeholder = 'Type a value, press Enter', onChange }: { line: Line; existing: Set<string>; placeholder?: string; onChange: (change: (l: Line) => Line) => void }) {
  const inputRef = useRef<HTMLInputElement>(null);

  const setDraft = (draft: string) => onChange((l) => ({ ...l, draft }));
  /** Turn the typed text (plus `extra`) into chips. */
  const commit = (extra = '') => onChange((l) => ({ ...l, values: valuesOf({ ...l, draft: l.draft + extra }), draft: '' }));

  // Adding a chip can make the box taller. When the box is left by a click,
  // wait until that click is done, or the button would move from under it.
  const pointerDown = useRef(false);
  useEffect(() => {
    const down = () => { pointerDown.current = true; };
    const up = () => { pointerDown.current = false; };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  }, []);
  const onBlur = () => {
    if (!line.draft.trim()) return;
    if (pointerDown.current) window.addEventListener('pointerup', () => setTimeout(() => commit(), 0), { once: true });
    else commit();
  };

  return (
    <div
      onClick={(e) => {
        if (e.target === e.currentTarget) inputRef.current?.focus();
      }}
      className="flex min-h-9 cursor-text flex-wrap items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-1.5 py-[3px] focus-within:border-slate-600 focus-within:ring-2 focus-within:ring-slate-900/10 dark:border-slate-600 dark:bg-slate-900"
    >
      {line.values.map((v) => {
        const has = existing.has(v);
        return (
          <span
            key={v}
            title={has ? 'Already in the grid, will be left out' : undefined}
            className={`inline-flex h-7 max-w-full items-center gap-1 rounded-md pl-2.5 pr-1 text-[13px] font-semibold ${
              has ? 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200' : 'bg-slate-800 text-white dark:bg-slate-200 dark:text-slate-900'
            }`}
          >
            <span className="truncate">{v}</span>
            {has && <span className="shrink-0 text-[11px] font-medium">already there</span>}
            <button type="button" aria-label={`Remove ${v}`} onClick={() => onChange((l) => ({ ...l, values: l.values.filter((x) => x !== v) }))} className="rounded p-1 opacity-70 hover:opacity-100">
              <X className="h-3 w-3" />
            </button>
          </span>
        );
      })}
      <input
        ref={inputRef}
        value={line.draft}
        aria-label={`New value for ${line.attribute || 'this attribute'}`}
        placeholder={line.values.length ? 'Add another…' : placeholder}
        onChange={(e) => (e.target.value.includes(',') ? onChange((l) => ({ ...l, values: valuesOf({ ...l, draft: e.target.value }), draft: '' })) : setDraft(e.target.value))}
        onPaste={(e) => {
          const text = e.clipboardData.getData('text');
          if (!/[\n\r\t,]/.test(text)) return;
          e.preventDefault();
          commit(text);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          } else if (e.key === 'Backspace' && !line.draft && line.values.length) {
            onChange((l) => ({ ...l, values: l.values.slice(0, -1) }));
          }
        }}
        onBlur={onBlur}
        className="h-7 min-w-[130px] flex-1 bg-transparent px-1 text-[13.5px] uppercase outline-none placeholder:normal-case placeholder:text-slate-500"
      />
    </div>
  );
}

const ICON_BTN =
  'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100';
const TEXT_BTN =
  'inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-semibold text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800';

export function AddGridRowsDialog({ tableKey, title, onClose, onSubmitted }: Props) {
  const queryClient = useQueryClient();
  const nextId = useRef(3);
  const newId = () => nextId.current++;
  const [blocks, setBlocks] = useState<Block[]>([{ id: 1, mc: '', lines: [emptyLine(2)] }]);
  const [reason, setReason] = useState('');
  const [dueDate, setDueDate] = useState<Dayjs | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const { data: mcOptions = [], isLoading: mcLoading } = useQuery({
    queryKey: ['expense-column-options', tableKey, 'major_category'],
    queryFn: () => getExpenseColumnOptions(tableKey, 'major_category'),
    staleTime: 5 * 60_000,
  });
  const { data: attrOptions = [], isLoading: attrLoading } = useQuery({
    queryKey: ['expense-column-options', tableKey, 'attribute_name'],
    queryFn: () => getExpenseColumnOptions(tableKey, 'attribute_name'),
    staleTime: 5 * 60_000,
  });

  // What each picked major category already has: mc → attribute → values.
  const pickedMcs = useMemo(() => [...new Set(blocks.map((b) => norm(b.mc)))].filter((m) => mcOptions.includes(m)), [blocks, mcOptions]);
  const rowQueries = useQueries({
    queries: pickedMcs.map((mc) => ({
      queryKey: ['expense-rows-by', tableKey, 'major_category', mc],
      queryFn: () => getExpenseRowsByColumn(tableKey, 'major_category', mc),
      staleTime: 60_000,
    })),
  });
  const existingByMc = new Map<string, Map<string, Set<string>>>();
  pickedMcs.forEach((mc, i) => {
    const byAttr = new Map<string, Set<string>>();
    for (const r of rowQueries[i]?.data ?? []) {
      const a = norm(String(r.attribute_name ?? ''));
      if (!byAttr.has(a)) byAttr.set(a, new Set());
      byAttr.get(a)!.add(norm(String(r.value ?? '')));
    }
    existingByMc.set(mc, byAttr);
  });
  const existingOf = (mc: string, attribute: string) => existingByMc.get(norm(mc))?.get(norm(attribute)) ?? new Set<string>();

  const setBlock = (id: number, change: (b: Block) => Block) => setBlocks((prev) => prev.map((b) => (b.id === id ? change(b) : b)));
  const setLine = (blockId: number, lineId: number, change: (l: Line) => Line) =>
    setBlock(blockId, (b) => ({ ...b, lines: b.lines.map((l) => (l.id === lineId ? change(l) : l)) }));

  // Rows to send. Same major category / attribute / value entered twice counts once.
  const rowMap = new Map<string, { major_category: string; attribute_name: string; value: string }>();
  const skipped = new Set<string>();
  const newInBlock = (b: Block) => {
    let n = 0;
    for (const l of b.lines) {
      if (!b.mc.trim() || !l.attribute.trim()) continue;
      const has = existingOf(b.mc, l.attribute);
      for (const v of valuesOf(l)) {
        const key = JSON.stringify([norm(b.mc), norm(l.attribute), v]);
        if (has.has(v)) skipped.add(key);
        else {
          n += 1;
          rowMap.set(key, { major_category: norm(b.mc), attribute_name: norm(l.attribute), value: v });
        }
      }
    }
    return n;
  };
  const counts = new Map(blocks.map((b) => [b.id, newInBlock(b)]));
  const rows = [...rowMap.values()];
  const mcsInRows = [...new Set(rows.map((r) => r.major_category))];
  const dirty = !!reason.trim() || blocks.some((b) => b.mc.trim() || b.lines.some(isFilled));

  const submit = async () => {
    for (const b of blocks) {
      const lines = b.lines.filter(isFilled);
      if (!b.mc.trim() && !lines.length) continue; // untouched block
      if (!b.mc.trim()) return message.warning('Pick the major category for every block.');
      if (!lines.length) return message.warning(`Add an attribute and value for ${norm(b.mc)}, or remove that block.`);
      for (const l of lines) {
        if (!l.attribute.trim()) return message.warning(`${norm(b.mc)}: pick the attribute for ${valuesOf(l).join(', ')}.`);
        if (!valuesOf(l).length) return message.warning(`${norm(b.mc)}: add a value for ${norm(l.attribute)}, or remove that line.`);
      }
    }
    if (!rows.length) return message.warning(skipped.size ? 'All these values are already in the grid.' : 'Add at least one new value.');
    if (rows.length > MAX_ROWS) return message.warning(`At most ${MAX_ROWS} rows per request.`);
    if (!reason.trim()) return message.warning('Please explain why you are adding these rows.');
    if (dueDate?.isBefore(dayjs().startOf('day'))) return message.warning('The "needed by" date cannot be in the past.');

    setSubmitting(true);
    try {
      const names = `${mcsInRows.slice(0, 3).join(', ')}${mcsInRows.length > 3 ? ` +${mcsInRows.length - 3} more` : ''}`;
      const res = await createExpenseBulkAddRequest(tableKey, {
        rows,
        reason: reason.trim(),
        dueDate: dueDate?.format('YYYY-MM-DD'),
        label: `${names} (${plural(rows.length, 'new row')})`,
      });
      const left = res.skipped.alreadyInTable + res.skipped.duplicatesInBatch;
      message.success(`Request submitted for ${plural(res.rowCount, 'row')}${left ? ` (${left} already existed and were left out)` : ''}. Now pending approval.`);
      queryClient.invalidateQueries({ queryKey: ['expense-rows-by', tableKey] });
      onSubmitted();
    } catch (err: any) {
      message.error(err?.response?.data?.error || 'Failed to submit the request.');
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
            <div className="text-[11px] font-bold uppercase tracking-[0.08em] text-slate-300">Add New Attributes Values</div>
            <DialogTitle className="mt-0.5 text-[18px] font-bold text-white">{title}</DialogTitle>
          </div>
          <button type="button" aria-label="Close" onClick={onClose} disabled={submitting} className="rounded-lg p-2 text-slate-300 hover:bg-white/10 hover:text-white">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-[420px] flex-1 space-y-3.5 overflow-y-auto px-6 py-4">
          {blocks.map((b, bi) => {
            const mc = norm(b.mc);
            const isNewMc = !!mc && !mcLoading && !mcOptions.includes(mc);
            const prev = blocks[bi - 1];
            const canCopy = !!prev && prev.lines.some(isFilled) && !b.lines.some(isFilled);
            const loadingRows = pickedMcs.includes(mc) && !!rowQueries[pickedMcs.indexOf(mc)]?.isLoading;
            return (
              <section key={b.id} aria-label={mc || `Major category ${bi + 1}`} className="rounded-xl border border-slate-300 px-3.5 pb-1.5 pt-3 dark:border-slate-600">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pb-3">
                  <div className="w-full sm:w-[230px]">
                    <ExistingValuePicker
                      value={b.mc}
                      onChange={(v) => setBlock(b.id, (x) => ({ ...x, mc: v.toUpperCase() }))}
                      options={mcOptions}
                      loading={mcLoading}
                      placeholder="Pick major category"
                    />
                  </div>
                  <span className={`text-[12.5px] ${isNewMc ? 'font-semibold text-amber-700 dark:text-amber-400' : 'text-slate-500'}`}>
                    {isNewMc ? 'Not in the grid yet, will be added as new' : plural(counts.get(b.id) ?? 0, 'new value')}
                  </span>
                  <span className="ml-auto flex items-center">
                    {canCopy && (
                      <button
                        type="button"
                        className={TEXT_BTN}
                        onClick={() => setBlock(b.id, (x) => ({ ...x, lines: prev.lines.filter(isFilled).map((l) => ({ id: newId(), attribute: l.attribute, values: valuesOf(l), draft: '' })) }))}
                      >
                        <Copy className="h-3.5 w-3.5" /> Copy from {norm(prev.mc) || 'the block above'}
                      </button>
                    )}
                    {blocks.length > 1 && (
                      <button type="button" className={ICON_BTN} aria-label={`Remove ${mc || 'this block'}`} title="Remove this major category" onClick={() => setBlocks((p) => p.filter((x) => x.id !== b.id))}>
                        <Trash2 className="h-4 w-4" />
                      </button>
                    )}
                  </span>
                </div>

                {b.lines.map((l) => {
                  const has = existingOf(b.mc, l.attribute);
                  const attr = norm(l.attribute);
                  const used = new Set(b.lines.filter((x) => x.id !== l.id).map((x) => norm(x.attribute)));
                  const newAttr = !!attr && !attrLoading && !attrOptions.includes(attr);
                  return (
                    <div key={l.id} className="grid grid-cols-[minmax(0,1fr)_36px] items-start gap-x-2.5 gap-y-1.5 border-t border-slate-200 py-3 dark:border-slate-700 sm:grid-cols-[230px_minmax(0,1fr)_36px]">
                      <ExistingValuePicker
                        value={l.attribute}
                        onChange={(v) => setLine(b.id, l.id, (x) => ({ ...x, attribute: v.toUpperCase() }))}
                        options={attrOptions.filter((a) => !used.has(a))}
                        loading={attrLoading}
                        placeholder="Pick attribute"
                      />
                      <div className="col-span-2 row-start-2 min-w-0 space-y-1.5 sm:col-span-1 sm:col-start-2 sm:row-start-1">
                        <ValueChips line={l} existing={has} onChange={(change) => setLine(b.id, l.id, change)} />
                        {newAttr ? (
                          <p className="text-[12px] font-semibold text-amber-700 dark:text-amber-400">This attribute is not in the grid yet, it will be added as new.</p>
                        ) : mc && attr && !isNewMc ? (
                          <div className="flex max-h-24 flex-wrap items-center gap-1 overflow-y-auto text-[12px] text-slate-500">
                            {loadingRows ? (
                              'Loading current values…'
                            ) : has.size === 0 ? (
                              `${mc} has no ${attr} values yet.`
                            ) : (
                              <>
                                <span className="mr-0.5">Already has:</span>
                                {[...has].map((v) => (
                                  <span key={v} className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">{v}</span>
                                ))}
                              </>
                            )}
                          </div>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        className={`${ICON_BTN} col-start-2 row-start-1 sm:col-start-3`}
                        aria-label={`Remove ${attr || 'this line'}`}
                        title="Remove this attribute"
                        disabled={b.lines.length === 1 && !isFilled(l)}
                        onClick={() =>
                          setBlock(b.id, (x) => {
                            const rest = x.lines.filter((y) => y.id !== l.id);
                            return { ...x, lines: rest.length ? rest : [emptyLine(newId())] };
                          })
                        }
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  );
                })}
                <div className="border-t border-slate-200 pt-1 dark:border-slate-700">
                  <button type="button" className={TEXT_BTN} onClick={() => setBlock(b.id, (x) => ({ ...x, lines: [...x.lines, emptyLine(newId())] }))}>
                    <Plus className="h-3.5 w-3.5" /> Add attribute
                  </button>
                </div>
              </section>
            );
          })}

          <button
            type="button"
            onClick={() => setBlocks((p) => [...p, { id: newId(), mc: '', lines: [emptyLine(newId())] }])}
            className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-dashed border-slate-400 text-[13px] font-semibold text-slate-800 hover:border-slate-600 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" /> Add another major category
          </button>

          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_200px]">
            <label className="space-y-1.5">
              <span className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-300">Reason (one for all rows) <span className="text-red-500">*</span></span>
              <Input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Why do these rows need to exist?"
                className="bg-white text-[13.5px] focus-visible:border-slate-600 focus-visible:ring-2 focus-visible:ring-slate-900/10 dark:bg-slate-900"
              />
            </label>
            <div className="space-y-1.5">
              <span className="text-[12.5px] font-semibold text-slate-700 dark:text-slate-300">Needed by <span className="font-normal text-slate-500">(optional)</span></span>
              <DatePicker value={dueDate} onChange={setDueDate} />
            </div>
          </div>
          <p className="text-[12px] text-slate-500">Nothing changes until every approval stage signs off. Approvers can take out single values before they approve.</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 border-t border-slate-200 bg-slate-50 px-6 py-3 dark:border-slate-700 dark:bg-slate-900/60">
          <span className="mr-auto text-[13px] text-slate-600 dark:text-slate-300" aria-live="polite">
            <b className="text-slate-900 dark:text-slate-100">{plural(rows.length, 'new row')}</b>
            {mcsInRows.length > 0 && <> in {plural(mcsInRows.length, 'major category', 'major categories')}</>}
            {skipped.size > 0 && <span className="text-amber-700 dark:text-amber-400"> · {skipped.size} already there, left out</span>}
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
