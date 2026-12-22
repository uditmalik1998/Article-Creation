import React, { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, Check, Copy, Loader2, Upload, X } from 'lucide-react';
import { Button, Dialog, DialogContent, DialogTitle, Input } from '@/shared/components/ui-tw';
import { cn } from '@/lib/utils';
import type { ApproverItem } from '../types';
import { APP_CONFIG } from '../../../constants/app/config';

// Duplicate a PENDING GM article (New page) — same popup as FG KIDS Duplicate:
// new design number, optional new photo. The copy is flagged gm_article_data.isduplicate,
// which locks its division, sub-division and major category.

const MAX_IMAGE_MB = 15;

async function duplicateGmArticle(id: string, designNumber: string, imageFile: File | null): Promise<string> {
  const auth = { Authorization: `Bearer ${localStorage.getItem('authToken')}` };
  let imageUrl: string | undefined;
  if (imageFile) {
    const fd = new FormData();
    fd.append('image', imageFile);
    const up = await fetch(`${APP_CONFIG.api.baseURL}/approver/upload-image?purpose=duplicate`, {
      method: 'POST',
      headers: auth,
      body: fd,
    });
    const upData = await up.json().catch(() => null);
    if (!up.ok || !upData?.url) throw new Error(upData?.error || 'Image upload failed. Please try again.');
    imageUrl = String(upData.url);
  }
  const res = await fetch(`${APP_CONFIG.api.baseURL}/approver/gm-articles/${id}/duplicate`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ designNumber, ...(imageUrl ? { imageUrl } : {}) }),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.id) throw new Error(data?.error || 'Failed to duplicate article');
  return String(data.id);
}

export const GMDuplicateDialog: React.FC<{ item: ApproverItem; onClose: () => void }> = ({ item, onClose }) => {
  const navigate = useNavigate();
  const [designNo, setDesignNo] = useState('');
  const [image, setImage] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newId, setNewId] = useState<string | null>(null);

  const preview = useMemo(() => (image ? URL.createObjectURL(image) : null), [image]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const run = async () => {
    const dn = designNo.trim();
    if (!dn || busy) return;
    setBusy(true);
    setError(null);
    try {
      setNewId(await duplicateGmArticle(item.id, dn, image));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to duplicate article');
    } finally {
      setBusy(false);
    }
  };

  const pickImage = (f: File | undefined) => {
    if (!f) return;
    if (!f.type.startsWith('image/')) { setError('Please choose an image file.'); return; }
    if (f.size > MAX_IMAGE_MB * 1024 * 1024) { setError(`Image is larger than ${MAX_IMAGE_MB} MB.`); return; }
    setError(null);
    setImage(f);
  };

  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose(); }}>
      <DialogContent showClose={false} className="max-w-[440px] gap-0 p-0 outline-none">
        <button
          type="button"
          aria-label="Close"
          disabled={busy}
          onClick={onClose}
          className="absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-40"
        >
          <X className="h-4 w-4" />
        </button>

        {newId ? (
          <>
            <div className="flex flex-col items-center gap-2.5 px-6 pb-2 pt-7 text-center">
              <span className="flex h-11 w-11 items-center justify-center rounded-full bg-[#1e293b]">
                <Check className="h-5 w-5 text-white" strokeWidth={3} />
              </span>
              <DialogTitle className="text-xl">Copy created</DialogTitle>
              <p className="m-0 text-[14px] text-slate-600">
                <b className="font-mono text-slate-900">{designNo.trim()}</b> is now in{' '}
                <b className="text-slate-900">New Articles</b> as PENDING. Add its colours there.
              </p>
            </div>
            <div className="flex justify-center gap-2 px-6 pb-5 pt-4">
              <Button variant="outline" onClick={onClose}>Stay here</Button>
              <Button
                autoFocus
                className="bg-[#1e293b] text-white hover:bg-[#0f172a]"
                onClick={() => { onClose(); navigate(`/gm-article/${newId}`); }}
              >
                Open the copy <ArrowRight className="h-4 w-4" />
              </Button>
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-col gap-4 px-6 pb-1 pt-6">
              <div className="flex items-center gap-2.5 pr-8">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] bg-slate-100">
                  <Copy className="h-[18px] w-[18px] text-[#1e293b]" />
                </span>
                <div className="flex min-w-0 flex-col">
                  <DialogTitle className="truncate text-[19px]">Duplicate {item.designNumber || 'article'}</DialogTitle>
                  <span className="text-[13px] text-slate-500">
                    Same values, without colours. Division, sub-division and major category stay fixed.
                  </span>
                </div>
              </div>

              <div className="flex flex-col gap-1.5">
                <label htmlFor={`gm-dup-design-${item.id}`} className="text-[12px] font-bold tracking-[0.06em] text-slate-700">
                  DESIGN NUMBER <span className="text-red-700">*</span>
                </label>
                <Input
                  id={`gm-dup-design-${item.id}`}
                  autoFocus
                  maxLength={100}
                  placeholder="Design number for the copy"
                  value={designNo}
                  onChange={(e) => { setDesignNo(e.target.value); setError(null); }}
                  onKeyDown={(e) => { if (e.key === 'Enter') void run(); }}
                  disabled={busy}
                  aria-invalid={!!error}
                  className={cn(
                    'h-[42px] bg-white font-mono font-semibold focus-visible:border-slate-700 focus-visible:ring-slate-900/10',
                    error && 'border-red-600',
                  )}
                />
                {error && <p role="alert" className="m-0 text-[13px] text-red-700">{error}</p>}
              </div>

              <div className="flex flex-col gap-1.5">
                <span className="text-[12px] font-bold tracking-[0.06em] text-slate-700">
                  IMAGE <span className="font-medium normal-case tracking-normal text-slate-500">(optional — keeps the same photo if empty)</span>
                </span>
                {image && preview ? (
                  <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-2">
                    <img src={preview} alt="" className="h-14 w-11 shrink-0 rounded-md border border-slate-200 bg-white object-contain" />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-[14px] font-semibold text-slate-900">{image.name}</span>
                      <span className="text-[12px] text-slate-500">{(image.size / 1024 / 1024).toFixed(1)} MB · used for the copy</span>
                    </div>
                    <button
                      type="button"
                      aria-label="Remove image"
                      disabled={busy}
                      onClick={() => setImage(null)}
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-200 hover:text-slate-800 disabled:opacity-40"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                ) : (
                  <label
                    className={cn(
                      'flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-slate-300 bg-white px-3 py-3 text-[14px] font-semibold text-slate-600 hover:border-slate-500 hover:bg-slate-50',
                      busy && 'pointer-events-none opacity-50',
                    )}
                  >
                    <Upload className="h-4 w-4" />
                    Upload a different image
                    <input
                      type="file"
                      accept="image/*"
                      className="sr-only"
                      disabled={busy}
                      onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; pickImage(f); }}
                    />
                  </label>
                )}
              </div>
            </div>
            <div className="flex justify-end gap-2 px-6 pb-5 pt-4">
              <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
              <Button
                disabled={busy || designNo.trim() === ''}
                onClick={() => void run()}
                className="bg-[#1e293b] text-white hover:bg-[#0f172a]"
              >
                {busy
                  ? <><Loader2 className="h-4 w-4 animate-spin" /> Duplicating…</>
                  : <><Copy className="h-4 w-4" /> Duplicate</>}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
};
