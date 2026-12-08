/**
 * Admin > Expenses > Weave Wise MC.
 * Pick one or more major categories, weaves and MVGR-2s (searchable
 * dropdowns); only the folders of those combinations are shown, each named
 * <WEAVE>-<MVGR>-<MAJ_CAT>. Opening one shows its images, which live in the
 * app's R2 bucket under weave-wise-mc/<MAJ_CAT>/<WEAVE>-<MVGR>-<MAJ_CAT>/.
 * Lists come from WEAVE WISE REPORT.xlsx (sheets MAJ CAT MASTER, WEAVE01, MVGR02).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, Folder, FolderOpen, ImagePlus, Trash2, Upload as UploadIcon, RotateCw } from 'lucide-react';
import {
  Alert,
  Badge,
  Button,
  Empty,
  Input,
  MultiSelect,
  Popconfirm,
  Spinner,
  Switch,
} from '@/shared/components/ui-tw';
import { message } from '@/lib/message';
import {
  deleteWeaveWiseImage,
  getWeaveWiseFolderCounts,
  getWeaveWiseImages,
  getWeaveWiseMasters,
  getWeaveWiseStatus,
  uploadWeaveWiseImages,
  uploadWeaveWiseMasters,
  type WeaveWiseImage,
  type WeaveWiseStatus,
} from '../../../services/adminApi';

const UPLOAD_BATCH = 5;
const MAX_IMAGE_MB = 20;
/** Most folders drawn at once; narrow the selection to see the rest. */
const MAX_FOLDERS_SHOWN = 600;

type Masters = { MAJ_CAT: string[]; WEAVE: string[]; MVGR: string[] };
type Tile = { code: string; images: number };
type Combo = { majorCategory: string; weave: string; mvgr: string; name: string };

const errorText = (err: any): string => err?.response?.data?.error || err?.message || 'Something went wrong';
const folderName = (weave: string, mvgr: string, mc: string) => `${weave}-${mvgr}-${mc}`;

function FolderTile({ name, count, onOpen }: { name: string; count: number; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      title={name}
      className={`flex min-w-0 items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition hover:border-slate-400 hover:bg-muted/50 ${count > 0 ? 'border-amber-300 bg-amber-50/60 dark:bg-amber-950/20' : 'border-border bg-card'}`}
    >
      <Folder className={`h-5 w-5 shrink-0 ${count > 0 ? 'fill-amber-300 text-amber-500' : 'text-muted-foreground'}`} />
      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold">{name}</span>
      {count > 0 && <Badge variant="secondary" className="shrink-0 text-[11px]">{count}</Badge>}
    </button>
  );
}

// ─── Folders of the selected combinations ────────────────────────────────────

