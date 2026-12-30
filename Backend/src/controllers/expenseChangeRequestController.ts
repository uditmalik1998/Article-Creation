/**
 * Expense Data change-request workflow.
 *
 * A sub-division editor proposes an ADD, EDIT or DELETE together with a reason
 * and the date they need it done by -> the request walks an admin-configured
 * CHAIN of approval stages (today: Category Head, then MDM) -> approving the
 * chain's last stage applies the change to the real master row via
 * `applyExpenseRow{Update,Insert,Delete}`, and so makes it visible to SAP.
 * One `ExpenseChangeRequest` row is the complete lifecycle + audit trail of a
 * single change.
 *
 * The chain itself lives in `expense_approval_stages` (see
 * services/expenseAccessService.ts) and is fully admin-editable — adding a
 * stage there lengthens the chain for every table with no code change here.
 * A request only ever knows "what stage am I at" (`currentStageKey`) and
 * consults the CURRENT active chain to find the next one; the stages it has
 * already passed stay recorded in `approvalTrail` regardless of what happens
 * to the chain afterwards, so a mid-flight stage insertion or retirement
 * never corrupts history.
 *
 * Who may raise is role-based (Creator/Approver/Category Head). Who may sign
 * off is routed by BUSINESS DIVISION, captured onto the request once at
 * creation as `requesterBusinessDivision`: the CATEGORY_HEAD stage goes only
 * to the Category Head whose own business division matches the requester's
 * (a Mens request only reaches the Mens Category Head), and the MDM stage
 * goes to whoever is tagged business division MDM. ADMIN can act at every
 * stage (since 2026-11-23). See services/expenseAccessService.ts
 * (canActOnExpenseRequestStage) for the precise rule.
 */

import { Request, Response } from 'express';
import { ExpenseChangeOperation } from '../generated/prisma';
import { prismaClient as prisma, withPrismaRetry } from '../utils/prisma';
import {
  ALL_TABLES,
  getNextApprovalStage,
  getActiveApprovalStages,
  getAllApprovalStages,
  getExpenseAccess,
  getGrantsForEmail,
  canActOnExpenseRequestStage,
  requestDivisionForRows,
  roleBoundApprovalStageKey,
  roleTableRestriction,
} from '../services/expenseAccessService';
import { logExpenseAuditEvent, logExpenseAuditEventBestEffort } from '../services/expenseAuditLogService';
import {
  EXPENSE_TABLE_REGISTRY,
  fetchExpenseRowById,
  applyExpenseRowUpdate,
  applyExpenseRowInsert,
  applyExpenseRowDelete,
  buildExpenseRowLabel,
  applyExpenseRowsBulkInsert,
  findExistingExpenseRows,
  expenseRowSignature,
  fetchExpenseRowsByIds,
  applyExpenseRowsBulkDelete,
  idsInPendingBulkRequests,
} from './adminController';
import {
  CONT_APPROVER_STAGE,
  approvalChainKey,
  kindFromRequestKind,
  fromBlockKey,
  findContributionDrift,
  applyContributionChanges,
  type BlockDiff,
} from '../services/gridContributionService';

type ReviewAction = 'APPROVE' | 'REJECT';

/** One entry of `approvalTrail` — the audit record of a single stage action.
 * Stored as plain JSON, so a chain of any length produces a trail of that
 * many entries rather than needing a fixed column pair per stage. */
type ApprovalTrailEntry = {
  stageKey: string;
  stageLabel: string;
  action: ReviewAction;
  byId: number;
  byName: string;
  byEmail: string;
  at: string;
  comment: string | null;
  /** Field(s) this stage's approver adjusted before passing the request on —
   * present only when they actually changed something. */
  editedFields?: string[];
};

function isReviewAction(value: any): value is ReviewAction {
  return value === 'APPROVE' || value === 'REJECT';
}

/**
 * Every request must carry the date the requester needs the change done by —
 * it is what every stage is shown to prioritise against.
 * Accepts YYYY-MM-DD or a full ISO timestamp; rejects anything unparseable or
 * already in the past (compared by calendar day, so "today" is fine).
 */
function parseDueDate(raw: unknown): { dueDate: Date } | { error: string } {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { error: 'A date by which you need this done is required.' };
  }
  const parsed = new Date(String(raw));
  if (Number.isNaN(parsed.getTime())) {
    return { error: 'The "needed by" date is not a valid date.' };
  }
  const startOfToday = new Date();
  startOfToday.setHours(0, 0, 0, 0);
  if (parsed < startOfToday) {
    return { error: 'The "needed by" date cannot be in the past.' };
  }
  return { dueDate: parsed };
}

/** Segment Master edits and adds may leave the date empty (2026-12-30); a date
 * that is sent is still checked. */
const DATE_OPTIONAL_TABLES = new Set(['segment-master']);
function parseRowDueDate(tableKey: string, raw: unknown): { dueDate: Date | null } | { error: string } {
  const blank = raw === undefined || raw === null || String(raw).trim() === '';
  return blank && DATE_OPTIONAL_TABLES.has(tableKey) ? { dueDate: null } : parseDueDate(raw);
}

/** An approver's Segment Master edit must leave a usable range: numbers, Min not above Max. */
function segmentRangeError(tableKey: string, row: Record<string, any>): string | null {
  if (tableKey !== 'segment-master') return null;
  const name = row.segment_type ? `${row.segment_type}: ` : '';
  for (const k of ['min', 'max']) {
    if (k in row && !/^\d+(\.\d+)?$/.test(String(row[k] ?? '').trim())) return `${name}Min and Max must be numbers.`;
  }
  if ('min' in row && 'max' in row && Number(row.min) > Number(row.max)) return `${name}Min cannot be more than Max.`;
  return null;
}

function requireReason(reason: unknown): string | null {
  return typeof reason === 'string' && reason.trim() ? reason.trim() : null;
}

async function findOpenRequestForRow(tableKey: string, rowId: string) {
  const single = await withPrismaRetry(() =>
    prisma.expenseChangeRequest.findFirst({ where: { tableKey, rowId, status: 'PENDING' } })
  );
  if (single) return single;
  // A row inside a pending bulk delete or bulk edit is locked as well.
  const bulkId = (await idsInPendingBulkRequests(tableKey)).get(String(rowId))?.requestId;
  return bulkId ? withPrismaRetry(() => prisma.expenseChangeRequest.findUnique({ where: { id: bulkId } })) : null;
}

type StageRef = { key: string; label: string };

/** Trail entries for stages passed over because the requester holds them. */
function skippedTrailEntries(
  user: { id: number; name: string; email: string },
  skipped: StageRef[],
  at: string
): ApprovalTrailEntry[] {
  return skipped.map((s) => ({
    stageKey: s.key,
    stageLabel: s.label,
    action: 'APPROVE',
    byId: user.id,
    byName: user.name,
    byEmail: user.email,
    at,
    comment: `Automatically skipped — the requester's own approval position already covers "${s.label}".`,
  }));
}

/** Audit-log note of the passed-over stages (nothing when there are none). */
const skippedDetails = (skipped: StageRef[]) => (skipped.length > 0 ? { skippedStages: skipped.map((s) => s.key) } : {});

/** The stage a new edit / add / bulk request on `tableKey` starts at: the
 * chain's first stage, or the one after the requester's own stage — a
 * Category Head's request goes straight to MDM, not back to a Category Head
 * (2026-12-29). If the requester's stage is the last one, it still waits
 * there: these requests never apply themselves. Creation is refused (400, not
 * a crash) if no active stage is configured at all (its own chain, or the '*'
 * default it would otherwise fall back to). */
async function requireFirstStage(
  tableKey: string,
  user: { role: string }
): Promise<(StageRef & { skipped: StageRef[] }) | { error: string }> {
  const stages = await getActiveApprovalStages(tableKey);
  if (stages.length === 0) {
    return {
      error: 'No approval stages are configured for Grid Data changes yet.',
    };
  }
  const myStageKey = roleBoundApprovalStageKey(String(user.role));
  const myIndex = myStageKey ? stages.findIndex((s) => s.key === myStageKey) : -1;
  const start = Math.min(myIndex + 1, stages.length - 1);
  const asRef = (s: StageRef): StageRef => ({ key: s.key, label: s.label });
  return { ...asRef(stages[start]), skipped: stages.slice(0, start).map(asRef) };
}

/** POST /expense/table/:tableKey/:rowId/change-requests — propose a field EDIT */
export async function createExpenseChangeRequest(req: Request, res: Response) {
  const { tableKey, rowId } = req.params;
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) {
    return res.status(404).json({ success: false, error: `Unknown table key: ${tableKey}` });
  }

  const { changes, reason, dueDate: rawDueDate } = req.body as {
    changes?: Record<string, any>;
    reason?: string;
    dueDate?: string;
  };

  const trimmedReason = requireReason(reason);
  if (!trimmedReason) {
    return res.status(400).json({ success: false, error: 'A reason for this change is required.' });
  }
  const due = parseRowDueDate(tableKey, rawDueDate);
  if ('error' in due) {
    return res.status(400).json({ success: false, error: due.error });
  }
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || Object.keys(changes).length === 0) {
    return res.status(400).json({ success: false, error: 'No fields were submitted for change.' });
  }

  const editableKeys = new Set(config.columns.filter((c) => c.editable !== false).map((c) => c.key));
  const invalidKeys = Object.keys(changes).filter((k) => !editableKeys.has(k));
  if (invalidKeys.length > 0) {
    return res.status(400).json({ success: false, error: `These fields are not editable: ${invalidKeys.join(', ')}` });
  }

  const firstStage = await requireFirstStage(tableKey, req.user!);
  if ('error' in firstStage) {
    return res.status(400).json({ success: false, error: firstStage.error });
  }

  try {
    const openExisting = await findOpenRequestForRow(tableKey, rowId);
    if (openExisting) {
      return res.status(409).json({
        success: false,
        error: 'There is already a pending change request for this row.',
        existingRequestId: openExisting.id,
      });
    }

    const currentRow = await fetchExpenseRowById(tableKey, rowId);
    if (!currentRow) {
      return res.status(404).json({ success: false, error: 'Row not found.' });
    }

    const diff: Record<string, { old: any; new: any }> = {};
    for (const key of Object.keys(changes)) {
      const oldValue = currentRow[key] ?? null;
      const newValue = changes[key] ?? null;
      if (String(oldValue) === String(newValue)) continue; // skip no-op edits
      diff[key] = { old: oldValue, new: newValue };
    }
    if (Object.keys(diff).length === 0) {
      return res.status(400).json({ success: false, error: 'No actual changes were made to any field.' });
    }

    const routing = await requestDivisionForRows(tableKey, req.user!, [currentRow]);
    if ('error' in routing) return res.status(400).json({ success: false, error: routing.error });
    const user = req.user!;
    const created = await withPrismaRetry(() =>
      prisma.$transaction(async (tx) => {
        const row = await tx.expenseChangeRequest.create({
          data: {
            tableKey,
            operation: 'UPDATE',
            rowId,
            rowLabel: buildExpenseRowLabel(tableKey, currentRow) ?? null,
            changes: diff,
            reason: trimmedReason,
            dueDate: due.dueDate,
            currentStageKey: firstStage.key,
            approvalTrail: skippedTrailEntries(user, firstStage.skipped, new Date().toISOString()),
            requestedById: user.id,
            requestedByName: user.name,
            requestedByEmail: user.email,
            requesterBusinessDivision: routing.division,
          },
        });
        await logExpenseAuditEvent(
          {
            requestId: row.id,
            tableKey,
            rowId,
            operation: 'UPDATE',
            eventType: 'REQUESTED',
            stageKey: firstStage.key,
            stageLabel: firstStage.label,
            actorId: user.id,
            actorName: user.name,
            actorEmail: user.email,
            comment: trimmedReason,
            details: { changes: diff, ...skippedDetails(firstStage.skipped) },
          },
          tx
        );
        return row;
      })
    );

    return res.status(201).json({ success: true, data: created });
  } catch (error: any) {
    console.error(`[ExpenseChangeRequest] create error for "${tableKey}"/"${rowId}":`, error);
    return res.status(500).json({ success: false, error: error.message });
  }
}

