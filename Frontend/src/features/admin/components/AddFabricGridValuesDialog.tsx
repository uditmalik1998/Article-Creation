import { useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import dayjs, { type Dayjs } from 'dayjs';
import { Plus, Trash2, X } from 'lucide-react';
import { Button, DatePicker, Dialog, DialogContent, DialogTitle, Input } from '@/shared/components/ui-tw';
import { message } from '@/lib/message';
import { createExpenseBulkAddRequest, getExpenseColumnOptions, getExpenseRowsByColumn } from '../../../services/adminApi';
import { ExistingValuePicker } from './RowChangeRequestDialog';

/**
 * "Add New Attributes Values" for Fabric Grid Values (2026-12-29) — the
 * Fabric twin of AddGridRowsDialog. Fabric values have no major category, and
 * each one is a code + full form, so there is one block per attribute with a
 * code / full form line per value. All of it goes out as ONE bulk-add request.
 * Attributes are picked from the list only: the FAB card shows a fixed set.
 */

interface Line {
  id: number;
  code: string;
  full: string;
}
interface Block {
  id: number;
  attribute: string;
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
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
const isFilled = (l: Line) => !!l.code.trim() || !!l.full.trim();

const ICON_BTN =
  'inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-40 dark:hover:bg-slate-800 dark:hover:text-slate-100';
const TEXT_BTN =
  'inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-semibold text-slate-800 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-slate-800';
const INPUT =
  'h-9 bg-white text-[13.5px] uppercase placeholder:normal-case focus-visible:border-slate-600 focus-visible:ring-2 focus-visible:ring-slate-900/10 dark:bg-slate-900';

export function AddFabricGridValuesDialog({ tableKey, title, onClose, onSubmitted }: Props) {
  const queryClient = useQueryClient();
  const nextId = useRef(3);
  const newId = () => nextId.current++;
  const emptyLine = (): Line => ({ id: newId(), code: '', full: '' });
  const [blocks, setBlocks] = useState<Block[]>([{ id: 1, attribute: '', lines: [{ id: 2, code: '', full: '' }] }]);
  const [focusId, setFocusId] = useState<number | null>(null); // the line just added
  const [reason, setReason] = useState('');
  const [dueDate, setDueDate] = useState<Dayjs | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const { data: attrOptions = [], isLoading: attrLoading } = useQuery({
    queryKey: ['expense-column-options', tableKey, 'characteristic'],
    queryFn: () => getExpenseColumnOptions(tableKey, 'characteristic'),
    staleTime: 5 * 60_000,
  });

  // Codes each picked attribute already has: attribute → code → full form.
  const picked = [...new Set(blocks.map((b) => norm(b.attribute)))].filter((a) => attrOptions.includes(a));
  const rowQueries = useQueries({
    queries: picked.map((a) => ({
      queryKey: ['expense-rows-by', tableKey, 'characteristic', a],
      queryFn: () => getExpenseRowsByColumn(tableKey, 'characteristic', a),
      staleTime: 60_000,
    })),
  });
  const existing = new Map(
    picked.map((a, i) => [a, new Map((rowQueries[i]?.data ?? []).map((r) => [norm(String(r.code ?? '')), String(r.fullForm ?? '')]))])
  );

  const setBlock = (id: number, change: (b: Block) => Block) => setBlocks((prev) => prev.map((b) => (b.id === id ? change(b) : b)));
  const setLine = (blockId: number, lineId: number, change: Partial<Line>) =>
    setBlock(blockId, (b) => ({ ...b, lines: b.lines.map((l) => (l.id === lineId ? { ...l, ...change } : l)) }));
  const addLine = (blockId: number) => {
    const line = emptyLine();
    setFocusId(line.id);
    setBlock(blockId, (b) => ({ ...b, lines: [...b.lines, line] }));
  };

  /** Two Excel columns (code, full form) pasted into a code box fill one line per row. */
  const pasteRows = (blockId: number, lineId: number, text: string): boolean => {
    if (!/[\n\r\t]/.test(text.trim())) return false;
    const lines = text
      .split(/\r\n|\n|\r/)
      .map((row) => row.split('\t'))
      .filter((c) => c.some((x) => x.trim()))
      .map((c) => ({ id: newId(), code: norm(c[0] ?? ''), full: norm(c[1] ?? '') }));
    setBlock(blockId, (b) => {
      const at = b.lines.findIndex((l) => l.id === lineId);
      const keep = isFilled(b.lines[at]) ? at + 1 : at;
      return { ...b, lines: [...b.lines.slice(0, keep), ...lines, ...b.lines.slice(at + 1)] };
    });
    return true;
  };

  // Rows to send. The same attribute + code entered twice counts once.
  const rowMap = new Map<string, { characteristic: string; code: string; fullForm: string }>();
  const skipped = new Set<string>();
  const repeated = new Set<number>(); // lines whose code is already typed above
  const counts = new Map<number, number>();
  for (const b of blocks) {
    let n = 0;
    const a = norm(b.attribute);
    for (const l of b.lines) {
      const code = norm(l.code);
      if (!a || !code) continue;
      const key = JSON.stringify([a, code]);
      if (existing.get(a)?.has(code)) skipped.add(key);
      else if (rowMap.has(key)) repeated.add(l.id);
      else {
        n += 1;
        rowMap.set(key, { characteristic: a, code, fullForm: norm(l.full) || code });
      }
    }
    counts.set(b.id, n);
  }
  const rows = [...rowMap.values()];
  const attrsInRows = [...new Set(rows.map((r) => r.characteristic))];
  const dirty = !!reason.trim() || blocks.some((b) => b.attribute.trim() || b.lines.some(isFilled));

  const submit = async () => {
    for (const b of blocks) {
      const a = norm(b.attribute);
      const lines = b.lines.filter(isFilled);
      if (!a && !lines.length) continue; // untouched block
      if (!a) return message.warning('Pick the attribute for every block.');
      if (!attrOptions.includes(a)) return message.warning(`${a} is not a fabric attribute. Pick one from the list.`);
      if (!lines.length) return message.warning(`Add a code for ${a}, or remove that block.`);
      const noCode = lines.find((l) => !l.code.trim());
      if (noCode) return message.warning(`${a}: add the code for ${norm(noCode.full)}.`);
    }
    if (!rows.length) return message.warning(skipped.size ? 'All these codes are already in the grid.' : 'Add at least one new value.');
    if (repeated.size) return message.warning('The same code is entered twice for one attribute. Remove one of them.');
    if (rows.length > MAX_ROWS) return message.warning(`At most ${MAX_ROWS} rows per request.`);
    if (!reason.trim()) return message.warning('Please explain why you are adding these rows.');
    if (dueDate?.isBefore(dayjs().startOf('day'))) return message.warning('The "needed by" date cannot be in the past.');

    setSubmitting(true);
    try {
      const names = `${attrsInRows.slice(0, 3).join(', ')}${attrsInRows.length > 3 ? ` +${attrsInRows.length - 3} more` : ''}`;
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
            const attr = norm(b.attribute);
            const known = picked.includes(attr);
            const has = existing.get(attr);
            const used = new Set(blocks.filter((x) => x.id !== b.id).map((x) => norm(x.attribute)));
            const loadingRows = known && !!rowQueries[picked.indexOf(attr)]?.isLoading;
            return (
              <section key={b.id} aria-label={attr || `Attribute ${bi + 1}`} className="rounded-xl border border-slate-300 px-3.5 pb-1.5 pt-3 dark:border-slate-600">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pb-3">
                  <div className="w-full sm:w-[260px]">
                    <ExistingValuePicker
                      value={b.attribute}
                      onChange={(v) => setBlock(b.id, (x) => ({ ...x, attribute: v.toUpperCase() }))}
                      options={attrOptions.filter((a) => !used.has(a))}
                      loading={attrLoading}
                      placeholder="Pick attribute"
                      noMatchText="No match. Pick an attribute from the list."
                    />
                  </div>
                  <span className="text-[12.5px] text-slate-500">{plural(counts.get(b.id) ?? 0, 'new value')}</span>
                  {blocks.length > 1 && (
                    <button type="button" className={`${ICON_BTN} ml-auto`} aria-label={`Remove ${attr || 'this block'}`} title="Remove this attribute" onClick={() => setBlocks((p) => p.filter((x) => x.id !== b.id))}>
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <div className="space-y-2 border-t border-slate-200 pt-3 dark:border-slate-700">
                  <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_36px] gap-x-2.5 text-[12px] font-semibold text-slate-600 dark:text-slate-400">
                    <span>Code</span>
                    <span>Full form</span>
                  </div>
                  {b.lines.map((l) => {
                    const code = norm(l.code);
                    const there = code ? has?.get(code) : undefined;
                    const warn = there !== undefined
                      ? `${code} is already in the grid${there && there !== code ? ` (${there})` : ''}, it will be left out.`
                      : repeated.has(l.id) ? `${code} is entered twice.` : '';
                    const onEnter = (e: React.KeyboardEvent) => {
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      if (code) addLine(b.id);
                    };
                    return (
                      <div key={l.id}>
                        <div className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)_36px] items-center gap-x-2.5">
                          <Input
                            value={l.code}
                            autoFocus={l.id === focusId}
                            maxLength={100}
                            aria-label={`Code for ${attr || 'this attribute'}`}
                            placeholder="e.g. DNM_CHK"
                            onChange={(e) => setLine(b.id, l.id, { code: e.target.value })}
                            onPaste={(e) => {
                              if (pasteRows(b.id, l.id, e.clipboardData.getData('text'))) e.preventDefault();
                            }}
                            onKeyDown={onEnter}
                            className={`${INPUT} ${warn ? 'border-amber-500' : ''}`}
                          />
                          <Input
                            value={l.full}
                            maxLength={500}
                            aria-label={`Full form of ${code || 'this code'}`}
                            placeholder={code ? `Empty = ${code}` : 'e.g. DENIM CHECK'}
                            onChange={(e) => setLine(b.id, l.id, { full: e.target.value })}
                            onKeyDown={onEnter}
                            className={INPUT}
                          />
                          <button
                            type="button"
                            className={ICON_BTN}
                            aria-label={`Remove ${code || 'this line'}`}
                            title="Remove this value"
                            disabled={b.lines.length === 1 && !isFilled(l)}
                            onClick={() =>
                              setBlock(b.id, (x) => {
                                const rest = x.lines.filter((y) => y.id !== l.id);
                                return { ...x, lines: rest.length ? rest : [emptyLine()] };
                              })
                            }
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                        {warn && <p className="mt-1 text-[12px] font-semibold text-amber-700 dark:text-amber-400">{warn}</p>}
                      </div>
                    );
                  })}
                  {known && (
                    <div className="flex max-h-24 flex-wrap items-center gap-1 overflow-y-auto text-[12px] text-slate-500">
                      {loadingRows ? (
                        'Loading current values…'
                      ) : (
                        <>
                          <span className="mr-0.5">Already has:</span>
                          {[...(has?.entries() ?? [])].map(([c, f]) => (
                            <span key={c} title={f} className="rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 font-medium text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">{c}</span>
                          ))}
                        </>
                      )}
                    </div>
                  )}
                </div>
                <div className="mt-2 border-t border-slate-200 pt-1 dark:border-slate-700">
                  <button type="button" className={TEXT_BTN} onClick={() => addLine(b.id)}>
                    <Plus className="h-3.5 w-3.5" /> Add value
                  </button>
                </div>
              </section>
            );
          })}

          <button
            type="button"
            onClick={() => setBlocks((p) => [...p, { id: newId(), attribute: '', lines: [emptyLine()] }])}
            className="flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border-[1.5px] border-dashed border-slate-400 text-[13px] font-semibold text-slate-800 hover:border-slate-600 hover:bg-slate-50 dark:text-slate-200 dark:hover:bg-slate-800"
          >
            <Plus className="h-4 w-4" /> Add another attribute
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
            {attrsInRows.length > 0 && <> in {plural(attrsInRows.length, 'attribute')}</>}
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
