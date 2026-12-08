/**
 * Admin > Expenses > Weave Wise MC.
 * Major category folders -> WEAVE x MVGR-2 folders (<WEAVE>-<MVGR>-<MAJ_CAT>)
 * -> images. Images live in the app's R2 bucket under weave-wise-mc/<same path>.
 * Masters come from WEAVE WISE REPORT.xlsx (sheets MAJ CAT MASTER, WEAVE01, MVGR02).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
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
  getWeaveWiseFolders,
  getWeaveWiseImages,
  getWeaveWiseMajorCategories,
  getWeaveWiseMasters,
  getWeaveWiseStatus,
  uploadWeaveWiseImages,
  uploadWeaveWiseMasters,
  type WeaveWiseFolder,
  type WeaveWiseImage,
  type WeaveWiseMajorCategory,
  type WeaveWiseStatus,
} from '../../../services/adminApi';

const FOLDER_PAGE_SIZE = 120;
const UPLOAD_BATCH = 5;
const MAX_IMAGE_MB = 20;
const ALL = '__all__';

const errorText = (err: any): string => err?.response?.data?.error || err?.message || 'Something went wrong';

function FolderTile({ name, count, sub, onOpen }: { name: string; count: number; sub?: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      title={name}
      className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border bg-card px-3 py-2.5 text-left transition hover:border-slate-400 hover:bg-muted/50"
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

// ─── Level 1: major categories ───────────────────────────────────────────────

function MajorCategoryFolders({ onOpen }: { onOpen: (mc: string) => void }) {
  const [rows, setRows] = useState<WeaveWiseMajorCategory[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await getWeaveWiseMajorCategories());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const q = search.trim().toUpperCase();
  const shown = q ? rows.filter((r) => r.code.includes(q)) : rows;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          placeholder="Search major category"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-8 w-64"
        />
        <span className="text-[13px] text-muted-foreground">{shown.length} of {rows.length} major categories</span>
      </div>
      {error && <Alert type="error" showIcon message={error} />}
      <Spinner spinning={loading}>
        {shown.length === 0 && !loading ? (
          <Empty description={rows.length === 0 ? 'No major categories yet. Upload WEAVE WISE REPORT.xlsx.' : 'No match'} />
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
            {shown.map((r) => (
              <FolderTile
                key={r.code}
                name={r.code}
                count={r.images}
                sub={r.images > 0 ? `${r.folders} folder(s) with photos` : undefined}
                onOpen={() => onOpen(r.code)}
              />
            ))}
          </div>
        )}
      </Spinner>
    </div>
  );
}

// ─── Level 2: WEAVE x MVGR folders of one major category ─────────────────────

function ComboFolders({ majorCategory, onOpen }: { majorCategory: string; onOpen: (f: WeaveWiseFolder) => void }) {
  const [masters, setMasters] = useState<{ WEAVE: string[]; MVGR: string[] }>({ WEAVE: [], MVGR: [] });
  const [search, setSearch] = useState('');
  const [debounced, setDebounced] = useState('');
  const [weave, setWeave] = useState(ALL);
  const [mvgr, setMvgr] = useState(ALL);
  const [withImages, setWithImages] = useState(false);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<{ total: number; folders: WeaveWiseFolder[] }>({ total: 0, folders: [] });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    getWeaveWiseMasters().then(setMasters).catch((err) => setError(errorText(err)));
  }, []);
  useEffect(() => {
    const t = setTimeout(() => setDebounced(search), 300);
    return () => clearTimeout(t);
  }, [search]);
  useEffect(() => { setPage(1); }, [debounced, weave, mvgr, withImages]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getWeaveWiseFolders({
      majorCategory,
      search: debounced || undefined,
      weave: weave === ALL ? undefined : weave,
      mvgr: mvgr === ALL ? undefined : mvgr,
      withImages,
      page,
      pageSize: FOLDER_PAGE_SIZE,
    })
      .then((d) => { if (!cancelled) setData(d); })
      .catch((err) => { if (!cancelled) setError(errorText(err)); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [majorCategory, debounced, weave, mvgr, withImages, page]);

  const pages = Math.max(1, Math.ceil(data.total / FOLDER_PAGE_SIZE));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          placeholder="Search folder, e.g. INT-PRT_ABST"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-8 w-64"
        />
        <Select value={weave} onValueChange={setWeave}>
          <SelectTrigger className="h-8 w-44 text-[13px]"><SelectValue placeholder="Weave" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All weaves</SelectItem>
            {masters.WEAVE.map((w) => <SelectItem key={w} value={w}>{w}</SelectItem>)}
          </SelectContent>
        </Select>
        <Select value={mvgr} onValueChange={setMvgr}>
          <SelectTrigger className="h-8 w-44 text-[13px]"><SelectValue placeholder="MVGR-2" /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All MVGR-2</SelectItem>
            {masters.MVGR.map((m) => <SelectItem key={m} value={m}>{m}</SelectItem>)}
          </SelectContent>
        </Select>
        <label className="flex items-center gap-2 text-[13px]">
          <Switch checked={withImages} onCheckedChange={setWithImages} />
          Only folders with photos
        </label>
        <div className="flex-1" />
        <span className="text-[13px] text-muted-foreground">{data.total.toLocaleString('en-IN')} folders</span>
      </div>
      {error && <Alert type="error" showIcon message={error} />}
      <Spinner spinning={loading}>
        {data.folders.length === 0 && !loading ? (
          <Empty description="No folders match" />
        ) : (
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
            {data.folders.map((f) => (
              <FolderTile key={f.folderName} name={f.folderName} count={f.images} onOpen={() => onOpen(f)} />
            ))}
          </div>
        )}
      </Spinner>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-[13px]">
          <Button size="sm" variant="outline" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)}>Previous</Button>
          <span>Page {page} of {pages}</span>
          <Button size="sm" variant="outline" disabled={page >= pages || loading} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
}

// ─── Level 3: images in one folder ───────────────────────────────────────────

function ImageFolder({ majorCategory, folder }: { majorCategory: string; folder: WeaveWiseFolder }) {
  const [images, setImages] = useState<WeaveWiseImage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const target = { majorCategory, weave: folder.weave, mvgr: folder.mvgr };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setImages(await getWeaveWiseImages(majorCategory, folder.weave, folder.mvgr));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [majorCategory, folder.weave, folder.mvgr]);
  useEffect(() => { load(); }, [load]);

  const upload = async (list: FileList | File[]) => {
    const all = Array.from(list);
    const files = all.filter((f) => f.type.startsWith('image/') && f.size <= MAX_IMAGE_MB * 1024 * 1024);
    const skipped = all.length - files.length;
    if (skipped > 0) message.warning(`${skipped} file(s) skipped: only images up to ${MAX_IMAGE_MB} MB.`);
    if (files.length === 0) return;

    let ok = 0;
    const failed: string[] = [];
    setProgress({ done: 0, total: files.length });
    for (let i = 0; i < files.length; i += UPLOAD_BATCH) {
      const batch = files.slice(i, i + UPLOAD_BATCH);
      try {
        const res = await uploadWeaveWiseImages(target, batch);
        ok += res.uploaded.length;
        failed.push(...res.failed.map((f) => `${f.fileName}: ${f.error}`));
        setImages((prev) => [...res.uploaded, ...prev]);
      } catch (err) {
        failed.push(...batch.map((f) => `${f.name}: ${errorText(err)}`));
      }
      setProgress({ done: Math.min(i + UPLOAD_BATCH, files.length), total: files.length });
    }
    setProgress(null);
    if (ok > 0) message.success(`${ok} image(s) uploaded to ${folder.folderName}`);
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
  const [majorCategory, setMajorCategory] = useState<string | null>(null);
  const [folder, setFolder] = useState<WeaveWiseFolder | null>(null);
  const [mastersUploading, setMastersUploading] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [majorCategories, setMajorCategories] = useState<string[]>([]);
  const mastersInput = useRef<HTMLInputElement>(null);

  const loadStatus = useCallback(async () => {
    setStatusError(null);
    try {
      setStatus(await getWeaveWiseStatus());
    } catch (err) {
      setStatusError(errorText(err));
    }
  }, []);
  useEffect(() => { if (open) loadStatus(); }, [open, loadStatus, reloadKey]);
  // Options of the Major category dropdown.
  useEffect(() => {
    if (!open) return;
    getWeaveWiseMasters()
      .then((m) => setMajorCategories(m.MAJ_CAT))
      .catch(() => setMajorCategories([]));
  }, [open, reloadKey]);

  const uploadMasters = async (file: File) => {
    setMastersUploading(true);
    try {
      const res = await uploadWeaveWiseMasters(file);
      message.success(res.message);
      setMajorCategory(null);
      setFolder(null);
      setReloadKey((k) => k + 1);
    } catch (err: any) {
      const problems: string[] = err?.response?.data?.problems ?? [];
      message.error([errorText(err), ...problems.slice(0, 5)].join('\n'));
    } finally {
      setMastersUploading(false);
    }
  };

  const crumbs = [
    { title: <button type="button" className="hover:underline" onClick={() => { setMajorCategory(null); setFolder(null); }}>Weave Wise MC</button> },
    ...(majorCategory
      ? [{ title: <button type="button" className="hover:underline" onClick={() => setFolder(null)}>{majorCategory}</button> }]
      : []),
    ...(folder ? [{ title: <span className="font-semibold">{folder.folderName}</span> }] : []),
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
        <div className="flex flex-col gap-3 p-5">
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={majorCategory ?? ''}
              onValueChange={(mc) => { setMajorCategory(mc); setFolder(null); }}
              disabled={majorCategories.length === 0}
            >
              <SelectTrigger className="h-8 w-60 text-[13px]" title="Open a major category">
                <SelectValue placeholder={majorCategories.length ? 'Select major category' : 'No major categories yet'} />
              </SelectTrigger>
              <SelectContent>
                {majorCategories.map((mc) => <SelectItem key={mc} value={mc}>{mc}</SelectItem>)}
              </SelectContent>
            </Select>
            <Breadcrumb items={crumbs} />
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
            {!majorCategory ? (
              <MajorCategoryFolders onOpen={(mc) => { setMajorCategory(mc); setFolder(null); }} />
            ) : !folder ? (
              <ComboFolders majorCategory={majorCategory} onOpen={setFolder} />
            ) : (
              <ImageFolder majorCategory={majorCategory} folder={folder} />
            )}
          </div>
        </div>
      )}
    </section>
  );
}