/** POST /expense/table/:tableKey/add-requests — propose a brand-new ROW */
export async function createExpenseAddRequest(req: Request, res: Response) {
  const { tableKey } = req.params;
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) {
    return res.status(404).json({ success: false, error: `Unknown table key: ${tableKey}` });
  }
  if (!config.allowCreate) {
    return res.status(400).json({ success: false, error: 'Adding rows is not supported for this table.' });
  }

  const { values, reason, dueDate: rawDueDate } = req.body as {
    values?: Record<string, any>;
    reason?: string;
    dueDate?: string;
  };

  const trimmedReason = requireReason(reason);
  if (!trimmedReason) {
    return res.status(400).json({ success: false, error: 'A reason for adding this row is required.' });
  }
  const due = parseRowDueDate(tableKey, rawDueDate);
  if ('error' in due) {
    return res.status(400).json({ success: false, error: due.error });
  }
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    return res.status(400).json({ success: false, error: 'No values were submitted for the new row.' });
  }

  const editableColumns = config.columns.filter((c) => c.editable !== false);
  const editableKeys = new Set(editableColumns.map((c) => c.key));
  const invalidKeys = Object.keys(values).filter((k) => !editableKeys.has(k));
  if (invalidKeys.length > 0) {
    return res
      .status(400)
      .json({ success: false, error: `These fields cannot be set on a new row: ${invalidKeys.join(', ')}` });
  }

  // Drop blanks so the row is created with its own column defaults rather than
  // empty strings, then check whatever the table insists on is still present.
  const cleaned: Record<string, any> = {};
  for (const [key, value] of Object.entries(values)) {
    if (value === null || value === undefined || (typeof value === 'string' && value.trim() === '')) continue;
    cleaned[key] = typeof value === 'string' ? value.trim() : value;
  }

  const missing = (config.requiredOnCreate ?? []).filter((k) => cleaned[k] === undefined);
  if (missing.length > 0) {
    const labels = missing.map((k) => editableColumns.find((c) => c.key === k)?.label ?? k);
    return res.status(400).json({ success: false, error: `These fields are required: ${labels.join(', ')}` });
  }
  if (Object.keys(cleaned).length === 0) {
    return res.status(400).json({ success: false, error: 'No values were submitted for the new row.' });
  }

  const firstStage = await requireFirstStage(tableKey, req.user!);
  if ('error' in firstStage) {
    return res.status(400).json({ success: false, error: firstStage.error });
  }

  try {
    const routing = await requestDivisionForRows(tableKey, req.user!, [cleaned]);
    if ('error' in routing) return res.status(400).json({ success: false, error: routing.error });
    const user = req.user!;
    // CREATE requests carry no rowId — there is no row until the chain finishes.
    const diff: Record<string, { old: any; new: any }> = {};
    for (const [key, value] of Object.entries(cleaned)) diff[key] = { old: null, new: value };

    const created = await withPrismaRetry(() =>
      prisma.$transaction(async (tx) => {
        const row = await tx.expenseChangeRequest.create({
          data: {
            tableKey,
            operation: 'CREATE',
            rowId: null,
            rowLabel: buildExpenseRowLabel(tableKey, cleaned) ?? null,
            changes: diff,
            reason: trimmedReason,
            dueDate: due.dueDate,
            currentStageKey: firstStage.key,
            approvalTrail: skippedTrailEntries(user, firstStage.skipped, new Date().toISOString()),
            requestedById: user.id,
            requestedByName: user.name,
            requestedByEmail: user.email,
            requesterBusinessDivision: routing.division,
          },
        });
        await logExpenseAuditEvent(
          {
            requestId: row.id,
            tableKey,
            rowId: null,
            operation: 'CREATE',
            eventType: 'REQUESTED',
            stageKey: firstStage.key,
            stageLabel: firstStage.label,
            actorId: user.id,
            actorName: user.name,
            actorEmail: user.email,
            comment: trimmedReason,
            details: { changes: diff, ...skippedDetails(firstStage.skipped) },
          },
          tx
        );
        return row;
      })
    );

    return res.status(201).json({ success: true, data: created });
  } catch (error: any) {
    console.error(`[ExpenseChangeRequest] add-request error for "${tableKey}":`, error);
    return res.status(500).json({ success: false, error: error.message });
  }
}

/** requestKind of a bulk add (many new rows, one request — e.g. a whole
 * major category copied from another). `changes.__bulkRows.new` holds the
 * rows; approved or rejected as one, never edited. */
export const BULK_ADD_KIND = 'BULK_ADD';
const MAX_BULK_ROWS = 5000;

/** The first value of a bulk-add row that is too long for its column. */
function tooLongError(columns: { key: string; label: string; maxLength?: number }[], row: Record<string, any>): string | null {
  const col = columns.find((c) => c.maxLength && String(row[c.key] ?? '').length > c.maxLength);
  return col ? `${col.label} can have at most ${col.maxLength} characters` : null;
}

/**
 * POST /expense/table/:tableKey/bulk-add-requests — one CREATE request for
 * many rows (raw + prisma tables). Body: { rows, reason, dueDate, label? }.
 * Blank values are dropped, rows missing a required field are refused,
 * in-batch duplicates and rows that already exist in the table are skipped.
 */
export async function createExpenseBulkAddRequest(req: Request, res: Response) {
  const { tableKey } = req.params;
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) return res.status(404).json({ success: false, error: `Unknown table key: ${tableKey}` });
  if (!(config.allowCreate || config.allowBulkAdd) || config.kind === 'hierarchy') {
    return res.status(400).json({ success: false, error: 'Bulk add is not supported for this table.' });
  }
  const { rows, reason, dueDate: rawDueDate, label } = req.body as { rows?: Record<string, any>[]; reason?: string; dueDate?: string; label?: string };
  const trimmedReason = requireReason(reason);
  if (!trimmedReason) return res.status(400).json({ success: false, error: 'A reason is required.' });
  // "Needed by" is optional for a bulk add; a date that is given is still checked.
  const noDate = rawDueDate === undefined || rawDueDate === null || String(rawDueDate).trim() === '';
  const due = noDate ? { dueDate: null } : parseDueDate(rawDueDate);
  if ('error' in due) return res.status(400).json({ success: false, error: due.error });
  if (!Array.isArray(rows) || rows.length === 0) return res.status(400).json({ success: false, error: 'No rows were submitted.' });
  if (rows.length > MAX_BULK_ROWS) return res.status(400).json({ success: false, error: `At most ${MAX_BULK_ROWS} rows per request.` });

  const editableColumns = config.columns.filter((c) => c.editable !== false);
  const editableKeys = editableColumns.map((c) => c.key);
  // What makes two rows "the same": the table's unique key, else every column.
  const matchKeys = config.uniqueKeys ?? editableKeys;
  const required = config.requiredOnCreate ?? [];
  const cleanedRows: Record<string, any>[] = [];
  const seen = new Set<string>();
  let duplicatesInBatch = 0;
  for (const [i, raw] of rows.entries()) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return res.status(400).json({ success: false, error: `Row ${i + 1} is not valid.` });
    const bad = Object.keys(raw).filter((k) => !editableKeys.includes(k));
    if (bad.length) return res.status(400).json({ success: false, error: `Row ${i + 1}: these fields cannot be set: ${bad.join(', ')}` });
    const cleaned: Record<string, any> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) continue;
      cleaned[k] = typeof v === 'string' ? v.trim() : v;
    }
    const missing = required.filter((k) => cleaned[k] === undefined);
    if (missing.length) {
      const labels = missing.map((k) => editableColumns.find((c) => c.key === k)?.label ?? k);
      return res.status(400).json({ success: false, error: `Row ${i + 1}: missing ${labels.join(', ')}` });
    }
    const long = tooLongError(editableColumns, cleaned);
    if (long) return res.status(400).json({ success: false, error: `Row ${i + 1}: ${long}` });
    const sig = expenseRowSignature(cleaned, matchKeys);
    if (seen.has(sig)) {
      duplicatesInBatch += 1;
      continue;
    }
    seen.add(sig);
    cleanedRows.push(cleaned);
  }

  const existing = await withPrismaRetry(() => findExistingExpenseRows(tableKey, cleanedRows, matchKeys));
  const newRows = cleanedRows.filter((r) => !existing.has(expenseRowSignature(r, matchKeys)));
  const alreadyInTable = cleanedRows.length - newRows.length;
  if (newRows.length === 0) {
    return res.status(400).json({ success: false, error: 'Every submitted row already exists in the table — nothing to add.' });
  }

  const firstStage = await requireFirstStage(tableKey, req.user!);
  if ('error' in firstStage) return res.status(400).json({ success: false, error: firstStage.error });

  try {
    const routing = await requestDivisionForRows(tableKey, req.user!, newRows);
    if ('error' in routing) return res.status(400).json({ success: false, error: routing.error });
    const user = req.user!;
    const changes = { __bulkRows: { old: null, new: newRows } };
    const rowLabel = (typeof label === 'string' && label.trim() ? label.trim() : `${newRows.length} new rows`).slice(0, 300);
    const created = await withPrismaRetry(() =>
      prisma.$transaction(async (tx) => {
        const row = await tx.expenseChangeRequest.create({
          data: {
            tableKey,
            operation: 'CREATE',
            rowId: null,
            rowLabel,
            requestKind: BULK_ADD_KIND,
            changes,
            reason: trimmedReason,
            dueDate: due.dueDate,
            currentStageKey: firstStage.key,
            approvalTrail: skippedTrailEntries(user, firstStage.skipped, new Date().toISOString()),
            requestedById: user.id,
            requestedByName: user.name,
            requestedByEmail: user.email,
            requesterBusinessDivision: routing.division,
          },
        });
        await logExpenseAuditEvent(
          {
            requestId: row.id,
            tableKey,
            rowId: null,
            operation: 'CREATE',
            eventType: 'REQUESTED',
            stageKey: firstStage.key,
            stageLabel: firstStage.label,
            actorId: user.id,
            actorName: user.name,
            actorEmail: user.email,
            comment: trimmedReason,
            details: { requestKind: BULK_ADD_KIND, label: rowLabel, rowCount: newRows.length, rows: newRows, ...skippedDetails(firstStage.skipped) },
          },
          tx
        );
        return row;
      })
    );
    return res.status(201).json({ success: true, data: created, rowCount: newRows.length, skipped: { duplicatesInBatch, alreadyInTable } });
  } catch (error: any) {
    console.error(`[ExpenseChangeRequest] bulk-add error for "${tableKey}":`, error);
    return res.status(500).json({ success: false, error: error.message });
  }
}

