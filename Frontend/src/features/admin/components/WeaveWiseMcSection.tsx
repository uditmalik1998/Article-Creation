/**
 * Admin > Expenses > Weave Wise MC.
 * Step by step: Major category -> Weave -> MVGR-2 -> images. The last folder is
 * <WEAVE>-<MVGR>-<MAJ_CAT>; its images live in the app's R2 bucket under
 * weave-wise-mc/<MAJ_CAT>/<WEAVE>-<MVGR>-<MAJ_CAT>/.
 * Lists come from WEAVE WISE REPORT.xlsx (sheets MAJ CAT MASTER, WEAVE01, MVGR02).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, ChevronRight, Folder, FolderOpen, ImagePlus, Trash2, Upload as UploadIcon, RotateCw } from 'lucide-react';
import {
  Alert,
  Badge,
  Breadcrumb,
  Button,
  Empty,
  Input,
  Popconfirm,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Spinner,
  Switch,
} from '@/shared/components/ui-tw';
import { message } from '@/lib/message';
import {
  deleteWeaveWiseImage,
  getWeaveWiseFolderCounts,
  getWeaveWiseImages,
  getWeaveWiseMajorCategories,
  getWeaveWiseMasters,
  getWeaveWiseStatus,
  uploadWeaveWiseImages,
  uploadWeaveWiseMasters,
  type WeaveWiseImage,
  type WeaveWiseStatus,
} from '../../../services/adminApi';

const UPLOAD_BATCH = 5;
const MAX_IMAGE_MB = 20;

type Masters = { MAJ_CAT: string[]; WEAVE: string[]; MVGR: string[] };
type Tile = { code: string; images: number; sub?: string };

const errorText = (err: any): string => err?.response?.data?.error || err?.message || 'Something went wrong';
const folderName = (weave: string, mvgr: string, mc: string) => `${weave}-${mvgr}-${mc}`;

function FolderTile({ name, count, sub, onOpen }: { name: string; count: number; sub?: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      title={name}
      className={`flex min-w-0 items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition hover:border-slate-400 hover:bg-muted/50 ${count > 0 ? 'border-amber-300 bg-amber-50/60 dark:bg-amber-950/20' : 'border-border bg-card'}`}
    >
      <Folder className={`h-5 w-5 shrink-0 ${count > 0 ? 'fill-amber-300 text-amber-500' : 'text-muted-foreground'}`} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-semibold">{name}</span>
        {sub && <span className="block truncate text-[11px] text-muted-foreground">{sub}</span>}
      </span>
      {count > 0 && <Badge variant="secondary" className="shrink-0 text-[11px]">{count}</Badge>}
    </button>
  );
}

/** One step: a search box, an "only with photos" switch, and folder tiles (with-photos first). */
function FolderStep({
  tiles,
  loading,
  error,
  noun,
  hint,
  onOpen,
  columns = 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-5',
}: {
  tiles: Tile[];
  loading: boolean;
  error: string | null;
  noun: string;
  hint?: string;
  onOpen: (code: string) => void;
  columns?: string;
}) {
  const [search, setSearch] = useState('');
  const [withImages, setWithImages] = useState(false);
  const q = search.trim().toUpperCase();
  const shown = useMemo(() => {
    const list = tiles.filter((t) => (!q || t.code.includes(q)) && (!withImages || t.images > 0));
    // Folders with photos first, otherwise the sheet order.
    return [...list.filter((t) => t.images > 0), ...list.filter((t) => t.images === 0)];
  }, [tiles, q, withImages]);

  return (
    <div className="flex flex-col gap-3">
      {hint && <div className="text-[13px] font-semibold">{hint}</div>}
      <div className="flex flex-wrap items-center gap-3">
        <Input
          placeholder={`Search ${noun}`}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-8 w-64"
        />
        <label className="flex items-center gap-2 text-[13px]">
          <Switch checked={withImages} onCheckedChange={setWithImages} />
          Only with photos
        </label>
        <span className="text-[13px] text-muted-foreground">{shown.length} of {tiles.length} {noun}s</span>
      </div>
      {error && <Alert type="error" showIcon message={error} />}
      <Spinner spinning={loading}>
        {shown.length === 0 && !loading ? (
          <Empty description={tiles.length === 0 ? `No ${noun}s yet. Upload WEAVE WISE REPORT.xlsx.` : 'No match'} />
        ) : (
          <div className={`grid gap-2 ${columns}`}>
            {shown.map((t) => (
              <FolderTile key={t.code} name={t.code} count={t.images} sub={t.sub} onOpen={() => onOpen(t.code)} />
            ))}
          </div>
        )}
      </Spinner>
    </div>
  );
}