/** Photo counts per folder for the selected major categories ("MC|WEAVE|MVGR" -> n). */
function useFolderCounts(majorCategories: string[]) {
  const [counts, setCounts] = useState<Map<string, number>>(new Map());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = majorCategories.join(',');
  useEffect(() => {
    if (majorCategories.length === 0) {
      setCounts(new Map());
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all(
      majorCategories.map((mc) =>
        getWeaveWiseFolderCounts(mc).then((rows) => rows.map((r) => [`${mc}|${r.weave}|${r.mvgr}`, r.images] as const)),
      ),
    )
      .then((all) => { if (!cancelled) setCounts(new Map(all.flat())); })
      .catch((err) => { if (!cancelled) setError(errorText(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return { counts, loading, error };
}

/** Folder tiles of the selected combinations, with search and "only with photos". */
function SelectedFolders({ combos, onOpen }: { combos: Combo[]; onOpen: (c: Combo) => void }) {
  const majorCategories = useMemo(() => [...new Set(combos.map((c) => c.majorCategory))], [combos]);
  const { counts, loading, error } = useFolderCounts(majorCategories);
  const [search, setSearch] = useState('');
  const [withImages, setWithImages] = useState(false);

  const tiles = useMemo(() => {
    const q = search.trim().toUpperCase();
    const list = combos
      .filter((c) => !q || c.name.includes(q))
      .map((c) => ({ combo: c, images: counts.get(`${c.majorCategory}|${c.weave}|${c.mvgr}`) ?? 0 }))
      .filter((t) => !withImages || t.images > 0);
    // Folders with photos first, otherwise the sheet order.
    return [...list.filter((t) => t.images > 0), ...list.filter((t) => t.images === 0)];
  }, [combos, counts, search, withImages]);
  const shown = tiles.slice(0, MAX_FOLDERS_SHOWN);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <Input
          placeholder="Search folder"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-8 w-64"
        />
        <label className="flex items-center gap-2 text-[13px]">
          <Switch checked={withImages} onCheckedChange={setWithImages} />
          Only with photos
        </label>
        <span className="text-[13px] text-muted-foreground">
          {tiles.length.toLocaleString('en-IN')} of {combos.length.toLocaleString('en-IN')} folders
        </span>
      </div>
      {tiles.length > MAX_FOLDERS_SHOWN && (
        <Alert
          type="info"
          showIcon
          message={`Showing the first ${MAX_FOLDERS_SHOWN} of ${tiles.length.toLocaleString('en-IN')} folders. Pick fewer major categories, weaves or MVGR-2s, or search, to see the rest.`}
        />
      )}
      {error && <Alert type="error" showIcon message={error} />}
      <Spinner spinning={loading}>
        {shown.length === 0 && !loading ? (
          <Empty description="No folder matches" />
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {shown.map((t: { combo: Combo; images: number }) => (
              <FolderTile key={t.combo.name} name={t.combo.name} count={t.images} onOpen={() => onOpen(t.combo)} />
            ))}
          </div>
        )}
      </Spinner>
    </div>
  );
}

// ─── Images in one folder ────────────────────────────────────────────────────

function ImageStep({ majorCategory, weave, mvgr }: { majorCategory: string; weave: string; mvgr: string }) {
  const [images, setImages] = useState<WeaveWiseImage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const name = folderName(weave, mvgr, majorCategory);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setImages(await getWeaveWiseImages(majorCategory, weave, mvgr));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [majorCategory, weave, mvgr]);
  useEffect(() => { load(); }, [load]);

  const upload = async (list: FileList | File[]) => {
    const all = Array.from(list);
    const files = all.filter((f) => f.type.startsWith('image/') && f.size <= MAX_IMAGE_MB * 1024 * 1024);
    const skipped = all.length - files.length;
    if (skipped > 0) message.warning(`${skipped} file(s) skipped: only images up to ${MAX_IMAGE_MB} MB.`);
    if (files.length === 0) return;

    let ok = 0;
    const failed: string[] = [];
    setError(null);
    setProgress({ done: 0, total: files.length });
    for (let i = 0; i < files.length; i += UPLOAD_BATCH) {
      const batch = files.slice(i, i + UPLOAD_BATCH);
      try {
        const res = await uploadWeaveWiseImages({ majorCategory, weave, mvgr }, batch);
        ok += res.uploaded.length;
        failed.push(...res.failed.map((f) => `${f.fileName}: ${f.error}`));
        setImages((prev) => [...res.uploaded, ...prev]);
      } catch (err) {
        failed.push(...batch.map((f) => `${f.name}: ${errorText(err)}`));
      }
      setProgress({ done: Math.min(i + UPLOAD_BATCH, files.length), total: files.length });
    }
    setProgress(null);
    if (ok > 0) message.success(`${ok} image(s) uploaded to ${name}`);
    if (failed.length > 0) {
      message.error(`${failed.length} image(s) failed`);
      setError(failed.slice(0, 10).join('\n'));
    }
  };

  const remove = async (img: WeaveWiseImage) => {
    try {
      await deleteWeaveWiseImage(img.id);
      setImages((prev) => prev.filter((i) => i.id !== img.id));
      message.success('Image deleted');
    } catch (err) {
      message.error(errorText(err));
    }
  };

  const busy = progress !== null;

  return (
    <div className="flex flex-col gap-3">
      <div className="text-[13px] font-semibold">
        Images in <span className="rounded bg-muted px-1.5 py-0.5 font-mono">{name}</span>
        <span className="ml-2 font-normal text-muted-foreground">{images.length} photo(s)</span>
      </div>
      <div
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOver(false);
          if (!busy && e.dataTransfer.files.length) upload(e.dataTransfer.files);
        }}
        className={`flex flex-col items-center gap-2 rounded-lg border-2 border-dashed px-4 py-6 text-center ${dragOver ? 'border-slate-500 bg-muted' : 'border-border'}`}
      >
        <ImagePlus className="h-7 w-7 text-muted-foreground" />
        <div className="text-[13px] text-muted-foreground">
          Drop images here, or choose as many as you need (up to {MAX_IMAGE_MB} MB each).
        </div>
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(e) => {
            if (e.target.files?.length) upload(e.target.files);
            e.target.value = '';
          }}
        />
        <Button size="sm" disabled={busy} onClick={() => inputRef.current?.click()}>
          <UploadIcon />
          {busy ? `Uploading ${progress!.done} / ${progress!.total}...` : 'Upload images'}
        </Button>
      </div>
      {error && <Alert type="error" showIcon message={<span className="whitespace-pre-line">{error}</span>} />}
      <Spinner spinning={loading}>
        {images.length === 0 && !loading ? (
          <Empty description="No images in this folder yet" />
        ) : (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
            {images.map((img) => (
              <div key={img.id} className="group relative overflow-hidden rounded-lg border border-border bg-muted/30">
                <a href={img.url} target="_blank" rel="noreferrer" title={img.fileName}>
                  <img src={img.url} alt={img.fileName} loading="lazy" className="aspect-square w-full object-cover" />
                </a>
                <div className="flex items-center gap-1 px-2 py-1">
                  <span className="min-w-0 flex-1 truncate text-[11px]" title={`${img.fileName}${img.uploadedBy ? ` — ${img.uploadedBy}` : ''}`}>
                    {img.fileName}
                  </span>
                  <Popconfirm title="Delete this image?" description="It is removed from Cloudflare too." onConfirm={() => remove(img)} okText="Delete">
                    <button type="button" className="text-muted-foreground hover:text-red-600" title="Delete">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </Popconfirm>
                </div>
              </div>
            ))}
          </div>
        )}
      </Spinner>
    </div>
  );
}

// ─── Section ─────────────────────────────────────────────────────────────────

export function WeaveWiseMcSection() {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<WeaveWiseStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [masters, setMasters] = useState<Masters>({ MAJ_CAT: [], WEAVE: [], MVGR: [] });
  const [selMc, setSelMc] = useState<string[]>([]);
  const [selWeave, setSelWeave] = useState<string[]>([]);
  const [selMvgr, setSelMvgr] = useState<string[]>([]);
  const [folder, setFolder] = useState<Combo | null>(null);
  const [mastersUploading, setMastersUploading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const mastersInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setStatusError(null);
    getWeaveWiseStatus().then(setStatus).catch((err) => setStatusError(errorText(err)));
    getWeaveWiseMasters().then(setMasters).catch(() => setMasters({ MAJ_CAT: [], WEAVE: [], MVGR: [] }));
  }, [open, reloadKey]);

  // Every selected major category x weave x MVGR, in the sheet order of each list.
  const combos = useMemo<Combo[]>(() => {
    const pick = (all: string[], sel: string[]) => all.filter((v) => sel.includes(v));
    const out: Combo[] = [];
    for (const mc of pick(masters.MAJ_CAT, selMc))
      for (const w of pick(masters.WEAVE, selWeave))
        for (const m of pick(masters.MVGR, selMvgr))
          out.push({ majorCategory: mc, weave: w, mvgr: m, name: folderName(w, m, mc) });
    return out;
  }, [masters, selMc, selWeave, selMvgr]);

  const uploadMasters = async (file: File) => {
    setMastersUploading(true);
    try {
      const res = await uploadWeaveWiseMasters(file);
      message.success(res.message);
      setFolder(null);
      setReloadKey((k) => k + 1);
    } catch (err: any) {
      const problems: string[] = err?.response?.data?.problems ?? [];
      message.error([errorText(err), ...problems.slice(0, 5)].join('\n'));
    } finally {
      setMastersUploading(false);
    }
  };

  const opts = (list: string[]) => list.map((v) => ({ value: v, label: v }));
  const pickFilter = (set: (v: string[]) => void) => (v: string[]) => { set(v); setFolder(null); };
  const missing = [
    selMc.length === 0 && 'major category',
    selWeave.length === 0 && 'weave',
    selMvgr.length === 0 && 'MVGR-2',
  ].filter(Boolean) as string[];

  return (
    <section id="weave-wise-mc" className="scroll-mt-3 overflow-hidden rounded-xl border border-border bg-card">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-2 border-b border-border px-5 py-3 text-left hover:bg-muted/40"
      >
        {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
        {open ? <FolderOpen className="h-5 w-5 text-amber-500" /> : <Folder className="h-5 w-5 text-amber-500" />}
        <h2 className="m-0 text-[17px] font-bold">Weave Wise MC</h2>
        {status && (
          <span className="text-[13px] text-muted-foreground">
            {status.majorCategories} major categories · {status.weaves} weaves × {status.mvgrs} MVGR-2 · {status.images.toLocaleString('en-IN')} photos
          </span>
        )}
      </button>

      {open && (
        <div className="flex flex-col gap-4 p-5">
          <div className="flex flex-wrap items-start gap-2">
            <MultiSelect
              className="w-72"
              options={opts(masters.MAJ_CAT)}
              value={selMc}
              onChange={pickFilter(setSelMc)}
              placeholder="Major category"
              searchable
              searchPlaceholder="Search major category"
              maxDisplay={3}
              disabled={masters.MAJ_CAT.length === 0}
            />
            <MultiSelect
              className="w-60"
              options={opts(masters.WEAVE)}
              value={selWeave}
              onChange={pickFilter(setSelWeave)}
              placeholder="Weave"
              searchable
              searchPlaceholder="Search weave"
              maxDisplay={3}
              disabled={masters.WEAVE.length === 0}
            />
            <MultiSelect
              className="w-60"
              options={opts(masters.MVGR)}
              value={selMvgr}
              onChange={pickFilter(setSelMvgr)}
              placeholder="MVGR-2"
              searchable
              searchPlaceholder="Search MVGR-2"
              maxDisplay={3}
              disabled={masters.MVGR.length === 0}
            />
            {(selMc.length > 0 || selWeave.length > 0 || selMvgr.length > 0) && (
              <Button size="sm" variant="ghost" onClick={() => { setSelMc([]); setSelWeave([]); setSelMvgr([]); setFolder(null); }}>
                Clear
              </Button>
            )}
            <div className="flex-1" />
            <input
              ref={mastersInput}
              type="file"
              accept=".xlsx,.xls"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) uploadMasters(f);
                e.target.value = '';
              }}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={mastersUploading}
              onClick={() => mastersInput.current?.click()}
              title="WEAVE WISE REPORT.xlsx: sheets MAJ CAT MASTER, WEAVE01 and MVGR02. Replaces the lists; photos are kept."
            >
              <UploadIcon />
              {mastersUploading ? 'Uploading...' : 'Upload masters Excel'}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setReloadKey((k) => k + 1)}>
              <RotateCw />
              Refresh
            </Button>
          </div>
          {statusError && <Alert type="error" showIcon message={statusError} />}

          <div key={reloadKey}>
            {folder ? (
              <div className="flex flex-col gap-3">
                <div>
                  <Button size="sm" variant="outline" onClick={() => setFolder(null)}>
                    <ArrowLeft />
                    Back to folders
                  </Button>
                </div>
                <ImageStep majorCategory={folder.majorCategory} weave={folder.weave} mvgr={folder.mvgr} />
              </div>
            ) : missing.length > 0 ? (
              <Empty
                description={
                  masters.MAJ_CAT.length === 0
                    ? 'No major categories yet. Upload WEAVE WISE REPORT.xlsx.'
                    : `Select at least one ${missing.join(', ')} above to see the folders.`
                }
                className="py-10"
              />
            ) : (
              <SelectedFolders combos={combos} onOpen={setFolder} />
            )}
          </div>
        </div>
      )}
    </section>
  );
}