/** requestKind of a bulk edit (2026-12-30): one Segment Master popup submit,
 * however many segments and major categories it changes. `changes.__bulkRows.new`
 * holds one entry per segment: its row (id null = the major category has no such
 * segment yet, so it is added) with the new min / max and, in old_min / old_max,
 * the range at the time of the request. */
export const BULK_EDIT_KIND = 'BULK_EDIT';
const BULK_EDIT_TABLES = new Set(['segment-master']);
const MAX_BULK_EDIT_ROWS = 200;

const numOrNull = (v: unknown): number | null => (v === null || v === undefined || String(v).trim() === '' ? null : Number(v));
const segmentKey = (r: Record<string, any>) => expenseRowSignature(r, ['major_category', 'segment_type']);
const segmentName = (r: Record<string, any>) => `${r.major_category} ${r.segment_type}`;

/** "MW_TEES_FS, L_BRA +2 more (6 segments)" */
function bulkEditLabel(rows: Record<string, any>[]): string {
  const mcs = [...new Set(rows.map((r) => String(r.major_category)))];
  const names = mcs.slice(0, 3).join(', ') + (mcs.length > 3 ? ` +${mcs.length - 3} more` : '');
  return `${names} (${rows.length} segment${rows.length === 1 ? '' : 's'})`.slice(0, 300);
}

/**
 * POST /expense/table/:tableKey/bulk-edit-requests — one UPDATE request for many
 * segment ranges. Body: { rows: [{ id, min, max } | { major_category,
 * segment_type, min, max, sub_division? }], reason, dueDate? }. Names and current ranges are
 * read from the table, never taken from the client.
 */
export async function createExpenseBulkEditRequest(req: Request, res: Response) {
  const { tableKey } = req.params;
  const bad = (error: string, status = 400) => res.status(status).json({ success: false, error });
  if (!EXPENSE_TABLE_REGISTRY[tableKey]) return bad(`Unknown table key: ${tableKey}`, 404);
  if (!BULK_EDIT_TABLES.has(tableKey)) return bad('Editing many rows at once is not supported for this table.');
  const { rows, reason, dueDate: rawDueDate } = req.body as { rows?: Record<string, any>[]; reason?: string; dueDate?: string };
  const trimmedReason = requireReason(reason);
  if (!trimmedReason) return bad('A reason for this change is required.');
  const due = parseRowDueDate(tableKey, rawDueDate);
  if ('error' in due) return bad(due.error);
  if (!Array.isArray(rows) || rows.length === 0) return bad('No segments were submitted for change.');
  if (rows.length > MAX_BULK_EDIT_ROWS) return bad(`At most ${MAX_BULK_EDIT_ROWS} segments per request.`);
  if (rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) return bad('A submitted segment is not valid.');

  try {
    const isNew = (r: Record<string, any>) => r.id === null || r.id === undefined || r.id === '';
    const ids = rows.filter((r) => !isNew(r)).map((r) => String(r.id));
    if (rows.some(isNew) && !(await getExpenseAccess(req.user!, tableKey)).canCreate) {
      return bad('You are not allowed to add new segments to this table.', 403);
    }
    const live = await withPrismaRetry(() => fetchExpenseRowsByIds(tableKey, ids));
    const liveById = new Map(live.map((r) => [String(r.id), r]));

    // Segments a major category does not have yet: its other rows give the sub division.
    const newMcs = [...new Set(rows.filter(isNew).map((r) => String(r.major_category ?? '').trim()))];
    const siblings = newMcs.length
      ? await withPrismaRetry(() =>
          prisma.$queryRaw<{ major_category: string; segment_type: string; sub_division: string }[]>`
            SELECT major_category, segment_type, sub_division FROM maj_cat_segment WHERE major_category = ANY(${newMcs})`
        )
      : [];
    const siblingKeys = new Set(siblings.map(segmentKey));

    const items: Record<string, any>[] = [];
    const seen = new Set<string>();
    for (const r of rows) {
      let item: Record<string, any>;
      if (isNew(r)) {
        const mc = String(r.major_category ?? '').trim();
        const type = String(r.segment_type ?? '').trim().toUpperCase();
        const sibling = siblings.find((s) => s.major_category === mc);
        if (!mc || !type) return bad('Major Category and Segment Type are required for a new segment.');
        // A major category that is not in the master at all brings its own sub division.
        const subDivision = sibling?.sub_division ?? String(r.sub_division ?? '').trim();
        if (!subDivision) return bad(`Pick the Sub Division of ${mc}.`);
        item = { id: null, sub_division: subDivision, major_category: mc, segment_type: type, old_min: null, old_max: null };
        if (siblingKeys.has(segmentKey(item))) return bad(`${segmentName(item)} already exists. Reload and try again.`, 409);
        const long = tooLongError(EXPENSE_TABLE_REGISTRY[tableKey].columns, item);
        if (long) return bad(long);
      } else {
        const row = liveById.get(String(r.id));
        if (!row) return bad('One of these segments no longer exists. Reload and try again.', 404);
        item = {
          id: String(row.id),
          sub_division: row.sub_division,
          major_category: row.major_category,
          segment_type: row.segment_type,
          old_min: numOrNull(row.min),
          old_max: numOrNull(row.max),
        };
      }
      const badRange = segmentRangeError(tableKey, { segment_type: segmentName(item), min: r.min, max: r.max });
      if (badRange) return bad(badRange);
      item.min = Number(r.min);
      item.max = Number(r.max);
      const key = item.id ? `id:${item.id}` : segmentKey(item);
      if (seen.has(key)) return bad(`${segmentName(item)} was sent twice.`);
      seen.add(key);
      if (item.min === item.old_min && item.max === item.old_max) continue; // unchanged
      items.push(item);
    }
    if (items.length === 0) return bad('No actual changes were made to any segment.');

    // Not while another request is open on any of these rows.
    const itemIds = items.filter((i) => i.id).map((i) => String(i.id));
    const singleOpen = await withPrismaRetry(() =>
      prisma.expenseChangeRequest.findMany({ where: { tableKey, status: 'PENDING', rowId: { in: itemIds } }, select: { rowId: true } })
    );
    const held = await idsInPendingBulkRequests(tableKey);
    const openIds = new Set(singleOpen.map((r) => String(r.rowId)));
    const busy = items.filter((i) => i.id && (openIds.has(i.id) || held.has(i.id)));
    if (busy.length > 0) return bad(`Already waiting for approval: ${busy.map(segmentName).join(', ')}.`, 409);

    const firstStage = await requireFirstStage(tableKey, req.user!);
    if ('error' in firstStage) return bad(firstStage.error);
    const routing = await requestDivisionForRows(tableKey, req.user!, items);
    if ('error' in routing) return bad(routing.error);

    const user = req.user!;
    const rowLabel = bulkEditLabel(items);
    const created = await withPrismaRetry(() =>
      prisma.$transaction(async (tx) => {
        const row = await tx.expenseChangeRequest.create({
          data: {
            tableKey,
            operation: 'UPDATE',
            rowId: null,
            rowLabel,
            requestKind: BULK_EDIT_KIND,
            changes: { __bulkRows: { old: null, new: items } },
            reason: trimmedReason,
            dueDate: due.dueDate,
            currentStageKey: firstStage.key,
            approvalTrail: skippedTrailEntries(user, firstStage.skipped, new Date().toISOString()),
            requestedById: user.id,
            requestedByName: user.name,
            requestedByEmail: user.email,
            requesterBusinessDivision: routing.division,
          },
        });
        await logExpenseAuditEvent(
          {
            requestId: row.id,
            tableKey,
            rowId: null,
            operation: 'UPDATE',
            eventType: 'REQUESTED',
            stageKey: firstStage.key,
            stageLabel: firstStage.label,
            actorId: user.id,
            actorName: user.name,
            actorEmail: user.email,
            comment: trimmedReason,
            details: { requestKind: BULK_EDIT_KIND, label: rowLabel, rowCount: items.length, rows: items, ...skippedDetails(firstStage.skipped) },
          },
          tx
        );
        return row;
      })
    );
    return res.status(201).json({ success: true, data: created, rowCount: items.length });
  } catch (error: any) {
    console.error(`[ExpenseChangeRequest] bulk-edit error for "${tableKey}":`, error);
    return res.status(500).json({ success: false, error: error.message });
  }
}

/** requestKind of a bulk delete (many rows removed in one request). The
 * rows' snapshots (incl. their id) are in `changes.__bulkRows.new`. */
export const BULK_DELETE_KIND = 'BULK_DELETE';

/**
 * POST /expense/table/:tableKey/bulk-delete-requests — one DELETE request for
 * many rows. Body: { rowIds, reason, dueDate, label? }. Rows that no longer
 * exist are dropped; rows already under another open request are refused.
 */
