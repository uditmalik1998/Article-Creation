import { Check, Clock } from 'lucide-react';
import { Input } from '@/shared/components/ui-tw';

/**
 * Segment Master › Propose popup: the picked major category's segments with
 * their current Min / Max, editable in place (2026-12-30). Everything changed in
 * one submit goes as one request; a segment the major category does not have
 * yet can be filled in and is added.
 */

const SEGMENT_ORDER = ['E', 'V', 'P', 'SP'];

export type RangeEdit = { min: string; max: string };
export type RangeEdits = Record<string, RangeEdit>;

export type SegmentLine = {
  type: string;
  /** null = the major category has no row for this segment yet. */
  id: string | null;
  current: RangeEdit;
  value: RangeEdit;
  changed: boolean;
  /** An edit or delete of this row is already waiting for approval. */
  pending: 'UPDATE' | 'DELETE' | null;
  error: string | null;
};

const text = (v: unknown) => (v === null || v === undefined ? '' : String(v));
const same = (a: string, b: string) => a.trim() === b.trim() || (a.trim() !== '' && b.trim() !== '' && Number(a) === Number(b));
const isNumber = (v: string) => /^\d+(\.\d+)?$/.test(v.trim());

export function segmentLines(
  rows: Record<string, any>[],
  edits: RangeEdits,
  pendingRows: Record<string, 'UPDATE' | 'DELETE'>,
): SegmentLine[] {
  const byType = new Map(rows.map((r) => [text(r.segment_type).trim().toUpperCase(), r]));
  const types = [...SEGMENT_ORDER, ...[...byType.keys()].filter((t) => t && !SEGMENT_ORDER.includes(t)).sort()];
  return types.map((type) => {
    const row = byType.get(type);
    const current = { min: text(row?.min), max: text(row?.max) };
    const pending = row ? pendingRows[String(row.id)] ?? null : null;
    const value = pending ? current : edits[type] ?? current;
    const changed = !same(value.min, current.min) || !same(value.max, current.max);
    let error: string | null = null;
    if (changed) {
      if (!isNumber(value.min) || !isNumber(value.max)) error = 'Enter both Min and Max as numbers.';
      else if (Number(value.min) > Number(value.max)) error = 'Min cannot be more than Max.';
    }
    return { type, id: row ? String(row.id) : null, current, value, changed, pending, error };
  });
}

/** Overlaps and gaps between neighbouring ranges, as they would be after the change. */
export function rangeWarnings(lines: SegmentLine[]): string[] {
  if (!lines.some((l) => l.changed) || lines.some((l) => l.error)) return [];
  return rangeIssues(lines);
}

function rangeIssues(lines: Pick<SegmentLine, 'type' | 'value'>[]): string[] {
  const filled = lines
    .filter((l) => isNumber(l.value.min) && isNumber(l.value.max))
    .map((l) => ({ type: l.type, min: Number(l.value.min), max: Number(l.value.max) }))
    .sort((a, b) => a.min - b.min);
  const out: string[] = [];
  for (let i = 1; i < filled.length; i += 1) {
    const a = filled[i - 1];
    const b = filled[i];
    if (b.min <= a.max) out.push(`${a.type} (up to ${a.max}) and ${b.type} (from ${b.min}) overlap.`);
    else if (b.min > a.max + 1) out.push(`MRP ${a.max + 1} to ${b.min - 1} has no segment, between ${a.type} and ${b.type}.`);
  }
  return out;
}

const COLS = 'grid grid-cols-[72px_minmax(0,1fr)_minmax(0,1fr)] items-start gap-3 px-3';

