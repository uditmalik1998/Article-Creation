/**
 * HO WAREHOUSE (Workspace, ADMIN only) — design Option A, 2026-12-21.
 * Pick Body / Fabric / Accessories Article, add one photo, many photos or a folder,
 * and upload them to R2 bucket articlecreation under V2-PULSE-<TYPE>_ARTICLE/,
 * keeping each file's own name. A name that already exists is flagged and replaced.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
// Big folders (800+ photos): show the list a page at a time and make thumbnails only for shown rows,
// so the browser never decodes hundreds of full-size photos at once.
const PAGE = 25;
// At most this many photos in the list at once (2026-12-21, user rule): a bigger folder gives its
// first 200 photos by file name, with a warning; the rest are left for the next pick.
const MAX_FILES = 200;
const TYPE_KEY = 'hoWarehouse.type';
const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

type Status = 'ready' | 'exists' | 'uploading' | 'done' | 'replaced' | 'failed' | 'skipped';
interface Row {
  key: string;
  file: File;
  name: string;
  status: Status;
  error?: string;
}

const fmtSize = (b: number) =>
  b <= 0 ? '0 KB' : b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;

/**
 * Small thumbnail. Full-size camera photos (3–8 MB, ~12 MP) froze the tab when 100 decoded at once,
 * so: start only when the row scrolls into view, make thumbs ONE AT A TIME through a shared queue,
 * decode straight to 80 px with createImageBitmap(resize) and keep only a tiny JPEG blob URL.
 */
const thumbQueue: (() => Promise<void>)[] = [];
let thumbRunning = false;
const runThumbQueue = async () => {
  if (thumbRunning) return;
  thumbRunning = true;
  while (thumbQueue.length) {
    const job = thumbQueue.shift()!;
    try {
      await job();
    } catch {
      /* a broken image just keeps the grey box */
    }
    await new Promise((r) => setTimeout(r, 0)); // let the page breathe between photos
  }
  thumbRunning = false;
};
const makeThumb = async (file: File): Promise<string> => {
  const bmp = await createImageBitmap(file, { resizeWidth: 80, resizeQuality: 'low' });
  const canvas = document.createElement('canvas');
  canvas.width = bmp.width;
  canvas.height = bmp.height;
  canvas.getContext('2d')!.drawImage(bmp, 0, 0);
  bmp.close();
  const blob: Blob | null = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.7));
  if (!blob) throw new Error('thumb failed');
  return URL.createObjectURL(blob);
};