export async function createExpenseBulkDeleteRequest(req: Request, res: Response) {
  const { tableKey } = req.params;
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) return res.status(404).json({ success: false, error: `Unknown table key: ${tableKey}` });
  if (!(config.allowDelete || config.allowBulkDelete) || config.kind === 'hierarchy') {
    return res.status(400).json({ success: false, error: 'Deleting rows is not supported for this table.' });
  }
  const { rowIds, reason, dueDate: rawDueDate, label } = req.body as { rowIds?: unknown[]; reason?: string; dueDate?: string; label?: string };
  const trimmedReason = requireReason(reason);
  if (!trimmedReason) return res.status(400).json({ success: false, error: 'A reason for deleting these rows is required.' });
  const due = parseDueDate(rawDueDate);
  if ('error' in due) return res.status(400).json({ success: false, error: due.error });
  if (!Array.isArray(rowIds) || rowIds.length === 0) return res.status(400).json({ success: false, error: 'No rows were selected.' });
  if (rowIds.length > MAX_BULK_ROWS) return res.status(400).json({ success: false, error: `At most ${MAX_BULK_ROWS} rows per request.` });
  const ids = [...new Set(rowIds.map((x) => String(x)))];

  // Not while another request is open on any of these rows.
  const singleOpen = await withPrismaRetry(() =>
    prisma.expenseChangeRequest.findMany({ where: { tableKey, status: 'PENDING', rowId: { in: ids } }, select: { rowId: true } })
  );
  const inBulk = await idsInPendingBulkRequests(tableKey);
  const busy = new Set([...singleOpen.map((r) => String(r.rowId)), ...ids.filter((id) => inBulk.has(id))]);
  if (busy.size > 0) {
    return res.status(409).json({ success: false, error: `${busy.size} of these rows already have a pending request — untick them and try again.`, busyRowIds: [...busy] });
  }

  const live = await withPrismaRetry(() => fetchExpenseRowsByIds(tableKey, ids));
  if (live.length === 0) return res.status(400).json({ success: false, error: 'None of these rows exist any more.' });
  const firstStage = await requireFirstStage(tableKey, req.user!);
  if ('error' in firstStage) return res.status(400).json({ success: false, error: firstStage.error });

  try {
    const routing = await requestDivisionForRows(tableKey, req.user!, live);
    if ('error' in routing) return res.status(400).json({ success: false, error: routing.error });
    const user = req.user!;
    const changes = { __bulkRows: { old: null, new: live } };
    const rowLabel = (typeof label === 'string' && label.trim() ? label.trim() : `${live.length} rows`).slice(0, 300);
    const created = await withPrismaRetry(() =>
      prisma.$transaction(async (tx) => {
        const row = await tx.expenseChangeRequest.create({
          data: {
            tableKey,
            operation: 'DELETE',
            rowId: null,
            rowLabel,
            requestKind: BULK_DELETE_KIND,
            changes,
            reason: trimmedReason,
            dueDate: due.dueDate,
            currentStageKey: firstStage.key,
            approvalTrail: skippedTrailEntries(user, firstStage.skipped, new Date().toISOString()),
            requestedById: user.id,
            requestedByName: user.name,
            requestedByEmail: user.email,
            requesterBusinessDivision: routing.division,
          },
        });
        await logExpenseAuditEvent(
          {
            requestId: row.id,
            tableKey,
            rowId: null,
            operation: 'DELETE',
            eventType: 'REQUESTED',
            stageKey: firstStage.key,
            stageLabel: firstStage.label,
            actorId: user.id,
            actorName: user.name,
            actorEmail: user.email,
            comment: trimmedReason,
            details: { requestKind: BULK_DELETE_KIND, label: rowLabel, rowCount: live.length, rows: live, ...skippedDetails(firstStage.skipped) },
          },
          tx
        );
        return row;
      })
    );
    return res.status(201).json({ success: true, data: created, rowCount: live.length, missing: ids.length - live.length });
  } catch (error: any) {
    console.error(`[ExpenseChangeRequest] bulk-delete error for "${tableKey}":`, error);
    return res.status(500).json({ success: false, error: error.message });
  }
}

/**
 * Where a DELETE request raised by `user` themselves should start, on
 * `tableKey`'s own chain — unlike an add or edit, a deletion the requester
 * could immediately approve themselves has nothing meaningful to gain from
 * waiting on them a second time.
 *
 * Walks the chain from its first stage, skipping every LEADING stage
 * `user`'s own role is bound to (Category Head, Planning) — not just their
 * own, but everything junior beneath it too, since e.g. a Planning approver
 * doesn't need a Category Head's sign-off either — until it reaches one
 * that isn't theirs (that's where the request starts), or runs out (they
 * hold the whole remaining chain: apply immediately, and THAT stage becomes
 * a real self-applied action rather than another skip). Whoever is tagged
 * business division MDM short-circuits this entirely, applying at once
 * regardless of position — they hold the final say over every division.
 *
 * Returns the stages bypassed this way (for a transparent audit trail)
 * alongside either the stage to start at or `immediate: true`; `{ error }`
 * only when no chain is configured for this table at all.
 */
async function resolveDeleteRequestStart(
  user: { role: string; businessDivision?: string | null },
  tableKey: string
): Promise<
  | { immediate: true; stageKey: string; stageLabel: string; skippedStages: { key: string; label: string }[] }
  | { immediate: false; stageKey: string; stageLabel: string; skippedStages: { key: string; label: string }[] }
  | { error: string }
> {
  const stages = await getActiveApprovalStages(tableKey);
  if (stages.length === 0) {
    return { error: 'No approval stages are configured for Grid Data changes yet.' };
  }
  const asRef = (s: { key: string; label: string }) => ({ key: s.key, label: s.label });

  if (user.businessDivision === 'MDM') {
    const idx = stages.findIndex((s) => s.key === 'MDM');
    return idx === -1
      ? { immediate: true, stageKey: 'MDM', stageLabel: 'MDM', skippedStages: stages.map(asRef) }
      : { immediate: true, stageKey: 'MDM', stageLabel: stages[idx].label, skippedStages: stages.slice(0, idx).map(asRef) };
  }

  const myStageKey = roleBoundApprovalStageKey(String(user.role));
  const myIndex = myStageKey ? stages.findIndex((s) => s.key === myStageKey) : -1;

  if (myIndex === -1) {
    return { immediate: false, stageKey: stages[0].key, stageLabel: stages[0].label, skippedStages: [] };
  }

  const next = stages[myIndex + 1];
  if (next) {
    // Bypassed entirely — my own stage included, since nobody ever really
    // approves it, it's just skipped on the way to `next`.
    return { immediate: false, stageKey: next.key, stageLabel: next.label, skippedStages: stages.slice(0, myIndex + 1).map(asRef) };
  }
  // I hold the LAST stage — that one becomes a real self-applied action;
  // only the stages strictly before it were bypassed.
  return { immediate: true, stageKey: myStageKey!, stageLabel: stages[myIndex].label, skippedStages: stages.slice(0, myIndex).map(asRef) };
}

/** POST /expense/table/:tableKey/:rowId/delete-requests — propose a row DELETION */
export async function createExpenseDeleteRequest(req: Request, res: Response) {
  const { tableKey, rowId } = req.params;
  const config = EXPENSE_TABLE_REGISTRY[tableKey];
  if (!config) {
    return res.status(404).json({ success: false, error: `Unknown table key: ${tableKey}` });
  }
  if (!config.allowDelete) {
    return res.status(400).json({ success: false, error: 'Deleting rows is not supported for this table.' });
  }

  const { reason, dueDate: rawDueDate } = req.body as { reason?: string; dueDate?: string };

  const trimmedReason = requireReason(reason);
  if (!trimmedReason) {
    return res.status(400).json({ success: false, error: 'A reason for deleting this row is required.' });
  }
  const due = parseDueDate(rawDueDate);
  if ('error' in due) {
    return res.status(400).json({ success: false, error: due.error });
  }

  const user = req.user!;
  const start = await resolveDeleteRequestStart(user, tableKey);
  if ('error' in start) {
    return res.status(400).json({ success: false, error: start.error });
  }
  const skippedTrail = (at: string) => skippedTrailEntries(user, start.skippedStages, at);

  try {
    const openExisting = await findOpenRequestForRow(tableKey, rowId);
    if (openExisting) {
      return res.status(409).json({
        success: false,
        error: 'There is already a pending change request for this row.',
        existingRequestId: openExisting.id,
      });
    }

    const currentRow = await fetchExpenseRowById(tableKey, rowId);
    if (!currentRow) {
      return res.status(404).json({ success: false, error: 'Row not found.' });
    }

    const routing = await requestDivisionForRows(tableKey, req.user!, [currentRow]);
    if ('error' in routing) return res.status(400).json({ success: false, error: routing.error });
    // Snapshot every known column, not just the editable ones — once the row is
    // gone this blob is the only record of what it held.
    const diff: Record<string, { old: any; new: any }> = {};
    for (const col of config.columns) diff[col.key] = { old: currentRow[col.key] ?? null, new: null };

    if (start.immediate) {
      // The requester already holds every remaining stage themselves (MDM
      // tag, or a senior role with nobody configured after it) — write it
      // straight to the master, in one transaction, exactly like the final
      // stage of a normal chain would. Every stage before it (if any) is
      // recorded as auto-skipped; the stage they actually hold gets one
      // real self-applied APPROVE entry.
      const now = new Date().toISOString();
      const selfApprovedTrail: ApprovalTrailEntry = {
        stageKey: start.stageKey,
        stageLabel: start.stageLabel,
        action: 'APPROVE',
        byId: user.id,
        byName: user.name,
        byEmail: user.email,
        at: now,
        comment: 'Self-applied — the requester already holds final approval for this business division.',
      };

      const created = await withPrismaRetry(() =>
        prisma.$transaction(async (tx) => {
          const row = await tx.expenseChangeRequest.create({
            data: {
              tableKey,
              operation: 'DELETE',
              rowId,
              rowLabel: buildExpenseRowLabel(tableKey, currentRow) ?? null,
              changes: diff,
              reason: trimmedReason,
              dueDate: due.dueDate,
              status: 'APPROVED',
              currentStageKey: null,
              approvalTrail: [...skippedTrail(now), selfApprovedTrail],
              requestedById: user.id,
              requestedByName: user.name,
              requestedByEmail: user.email,
              requesterBusinessDivision: routing.division,
            },
          });
          await logExpenseAuditEvent(
            {
              requestId: row.id,
              tableKey,
              rowId,
              operation: 'DELETE',
              eventType: 'REQUESTED',
              stageKey: start.stageKey,
              stageLabel: start.stageLabel,
              actorId: user.id,
              actorName: user.name,
              actorEmail: user.email,
              comment: trimmedReason,
              details: null,
            },
            tx
          );
          await applyExpenseRowDelete(tableKey, rowId, tx);
          await logExpenseAuditEvent(
            {
              requestId: row.id,
              tableKey,
              rowId,
              operation: 'DELETE',
              eventType: 'APPLIED',
              stageKey: start.stageKey,
              stageLabel: start.stageLabel,
              actorId: user.id,
              actorName: user.name,
              actorEmail: user.email,
              comment: trimmedReason,
              details: { deletedSnapshot: diff },
            },
            tx
          );
          return row;
        })
      );

      return res.status(201).json({ success: true, data: created });
    }

    // Normal path — starts at `start.stageKey` (the chain's first stage, or
    // whatever comes after every stage the requester already holds
    // themselves, each recorded below as auto-skipped).
    const nowIso = new Date().toISOString();
    const approvalTrail = skippedTrail(nowIso);

    const created = await withPrismaRetry(() =>
      prisma.$transaction(async (tx) => {
        const row = await tx.expenseChangeRequest.create({
          data: {
            tableKey,
            operation: 'DELETE',
            rowId,
            rowLabel: buildExpenseRowLabel(tableKey, currentRow) ?? null,
            changes: diff,
            reason: trimmedReason,
            dueDate: due.dueDate,
            currentStageKey: start.stageKey,
            approvalTrail,
            requestedById: user.id,
            requestedByName: user.name,
            requestedByEmail: user.email,
            requesterBusinessDivision: routing.division,
          },
        });
        await logExpenseAuditEvent(
          {
            requestId: row.id,
            tableKey,
            rowId,
            operation: 'DELETE',
            eventType: 'REQUESTED',
            stageKey: start.stageKey,
            stageLabel: start.stageLabel,
            actorId: user.id,
            actorName: user.name,
            actorEmail: user.email,
            comment: trimmedReason,
            // Only the fact that a deletion was requested, not the full
            // column snapshot (already on the request row itself) — keeps
            // this log entry small; the request row is the source of truth
            // for "what exactly was on the row" until it's actually removed.
            details: start.skippedStages.length > 0 ? { skippedStages: start.skippedStages.map((s) => s.key) } : null,
          },
          tx
        );
        return row;
      })
    );

    return res.status(201).json({ success: true, data: created });
  } catch (error: any) {
    console.error(`[ExpenseChangeRequest] delete-request error for "${tableKey}"/"${rowId}":`, error);
    return res.status(500).json({ success: false, error: error.message });
  }
}

