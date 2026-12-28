import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Plus, X } from 'lucide-react';
import { Button, Dialog, DialogContent, DialogTitle, Spinner } from '@/shared/components/ui-tw';
import { ImagePreviewDialog } from '@/shared/components/articles/ArticleSpecCard';
import { message } from '@/lib/message';
import { APP_CONFIG } from '../../../constants/app/config';
import ColorDropdown, { type ColorOption } from '../../approver/components/ColorDropdown';
import VariantGrid, { StatusPill, type VariantGridRow } from '../../approver/components/VariantGrid';

// Colour variants of an SRM fabric article (fabric_variants_article_data): one row per
// colour, no sizes. Same look as the FG variants table (shared VariantGrid + ColorDropdown).

// ─── Types ────────────────────────────────────────────────────────────────────

interface FabricVariant extends VariantGridRow {
  id: string;
  variantColor: string | null;
  variantArticleNumber: string | null;
  approvalStatus: string;
  sapSyncStatus: string;
  sapSyncMessage: string | null;
  imageUrl: string | null;
}

interface FabricArticleVariantSubTableProps {
  genericId: string;
  genericRecord: {
    imageUrl?: string | null;
    designNumber?: string | null;
    articleNumber?: string | null;
    approvalStatus?: string | null;
  };
  pathType?: string;
}

type MasterColor = { code: string; name: string };

const authHeaders = (): Record<string, string> => {
  const token = localStorage.getItem('authToken');
  return token ? { Authorization: `Bearer ${token}` } : {};
};

// ─── Add Color Modal ──────────────────────────────────────────────────────────
// One step: fabric colours always use the generic article's image (2026-12-28).