// ─── Step 1: major categories ────────────────────────────────────────────────

function MajorCategoryStep({ onOpen }: { onOpen: (mc: string) => void }) {
  const [tiles, setTiles] = useState<Tile[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    getWeaveWiseMajorCategories()
      .then((rows) => setTiles(rows.map((r) => ({
        code: r.code,
        images: r.images,
        sub: r.images > 0 ? `${r.folders} folder(s) with photos` : undefined,
      }))))
      .catch((err) => setError(errorText(err)))
      .finally(() => setLoading(false));
  }, []);

  return <FolderStep tiles={tiles} loading={loading} error={error} noun="major category" hint="1. Choose a major category" onOpen={onOpen} />;
}

// ─── Steps 2 and 3: weaves of a major category, MVGRs of a weave ─────────────

function useFolderCounts(majorCategory: string) {
  const [counts, setCounts] = useState<{ weave: string; mvgr: string; images: number }[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getWeaveWiseFolderCounts(majorCategory)
      .then((c) => { if (!cancelled) setCounts(c); })
      .catch((err) => { if (!cancelled) setError(errorText(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [majorCategory]);
  return { counts, loading, error };
}

function WeaveStep({ majorCategory, weaves, onOpen }: { majorCategory: string; weaves: string[]; onOpen: (w: string) => void }) {
  const { counts, loading, error } = useFolderCounts(majorCategory);
  const tiles = useMemo(() => weaves.map((w) => {
    const mine = counts.filter((c) => c.weave === w);
    const images = mine.reduce((s, c) => s + c.images, 0);
    return { code: w, images, sub: images > 0 ? `${mine.length} MVGR folder(s) with photos` : undefined };
  }), [weaves, counts]);
  return <FolderStep tiles={tiles} loading={loading} error={error} noun="weave" hint={`2. Choose a weave in ${majorCategory}`} onOpen={onOpen} />;
}

function MvgrStep({ majorCategory, weave, mvgrs, onOpen }: { majorCategory: string; weave: string; mvgrs: string[]; onOpen: (m: string) => void }) {
  const { counts, loading, error } = useFolderCounts(majorCategory);
  const tiles = useMemo(() => mvgrs.map((m) => ({
    code: m,
    images: counts.find((c) => c.weave === weave && c.mvgr === m)?.images ?? 0,
    sub: folderName(weave, m, majorCategory),
  })), [mvgrs, counts, weave, majorCategory]);
  return (
    <FolderStep
      tiles={tiles}
      loading={loading}
      error={error}
      noun="MVGR"
      hint={`3. Choose an MVGR-2 in ${majorCategory} › ${weave}`}
      onOpen={onOpen}
      columns="grid-cols-2 sm:grid-cols-3 lg:grid-cols-4"
    />
  );
}

// ─── Step 4: images in one folder ────────────────────────────────────────────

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
        4. Images in <span className="rounded bg-muted px-1.5 py-0.5 font-mono">{name}</span>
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
  const [majorCategory, setMajorCategory] = useState<string | null>(null);
  const [weave, setWeave] = useState<string | null>(null);
  const [mvgr, setMvgr] = useState<string | null>(null);
  const [mastersUploading, setMastersUploading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const mastersInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    setStatusError(null);
    getWeaveWiseStatus().then(setStatus).catch((err) => setStatusError(errorText(err)));
    getWeaveWiseMasters().then(setMasters).catch(() => setMasters({ MAJ_CAT: [], WEAVE: [], MVGR: [] }));
  }, [open, reloadKey]);

  const goTo = (mc: string | null, w: string | null = null, m: string | null = null) => {
    setMajorCategory(mc);
    setWeave(w);
    setMvgr(m);
  };

  const uploadMasters = async (file: File) => {
    setMastersUploading(true);
    try {
      const res = await uploadWeaveWiseMasters(file);
      message.success(res.message);
      goTo(null);
      setReloadKey((k) => k + 1);
    } catch (err: any) {
      const problems: string[] = err?.response?.data?.problems ?? [];
      message.error([errorText(err), ...problems.slice(0, 5)].join('\n'));
    } finally {
      setMastersUploading(false);
    }
  };

  const crumb = (label: string, onClick: () => void) => (
    <button type="button" className="hover:underline" onClick={onClick}>{label}</button>
  );
  const crumbs = [
    { title: crumb('Weave Wise MC', () => goTo(null)) },
    ...(majorCategory ? [{ title: crumb(majorCategory, () => goTo(majorCategory)) }] : []),
    ...(majorCategory && weave ? [{ title: crumb(weave, () => goTo(majorCategory, weave)) }] : []),
    ...(majorCategory && weave && mvgr ? [{ title: <span className="font-semibold">{mvgr}</span> }] : []),
  ];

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
          {/* Quick jump: pick all three to land straight in the image folder. */}
          <div className="flex flex-wrap items-center gap-2">
            <Select value={majorCategory ?? ''} onValueChange={(mc) => goTo(mc)} disabled={masters.MAJ_CAT.length === 0}>
              <SelectTrigger className="h-8 w-56 text-[13px]" title="Major category">
                <SelectValue placeholder={masters.MAJ_CAT.length ? 'Major category' : 'No major categories yet'} />
              </SelectTrigger>
              <SelectContent>
                {masters.MAJ_CAT.map((c) => <SelectItem key={c} value={c}>{c}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={weave ?? ''} onValueChange={(w) => goTo(majorCategory, w)} disabled={!majorCategory}>
              <SelectTrigger className="h-8 w-44 text-[13px]" title="Weave">
                <SelectValue placeholder="Weave" />
              </SelectTrigger>
              <SelectContent>
                {masters.WEAVE.map((w) => <SelectItem key={w} value={w}>{w}</SelectItem>)}
              </SelectContent>
            </Select>
            <Select value={mvgr ?? ''} onValueChange={(m) => goTo(majorCategory, weave, m)} disabled={!majorCategory || !weave}>
              <SelectTrigger className="h-8 w-44 text-[13px]" title="MVGR-2">
                <SelectValue placeholder="MVGR-2" />
              </SelectTrigger>
              <SelectContent>
                {masters.MVGR.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}
              </SelectContent>
            </Select>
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
          <Breadcrumb items={crumbs} />
          {statusError && <Alert type="error" showIcon message={statusError} />}

          <div key={reloadKey}>
            {!majorCategory ? (
              <MajorCategoryStep onOpen={(mc) => goTo(mc)} />
            ) : !weave ? (
              <WeaveStep majorCategory={majorCategory} weaves={masters.WEAVE} onOpen={(w) => goTo(majorCategory, w)} />
            ) : !mvgr ? (
              <MvgrStep majorCategory={majorCategory} weave={weave} mvgrs={masters.MVGR} onOpen={(m) => goTo(majorCategory, weave, m)} />
            ) : (
              <ImageStep majorCategory={majorCategory} weave={weave} mvgr={mvgr} />
            )}
          </div>
        </div>
      )}
    </section>
  );
}