/** Requests on `tableKeys` that have reached the user's own approval stage: every
 * stage before it approved (or was skipped). Still waiting at, or rejected at,
 * an earlier stage → not included. */
async function reachedStageCondition(tableKeys: string[], stageKey: string): Promise<object> {
  const perTable = await Promise.all(
    tableKeys.map(async (tableKey) => {
      const stages = await getActiveApprovalStages(tableKey);
      const earlier = stages.slice(0, Math.max(0, stages.findIndex((s) => s.key === stageKey))).map((s) => s.key);
      if (earlier.length === 0) return { tableKey };
      return {
        tableKey,
        OR: [
          { status: 'PENDING', currentStageKey: { notIn: earlier } },
          { status: { not: 'PENDING' }, NOT: { OR: earlier.map((key) => ({ approvalTrail: { array_contains: [{ stageKey: key, action: 'REJECT' }] } })) } },
        ],
      };
    })
  );
  return { OR: perTable };
}

/** GET /expense/change-requests?tableKey=&status=&operation=&stageKey=&mine=&mineToApprove=&overdue=&page=&limit=&search=&sortBy=&sortDir=
 *
 * `mineToApprove=true` lists requests currently sitting at any stage the
 * caller may act on — the dynamic replacement for a fixed "pending my
 * review" tab per stage. ADMIN sees every PENDING request under it.
 */
export async function getExpenseChangeRequests(req: Request, res: Response) {
  const {
    tableKey,
    status,
    operation,
    stageKey,
    requesterBusinessDivision,
    mine,
    mineToApprove,
    overdue,
    page,
    limit,
    search,
    sortBy,
    sortDir,
  } = req.query as Record<string, string | undefined>;
  const pageNum = Math.max(1, parseInt(page ?? '1', 10) || 1);
  const limitNum = Math.min(200, Math.max(1, parseInt(limit ?? '50', 10) || 50));
  const skip = (pageNum - 1) * limitNum;
  const dir: 'asc' | 'desc' = sortDir === 'asc' ? 'asc' : 'desc';
  const sortableFields = new Set(['requestedAt', 'updatedAt', 'status', 'tableKey', 'dueDate']);
  const sortField = sortBy && sortableFields.has(sortBy) ? sortBy : 'requestedAt';

  const andConditions: object[] = [];
  if (tableKey) andConditions.push({ tableKey });
  if (status) andConditions.push({ status });
  if (operation) andConditions.push({ operation });
  if (stageKey) andConditions.push({ currentStageKey: stageKey });
  // Admin's (or any full-visibility user's) explicit "show me just this
  // division" filter — purely additive, so it can only narrow whichever
  // visibility tier below already applies, never widen it.
  if (requesterBusinessDivision) andConditions.push({ requesterBusinessDivision });

  // Four visibility tiers, in order of how much a caller can see:
  //   1. ADMIN, or someone tagged businessDivision MDM (the final stage is
  //      division-agnostic on purpose — every division converges here) —
  //      sees every request, unrestricted.
  //   2. A role confined to a fixed subset of tables (PLANNING: Segment
  //      Master / Size Master only, see ROLE_TABLE_RESTRICTIONS) — sees
  //      only those tables, company-wide, and only requests that have
  //      reached its own stage (2026-12-30) plus the ones it raised.
  //   3. A CATEGORY_HEAD with a business division set — sees only THEIR OWN
  //      division's requests (every operation/requester in it, not just the
  //      ones currently pending at their stage), never another division's.
  //      This is the "segregated to their Category Head" behaviour.
  //   4. Everyone else (a pure requester, or a Category Head with no
  //      division tagged yet) — sees only requests they themselves raised.
  // `mine=true` always means literally "I raised these", regardless of tier,
  // so it's checked first.
  const isAdmin = String(req.user?.role) === 'ADMIN';
  const isMdmTagged = req.user?.businessDivision === 'MDM';
  const restrictedToTables = req.user ? roleTableRestriction(String(req.user.role)) : null;
  const isDivisionScopedCategoryHead = String(req.user?.role) === 'CATEGORY_HEAD' && !!req.user?.businessDivision;
  const canSeeEveryonesRequests = isAdmin || isMdmTagged;

  // A contribution request is always visible to the approver it's routed
  // to, whatever their tier — that pairing is independent of roles/divisions.
  const routedToMe = req.user
    ? { routedApproverEmail: { equals: req.user.email, mode: 'insensitive' as const } }
    : null;

  if (mine === 'true' && req.user) {
    andConditions.push({ requestedById: req.user.id });
  } else if (!canSeeEveryonesRequests && req.user) {
    let tierCondition: object;
    if (restrictedToTables) {
      const myStage = roleBoundApprovalStageKey(String(req.user.role));
      tierCondition = myStage
        ? { OR: [await reachedStageCondition(restrictedToTables, myStage), { requestedById: req.user.id }] }
        : { tableKey: { in: restrictedToTables } };
    } else if (isDivisionScopedCategoryHead) {
      // Own requests too: a Segment Master one may be routed to another division.
      tierCondition = { OR: [{ requesterBusinessDivision: req.user.businessDivision }, { requestedById: req.user.id }] };
    } else {
      tierCondition = { requestedById: req.user.id };
    }
    andConditions.push({ OR: [tierCondition, routedToMe!] });
  }
  // Still open and already past the date the requester asked for.
  if (overdue === 'true') {
    andConditions.push({ status: 'PENDING' }, { dueDate: { lt: new Date() } });
  }

  if (mineToApprove === 'true' && req.user) {
    const or: object[] = [];

    // ADMIN can approve at every stage (2026-11-23), so every open request
    // is "pending my action" for them.
    if (String(req.user.role) === 'ADMIN') {
      or.push({ status: 'PENDING', currentStageKey: { not: null } });
    }

    // CATEGORY_HEAD stage: only this approver's own division's requests.
    if (String(req.user.role) === 'CATEGORY_HEAD' && req.user.businessDivision) {
      or.push({ currentStageKey: 'CATEGORY_HEAD', requesterBusinessDivision: req.user.businessDivision });
    }
    // PLANNING stage (Segment Master / Size Master only): role alone,
    // company-wide — no division match required.
    if (String(req.user.role) === 'PLANNING') {
      or.push({ currentStageKey: 'PLANNING' });
    }
    // MDM stage: gated purely by the approver's own tag, not by which
    // division the request came from.
    if (req.user.businessDivision === 'MDM') {
      or.push({ currentStageKey: 'MDM' });
    }
    // Contribution approver stage: only requests routed to this exact person.
    or.push({ currentStageKey: CONT_APPROVER_STAGE, ...routedToMe! });

    // Explicit per-email grants remain an additional path, for any stage.
    const all = await getGrantsForEmail(req.user.email);
    const approverGrants = all.filter((g) => g.level !== 'SUB_DIVISION');
    const globalStageKeys = [...new Set(approverGrants.filter((g) => g.tableKey === ALL_TABLES).map((g) => g.level))];
    if (globalStageKeys.length > 0) or.push({ currentStageKey: { in: globalStageKeys } });
    const perTable = new Map<string, Set<string>>();
    for (const g of approverGrants) {
      if (g.tableKey === ALL_TABLES) continue;
      if (!perTable.has(g.tableKey)) perTable.set(g.tableKey, new Set());
      perTable.get(g.tableKey)!.add(g.level);
    }
    for (const [t, keys] of perTable) or.push({ tableKey: t, currentStageKey: { in: [...keys] } });

    // Nothing matched -> a condition that matches nothing, rather than
    // accidentally falling through to "no filter" (which would leak every
    // pending request to a requester-only user).
    andConditions.push({ status: 'PENDING' }, or.length > 0 ? { OR: or } : { id: '__none__' });
  }

  if (search) {
    andConditions.push({
      OR: [
        { rowLabel: { contains: search, mode: 'insensitive' as const } },
        { reason: { contains: search, mode: 'insensitive' as const } },
        { requestedByName: { contains: search, mode: 'insensitive' as const } },
        { requestedByEmail: { contains: search, mode: 'insensitive' as const } },
      ],
    });
  }
  const where = andConditions.length > 0 ? { AND: andConditions } : {};

  try {
    const [total, rows] = await withPrismaRetry(() =>
      prisma.$transaction([
        prisma.expenseChangeRequest.count({ where }),
        prisma.expenseChangeRequest.findMany({ where, orderBy: { [sortField]: dir }, skip, take: limitNum }),
      ])
    );
    return res.json({ data: rows, total, page: pageNum, limit: limitNum, totalPages: Math.ceil(total / limitNum) });
  } catch (error: any) {
    console.error('[ExpenseChangeRequest] list error:', error);
    return res.status(500).json({ success: false, error: error.message });
  }
}