const AddColorModal: React.FC<{
  open: boolean;
  genericId: string;
  articleLabel?: string;
  imageUrl?: string | null;
  masterColors: MasterColor[];
  existingColors: string[];
  onClose: () => void;
  onAdded: () => void;
}> = ({ open, genericId, articleLabel, imageUrl, masterColors, existingColors, onClose, onAdded }) => {
  const [selected, setSelected] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => { if (!open) setSelected([]); }, [open]);

  const existing = new Set(existingColors.map((c) => c.toUpperCase()));
  const options: ColorOption[] = masterColors.map((c) => ({
    value: c.code,
    name: c.name,
    label: `${c.name} - ${c.code}`,
    disabled: existing.has(c.code.toUpperCase()),
  }));
  const nameOf = (code: string) => masterColors.find((c) => c.code === code)?.name ?? code;

  const handleAdd = async () => {
    setSaving(true);
    try {
      const res = await fetch(`${APP_CONFIG.api.baseURL}/approver/fabric-article-data/${genericId}/variants`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({ colors: selected }),
      });
      const d = await res.json().catch(() => null);
      if (!res.ok) throw new Error(d?.error || 'Failed to add colors');
      message.success(`${d.count} variant${d.count !== 1 ? 's' : ''} created`);
      onAdded();
      onClose();
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Failed to add colors');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o && !saving) onClose(); }}>
      <DialogContent showClose={false} className="max-w-[640px] gap-0 overflow-visible p-0 outline-none">
        <div className="relative rounded-t-[var(--radius-card)] bg-[#1e293b] px-5 pb-4 pt-[18px] text-white">
          <div className="text-[11px] font-bold tracking-[0.08em] text-slate-400">
            ADD COLOUR VARIANTS{articleLabel ? ` · ${articleLabel}` : ''}
          </div>
          <DialogTitle className="mt-1 text-xl font-semibold text-white">Pick colours</DialogTitle>
          <button
            type="button"
            aria-label="Close"
            disabled={saving}
            onClick={onClose}
            className="absolute right-3 top-3 inline-flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-white/10 hover:text-white disabled:opacity-40"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex flex-col gap-3 px-5 py-4">
          <ColorDropdown options={options} value={selected} onChange={setSelected} doneBar />

          <div className="rounded-[10px] border border-slate-200 bg-slate-50 p-3">
            <div className="mb-2 flex items-center">
              <b className="text-[12.5px] text-slate-900">Selected ({selected.length})</b>
              {selected.length > 0 && (
                <button type="button" onClick={() => setSelected([])} className="ml-auto text-xs font-semibold text-slate-500 hover:text-slate-800">
                  Clear
                </button>
              )}
            </div>
            {selected.length === 0 ? (
              <p className="m-0 text-xs text-slate-500">Search above and tick one or more colours.</p>
            ) : (
              <div className="flex max-h-[30vh] flex-wrap gap-1.5 overflow-y-auto">
                {selected.map((code) => (
                  <span key={code} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white py-1 pl-2.5 pr-1.5">
                    <span className="text-[12.5px] font-bold text-slate-900">{nameOf(code)}</span>
                    <span className="rounded bg-slate-100 px-1.5 font-mono text-[11px] font-semibold text-slate-700">{code}</span>
                    <button
                      type="button"
                      aria-label={`Remove ${code}`}
                      onClick={() => setSelected((sel) => sel.filter((c) => c !== code))}
                      className="text-slate-400 hover:text-slate-700"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2.5 text-[12.5px] text-slate-600">
            {imageUrl && <img src={imageUrl} alt="" className="h-11 w-9 shrink-0 rounded border border-slate-200 object-cover" />}
            Every colour uses this article's image. No upload needed.
          </div>

          {existingColors.length > 0 && (
            <div className="flex flex-wrap items-center gap-1 text-xs text-slate-500">
              Already on this article:
              {existingColors.map((c) => (
                <span key={c} className="rounded bg-slate-100 px-1.5 font-mono text-[11px] font-semibold text-slate-700">{c}</span>
              ))}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 rounded-b-[var(--radius-card)] border-t border-slate-200 bg-slate-50 px-5 py-3">
          <span className="text-[13px] text-slate-700">
            {selected.length > 0 ? 'One variant per colour' : 'No colours selected'}
          </span>
          <span className="ml-auto flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button onClick={handleAdd} disabled={saving || selected.length === 0} className="bg-[#1e293b] text-white hover:bg-[#0f172a]">
              {saving
                ? <><Loader2 className="h-4 w-4 animate-spin" /> Adding…</>
                : selected.length > 0 ? `Create ${selected.length} variant${selected.length !== 1 ? 's' : ''}` : 'Create variants'}
            </Button>
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
};

// ─── Main Component ───────────────────────────────────────────────────────────

const FabricArticleVariantSubTable: React.FC<FabricArticleVariantSubTableProps> = ({ genericId, genericRecord }) => {
  const [variants, setVariants] = useState<FabricVariant[]>([]);
  const [masterColors, setMasterColors] = useState<MasterColor[]>([]);
  const [loading, setLoading] = useState(true);
  const [addOpen, setAddOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [preview, setPreview] = useState<FabricVariant | null>(null);
  const loadedFor = useRef<string | null>(null);

  const fetchVariants = useCallback(async () => {
    // Spinner only on the first load; later refreshes keep the rows on screen.
    if (loadedFor.current !== genericId) setLoading(true);
    try {
      const res = await fetch(`${APP_CONFIG.api.baseURL}/approver/fabric-article-data/${genericId}/variants`, { headers: authHeaders() });
      if (!res.ok) throw new Error('Failed to load variants');
      const d = await res.json();
      // VariantGrid reads the SAP number as `sapArticleId`.
      setVariants((d.data ?? []).map((v: FabricVariant) => ({ ...v, sapArticleId: v.variantArticleNumber })));
      loadedFor.current = genericId;
    } catch {
      message.error('Failed to load variants');
    } finally {
      setLoading(false);
    }
  }, [genericId]);

  // Also after Save & Submit, which creates the colours in SAP together with the article.
  useEffect(() => { void fetchVariants(); }, [fetchVariants, genericRecord.approvalStatus, genericRecord.articleNumber]);

  useEffect(() => {
    fetch(`${APP_CONFIG.api.baseURL}/approver/colors`, { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : { colors: [] }))
      .then((d) => setMasterColors(Array.isArray(d?.colors) ? d.colors : []))
      .catch(() => setMasterColors([]));
  }, []);

  const colorName = (code: string) => {
    const name = masterColors.find((c) => c.code.toUpperCase() === code.toUpperCase())?.name;
    return name && name.toUpperCase() !== code.toUpperCase() ? name : undefined;
  };

  const handleBulkDelete = async (ids: string[]) => {
    const oks = await Promise.all(
      ids.map((id) =>
        fetch(`${APP_CONFIG.api.baseURL}/approver/fabric-article-variant/${id}`, { method: 'DELETE', headers: authHeaders() })
          .then((r) => r.ok)
          .catch(() => false),
      ),
    );
    const failed = oks.filter((ok) => !ok).length;
    if (failed) message.error(`${failed} variant${failed !== 1 ? 's' : ''} could not be deleted`);
    else message.success(`Deleted ${ids.length} variant${ids.length !== 1 ? 's' : ''}`);
    await fetchVariants();
  };

  const handleRetry = async () => {
    setRetrying(true);
    try {
      const res = await fetch(`${APP_CONFIG.api.baseURL}/approver/fabric-article-data/${genericId}/retry-variants`, {
        method: 'POST',
        headers: authHeaders(),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d?.error || 'Retry failed');
      message.success(d.message || `${d.synced} synced, ${d.failed} failed`);
      await fetchVariants();
    } catch (err) {
      message.error(err instanceof Error ? err.message : 'Retry failed');
    } finally {
      setRetrying(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center gap-2 py-4" role="status">
        <Spinner size="sm" />
        <span className="text-sm text-muted-foreground">Loading variants…</span>
      </div>
    );
  }

  const existingColors = Array.from(new Set(variants.map((v) => v.variantColor).filter((c): c is string => Boolean(c))));
  // Colours can only go to SAP once the article itself has a SAP number (the server refuses before that).
  const retryCount = genericRecord.articleNumber ? variants.filter((v) => !v.variantArticleNumber).length : 0;
  // Same rule as the server: an approved colour can't be deleted.
  const canDelete = (v: FabricVariant) => v.approvalStatus !== 'APPROVED' && !v.variantArticleNumber;

  return (
    <div>
      <VariantGrid<FabricVariant>
        variants={variants}
        fgStyle
        isSelectable={canDelete}
        isDeletable={canDelete}
        onBulkDelete={handleBulkDelete}
        canDeleteColor={() => false}
        onDeleteColor={() => {}}
        colourRows={{
          colorName,
          renderPhoto: (v) =>
            v.imageUrl ? (
              <button
                type="button"
                aria-label={`View photo of ${v.variantColor ?? 'variant'}`}
                onClick={() => setPreview(v)}
                className="block overflow-hidden rounded border border-slate-200 hover:border-slate-500"
              >
                <img src={v.imageUrl} alt="" loading="lazy" className="h-11 w-9 object-cover" />
              </button>
            ) : (
              <span className="text-slate-400">—</span>
            ),
        }}
        renderStatus={(v) => {
          if (v.variantArticleNumber) return <StatusPill tone="green">Synced</StatusPill>;
          if (v.sapSyncStatus === 'FAILED') {
            return <StatusPill tone="red" tooltip={v.sapSyncMessage || 'SAP returned an error'}>Failed</StatusPill>;
          }
          return <StatusPill tone="slate">Pending SAP</StatusPill>;
        }}
        toolbarActions={
          <>
            {retryCount > 0 && (
              <Button size="sm" variant="destructive" className="h-7 text-[12px]" disabled={retrying} onClick={handleRetry}>
                {retrying ? 'Retrying…' : `Retry Variants to SAP (${retryCount})`}
              </Button>
            )}
            <Button size="sm" className="h-7 bg-slate-800 text-[12px] text-white hover:bg-slate-900" onClick={() => setAddOpen(true)}>
              <Plus />
              Add Color
            </Button>
          </>
        }
      />

      <AddColorModal
        open={addOpen}
        genericId={genericId}
        articleLabel={genericRecord.articleNumber || genericRecord.designNumber || undefined}
        imageUrl={genericRecord.imageUrl}
        masterColors={masterColors}
        existingColors={existingColors}
        onClose={() => setAddOpen(false)}
        onAdded={fetchVariants}
      />

      {preview?.imageUrl && (
        <ImagePreviewDialog src={preview.imageUrl} title={preview.variantColor || 'Variant'} onClose={() => setPreview(null)} />
      )}
    </div>
  );
};

export default FabricArticleVariantSubTable;