export function SegmentRangeEditor({ lines, onChange }: { lines: SegmentLine[]; onChange: (type: string, value: RangeEdit) => void }) {
  const warnings = rangeWarnings(lines);

  const field = (l: SegmentLine, key: 'min' | 'max') => {
    const edited = !same(l.value[key], l.current[key]);
    return (
      <div>
        <Input
          aria-label={`${l.type} ${key === 'min' ? 'Min' : 'Max'}`}
          inputMode="decimal"
          value={l.value[key]}
          disabled={!!l.pending}
          placeholder={l.id ? '' : 'Not set'}
          onChange={(e) => onChange(l.type, { ...l.value, [key]: e.target.value })}
          className={`h-9 bg-white text-[13.5px] tabular-nums focus-visible:border-slate-600 focus-visible:ring-2 focus-visible:ring-slate-900/10 dark:bg-slate-900 ${edited ? 'border-slate-700 font-semibold dark:border-slate-300' : ''}`}
        />
        {edited && l.id && <p className="mt-1 text-[11.5px] text-slate-500">Was {l.current[key] || 'empty'}</p>}
      </div>
    );
  };

  return (
    <div className="space-y-2">
      <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
        <div className={`${COLS} border-b border-slate-200 bg-slate-50 py-2 text-[11.5px] font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-900/60 dark:text-slate-300`}>
          <span>Segment</span>
          <span>Min</span>
          <span>Max</span>
        </div>
        {lines.map((l) => (
          <div key={l.type} className={`border-b border-slate-100 py-2 last:border-b-0 dark:border-slate-800 ${l.changed ? 'bg-slate-100/70 dark:bg-slate-800/50' : ''}`}>
            <div className={COLS}>
              <span className="pt-2 text-[13.5px] font-bold">{l.type}</span>
              {field(l, 'min')}
              {field(l, 'max')}
            </div>
            {l.pending && (
              <p className="flex items-center gap-1 px-3 pt-1 text-[11.5px] font-semibold text-amber-800 dark:text-amber-300">
                <Clock className="h-3 w-3" /> {l.pending === 'DELETE' ? 'A delete' : 'An edit'} is already waiting for approval
              </p>
            )}
            {l.error && <p className="px-3 pt-1 text-[11.5px] font-semibold text-red-700 dark:text-red-400">{l.error}</p>}
          </div>
        ))}
      </div>
      {warnings.map((w) => (
        <p key={w} className="text-[12px] font-medium text-amber-800 dark:text-amber-300">Check: {w}</p>
      ))}
    </div>
  );
}

/** One entry of a BULK_EDIT request: a segment's proposed range and the one it had. */
export type SegmentEditRow = {
  id: string | null;
  major_category: string;
  segment_type: string;
  min: number;
  max: number;
  old_min: number | null;
  old_max: number | null;
};
/** Approver's changes to a BULK_EDIT request, by row index. */
export type SegmentEditState = Record<number, { min?: string; max?: string; out?: boolean }>;

export function segmentEditReview(rows: SegmentEditRow[], state: SegmentEditState) {
  return rows.map((row, i) => {
    const s = state[i] ?? {};
    const value = { min: s.min ?? text(row.min), max: s.max ?? text(row.max) };
    const adjusted = !same(value.min, text(row.min)) || !same(value.max, text(row.max));
    let error: string | null = null;
    if (!s.out && adjusted) {
      if (!isNumber(value.min) || !isNumber(value.max)) error = 'Enter both Min and Max as numbers.';
      else if (Number(value.min) > Number(value.max)) error = 'Min cannot be more than Max.';
    }
    return { row, i, value, out: !!s.out, adjusted, error };
  });
}

/** Approval popup: a bulk edit, one block per major category, current → proposed.
 * With `onChange` the approver can change a range or untick a segment. */