/** GET /expense/change-requests/:id */
export async function getExpenseChangeRequestById(req: Request, res: Response) {
  const { id } = req.params;
  try {
    const row = await withPrismaRetry(() => prisma.expenseChangeRequest.findUnique({ where: { id } }));
    if (!row) return res.status(404).json({ success: false, error: 'Change request not found.' });
    return res.json({ success: true, data: row });
  } catch (error: any) {
    console.error(`[ExpenseChangeRequest] get error for "${id}":`, error);
    return res.status(500).json({ success: false, error: error.message });
  }
}

/**
 * POST /expense/change-requests/:id/act — act at whichever stage the request
 * currently sits at.
 *
 * Replaces the old fixed review (stage 1) / finalize (stage 2) pair: with a
 * chain of admin-configurable length there's no fixed "stage 2 is final" to
 * hang a separate endpoint off. Instead this looks at `currentStageKey`,
 * checks the caller against that specific stage, and on APPROVE either
 * advances to the next active stage or — if there isn't one — applies the
 * change. On REJECT the request always terminates, regardless of which stage
 * rejected it.
 *
 * An approving stage may also adjust the proposed values before passing the
 * request on (`changes` in the body — field -> new value, a subset of the
 * request's own proposed fields). The edit is folded into the request's
 * `changes` immediately, so every later stage — and the final apply — sees
 * the corrected values, and it's the CURRENT stage's edit; a DELETE request
 * has nothing to edit (there is no proposed value, only a row to remove) so
 * an edit there is rejected outright rather than silently ignored.
 */
