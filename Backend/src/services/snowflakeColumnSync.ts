/**
 * snowflakeColumnSync.ts
 *
 * Keeps the Snowflake flat copy's columns in step with Supabase extraction_results_flat,
 * so a new app column no longer stops the nightly sync (it did 4 times in Dec 2026).
 *
 * Only ever ADDS columns (ALTER TABLE ... ADD COLUMN IF NOT EXISTS). Never drops, renames
 * or retypes an existing Snowflake column: views read them by name.
 * Names stay lower-case and quoted, like every other column of the table.
 */

/** One Supabase column, from information_schema.columns. */
export interface SourceColumn {
  name: string;
  dataType: string;              // information_schema data_type, e.g. 'numeric', 'character varying'
  numericPrecision?: number | null;
  numericScale?: number | null;
}

export interface ColumnToAdd {
  name: string;
  sfType: string;
}

/** Supabase type → Snowflake type. Follows the repo convention: varchar/text → VARCHAR,
 * numeric(p,s) → NUMBER(p,s), timestamps → TIMESTAMP_NTZ (the sync sends UTC). Anything
 * unknown becomes VARCHAR, which accepts whatever the JSON load sends. */
export function snowflakeType(col: SourceColumn): string {
  const t = col.dataType.toLowerCase();
  if (t === 'numeric' || t === 'decimal') {
    const p = col.numericPrecision, s = col.numericScale;
    return p != null && p > 0 && p <= 38 ? `NUMBER(${p},${s ?? 0})` : 'NUMBER(38,10)';
  }
  if (t === 'integer' || t === 'bigint' || t === 'smallint') return 'NUMBER(38,0)';
  if (t === 'real' || t === 'double precision') return 'FLOAT';
  if (t === 'boolean') return 'BOOLEAN';
  if (t === 'date') return 'DATE';
  if (t.startsWith('timestamp')) return 'TIMESTAMP_NTZ';
  if (t === 'json' || t === 'jsonb') return 'VARIANT';
  return 'VARCHAR';
}

/** Columns the sync sends that Snowflake does not have yet, in source order.
 * Comparison is case-sensitive, like the COPY (MATCH_BY_COLUMN_NAME = CASE_SENSITIVE). */
export function missingColumns(source: SourceColumn[], targetNames: string[]): ColumnToAdd[] {
  const have = new Set(targetNames);
  const out: ColumnToAdd[] = [];
  const seen = new Set<string>();
  for (const c of source) {
    if (have.has(c.name) || seen.has(c.name)) continue;
    seen.add(c.name);
    out.push({ name: c.name, sfType: snowflakeType(c) });
  }
  return out;
}

const ident = (c: string) => `"${c.replace(/"/g, '""')}"`;

export function addColumnSql(table: string, col: ColumnToAdd): string {
  return `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${ident(col.name)} ${col.sfType}`;
}

export function describeColumns(cols: ColumnToAdd[]): string {
  return cols.map(c => `${c.name} ${c.sfType}`).join(', ');
}

export class AddColumnsError extends Error {
  constructor(message: string, public added: ColumnToAdd[], public failed: ColumnToAdd[]) {
    super(message);
    this.name = 'AddColumnsError';
  }
}

/**
 * Adds each missing column with its own ALTER (one bad column does not hide the others).
 * Returns the columns added. If any ALTER fails, throws AddColumnsError naming the columns
 * that were added, the ones that were not, the Snowflake error and the DDL to run by hand
 * (ALTER TABLE needs the OWNERSHIP privilege on the table).
 */
export async function addMissingColumns(
  run: (sql: string) => Promise<unknown>,
  table: string,
  cols: ColumnToAdd[],
): Promise<ColumnToAdd[]> {
  const added: ColumnToAdd[] = [];
  const failed: ColumnToAdd[] = [];
  let firstError = '';
  for (const c of cols) {
    try {
      await run(addColumnSql(table, c));
      added.push(c);
    } catch (err: any) {
      failed.push(c);
      if (!firstError) firstError = String(err?.message ?? err);
    }
  }
  if (failed.length) {
    const ddl = failed.map(c => addColumnSql(table, c)).join('; ');
    throw new AddColumnsError(
      `Could not add Snowflake columns: ${describeColumns(failed)}` +
      (added.length ? ` (added: ${describeColumns(added)})` : '') +
      `. Snowflake said: ${firstError}. Run as the table owner: ${ddl}`,
      added, failed);
  }
  return added;
}

// ─── Failure alert ────────────────────────────────────────────────────────────

/**
 * Posts a failure alert to SNOWFLAKE_SYNC_ALERT_WEBHOOK_URL (a Slack or Teams incoming
 * webhook: both accept {"text": "..."}). Never throws; returns whether it was sent.
 */
export async function sendSyncAlert(text: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const url = process.env.SNOWFLAKE_SYNC_ALERT_WEBHOOK_URL;
  if (!url) {
    console.error('[SnowflakeSync] ALERT (no SNOWFLAKE_SYNC_ALERT_WEBHOOK_URL set): ' + text);
    return false;
  }
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      console.error(`[SnowflakeSync] Alert webhook returned HTTP ${res.status}`);
      return false;
    }
    return true;
  } catch (err: any) {
    console.error(`[SnowflakeSync] Alert webhook failed: ${err?.message ?? err}`);
    return false;
  }
}