export function SegmentEditReview({ rows, state, onChange }: { rows: SegmentEditRow[]; state: SegmentEditState; onChange?: (next: SegmentEditState) => void }) {
  const lines = segmentEditReview(rows, state);
  const blocks = new Map<string, typeof lines>();
  for (const l of lines) blocks.set(l.row.major_category, [...(blocks.get(l.row.major_category) ?? []), l]);
  const order = (t: string) => (SEGMENT_ORDER.includes(t) ? SEGMENT_ORDER.indexOf(t) : 99);
  const patch = (i: number, p: SegmentEditState[number]) => onChange?.({ ...state, [i]: { ...state[i], ...p } });

  return (
    <div className="space-y-4">
      {[...blocks.entries()].map(([mc, block]) => (
        <div key={mc} className="space-y-2">
          <p className="text-[13px] text-slate-500">
            Major Category: <span className="font-semibold text-slate-900 dark:text-slate-100">{mc}</span>
          </p>
          <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
            <div className={`${COLS} border-b border-slate-200 bg-slate-50 py-2 text-[11.5px] font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-900/60 dark:text-slate-300`}>
              <span>Segment</span>
              <span>Min</span>
              <span>Max</span>
            </div>
            {[...block].sort((a, b) => order(a.row.segment_type) - order(b.row.segment_type)).map((l) => (
              <div key={l.i} className="border-b border-slate-100 py-2 last:border-b-0 dark:border-slate-800">
                <div className={COLS}>
                  {onChange ? (
                    <button
                      type="button"
                      role="checkbox"
                      aria-checked={!l.out}
                      aria-label={`Include ${mc} ${l.row.segment_type}`}
                      onClick={() => patch(l.i, { out: !l.out })}
                      className={`flex items-center gap-2 pt-2 text-[13.5px] font-bold ${l.out ? 'text-slate-400' : ''}`}
                    >
                      <span
                        aria-hidden="true"
                        className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${l.out ? 'border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-900' : 'border-slate-800 bg-slate-800 text-white dark:border-slate-200 dark:bg-slate-200 dark:text-slate-900'}`}
                      >
                        {!l.out && <Check className="h-3 w-3" strokeWidth={3} />}
                      </span>
                      {l.row.segment_type}
                    </button>
                  ) : (
                    <span className="text-[13.5px] font-bold">{l.row.segment_type}</span>
                  )}
                  {(['min', 'max'] as const).map((key) => {
                    const old = text(l.row[key === 'min' ? 'old_min' : 'old_max']);
                    const moved = !same(l.value[key], old);
                    if (onChange) {
                      return (
                        <div key={key}>
                          <Input
                            aria-label={`${mc} ${l.row.segment_type} ${key === 'min' ? 'Min' : 'Max'}`}
                            inputMode="decimal"
                            value={l.value[key]}
                            disabled={l.out}
                            onChange={(e) => patch(l.i, { [key]: e.target.value })}
                            className={`h-9 bg-white text-[13.5px] tabular-nums focus-visible:border-slate-600 focus-visible:ring-2 focus-visible:ring-slate-900/10 dark:bg-slate-900 ${moved && !l.out ? 'border-slate-700 font-semibold dark:border-slate-300' : ''}`}
                          />
                          {moved && !l.out && l.row.id && <p className="mt-1 text-[11.5px] text-slate-500">Was {old || 'empty'}</p>}
                        </div>
                      );
                    }
                    return moved && l.row.id ? (
                      <span key={key} className="text-[13px] tabular-nums">
                        <span className="text-red-700 line-through dark:text-red-400">{old || 'empty'}</span>
                        <span aria-hidden="true" className="mx-1.5 text-slate-400">→</span>
                        <span className="font-semibold text-emerald-700 dark:text-emerald-400">{l.value[key]}</span>
                      </span>
                    ) : (
                      <span key={key} className="text-[13px] tabular-nums text-slate-600 dark:text-slate-300">{l.value[key]}</span>
                    );
                  })}
                </div>
                {!l.row.id && <p className="px-3 pt-1 text-[11.5px] text-slate-500">New segment for {mc}</p>}
                {l.error && <p className="px-3 pt-1 text-[11.5px] font-semibold text-red-700 dark:text-red-400">{l.error}</p>}
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

export type CopySegmentLine = SegmentLine & {
  included: boolean;
  /** Range the new major category already has for this segment; it is then not copied. */
  existing: RangeEdit | null;
};

/** The source's segments for the Copy popup, with edits, ticks and what the target already has. */
export function copySegmentLines(
  sourceRows: Record<string, any>[],
  edits: RangeEdits,
  isExcluded: (type: string) => boolean,
  targetRows: Record<string, any>[],
): CopySegmentLine[] {
  const target = new Map(targetRows.map((r) => [text(r.segment_type).trim().toUpperCase(), r]));
  return segmentLines(sourceRows, edits, {})
    .filter((l) => l.id !== null)
    .map((l) => {
      const t = target.get(l.type);
      return { ...l, existing: t ? { min: text(t.min), max: text(t.max) } : null, included: !t && !isExcluded(l.type) };
    });
}

/** Approval popup: the segments of one major category in a bulk add. A segment
 * the request does not have starts empty; filling its range adds it. */
export function reviewSegmentLines(rows: Record<string, any>[], edits: RangeEdits, isRemoved: (type: string) => boolean): CopySegmentLine[] {
  return segmentLines(rows, edits, {}).map((l) => ({ ...l, existing: null, included: l.id === null ? l.changed : !isRemoved(l.type) }));
}

/** Copy popup: tick a segment to copy it, and change its Min / Max for the new major category. */
export function CopySegmentRanges({
  lines,
  source,
  target,
  onToggle,
  onChange,
}: {
  lines: CopySegmentLine[];
  source: string;
  target: string;
  onToggle: (type: string) => void;
  onChange: (type: string, value: RangeEdit) => void;
}) {
  const included = lines.filter((l) => l.included);
  const warnings = included.some((l) => l.error)
    ? []
    : rangeIssues(lines.filter((l) => l.included || l.existing).map((l) => ({ type: l.type, value: l.existing ?? l.value })));

  return (
    <div className="space-y-2">
      <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
        <div className={`${COLS} border-b border-slate-200 bg-slate-50 py-2 text-[11.5px] font-semibold text-slate-600 dark:border-slate-700 dark:bg-slate-900/60 dark:text-slate-300`}>
          <span>Segment</span>
          <span>Min</span>
          <span>Max</span>
        </div>
        {lines.map((l) => (
          <div key={l.type} className="border-b border-slate-100 py-2 last:border-b-0 dark:border-slate-800">
            <div className={COLS}>
              {l.id === null ? (
                <span className="pl-6 pt-2 text-[13.5px] font-bold text-slate-500">{l.type}</span>
              ) : (
              <button
                type="button"
                role="checkbox"
                aria-checked={l.included}
                aria-label={`Copy ${l.type}`}
                disabled={!!l.existing}
                onClick={() => onToggle(l.type)}
                className={`flex items-center gap-2 pt-2 text-[13.5px] font-bold ${l.included ? '' : 'text-slate-400'} disabled:cursor-not-allowed`}
              >
                <span
                  aria-hidden="true"
                  className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${l.included ? 'border-slate-800 bg-slate-800 text-white dark:border-slate-200 dark:bg-slate-200 dark:text-slate-900' : 'border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-900'}`}
                >
                  {l.included && <Check className="h-3 w-3" strokeWidth={3} />}
                </span>
                {l.type}
              </button>
              )}
              {(['min', 'max'] as const).map((key) => {
                const edited = l.included && l.id !== null && !same(l.value[key], l.current[key]);
                return (
                  <div key={key}>
                    <Input
                      aria-label={`${l.type} ${key === 'min' ? 'Min' : 'Max'}`}
                      inputMode="decimal"
                      value={(l.existing ?? l.value)[key]}
                      disabled={!l.included && l.id !== null}
                      placeholder={l.id === null ? 'Not set' : ''}
                      onChange={(e) => onChange(l.type, { ...l.value, [key]: e.target.value })}
                      className={`h-9 bg-white text-[13.5px] tabular-nums focus-visible:border-slate-600 focus-visible:ring-2 focus-visible:ring-slate-900/10 dark:bg-slate-900 ${edited ? 'border-slate-700 font-semibold dark:border-slate-300' : ''}`}
                    />
                    {edited && <p className="mt-1 text-[11.5px] text-slate-500">{source}: {l.current[key] || 'empty'}</p>}
                  </div>
                );
              })}
            </div>
            {l.existing && <p className="px-3 pt-1 text-[11.5px] font-medium text-amber-800 dark:text-amber-300">{target} already has {l.type}, so it is not copied.</p>}
            {l.included && l.error && <p className="px-3 pt-1 text-[11.5px] font-semibold text-red-700 dark:text-red-400">{l.error}</p>}
          </div>
        ))}
      </div>
      {warnings.map((w) => (
        <p key={w} className="text-[12px] font-medium text-amber-800 dark:text-amber-300">Check: {w}</p>
      ))}
    </div>
  );
}