export async function actOnExpenseChangeRequest(req: Request, res: Response) {
  const { id } = req.params;
  const { action, comment, changes: editedValues } = req.body as {
    action?: string;
    comment?: string;
    changes?: Record<string, any>;
  };

  if (!isReviewAction(action)) {
    return res.status(400).json({ success: false, error: "action must be 'APPROVE' or 'REJECT'." });
  }
  if (action === 'REJECT' && !comment?.trim()) {
    return res.status(400).json({ success: false, error: 'A comment is required when rejecting.' });
  }

  // Captured from inside the try block purely so the catch handler below can
  // still log an APPLY_FAILED event with the right context — a `const`
  // declared inside `try` is out of scope in `catch`. Everything inside the
  // try block itself uses the properly-narrowed locals (`existingRequest`,
  // `actingUser`, `entry`), never these.
  let logContext: { tableKey: string; rowId: string | null; operation: ExpenseChangeOperation; stageKey: string; stageLabel: string; actorId: number; actorName: string; actorEmail: string } | undefined;

  try {
    const existingRequest = await withPrismaRetry(() => prisma.expenseChangeRequest.findUnique({ where: { id } }));
    if (!existingRequest) return res.status(404).json({ success: false, error: 'Change request not found.' });
    if (existingRequest.status !== 'PENDING' || !existingRequest.currentStageKey) {
      return res.status(409).json({
        success: false,
        error: `This request is no longer pending approval (current status: ${existingRequest.status}).`,
      });
    }

    // The real gate — division-matched for CATEGORY_HEAD, MDM-tagged for
    // MDM, grant-based otherwise. Deliberately NOT `getExpenseAccess`'s
    // `approvableStageKeys`, which is a coarse "holds this stage for SOME
    // division" signal — a Category Head from a different division must
    // still be refused here. See canActOnExpenseRequestStage's doc comment.
    const canAct = await canActOnExpenseRequestStage(req.user!, {
      tableKey: existingRequest.tableKey,
      currentStageKey: existingRequest.currentStageKey,
      requesterBusinessDivision: existingRequest.requesterBusinessDivision,
      routedApproverEmail: existingRequest.routedApproverEmail,
    });
    if (!canAct) {
      const allStages = await getAllApprovalStages();
      const deniedStageLabel = allStages.find((s) => s.key === existingRequest.currentStageKey)?.label ?? existingRequest.currentStageKey;
      return res.status(403).json({
        success: false,
        error:
          existingRequest.currentStageKey === CONT_APPROVER_STAGE
            ? `Only ${existingRequest.routedApproverEmail ?? 'the paired approver'} can approve this contribution request right now.`
            : `Only the "${deniedStageLabel}" approver for this request's business division can act on it right now.`,
        code: 'NO_EXPENSE_ACCESS',
      });
    }

    // Fold in any edits this stage's approver made to the proposed values.
    // Only on APPROVE — an edit alongside a REJECT would never be seen by
    // anyone, so it's silently ignored rather than erroring.
    let effectiveChanges = existingRequest.changes as Record<string, { old: any; new: any }>;
    let editedFields: string[] | undefined;
    const contributionKind = kindFromRequestKind(existingRequest.requestKind);
    // Bulk add: the approver may remove rows or add rows (design option A,
    // 2026-11-24). They send the WHOLE new row list as `changes.__bulkRows`;
    // it is cleaned and checked exactly like a new bulk-add request.
    if (action === 'APPROVE' && existingRequest.requestKind === BULK_EDIT_KIND && editedValues && Array.isArray((editedValues as any).__bulkRows)) {
      // Bulk edit: the approver may change a proposed range or leave a segment
      // out (it then keeps its current range). Nothing else can be sent.
      const before = (((effectiveChanges as any).__bulkRows?.new ?? []) as Record<string, any>[]);
      const beforeKeys = new Set(before.map(segmentKey));
      const sent = new Map<string, Record<string, any>>();
      for (const raw of (editedValues as any).__bulkRows as any[]) {
        if (!raw || typeof raw !== 'object' || !beforeKeys.has(segmentKey(raw))) {
          return res.status(400).json({ success: false, error: 'Only the segments of this request can be changed here.' });
        }
        sent.set(segmentKey(raw), raw);
      }
      const next: Record<string, any>[] = [];
      const notes: string[] = [];
      for (const old of before) {
        const raw = sent.get(segmentKey(old));
        if (!raw) {
          notes.push(`${segmentName(old)}: left out`);
          continue;
        }
        const badRange = segmentRangeError(existingRequest.tableKey, { segment_type: segmentName(old), min: raw.min, max: raw.max });
        if (badRange) return res.status(400).json({ success: false, error: badRange });
        const row = { ...old, min: Number(raw.min), max: Number(raw.max) };
        if (row.min === old.old_min && row.max === old.old_max) {
          notes.push(`${segmentName(old)}: left out`);
          continue;
        }
        const diffs = [
          ...(row.min !== old.min ? [`Min ${old.min} → ${row.min}`] : []),
          ...(row.max !== old.max ? [`Max ${old.max} → ${row.max}`] : []),
        ];
        if (diffs.length) notes.push(`${segmentName(old)}: ${diffs.join(', ')}`);
        next.push(row);
      }
      if (next.length === 0) return res.status(400).json({ success: false, error: 'Every segment was left out — reject the request instead.' });
      if (notes.length > 0) {
        effectiveChanges = { __bulkRows: { old: null, new: next } } as any;
        editedFields = notes.length > 8 ? [`${notes.length} segments changed`] : notes;
      }
    } else if (action === 'APPROVE' && existingRequest.requestKind === BULK_DELETE_KIND && editedValues && Array.isArray((editedValues as any).__bulkRows)) {
      // Bulk delete: the approver may keep rows back (send the smaller list).
      const idCol = EXPENSE_TABLE_REGISTRY[existingRequest.tableKey].idColumn;
      const before = (((effectiveChanges as any).__bulkRows?.new ?? []) as Record<string, any>[]);
      const wanted = new Set(((editedValues as any).__bulkRows as any[]).map((r) => String(r?.[idCol])));
      const next = before.filter((r) => wanted.has(String(r[idCol])));
      if (next.length === 0) return res.status(400).json({ success: false, error: 'Every row was kept back — reject the request instead.' });
      const kept = before.length - next.length;
      if (kept > 0) {
        effectiveChanges = { __bulkRows: { old: null, new: next } } as any;
        editedFields = [`${kept} row${kept === 1 ? '' : 's'} kept (not deleted)`];
      }
    } else if (action === 'APPROVE' && existingRequest.requestKind === BULK_ADD_KIND && editedValues && Array.isArray((editedValues as any).__bulkRows)) {
      const config = EXPENSE_TABLE_REGISTRY[existingRequest.tableKey];
      const editableCols = config.columns.filter((c) => c.editable !== false);
      const keys = editableCols.map((c) => c.key);
      const required = config.requiredOnCreate ?? [];
      const before = (((effectiveChanges as any).__bulkRows?.new ?? []) as Record<string, any>[]);
      const beforeSigs = new Set(before.map((r) => expenseRowSignature(r, keys)));
      const seen = new Set<string>();
      const next: Record<string, any>[] = [];
      for (const [i, raw] of ((editedValues as any).__bulkRows as any[]).entries()) {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return res.status(400).json({ success: false, error: `Row ${i + 1} is not valid.` });
        const bad = Object.keys(raw).filter((k) => !keys.includes(k));
        if (bad.length) return res.status(400).json({ success: false, error: `Row ${i + 1}: these fields cannot be set: ${bad.join(', ')}` });
        const cleaned: Record<string, any> = {};
        for (const [k, v] of Object.entries(raw)) {
          if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) continue;
          cleaned[k] = typeof v === 'string' ? v.trim() : v;
        }
        const missing = required.filter((k) => cleaned[k] === undefined);
        if (missing.length) {
          const labels = missing.map((k) => editableCols.find((c) => c.key === k)?.label ?? k);
          return res.status(400).json({ success: false, error: `Row ${i + 1}: missing ${labels.join(', ')}` });
        }
        const long = tooLongError(editableCols, cleaned);
        if (long) return res.status(400).json({ success: false, error: `Row ${i + 1}: ${long}` });
        const badRange = segmentRangeError(existingRequest.tableKey, cleaned);
        if (badRange) return res.status(400).json({ success: false, error: badRange });
        const sig = expenseRowSignature(cleaned, config.uniqueKeys ?? keys);
        if (seen.has(sig)) continue;
        seen.add(sig);
        next.push(cleaned);
      }
      if (next.length === 0) {
        return res.status(400).json({ success: false, error: 'Every row was removed — reject the request instead.' });
      }
      if (next.length > MAX_BULK_ROWS) {
        return res.status(400).json({ success: false, error: `At most ${MAX_BULK_ROWS} rows per request.` });
      }
      // With a unique key, a row whose other values differ counts as changed
      // ("E: Max 500 → 555"), not as one removed plus one added.
      const matchKeys = config.uniqueKeys ?? keys;
      const beforeByKey = new Map(before.map((r) => [expenseRowSignature(r, matchKeys), r]));
      const nextByKey = new Set(next.map((r) => expenseRowSignature(r, matchKeys)));
      const removed = [...beforeByKey.keys()].filter((k) => !nextByKey.has(k)).length;
      const added = [...nextByKey].filter((k) => !beforeByKey.has(k)).length;
      const changedNotes: string[] = [];
      // Several major categories in one request → name it in the note too.
      const manyMcs = !!config.uniqueKeys && new Set(next.map((r) => r[matchKeys[0]])).size > 1;
      for (const r of next) {
        const old = beforeByKey.get(expenseRowSignature(r, matchKeys));
        if (!old || beforeSigs.has(expenseRowSignature(r, keys))) continue;
        const diffs = editableCols
          .filter((c) => String(old[c.key] ?? '') !== String(r[c.key] ?? ''))
          .map((c) => `${c.label} ${old[c.key] ?? '—'} → ${r[c.key] ?? '—'}`);
        changedNotes.push(`${manyMcs ? matchKeys.map((k) => r[k]).join(' ') : r[matchKeys[matchKeys.length - 1]]}: ${diffs.join(', ')}`);
      }
      if (removed > 0 || added > 0 || changedNotes.length > 0) {
        effectiveChanges = { __bulkRows: { old: null, new: next } } as any;
        editedFields = [
          ...(removed ? [`${removed} row${removed === 1 ? '' : 's'} removed`] : []),
          ...(added ? [`${added} row${added === 1 ? '' : 's'} added`] : []),
          ...(changedNotes.length > 8 ? [`${changedNotes.length} rows changed`] : changedNotes),
        ];
      }
    } else if (action === 'APPROVE' && editedValues && Object.keys(editedValues).length > 0) {
      if (contributionKind) {
        return res.status(400).json({
          success: false,
          error: 'A contribution % request is approved or rejected as a whole block — reject it with a comment to have the creator resubmit.',
        });
      }
      if (existingRequest.operation === 'DELETE') {
        return res.status(400).json({ success: false, error: "A deletion request has no proposed values to edit — approve or reject it as-is." });
      }
      if (existingRequest.requestKind === BULK_ADD_KIND || existingRequest.requestKind === BULK_EDIT_KIND) {
        return res.status(400).json({ success: false, error: 'To change a bulk request, send the full row list as changes.__bulkRows.' });
      }
      const config = EXPENSE_TABLE_REGISTRY[existingRequest.tableKey];
      const editableKeys = new Set(config.columns.filter((c) => c.editable !== false).map((c) => c.key));
      const invalidKeys = Object.keys(editedValues).filter((k) => !(k in effectiveChanges) || !editableKeys.has(k));
      if (invalidKeys.length > 0) {
        return res.status(400).json({
          success: false,
          error: `These fields aren't part of this request and can't be edited here: ${invalidKeys.join(', ')}`,
        });
      }

      const merged = { ...effectiveChanges };
      const badRange = segmentRangeError(
        existingRequest.tableKey,
        Object.fromEntries(Object.keys(merged).map((k) => [k, editedValues[k] ?? merged[k].new]))
      );
      if (badRange) return res.status(400).json({ success: false, error: badRange });
      const changed: string[] = [];
      for (const [key, value] of Object.entries(editedValues)) {
        const newValue = value ?? null;
        if (String(merged[key].new ?? '') === String(newValue ?? '')) continue; // no-op edit
        merged[key] = { ...merged[key], new: newValue };
        changed.push(key);
      }
      if (changed.length > 0) {
        effectiveChanges = merged;
        editedFields = changed;
      }
    }

    const allStages = await getAllApprovalStages();
    const currentStage = allStages.find((s) => s.key === existingRequest.currentStageKey);
    const stageLabel = currentStage?.label ?? existingRequest.currentStageKey;

    const actingUser = req.user!;
    const entry: ApprovalTrailEntry = {
      stageKey: existingRequest.currentStageKey,
      stageLabel,
      action,
      byId: actingUser.id,
      byName: actingUser.name,
      byEmail: actingUser.email,
      at: new Date().toISOString(),
      comment: comment?.trim() || null,
      ...(editedFields ? { editedFields } : {}),
    };
    const appendTrail = (extra?: ApprovalTrailEntry) => [
      ...(existingRequest.approvalTrail as unknown as ApprovalTrailEntry[]),
      entry,
      ...(extra ? [extra] : []),
    ];

    // From here on, any thrown error is attributable — the catch handler logs
    // APPLY_FAILED using exactly this context.
    logContext = {
      tableKey: existingRequest.tableKey,
      rowId: existingRequest.rowId,
      operation: existingRequest.operation,
      stageKey: entry.stageKey,
      stageLabel: entry.stageLabel,
      actorId: actingUser.id,
      actorName: actingUser.name,
      actorEmail: actingUser.email,
    };

    if (action === 'REJECT') {
      const updated = await withPrismaRetry(() =>
        prisma.$transaction(async (tx) => {
          const row = await tx.expenseChangeRequest.update({
            where: { id },
            data: { status: 'REJECTED', currentStageKey: null, approvalTrail: appendTrail() },
          });
          await logExpenseAuditEvent(
            {
              requestId: id,
              tableKey: existingRequest.tableKey,
              rowId: existingRequest.rowId,
              operation: existingRequest.operation,
              eventType: 'STAGE_REJECTED',
              stageKey: entry.stageKey,
              stageLabel: entry.stageLabel,
              actorId: actingUser.id,
              actorName: actingUser.name,
              actorEmail: actingUser.email,
              comment: entry.comment,
            },
            tx
          );
          return row;
        })
      );
      return res.json({ success: true, data: updated });
    }

    // APPROVE — advance to the next active stage, or apply if this was the last one.
    const nextStage = await getNextApprovalStage(existingRequest.currentStageKey, approvalChainKey(existingRequest));

    if (nextStage) {
      const updated = await withPrismaRetry(() =>
        prisma.$transaction(async (tx) => {
          const row = await tx.expenseChangeRequest.update({
            where: { id },
            data: { currentStageKey: nextStage.key, changes: effectiveChanges, approvalTrail: appendTrail() },
          });
          await logExpenseAuditEvent(
            {
              requestId: id,
              tableKey: existingRequest.tableKey,
              rowId: existingRequest.rowId,
              operation: existingRequest.operation,
              eventType: 'STAGE_APPROVED',
              stageKey: entry.stageKey,
              stageLabel: entry.stageLabel,
              actorId: actingUser.id,
              actorName: actingUser.name,
              actorEmail: actingUser.email,
              comment: entry.comment,
              details: editedFields ? { editedFields } : null,
            },
            tx
          );
          return row;
        })
      );
      return res.json({ success: true, data: updated });
    }

    // Last stage of the chain — re-verify nothing drifted since the request
    // was submitted, then apply for real (using this stage's edits, if any).
    // This is the ONLY branch that ever touches the real master row — every
    // branch above only ever updates the request's own bookkeeping — so an
    // APPLIED log entry existing is durable proof Supabase data actually
    // changed at that moment (see the AUTO_REJECTED/APPLY_FAILED events for
    // the two ways this branch can end WITHOUT a master-table write).
    const changes = effectiveChanges;
    const autoReject = async (systemComment: string) => {
      const systemEntry: ApprovalTrailEntry = {
        stageKey: 'SYSTEM',
        stageLabel: 'System',
        action: 'REJECT',
        byId: actingUser.id,
        byName: actingUser.name,
        byEmail: actingUser.email,
        at: new Date().toISOString(),
        comment: systemComment,
      };
      const rejected = await withPrismaRetry(() =>
        prisma.$transaction(async (tx) => {
          const row = await tx.expenseChangeRequest.update({
            where: { id },
            data: { status: 'REJECTED', currentStageKey: null, approvalTrail: appendTrail(systemEntry) },
          });
          await logExpenseAuditEvent(
            {
              requestId: id,
              tableKey: existingRequest.tableKey,
              rowId: existingRequest.rowId,
              operation: existingRequest.operation,
              eventType: 'AUTO_REJECTED',
              stageKey: entry.stageKey,
              stageLabel: entry.stageLabel,
              actorId: actingUser.id,
              actorName: actingUser.name,
              actorEmail: actingUser.email,
              comment: entry.comment,
              details: { reason: systemComment },
            },
            tx
          );
          return row;
        })
      );
      return res.status(409).json({ success: false, error: systemComment, data: rejected });
    };

    if (existingRequest.requestKind === BULK_EDIT_KIND) {
      // Bulk edit: all or nothing. Every range must still be what the
      // requester saw, and a new segment must still be missing.
      const items = ((changes as any).__bulkRows?.new ?? []) as Record<string, any>[];
      const edits = items.filter((i) => i.id);
      const adds = items.filter((i) => !i.id);
      const liveById = new Map((await fetchExpenseRowsByIds(existingRequest.tableKey, edits.map((i) => String(i.id)))).map((r) => [String(r.id), r]));
      const moved = edits.find((i) => {
        const live = liveById.get(String(i.id));
        return !live || segmentKey(live) !== segmentKey(i) || numOrNull(live.min) !== i.old_min || numOrNull(live.max) !== i.old_max;
      });
      const already = await findExistingExpenseRows(existingRequest.tableKey, adds, ['major_category', 'segment_type']);
      const clash = moved ?? adds.find((i) => already.has(segmentKey(i)));
      if (clash) {
        return autoReject(`${segmentName(clash)} changed since this request was submitted — automatically rejected, nothing was applied. Please send it again.`);
      }
      const approved = await withPrismaRetry(() =>
        prisma.$transaction(
          async (tx) => {
            for (const i of edits) {
              const values: Record<string, any> = {};
              if (i.min !== i.old_min) values.min = i.min;
              if (i.max !== i.old_max) values.max = i.max;
              await applyExpenseRowUpdate(existingRequest.tableKey, String(i.id), values, tx);
            }
            if (adds.length > 0) {
              await applyExpenseRowsBulkInsert(
                existingRequest.tableKey,
                adds.map(({ sub_division, major_category, segment_type, min, max }) => ({ sub_division, major_category, segment_type, min, max })),
                tx
              );
            }
            await logExpenseAuditEvent(
              {
                requestId: id,
                tableKey: existingRequest.tableKey,
                rowId: null,
                operation: 'UPDATE',
                eventType: 'APPLIED',
                stageKey: entry.stageKey,
                stageLabel: entry.stageLabel,
                actorId: actingUser.id,
                actorName: actingUser.name,
                actorEmail: actingUser.email,
                comment: entry.comment,
                details: { requestKind: BULK_EDIT_KIND, updated: edits.length, inserted: adds.length, rows: items },
              },
              tx
            );
            return tx.expenseChangeRequest.update({
              where: { id },
              data: { status: 'APPROVED', currentStageKey: null, changes: effectiveChanges, approvalTrail: appendTrail() },
            });
          },
          { timeout: 120_000, maxWait: 20_000 }
        )
      );
      return res.json({ success: true, data: approved });
    }

    if (existingRequest.requestKind === BULK_DELETE_KIND) {
      // Bulk delete: remove whichever of the rows still exist, in one go.
      const config = EXPENSE_TABLE_REGISTRY[existingRequest.tableKey];
      const idCol = config.idColumn;
      const snap = ((changes as any).__bulkRows?.new ?? []) as Record<string, any>[];
      const ids = snap.map((r) => String(r[idCol])).filter((x) => x && x !== 'undefined');
      const stillThere = await fetchExpenseRowsByIds(existingRequest.tableKey, ids);
      if (stillThere.length === 0) return autoReject('Every row in this bulk delete is already gone — nothing left to remove.');
      const liveIds = stillThere.map((r) => String(r[idCol]));
      const approved = await withPrismaRetry(() =>
        prisma.$transaction(
          async (tx) => {
            const deleted = await applyExpenseRowsBulkDelete(existingRequest.tableKey, liveIds, tx);
            await logExpenseAuditEvent(
              {
                requestId: id,
                tableKey: existingRequest.tableKey,
                rowId: null,
                operation: 'DELETE',
                eventType: 'APPLIED',
                stageKey: entry.stageKey,
                stageLabel: entry.stageLabel,
                actorId: actingUser.id,
                actorName: actingUser.name,
                actorEmail: actingUser.email,
                comment: entry.comment,
                details: { requestKind: BULK_DELETE_KIND, deleted, alreadyGone: ids.length - liveIds.length },
              },
              tx
            );
            return tx.expenseChangeRequest.update({
              where: { id },
              data: { status: 'APPROVED', currentStageKey: null, approvalTrail: appendTrail() },
            });
          },
          { timeout: 120_000, maxWait: 20_000 }
        )
      );
      return res.json({ success: true, data: approved });
    }

    if (existingRequest.requestKind === BULK_ADD_KIND) {
      // Bulk add: skip rows that appeared in the table meanwhile, insert the
      // rest in one transaction (multi-row INSERTs).
      const config = EXPENSE_TABLE_REGISTRY[existingRequest.tableKey];
      const matchKeys = config.uniqueKeys ?? config.columns.filter((c) => c.editable !== false).map((c) => c.key);
      const bulkRows = ((changes as any).__bulkRows?.new ?? []) as Record<string, any>[];
      const already = await findExistingExpenseRows(existingRequest.tableKey, bulkRows, matchKeys);
      const toInsert = bulkRows.filter((r) => !already.has(expenseRowSignature(r, matchKeys)));
      if (toInsert.length === 0) return autoReject('Every row in this bulk add already exists in the table — nothing left to add.');
      const approved = await withPrismaRetry(() =>
        prisma.$transaction(
          async (tx) => {
            const inserted = await applyExpenseRowsBulkInsert(existingRequest.tableKey, toInsert, tx);
            await logExpenseAuditEvent(
              {
                requestId: id,
                tableKey: existingRequest.tableKey,
                rowId: null,
                operation: 'CREATE',
                eventType: 'APPLIED',
                stageKey: entry.stageKey,
                stageLabel: entry.stageLabel,
                actorId: actingUser.id,
                actorName: actingUser.name,
                actorEmail: actingUser.email,
                comment: entry.comment,
                details: { requestKind: BULK_ADD_KIND, inserted, skippedExisting: bulkRows.length - toInsert.length },
              },
              tx
            );
            return tx.expenseChangeRequest.update({
              where: { id },
              data: { status: 'APPROVED', currentStageKey: null, approvalTrail: appendTrail() },
            });
          },
          { timeout: 120_000, maxWait: 20_000 }
        )
      );
      return res.json({ success: true, data: approved });
    }

    if (contributionKind) {
      // Contribution block: re-check every value's live % still equals the
      // request's `old` (another block request may have landed), then write
      // them all in one transaction.
      const { majorCategory, attributeName } = fromBlockKey(existingRequest.blockKey ?? '');
      const blockChanges = changes as unknown as BlockDiff;
      const drifted = await findContributionDrift(majorCategory, attributeName, contributionKind, blockChanges);
      if (drifted) {
        return autoReject(
          `"${drifted}" changed (or no longer exists) since this request was submitted — automatically rejected. Resubmit the block.`
        );
      }
      const approved = await withPrismaRetry(() =>
        prisma.$transaction(async (tx) => {
          const updatedRows = await applyContributionChanges(tx, majorCategory, attributeName, contributionKind, blockChanges);
          await logExpenseAuditEvent(
            {
              requestId: id,
              tableKey: existingRequest.tableKey,
              rowId: null,
              operation: existingRequest.operation,
              eventType: 'APPLIED',
              stageKey: entry.stageKey,
              stageLabel: entry.stageLabel,
              actorId: actingUser.id,
              actorName: actingUser.name,
              actorEmail: actingUser.email,
              comment: entry.comment,
              details: { requestKind: existingRequest.requestKind, blockKey: existingRequest.blockKey, changes: blockChanges, updatedRows },
            },
            tx
          );
          return tx.expenseChangeRequest.update({
            where: { id },
            data: { status: 'APPROVED', currentStageKey: null, approvalTrail: appendTrail() },
          });
        })
      );
      return res.json({ success: true, data: approved });
    }

    if (existingRequest.operation === 'CREATE') {
      const values: Record<string, any> = {};
      for (const key of Object.keys(changes)) values[key] = changes[key].new;

      let newRowId = '';
      const approved = await withPrismaRetry(() =>
        prisma.$transaction(async (tx) => {
          newRowId = await applyExpenseRowInsert(existingRequest.tableKey, values, tx);
          await logExpenseAuditEvent(
            {
              requestId: id,
              tableKey: existingRequest.tableKey,
              rowId: newRowId,
              operation: 'CREATE',
              eventType: 'APPLIED',
              stageKey: entry.stageKey,
              stageLabel: entry.stageLabel,
              actorId: actingUser.id,
              actorName: actingUser.name,
              actorEmail: actingUser.email,
              comment: entry.comment,
              details: { values },
            },
            tx
          );
          return tx.expenseChangeRequest.update({
            where: { id },
            data: {
              status: 'APPROVED',
              currentStageKey: null,
              appliedRowId: newRowId,
              changes: effectiveChanges,
              approvalTrail: appendTrail(),
            },
          });
        })
      );
      return res.json({ success: true, data: approved });
    }

    const liveRow = existingRequest.rowId ? await fetchExpenseRowById(existingRequest.tableKey, existingRequest.rowId) : null;

    if (existingRequest.operation === 'DELETE') {
      // Only existence is re-checked: the snapshot deliberately covers every
      // column (timestamps included), so a field-level drift check here would
      // reject on noise.
      if (!liveRow) return autoReject('Row has already been deleted — nothing left to remove.');
    } else {
      const conflictField = liveRow
        ? Object.keys(changes).find((key) => String(liveRow[key] ?? null) !== String(changes[key].old))
        : undefined;

      if (!liveRow) return autoReject('Row no longer exists — automatically rejected.');
      if (conflictField) {
        return autoReject(
          `Row changed since this request was submitted (field "${conflictField}") — automatically rejected.`
        );
      }
    }

    const approved = await withPrismaRetry(() =>
      prisma.$transaction(async (tx) => {
        let appliedDetails: Record<string, any>;
        if (existingRequest.operation === 'DELETE') {
          await applyExpenseRowDelete(existingRequest.tableKey, existingRequest.rowId!, tx);
          appliedDetails = { deletedSnapshot: changes };
        } else {
          const newValues: Record<string, any> = {};
          for (const key of Object.keys(changes)) newValues[key] = changes[key].new;
          await applyExpenseRowUpdate(existingRequest.tableKey, existingRequest.rowId!, newValues, tx);
          appliedDetails = { values: newValues };
        }
        await logExpenseAuditEvent(
          {
            requestId: id,
            tableKey: existingRequest.tableKey,
            rowId: existingRequest.rowId,
            operation: existingRequest.operation,
            eventType: 'APPLIED',
            stageKey: entry.stageKey,
            stageLabel: entry.stageLabel,
            actorId: actingUser.id,
            actorName: actingUser.name,
            actorEmail: actingUser.email,
            comment: entry.comment,
            details: appliedDetails,
          },
          tx
        );
        return tx.expenseChangeRequest.update({
          where: { id },
          data: { status: 'APPROVED', currentStageKey: null, changes: effectiveChanges, approvalTrail: appendTrail() },
        });
      })
    );

    return res.json({ success: true, data: approved });
  } catch (error: any) {
    console.error(`[ExpenseChangeRequest] act error for "${id}":`, error);

    // Best-effort, OUTSIDE any transaction (the one that failed has already
    // rolled back, so the master row is untouched — this just records that
    // an apply attempt was made and did not succeed). Only logged once we
    // know enough about the request to attribute it — `logContext` is set
    // right before the first place this function could touch the master
    // table, so an earlier error (validation, access denied, ...) has
    // nothing meaningful to log, same as before this logging existed.
    if (logContext) {
      await logExpenseAuditEventBestEffort({
        requestId: id,
        ...logContext,
        eventType: 'APPLY_FAILED',
        details: { error: error.message },
      });
    }

    // The request is deliberately left exactly where it was — at its current
    // stage — so it can be retried once whatever blocked the write (a unique
    // clash, a FK, the DB being down) is sorted out. A failed apply must
    // never read as an approved change.
    return res.status(500).json({
      success: false,
      error: `Could not process this action: ${error.message}. The request is unchanged — try again.`,
    });
  }
}
