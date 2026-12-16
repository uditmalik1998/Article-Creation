// FG major category catalog (name → MC code / division), loaded from the backend's
// major_category_details via GET /api/article-config/mc-catalog (2026-12-16).
// Replaced the bundled mc-code-list-major-category.json.
//
// The exports stay synchronous: MainLayout calls loadMcCatalog() once after login and
// renders pages only when it has finished, so the lookups below are filled by then.
import { APP_CONFIG } from '../constants/app/config';

type CatalogRow = { name: string; mcCode: string; division: string | null; subDivision: string | null; active: boolean };

const normalizeCategory = (value?: string | null): string =>
  (value || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '_')
    .replace(/_*-_*/g, '-')
    .replace(/[^A-Z0-9_\-]/g, '');

let catalog: CatalogRow[] = [];
const mcCodeLookup = new Map<string, string>();

/** Dropdown values (active categories only). Filled in place on load so existing imports see it. */
export const MAJOR_CATEGORY_ALLOWED_VALUES: Array<{ shortForm: string; fullForm: string }> = [];

let loaded = false;
let loading: Promise<void> | null = null;

export const isMcCatalogLoaded = (): boolean => loaded;

/** Fetch the catalog once per session. Never throws — on failure the lookups stay empty and it can retry. */
export function loadMcCatalog(): Promise<void> {
  if (loaded) return Promise.resolve();
  if (loading) return loading;
  loading = (async () => {
    try {
      const token = localStorage.getItem('authToken');
      const res = await fetch(`${APP_CONFIG.api.baseURL}/article-config/mc-catalog`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = await res.json();
      const rows: CatalogRow[] = Array.isArray(body?.data) ? body.data : [];

      catalog = rows.filter((r) => r.name && r.mcCode);
      mcCodeLookup.clear();
      for (const r of catalog) mcCodeLookup.set(normalizeCategory(r.name), String(r.mcCode));

      const names = Array.from(new Set(catalog.filter((r) => r.active).map((r) => r.name.trim())));
      MAJOR_CATEGORY_ALLOWED_VALUES.splice(0, MAJOR_CATEGORY_ALLOWED_VALUES.length,
        ...names.map((name) => ({ shortForm: name, fullForm: name })));
      loaded = true;
    } catch (err: any) {
      console.error('[mc-catalog] load failed:', err?.message);
    } finally {
      loading = null;
    }
  })();
  return loading;
}

export const getMcCodeByMajorCategory = (majorCategory?: string | null): string | null => {
  const key = normalizeCategory(majorCategory);
  if (!key) return null;
  return mcCodeLookup.get(key) || null;
};

// Normalize "MEN" → "MENS" to match the table's division values
const normalizeDivision = (div: string): string =>
  div.trim().toUpperCase() === 'MEN' ? 'MENS' : div.trim().toUpperCase();

export const getMajorCategoriesByDivision = (division: string): string[] => {
  const div = normalizeDivision(division);
  return catalog
    .filter((r) => r.active && (r.division || '').toUpperCase() === div)
    .map((r) => r.name.trim())
    .filter(Boolean);
};
