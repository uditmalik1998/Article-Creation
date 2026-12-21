/**
 * HO WAREHOUSE (Workspace, ADMIN only) — design Option A, 2026-12-21.
 * Pick Body / Fabric / Accessories Article, add one photo, many photos or a folder,
 * and upload them to R2 bucket articlecreation under V2-PULSE-<TYPE>_ARTICLE/,
 * keeping each file's own name. A name that already exists is flagged and replaced.
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import { Warehouse, Upload, FolderOpen, X, Loader2, CheckCircle2, AlertTriangle } from 'lucide-react';
import {
  checkHoWarehouseNames,
  uploadHoWarehouseImages,
  type HoWarehouseType,
} from '../../../services/adminApi';

const TYPES: { id: HoWarehouseType; label: string; folder: string }[] = [
  { id: 'BODY', label: 'Body Article', folder: 'V2-PULSE-BODY_ARTICLE' },
  { id: 'FABRIC', label: 'Fabric Article', folder: 'V2-PULSE-FABRIC_ARTICLE' },
  { id: 'ACCESSORIES', label: 'Accessories Article', folder: 'V2-PULSE-ACCESSORIES_ARTICLE' },
];

const MAX_BYTES = 10 * 1024 * 1024;
const OK_EXT = /\.(jpe?g|png|webp)$/i;
const BATCH = 5;

type Status = 'ready' | 'exists' | 'uploading' | 'done' | 'replaced' | 'failed' | 'skipped';
interface Row {
  key: string;
  file: File;
  name: string;
  preview: string;
  status: Status;
  error?: string;
}

const fmtSize = (b: number) => (b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

const PILL: Record<Status, { text: string; cls: string }> = {
  ready: { text: 'Ready', cls: 'bg-slate-200 text-slate-700' },
  exists: { text: 'Name exists · will replace', cls: 'bg-amber-100 text-amber-800' },
  uploading: { text: 'Uploading…', cls: 'bg-slate-200 text-slate-700' },
  done: { text: 'Uploaded', cls: 'bg-emerald-100 text-emerald-800' },
  replaced: { text: 'Replaced', cls: 'bg-emerald-100 text-emerald-800' },
  failed: { text: 'Failed', cls: 'bg-red-100 text-red-700' },
  skipped: { text: 'Skipped', cls: 'bg-slate-100 text-slate-500' },
};

const HoWarehousePage: React.FC = () => {
  const [type, setType] = useState<HoWarehouseType>('BODY');
  const [rows, setRows] = useState<Row[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const current = TYPES.find((t) => t.id === type)!;

  const refreshExisting = useCallback(async (t: HoWarehouseType, list: Row[]) => {
    const names = list.filter((r) => r.status === 'ready' || r.status === 'exists').map((r) => r.name);
    if (names.length === 0) return;
    try {
      const existing = new Set(await checkHoWarehouseNames(t, names));
      setRows((prev) =>
        prev.map((r) =>
          r.status === 'ready' || r.status === 'exists'
            ? { ...r, status: existing.has(r.name) ? 'exists' : 'ready' }
            : r,
        ),
      );
    } catch {
      /* the check is only a hint; upload still works */
    }
  }, []);

  const addFiles = useCallback(
    (files: FileList | File[]) => {
      const incoming = Array.from(files);
      if (incoming.length === 0) return;
      setMessage(null);
      setRows((prev) => {
        // Drop finished rows from an earlier batch so the list shows only the new work.
        const keep = prev.filter((r) => r.status === 'ready' || r.status === 'exists');
        const seen = new Set(keep.map((r) => r.name));
        const added: Row[] = [];
        for (const f of incoming) {
          const name = f.name;
          if (seen.has(name)) continue;
          seen.add(name);
          const okType = OK_EXT.test(name);
          const okSize = f.size <= MAX_BYTES;
          added.push({
            key: `${name}-${f.size}-${f.lastModified}`,
            file: f,
            name,
            preview: okType ? URL.createObjectURL(f) : '',
            status: okType && okSize ? 'ready' : 'skipped',
            error: !okType ? 'Not a JPG, PNG or WEBP' : !okSize ? 'Over 10 MB' : undefined,
          });
        }
        const next = [...keep, ...added];
        void refreshExisting(type, next);
        return next;
      });
    },
    [refreshExisting, type],
  );

  const pickType = (t: HoWarehouseType) => {
    if (busy || t === type) return;
    setType(t);
    setRows((prev) => {
      const next = prev.map((r) => (r.status === 'exists' ? { ...r, status: 'ready' as Status } : r));
      void refreshExisting(t, next);
      return next;
    });
  };

  const removeRow = (key: string) => {
    setRows((prev) => {
      const r = prev.find((x) => x.key === key);
      if (r?.preview) URL.revokeObjectURL(r.preview);
      return prev.filter((x) => x.key !== key);
    });
  };

  const clearAll = () => {
    rows.forEach((r) => r.preview && URL.revokeObjectURL(r.preview));
    setRows([]);
    setMessage(null);
  };

  const pending = useMemo(() => rows.filter((r) => r.status === 'ready' || r.status === 'exists'), [rows]);
  const pendingBytes = pending.reduce((s, r) => s + r.file.size, 0);

  const upload = async () => {
    if (pending.length === 0 || busy) return;
    setBusy(true);
    setMessage(null);
    const todo = [...pending];
    let ok = 0;
    let failed = 0;
    for (let i = 0; i < todo.length; i += BATCH) {
      const chunk = todo.slice(i, i + BATCH);
      const keys = new Set(chunk.map((r) => r.key));
      setRows((prev) => prev.map((r) => (keys.has(r.key) ? { ...r, status: 'uploading' } : r)));
      try {
        const results = await uploadHoWarehouseImages(type, chunk.map((r) => r.file));
        const byName = new Map(results.map((x) => [x.name, x]));
        for (const r of chunk) {
          if (byName.get(r.name)?.ok) ok++;
          else failed++;
        }
        setRows((prev) =>
          prev.map((r) => {
            if (!keys.has(r.key)) return r;
            const res = byName.get(r.name);
            if (res?.ok) {
              return { ...r, status: res.replaced ? 'replaced' : 'done', error: undefined };
            }
            return { ...r, status: 'failed', error: res?.error || 'No answer from server' };
          }),
        );
      } catch (e: any) {
        const msg = e?.response?.data?.error || e?.message || 'Upload failed';
        failed += chunk.length;
        setRows((prev) => prev.map((r) => (keys.has(r.key) ? { ...r, status: 'failed', error: msg } : r)));
      }
    }
    setBusy(false);
    setMessage(
      failed === 0
        ? `${ok} photo${ok === 1 ? '' : 's'} uploaded to ${current.folder}/`
        : `${ok} uploaded, ${failed} failed — check the list below`,
    );
  };

  return (
    <div className="flex flex-col gap-4 p-4 md:p-5">
      {/* Header */}
      <div className="flex items-center gap-3.5 rounded-[14px] bg-slate-800 px-5 py-4 text-white">
        <div className="flex h-[38px] w-[38px] items-center justify-center rounded-[10px] bg-slate-700">
          <Warehouse className="h-5 w-5" />
        </div>
        <div className="flex flex-col">
          <h1 className="text-[19px] font-bold leading-tight">HO Warehouse</h1>
          <span className="text-[13px] text-slate-300">Upload article photos to Cloudflare R2 · bucket articlecreation</span>
        </div>
      </div>

      {/* Step 1 — type */}
      <div className="flex flex-col gap-3 rounded-[14px] bg-white px-5 py-4 shadow-sm">
        <span className="text-xs font-bold tracking-wider text-slate-600">1 · ARTICLE TYPE</span>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" role="radiogroup" aria-label="Article type">
          {TYPES.map((t) => {
            const on = t.id === type;
            return (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={busy}
                onClick={() => pickType(t.id)}
                className={`flex min-h-[72px] flex-col gap-1.5 rounded-[11px] px-4 py-3.5 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-700 disabled:cursor-not-allowed ${
                  on ? 'border-2 border-slate-800 bg-slate-100' : 'border border-slate-300 bg-white hover:bg-slate-50'
                }`}
              >
                <span className="flex items-center justify-between">
                  <span className="text-[15px] font-bold text-slate-900">{t.label}</span>
                  <span
                    className={`box-border h-4 w-4 rounded-full ${on ? 'border-[5px] border-slate-800' : 'border-[1.5px] border-slate-400'}`}
                  />
                </span>
                <span className="font-mono text-xs text-slate-600">{t.folder}/</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Drop zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!busy) setDragOver(true);
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (!busy) addFiles(e.dataTransfer.files);
        }}
        className={`flex flex-col items-center gap-2.5 rounded-[14px] border-[1.5px] border-dashed px-6 py-7 text-center ${
          dragOver ? 'border-slate-700 bg-slate-100' : 'border-slate-400 bg-slate-50'
        }`}
      >
        <div className="flex h-[52px] w-[52px] items-center justify-center rounded-xl bg-slate-200">
          <Upload className="h-[22px] w-[22px] text-slate-700" />
        </div>
        <span className="text-[17px] font-bold text-slate-800">Drop photos here for {current.label}</span>
        <span className="text-[13px] text-slate-600">
          JPG, PNG or WEBP · up to 10 MB each · one image or a whole folder · saved to{' '}
          <b className="font-mono text-slate-900">{current.folder}/</b>
        </span>
        <div className="mt-1 flex flex-wrap justify-center gap-2.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => fileInput.current?.click()}
            className="h-11 rounded-[9px] bg-slate-800 px-[18px] text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
          >
            Browse files
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => folderInput.current?.click()}
            className="inline-flex h-11 items-center gap-2 rounded-[9px] border border-slate-300 bg-white px-[18px] text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50"
          >
            <FolderOpen className="h-4 w-4" /> Select folder
          </button>
        </div>
        <input
          ref={fileInput}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          ref={folderInput}
          type="file"
          multiple
          className="hidden"
          // webkitdirectory is non-standard, the React types don't know it
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          onChange={(e) => {
            if (e.target.files) addFiles(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      {/* Step 2 — list */}
      <div className="flex flex-col gap-2 rounded-[14px] bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-bold tracking-wider text-slate-600">2 · READY TO UPLOAD</span>
          <span className="text-xs text-slate-600">
            {pending.length} file{pending.length === 1 ? '' : 's'} · {fmtSize(pendingBytes)}
          </span>
          <span className="flex-1" />
          {rows.length > 0 && !busy && (
            <button
              type="button"
              onClick={clearAll}
              className="h-10 rounded-[9px] border border-slate-300 bg-white px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              Clear list
            </button>
          )}
          <button
            type="button"
            disabled={pending.length === 0 || busy}
            onClick={upload}
            className="inline-flex h-10 items-center gap-2 rounded-[9px] bg-slate-800 px-[18px] text-sm font-semibold text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {busy ? 'Uploading…' : `Upload ${pending.length} to ${current.folder}`}
          </button>
        </div>

        {message && (
          <div
            className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${
              message.includes('failed') ? 'bg-red-50 text-red-700' : 'bg-emerald-50 text-emerald-800'
            }`}
          >
            {message.includes('failed') ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
            {message}
          </div>
        )}

        {rows.length === 0 ? (
          <p className="border-t border-slate-200 py-6 text-center text-sm text-slate-500">
            No photos yet. Pick a type, then browse files or select a folder.
          </p>
        ) : (
          <div className="max-h-[48vh] overflow-y-auto">
            {rows.map((r) => {
              const pill = PILL[r.status];
              return (
                <div
                  key={r.key}
                  className="grid grid-cols-[40px_minmax(0,1fr)_72px_auto_32px] items-center gap-3 border-t border-slate-200 py-2"
                >
                  {r.preview ? (
                    <img src={r.preview} alt="" className="h-10 w-10 rounded-lg bg-slate-200 object-cover" />
                  ) : (
                    <div className="h-10 w-10 rounded-lg bg-slate-200" />
                  )}
                  <div className="flex min-w-0 flex-col">
                    <span className="truncate text-sm font-semibold text-slate-900">{r.name}</span>
                    <span className="truncate font-mono text-xs text-slate-600">
                      {r.error ? r.error : `articlecreation/${current.folder}/${r.name}`}
                    </span>
                  </div>
                  <span className="text-[13px] text-slate-600">{fmtSize(r.file.size)}</span>
                  <span className={`justify-self-start rounded-full px-2.5 py-1 text-xs font-bold ${pill.cls}`}>{pill.text}</span>
                  {!busy && r.status !== 'uploading' ? (
                    <button
                      type="button"
                      aria-label={`Remove ${r.name}`}
                      onClick={() => removeRow(r.key)}
                      className="flex h-8 w-8 items-center justify-center rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  ) : (
                    <span />
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};

export default HoWarehousePage;
