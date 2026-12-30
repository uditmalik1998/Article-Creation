/**
 * Expense Data routes — outside the ADMIN-only /api/admin mount so the
 * sub-division editors and approval-chain users who drive the change-request
 * workflow can reach them too.
 *
 * Read access stays role-based (plus anyone holding a grant). Raising an
 * add / edit / delete is gated per-email by `expense_access_grants`
 * (services/expenseAccessService.ts); each stage of the approval chain is
 * gated inside the controller, which is the first place the request's
 * current stage and table key are both known. ADMIN bypasses all of it.
 */

import { Router } from 'express';
import * as adminController from '../controllers/adminController';
import * as expenseChangeRequestController from '../controllers/expenseChangeRequestController';
import * as expenseAccessController from '../controllers/expenseAccessController';
import * as gridContributionController from '../controllers/gridContributionController';
import * as fgFabricMappingController from '../controllers/fgFabricMappingController';
import { requireExpenseView, requireExpenseOperation, requireUnrestrictedTables } from '../middleware/expenseAccess';
import { asyncHandler } from '../middleware/asyncHandler';

const h = asyncHandler;
const router = Router();

// What the caller themselves may do — drives which buttons the UI renders.
router.get('/my-access', h(expenseAccessController.getMyExpenseAccess));

// Read-only approval chain for every viewer — the change-request popup needs
// it to draw the path and know the last stage. (The /api/admin copy is
// ADMIN-only, which left non-admin approvers with an empty chain.)
router.get('/approval-stages', h(requireExpenseView), h(expenseAccessController.getExpenseApprovalStages));

// Row count / last change / pending requests per table — Expense Data landing page.
router.get('/table-stats', h(requireExpenseView), h(adminController.getExpenseTableStats));

router.get('/table/:tableKey/pending-rows', h(requireExpenseView), h(adminController.getExpenseTablePendingRows));

// Every row with column = value (e.g. one major category's whole attribute
// grid) — source for "Copy major category" bulk add.
router.get('/table/:tableKey/rows-by', h(requireExpenseView), h(adminController.getExpenseRowsByColumn));

router.get('/table/:tableKey', h(requireExpenseView), h(adminController.getExpenseTableData));

// Distinct existing values for one column — powers the add/edit form's
// dropdowns (e.g. Attribute Name, Sub Division / Major Category / Segment
// Type) instead of free-typing something that has to match an existing
// taxonomy exactly.
router.get(
  '/table/:tableKey/column/:column/options',
  h(requireExpenseView),
  h(adminController.getExpenseColumnOptions)
);

// A fromColumn -> toColumn value lookup, for auto-filling one field from
// another on the add/edit form (e.g. Size Master: Major Category -> Sub
// Division) where the relationship is really 1:1 in the data.
router.get(
  '/table/:tableKey/column/:fromColumn/mapped-to/:toColumn',
  h(requireExpenseView),
  h(adminController.getExpenseColumnMapping)
);

// ORDER MATTERS: /table/:tableKey/add-requests must be registered before
// /table/:tableKey/:rowId/... so "add-requests" isn't read as a rowId.
router.post(
  '/table/:tableKey/add-requests',
  h(requireExpenseOperation('create')),
  h(expenseChangeRequestController.createExpenseAddRequest)
);
router.post(
  '/table/:tableKey/bulk-delete-requests',
  h(requireExpenseOperation('delete')),
  h(expenseChangeRequestController.createExpenseBulkDeleteRequest)
);
router.post(
  '/table/:tableKey/bulk-add-requests',
  h(requireExpenseOperation('create')),
  h(expenseChangeRequestController.createExpenseBulkAddRequest)
);
router.post(
  '/table/:tableKey/bulk-edit-requests',
  h(requireExpenseOperation('update')),
  h(expenseChangeRequestController.createExpenseBulkEditRequest)
);
router.post(
  '/table/:tableKey/:rowId/change-requests',
  h(requireExpenseOperation('update')),
  h(expenseChangeRequestController.createExpenseChangeRequest)
);
router.post(
  '/table/:tableKey/:rowId/delete-requests',
  h(requireExpenseOperation('delete')),
  h(expenseChangeRequestController.createExpenseDeleteRequest)
);

// ORDER MATTERS: /change-requests must come before /change-requests/:id would interfere
router.get('/change-requests', h(requireExpenseView), h(expenseChangeRequestController.getExpenseChangeRequests));
router.get('/change-requests/:id', h(requireExpenseView), h(expenseChangeRequestController.getExpenseChangeRequestById));
// One endpoint for every stage of the chain — which stage a request is
// waiting on, and whether the caller may act on it, are resolved inside the
// controller (the chain's length is admin-configurable, so there's no fixed
// "stage 2" to hang a separate route off).
router.post('/change-requests/:id/act', h(expenseChangeRequestController.actOnExpenseChangeRequest));

// Major Category Grid contribution % (Bgt Cont% / Pd Cont%). Who may fill
// which column for which division is checked inside the controller against
// grid_contribution_assignments; approving goes through /change-requests/:id/act.
router.get('/grid-contribution/my-scope', h(gridContributionController.getMyContributionScope));
router.get('/grid-contribution/assignments', h(requireExpenseView), h(gridContributionController.getContributionAssignments));
router.get('/grid-contribution/attributes', h(requireExpenseView), h(gridContributionController.getContributionAttributes));
router.get('/grid-contribution/block', h(requireExpenseView), h(gridContributionController.getContributionBlock));
router.get('/grid-contribution/template', h(gridContributionController.downloadContributionTemplate));
router.post('/grid-contribution/requests', h(gridContributionController.createContributionRequest));
router.post('/grid-contribution/bulk-requests', h(gridContributionController.createContributionBulkRequests));

// FG -> Fabric mapping (read-only): same audience as Expense Data.
router.get('/fg-fabric-mapping', h(requireExpenseView), h(requireUnrestrictedTables), h(fgFabricMappingController.listFgFabricMapping));
router.get('/fg-fabric-mapping/export', h(requireExpenseView), h(requireUnrestrictedTables), h(fgFabricMappingController.exportFgFabricMapping));

export default router;