const Thumb: React.FC<{ file: File; show: boolean }> = ({ file, show }) => {
  const [url, setUrl] = useState<string | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!show || !boxRef.current) return;
    let cancelled = false;
    let made: string | null = null;
    let queued: (() => Promise<void>) | null = null;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        io.disconnect();
        queued = async () => {
          if (cancelled) return;
          made = await makeThumb(file);
          if (cancelled) URL.revokeObjectURL(made);
          else setUrl(made);
        };
        thumbQueue.push(queued);
        void runThumbQueue();
      },
      { rootMargin: '100px' },
    );
    io.observe(boxRef.current);
    return () => {
      cancelled = true;
      io.disconnect();
      if (queued) {
        const i = thumbQueue.indexOf(queued);
        if (i >= 0) thumbQueue.splice(i, 1);
      }
      if (made) URL.revokeObjectURL(made);
    };
  }, [file, show]);
  return (
    <div ref={boxRef} className="h-10 w-10 overflow-hidden rounded-lg bg-slate-200">
      {url && <img src={url} alt="" className="h-full w-full object-cover" />}
    </div>
  );
};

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
  // Remember the chosen type across reloads (a hard refresh fell back to Body and the Fabric folder's
  // photos looked "new" — 2026-12-21).
  const [type, setType] = useState<HoWarehouseType>(() => {
    const saved = localStorage.getItem(TYPE_KEY);
    return TYPES.some((t) => t.id === saved) ? (saved as HoWarehouseType) : 'BODY';
  });
  const [rows, setRows] = useState<Row[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [page, setPage] = useState(0); // list shows PAGE rows at a time
  const [adding, setAdding] = useState(false);
  // "Reading folder…" between the picker click and the files arriving (Chrome can take a while on 800+ files).
  const [reading, setReading] = useState<null | 'files' | 'folder'>(null);
  const [readProgress, setReadProgress] = useState<{ found: number; read: number; total: number; slow: number } | null>(null);
  const readRunRef = useRef(0);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const rowsRef = useRef<Row[]>([]);
  rowsRef.current = rows;
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const current = TYPES.find((t) => t.id === type)!;

  // Which picker is open. The loader is shown only AFTER the picker window closes and the files
  // haven't arrived yet (Chrome lists big folders after its "Upload N files?" box) — never while
  // the picker is opening, so nothing on the page changes under the click.
  const pickingRef = useRef<null | 'files' | 'folder'>(null);
  // Chrome/Edge: open the picker with the File System Access API (showDirectoryPicker /
  // showOpenFilePicker) — it doesn't go through the hidden <input>, which stopped opening in the
  // user's Chrome (2026-12-21). Errors are shown instead of nothing happening. Other browsers
  // fall through to the <label> → <input> path.
  const pickWithApi = async (e: React.MouseEvent, kind: 'files' | 'folder') => {
    const w = window as any;
    const fn = kind === 'folder' ? w.showDirectoryPicker : w.showOpenFilePicker;
    if (busy || typeof fn !== 'function') {
      armLoader(kind);
      return; // let the label open the <input>
    }
    e.preventDefault();
    try {
      if (kind === 'folder') {
        const dir = await w.showDirectoryPicker({ mode: 'read' });
        const run = ++readRunRef.current; // Cancel bumps this, so a stopped read never lands
        setReading('folder');
        setReadProgress({ found: 0, read: 0, total: 0, slow: 0 });
        // 1) list the folder (names only — fast)
        const handles: any[] = [];
        const walk = async (h: any) => {
          for await (const entry of h.values()) {
            if (run !== readRunRef.current) return;
            if (entry.kind === 'file') {
              handles.push(entry);
              if (handles.length % 50 === 0) setReadProgress((p) => p && { ...p, found: handles.length });
            } else if (entry.kind === 'directory') await walk(entry);
          }
        };
        await walk(dir);
        if (run !== readRunRef.current) return;
        // Only photos, by file name; open just the first MAX_FILES (no point reading 800 files).
        const allImages = handles.filter((h) => OK_EXT.test(h.name)).sort((a, b) => byName(a.name, b.name));
        // Skip photos already in the R2 folder (or already in the list), so each pick gives the NEXT MAX_FILES.
        const done = await uploadedNames(allImages.map((h) => h.name));
        if (run !== readRunRef.current) return;
        const inList = new Set(rowsRef.current.map((r) => r.name));
        const candidates = allImages.filter((h) => !done.has(h.name) && !inList.has(h.name));
        const room = Math.max(0, MAX_FILES - rowsRef.current.filter((r) => r.status === 'ready' || r.status === 'exists').length);
        handles.length = 0;
        handles.push(...candidates.slice(0, room));
        // 2) open the files 16 at a time. A file that takes > 20 s (OneDrive/Google Drive "online only"
        // files are downloaded first) is left out and counted, so the read can't hang forever.
        const files: File[] = [];
        let slow = 0;
        setReadProgress({ found: handles.length, read: 0, total: handles.length, slow: 0 });
        const withTimeout = (h: any) =>
          Promise.race<File | null>([
            h.getFile().catch(() => null),
            new Promise<null>((r) => setTimeout(() => r(null), 20000)),
          ]);
        for (let i = 0; i < handles.length; i += 16) {
          if (run !== readRunRef.current) return;
          const got = await Promise.all(handles.slice(i, i + 16).map(withTimeout));
          for (const f of got) {
            if (f) files.push(f);
            else slow++;
          }
          setReadProgress({ found: handles.length, read: Math.min(i + 16, handles.length), total: handles.length, slow });
        }
        if (run !== readRunRef.current) return;
        setReadProgress(null);
        if (allImages.length === 0) {
          stopReading();
          setMessage(`The folder "${dir.name}" has no JPG, PNG or WEBP photos.`);
          return;
        }
        if (candidates.length === 0) {
          stopReading();
          setMessage(`All ${allImages.length} photos in "${dir.name}" are already uploaded to ${current.folder}/ — nothing new to add.`);
          return;
        }
        const wrongType = await otherTypeNote(candidates.map((h) => h.name));
        addFiles(files, {
          uploadedBefore: done.size,
          totalImages: candidates.length - slow,
          note: [
            wrongType,
            slow > 0 ? `${slow} file${slow === 1 ? '' : 's'} could not be read (not on this computer yet, e.g. OneDrive "online only")` : undefined,
          ]
            .filter(Boolean)
            .join(' · ') || undefined,
        });
      } else {
        const handles = await w.showOpenFilePicker({
          multiple: true,
          types: [{ description: 'Images', accept: { 'image/*': ['.jpg', '.jpeg', '.png', '.webp'] } }],
        });
        setReading('files');
        await addNewFiles(await Promise.all(handles.map((h: any) => h.getFile())));
      }
    } catch (err: any) {
      stopReading();
      setReadProgress(null);
      if (err?.name === 'AbortError') return; // user closed the picker
      setMessage(`Could not open the ${kind === 'folder' ? 'folder' : 'file'} picker: ${err?.message || err}`);
    }
  };

  // Called from the <label>'s click; the browser itself opens the picker (no input.click() from script).
  // Only when the picker really took focus (window blur within 1.5 s of the click) do we wait for the
  // focus to come back; otherwise nothing is armed, so a later alt-tab can't switch the loader on.
  // The loader also gives up by itself after 45 s with no files (2026-12-21: it stayed on 10 min).
  const readingTimer = useRef<number | null>(null);
  const stopReading = useCallback(() => {
    pickingRef.current = null;
    setReading(null);
    if (readingTimer.current) window.clearTimeout(readingTimer.current);
    readingTimer.current = null;
  }, []);
  const armLoader = (kind: 'files' | 'folder') => {
    if (busy) return;
    pickingRef.current = kind;
    const onFocus = () => {
      window.removeEventListener('focus', onFocus);
      window.setTimeout(() => {
        if (pickingRef.current !== kind) return;
        setReading(kind);
        readingTimer.current = window.setTimeout(() => {
          if (pickingRef.current === kind) stopReading();
        }, 45000);
      }, 400);
    };
    const onBlur = () => {
      window.removeEventListener('blur', onBlur);
      window.clearTimeout(giveUp);
      window.addEventListener('focus', onFocus);
    };
    const giveUp = window.setTimeout(() => {
      window.removeEventListener('blur', onBlur);
      if (pickingRef.current === kind) pickingRef.current = null;
    }, 1500);
    window.addEventListener('blur', onBlur);
  };

  // Picker closed without choosing → stop the loader ('cancel' event, Chrome 113+ / Firefox 91+).
  useEffect(() => {
    const stop = stopReading;
    const a = fileInput.current;
    const b = folderInput.current;
    a?.addEventListener('cancel', stop);
    b?.addEventListener('cancel', stop);
    return () => {
      a?.removeEventListener('cancel', stop);
      b?.removeEventListener('cancel', stop);
    };
  }, [stopReading]);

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
    (files: FileList | File[], opts?: { totalImages?: number; note?: string; uploadedBefore?: number }) => {
      const incoming = Array.from(files).sort((a, b) => byName(a.name, b.name));
      stopReading();
      if (incoming.length === 0) return;
      setMessage(null);
      // Drop finished rows from an earlier batch so the list shows only the new work.
      const keep = rowsRef.current.filter((r) => r.status === 'ready' || r.status === 'exists');
      const seen = new Set(keep.map((r) => r.name));
      const added: Row[] = [];
      let room = MAX_FILES - keep.length;
      let left = 0; // good photos beyond the MAX_FILES limit
      for (const f of incoming) {
        const name = f.name;
        if (seen.has(name)) continue; // same name twice (sub-folders) → only the first is kept
        const okType = OK_EXT.test(name);
        const okSize = f.size <= MAX_BYTES;
        if (okType && okSize) {
          if (room <= 0) {
            left++;
            continue;
          }
          room--;
        } else if (!okType) {
          continue; // not a photo (Thumbs.db, .pdf…) — not listed
        }
        seen.add(name);
        added.push({
          key: `${name}-${f.size}-${f.lastModified}`,
          file: f,
          name,
          status: okType && okSize ? 'ready' : 'skipped',
          error: !okType ? 'Not a JPG, PNG or WEBP' : !okSize ? 'Over 10 MB' : undefined,
        });
      }
      const next = [...keep, ...added];
      setRows(next);
      const totalLeft = left + Math.max(0, (opts?.totalImages ?? 0) - incoming.filter((f) => OK_EXT.test(f.name)).length);
      const warn =
        totalLeft > 0
          ? `Only the first ${MAX_FILES} photos are added at a time — ${totalLeft} more were left out. Upload these, then pick the rest.`
          : null;
      const before = opts?.uploadedBefore
        ? `${opts.uploadedBefore} already uploaded earlier — skipped`
        : null;
      const msg = [warn, before, opts?.note].filter(Boolean).join(' · ');
      if (msg) setMessage(msg);
      setPage(0);
      setAdding(true);
      void refreshExisting(type, next).finally(() => setAdding(false));
    },
    [refreshExisting, stopReading, type],
  );

  /** Names already in the R2 folder for the picked type (empty set if the check fails). */
  const uploadedNames = async (names: string[]): Promise<Set<string>> => {
    if (names.length === 0) return new Set();
    try {
      return new Set(await checkHoWarehouseNames(type, names));
    } catch {
      return new Set();
    }
  };

  /** Photos that are not in this type's folder but ARE in another type's folder → a warning line. */
  const otherTypeNote = async (names: string[]): Promise<string | undefined> => {
    if (names.length === 0) return undefined;
    const hits = await Promise.all(
      TYPES.filter((t) => t.id !== type).map(async (t) => {
        try {
          return { t, n: (await checkHoWarehouseNames(t.id, names)).length };
        } catch {
          return { t, n: 0 };
        }
      }),
    );
    const top = hits.filter((h) => h.n > 0).sort((a, b) => b.n - a.n)[0];
    return top
      ? `${top.n} of these photos are already in ${top.t.folder}/ — check you picked the right type (now: ${current.label})`
      : undefined;
  };

  /** Browse files / drag & drop / old-browser folder pick: drop photos already in R2, then add the next 100. */
  const addNewFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    setReading((r) => r ?? 'files');
    const imgNames = list.filter((f) => OK_EXT.test(f.name)).map((f) => f.name);
    const done = await uploadedNames(imgNames);
    const fresh = list.filter((f) => !done.has(f.name));
    if (imgNames.length > 0 && fresh.filter((f) => OK_EXT.test(f.name)).length === 0) {
      stopReading();
      setMessage(`All ${imgNames.length} photos are already uploaded to ${current.folder}/ — nothing new to add.`);
      return;
    }
    const note = await otherTypeNote(fresh.filter((f) => OK_EXT.test(f.name)).map((f) => f.name));
    addFiles(fresh, { uploadedBefore: done.size, note });
  };

  const pickType = (t: HoWarehouseType) => {
    if (busy || t === type) return;
    setType(t);
    localStorage.setItem(TYPE_KEY, t);
    const next = rowsRef.current.map((r) => (r.status === 'exists' ? { ...r, status: 'ready' as Status } : r));
    setRows(next);
    void refreshExisting(t, next);
  };

  const removeRow = (key: string) => {
    setRows((prev) => prev.filter((x) => x.key !== key));
  };

  const clearAll = () => {
    setRows([]);
    setMessage(null);
  };

  const pending = useMemo(() => rows.filter((r) => r.status === 'ready' || r.status === 'exists'), [rows]);
  const pendingBytes = pending.reduce((s, r) => s + r.file.size, 0);
  const counts = useMemo(() => {
    const c = { exists: 0, skipped: 0, done: 0, failed: 0 };
    for (const r of rows) {
      if (r.status === 'exists') c.exists++;
      else if (r.status === 'skipped') c.skipped++;
      else if (r.status === 'done' || r.status === 'replaced') c.done++;
      else if (r.status === 'failed') c.failed++;
    }
    return c;
  }, [rows]);

  const upload = async () => {
    if (pending.length === 0 || busy) return;
    setBusy(true);
    setMessage(null);
    const todo = [...pending];
    let ok = 0;
    let failed = 0;
    setProgress({ done: 0, total: todo.length });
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
      setProgress({ done: Math.min(i + BATCH, todo.length), total: todo.length });
    }
    setBusy(false);
    setProgress(null);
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
          if (!busy) void addNewFiles(e.dataTransfer.files);
        }}
        className={`relative flex flex-col items-center gap-2.5 rounded-[14px] border-[1.5px] border-dashed px-6 py-7 text-center ${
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
          <label
            htmlFor="ho-warehouse-files"
            onClick={(e) => void pickWithApi(e, 'files')}
            aria-disabled={busy}
            className={`inline-flex h-11 cursor-pointer select-none items-center rounded-[9px] bg-slate-800 px-[18px] text-sm font-semibold text-white hover:bg-slate-700 ${
              busy ? 'pointer-events-none opacity-50' : ''
            }`}
          >
            Browse files
          </label>
          <label
            htmlFor="ho-warehouse-folder"
            onClick={(e) => void pickWithApi(e, 'folder')}
            aria-disabled={busy}
            className={`inline-flex h-11 cursor-pointer select-none items-center gap-2 rounded-[9px] border border-slate-300 bg-white px-[18px] text-sm font-semibold text-slate-800 hover:bg-slate-50 ${
              busy ? 'pointer-events-none opacity-50' : ''
            }`}
          >
            <FolderOpen className="h-4 w-4" /> Select folder
          </label>
        </div>
        {/* Visually hidden (not display:none) so the label opens them natively. */}
        <input
          id="ho-warehouse-files"
          ref={fileInput}
          type="file"
          multiple
          disabled={busy}
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          tabIndex={-1}
          onChange={(e) => {
            if (e.target.files) void addNewFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <input
          id="ho-warehouse-folder"
          ref={folderInput}
          type="file"
          multiple
          disabled={busy}
          className="sr-only"
          tabIndex={-1}
          // webkitdirectory is non-standard, the React types don't know it
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          onChange={(e) => {
            if (e.target.files) void addNewFiles(e.target.files);
            e.target.value = '';
          }}
        />
        {reading && (
          <div
            role="status"
            aria-live="polite"
            className="absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-[14px] bg-slate-50/95"
          >
            <Loader2 className="h-8 w-8 animate-spin text-slate-700" />
            <span className="text-[15px] font-bold text-slate-800">
              {reading === 'folder' ? 'Reading folder…' : 'Opening files…'}
            </span>
            <span className="text-[13px] text-slate-600">
              {readProgress && readProgress.total > 0
                ? `Opened ${readProgress.read} of ${readProgress.total} files${readProgress.slow ? ` · ${readProgress.slow} not readable` : ''}`
                : readProgress
                  ? `Listing the folder… ${readProgress.found} files found`
                  : reading === 'folder'
                    ? 'Big folders take a few seconds to list.'
                    : 'Getting the files ready.'}
            </span>
            <button
              type="button"
              onClick={() => {
                readRunRef.current++;
                setReadProgress(null);
                stopReading();
              }}
              className="mt-1 h-9 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-100"
            >
              Cancel
            </button>
          </div>
        )}
      </div>

      {/* Step 2 — list */}
      <div className="flex flex-col gap-2 rounded-[14px] bg-white px-5 py-4 shadow-sm">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-xs font-bold tracking-wider text-slate-600">2 · READY TO UPLOAD</span>
          <span className="text-xs text-slate-600">
            {pending.length} file{pending.length === 1 ? '' : 's'} · {fmtSize(pendingBytes)}
            {counts.exists > 0 && ` · ${counts.exists} name exists`}
            {counts.skipped > 0 && ` · ${counts.skipped} skipped`}
            {counts.done > 0 && ` · ${counts.done} uploaded`}
            {counts.failed > 0 && ` · ${counts.failed} failed`}
          </span>
          {adding && (
            <span className="inline-flex items-center gap-1 text-xs text-slate-500">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> checking names…
            </span>
          )}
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

        {progress && (
          <div role="status" aria-live="polite" className="flex flex-col gap-1.5 rounded-lg bg-slate-100 px-3 py-2.5">
            <div className="flex items-center gap-2 text-sm font-semibold text-slate-800">
              <Loader2 className="h-4 w-4 animate-spin" />
              Uploading {progress.done} of {progress.total} photos to {current.folder}/
              <span className="ml-auto tabular-nums text-slate-600">
                {Math.round((progress.done / Math.max(1, progress.total)) * 100)}%
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-300">
              <div
                className="h-full rounded-full bg-slate-800 transition-[width] duration-300"
                style={{ width: `${(progress.done / Math.max(1, progress.total)) * 100}%` }}
              />
            </div>
            <span className="text-xs text-slate-600">Keep this tab open until it finishes.</span>
          </div>
        )}

        {adding && rows.length > 0 && !progress && (
          <div role="status" className="flex items-center gap-2 rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">
            <Loader2 className="h-4 w-4 animate-spin" /> Checking which names already exist in {current.folder}/…
          </div>
        )}

        {message && (() => {
          const tone = /failed|Could not|could not|no JPG/.test(message)
            ? 'bg-red-50 text-red-700'
            : /Only the first|already uploaded|already in|right type/.test(message)
              ? 'bg-amber-50 text-amber-800'
              : 'bg-emerald-50 text-emerald-800';
          return (
            <div role="status" className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ${tone}`}>
              {tone.includes('emerald') ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
              {message}
            </div>
          );
        })()}

        {rows.length === 0 ? (
          <p className="border-t border-slate-200 py-6 text-center text-sm text-slate-500">
            No photos yet. Pick a type, then browse files or select a folder.
          </p>
        ) : (
          <div className="max-h-[48vh] overflow-y-auto">
            {rows.slice(page * PAGE, page * PAGE + PAGE).map((r) => {
              const pill = PILL[r.status];
              return (
                <div
                  key={r.key}
                  className="grid grid-cols-[40px_minmax(0,1fr)_72px_auto_32px] items-center gap-3 border-t border-slate-200 py-2"
                >
                  <Thumb file={r.file} show={r.status !== 'skipped'} />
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
            {rows.length > PAGE && (
              <div className="flex items-center justify-center gap-3 border-t border-slate-200 py-3 text-sm text-slate-600">
                <button
                  type="button"
                  disabled={page === 0}
                  onClick={() => setPage((n) => Math.max(0, n - 1))}
                  className="h-9 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                >
                  Previous
                </button>
                <span className="tabular-nums">
                  {page * PAGE + 1}–{Math.min(rows.length, page * PAGE + PAGE)} of {rows.length}
                </span>
                <button
                  type="button"
                  disabled={(page + 1) * PAGE >= rows.length}
                  onClick={() => setPage((n) => n + 1)}
                  className="h-9 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                >
                  Next
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default HoWarehousePage;
