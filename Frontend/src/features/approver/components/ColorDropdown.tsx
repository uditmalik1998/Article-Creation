import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { cn } from '@/lib/utils';

// Colour picker of the Add Color popups (FG VariantSubTable, Fabric FabricArticleVariantSubTable).

export type ColorOption = { value: string; label: string; name: string; disabled: boolean };

// Colour family = last word of the name ("ALMOND BEIGE" -> BEIGE), used to group the dropdown.
const colorFamily = (name: string) => {
  const words = name.trim().toUpperCase().split(/\s+/).filter(Boolean);
  return words[words.length - 1] || 'OTHER';
};

// Searchable colour dropdown: type to filter (name or code), grouped by family, multi-select.
const ColorDropdown: React.FC<{
  options: ColorOption[];
  value: string[];
  onChange: (v: string[]) => void;
  /** Fabric: a "Done" bar under the list, which otherwise covers the popup's buttons. */
  doneBar?: boolean;
}> = ({ options, value, onChange, doneBar = false }) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const q = query.trim().toUpperCase();
  const filtered = useMemo(
    () => options.filter((o) => !q || o.name.toUpperCase().includes(q) || o.value.toUpperCase().includes(q)),
    [options, q],
  );
  // Selectable options grouped by family (A-Z), already-added ones last.
  const groups = useMemo(() => {
    const map = new Map<string, ColorOption[]>();
    for (const o of filtered.filter((x) => !x.disabled)) {
      const fam = colorFamily(o.name);
      if (!map.has(fam)) map.set(fam, []);
      map.get(fam)!.push(o);
    }
    const out = Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
    const added = filtered.filter((x) => x.disabled);
    if (added.length) out.push(['ALREADY ADDED', added]);
    return out;
  }, [filtered]);
  const flat = groups.flatMap(([, os]) => os).filter((o) => !o.disabled);

  useEffect(() => { setActive(0); }, [q]);
  useEffect(() => {
    listRef.current?.querySelector('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const toggle = (v: string) => onChange(value.includes(v) ? value.filter((x) => x !== v) : [...value, v]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); setActive((i) => Math.min(i + 1, flat.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); if (open && flat[active]) toggle(flat[active].value); else setOpen(true); }
    else if (e.key === 'Escape') { if (open) { e.stopPropagation(); e.preventDefault(); setOpen(false); } }
  };

  return (
    <div ref={wrapRef} className="relative">
      <div
        className={cn(
          'flex h-10 items-center gap-2 rounded-lg border-[1.5px] bg-white px-3',
          open ? 'border-[#1e293b] ring-2 ring-slate-200' : 'border-slate-300',
        )}
        onClick={() => setOpen(true)}
      >
        <Search className="h-4 w-4 shrink-0 text-slate-500" />
        <input
          autoFocus
          value={query}
          onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder="Search colour name or code"
          aria-label="Search colours"
          aria-expanded={open}
          className="h-full min-w-0 flex-1 bg-transparent text-[13.5px] outline-none"
        />
        {query && (
          <button type="button" aria-label="Clear search" onClick={(e) => { e.stopPropagation(); setQuery(''); }} className="text-slate-400 hover:text-slate-700">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
        <button
          type="button"
          aria-label={open ? 'Close colour list' : 'Open colour list'}
          onClick={(e) => { e.stopPropagation(); setOpen((o) => !o); }}
          className="text-slate-500"
        >
          <ChevronDown className={cn('h-4 w-4 transition-transform', open && 'rotate-180')} />
        </button>
      </div>
      {open && (
        <div
          ref={listRef}
          role="listbox"
          aria-multiselectable="true"
          className="absolute left-0 right-0 top-[calc(100%+4px)] z-50 max-h-[300px] overflow-y-auto rounded-[10px] border border-slate-200 bg-white shadow-[0_12px_32px_rgba(15,23,42,.18)]"
        >
          {groups.length === 0 && <div className="px-3 py-4 text-center text-[13px] text-slate-500">No colour matches "{query}"</div>}
          {groups.map(([fam, os]) => (
            <div key={fam}>
              <div className="sticky top-0 z-[1] border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-[10.5px] font-bold tracking-[0.08em] text-slate-500">
                {fam}
              </div>
              {os.map((o) => {
                const on = value.includes(o.value);
                const isActive = !o.disabled && flat[active]?.value === o.value;
                return (
                  <button
                    key={o.value}
                    type="button"
                    role="option"
                    aria-selected={on}
                    disabled={o.disabled}
                    data-active={isActive}
                    onMouseEnter={() => { const i = flat.findIndex((f) => f.value === o.value); if (i >= 0) setActive(i); }}
                    onClick={() => toggle(o.value)}
                    className={cn(
                      'flex w-full items-center gap-2.5 px-3 py-2 text-left',
                      o.disabled ? 'cursor-not-allowed opacity-60' : isActive ? 'bg-slate-100' : on ? 'bg-slate-50' : 'hover:bg-slate-50',
                    )}
                  >
                    {o.disabled ? (
                      <span className="h-4 w-4 shrink-0 rounded bg-slate-200" />
                    ) : on ? (
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded bg-[#1e293b]"><Check className="h-3 w-3 text-white" strokeWidth={3.2} /></span>
                    ) : (
                      <span className="h-4 w-4 shrink-0 rounded border-[1.5px] border-slate-400" />
                    )}
                    <span className={cn('text-[13px] text-slate-900', on ? 'font-bold' : 'font-medium')}>{o.name}</span>
                    {o.disabled && <span className="text-[11px] text-slate-500">already added</span>}
                    <span className="ml-auto rounded bg-slate-100 px-1.5 py-px font-mono text-[11.5px] font-semibold text-slate-700">{o.value}</span>
                  </button>
                );
              })}
            </div>
          ))}
          {doneBar && (
            <div className="sticky bottom-0 z-[2] flex items-center border-t border-slate-200 bg-white px-3 py-2">
              <span className="text-[12.5px] text-slate-600">{value.length} selected</span>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="ml-auto rounded-md bg-[#1e293b] px-3 py-1 text-[12.5px] font-semibold text-white hover:bg-[#0f172a]"
              >
                Done
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export default ColorDropdown;
