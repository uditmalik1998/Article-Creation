/**
 * Admin Routes - Complete Hierarchy Management
 */

import { Router, Request, Response, NextFunction } from 'express';
import * as adminController from '../controllers/adminController';
import * as expenseAccessController from '../controllers/expenseAccessController';
import * as setMcMasterController from '../controllers/setMcMasterController';
import * as weaveWiseMcController from '../controllers/weaveWiseMcController';
import * as hoWarehouseController from '../controllers/hoWarehouseController';
import * as gmSizeMasterController from '../controllers/gmSizeMasterController';
import * as expenseAuditLogController from '../controllers/expenseAuditLogController';
import { hierarchyService } from '../services/hierarchyService';
import { asyncHandler } from '../middleware/asyncHandler';
import multer from 'multer';

// Memory storage multer instance for Excel uploads (max 50 MB)
const excelUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (
      file.mimetype === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' ||
      file.mimetype === 'application/vnd.ms-excel' ||
      file.originalname.endsWith('.xlsx') ||
      file.originalname.endsWith('.xls')
    ) {
      cb(null, true);
    } else {
      cb(new Error('Only Excel files (.xlsx / .xls) are allowed'));
    }
  },
});

const h = asyncHandler;

const router = Router();

// Invalidate hierarchy cache after any mutating call on hierarchy endpoints
const invalidateHierarchyCache = (_req: Request, res: Response, next: NextFunction) => {
  const orig = res.json.bind(res);
  res.json = (body: any) => {
    if (res.statusCode < 400) {
      hierarchyService.invalidate();
      adminController.clearAllHierarchyCaches();
    }
    return orig(body);
  };
  next();
};
const mut = invalidateHierarchyCache;

// ═══════════════════════════════════════════════════════
// DASHBOARD
// ═══════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════
// ANALYTICS (EXPENSES & IMAGE USAGE)
// ═══════════════════════════════════════════════════════
router.get('/analytics/expenses', h(adminController.getExpenseAnalytics));
router.get('/analytics/expenses/detailed', h(adminController.getDetailedExpenses));
router.get('/analytics/image-usage', h(adminController.getImageUsageAnalytics));

// ═══════════════════════════════════════════════════════
// DEPARTMENTS
// ═══════════════════════════════════════════════════════
router.get('/departments', h(adminController.getAllDepartments));
router.get('/departments/:id', h(adminController.getDepartmentById));
router.post('/departments', mut, h(adminController.createDepartment));
router.put('/departments/:id', mut, h(adminController.updateDepartment));
router.delete('/departments/:id', mut, h(adminController.deleteDepartment));

// ═══════════════════════════════════════════════════════
// SUB-DEPARTMENTS
// ═══════════════════════════════════════════════════════
router.get('/sub-departments', h(adminController.getAllSubDepartments));
router.get('/sub-departments/:id', h(adminController.getSubDepartmentById));
router.post('/sub-departments', mut, h(adminController.createSubDepartment));
router.put('/sub-departments/:id', mut, h(adminController.updateSubDepartment));
router.delete('/sub-departments/:id', mut, h(adminController.deleteSubDepartment));

// ═══════════════════════════════════════════════════════
// CATEGORIES
// ═══════════════════════════════════════════════════════
router.get('/categories', h(adminController.getAllCategories));
router.post('/categories', mut, h(adminController.createCategory));
router.put('/categories/:id', mut, h(adminController.updateCategory));
router.delete('/categories/:id', mut, h(adminController.deleteCategory));
router.put('/categories/:id/attributes', mut, h(adminController.updateCategoryAttributes));
router.put('/categories/:categoryId/attributes/:attributeId', mut, h(adminController.updateCategoryAttributeMapping));
router.delete('/categories/:categoryId/attributes/:attributeId', mut, h(adminController.removeAttributeFromCategory));

// ═══════════════════════════════════════════════════════
// MASTER ATTRIBUTES
// ═══════════════════════════════════════════════════════
router.get('/attributes', h(adminController.getAllMasterAttributes));
router.post('/attributes', mut, h(adminController.createMasterAttribute));
router.put('/attributes/:id', mut, h(adminController.updateMasterAttribute));
router.delete('/attributes/:id', mut, h(adminController.deleteMasterAttribute));

// ═══════════════════════════════════════════════════════
// HIERARCHY
// ═══════════════════════════════════════════════════════
router.get('/hierarchy/tree', h(adminController.getHierarchyTree));
router.get('/hierarchy/tree/lightweight', h(adminController.getHierarchyTreeLightweight));
router.post('/hierarchy/tree/cache/clear', h(adminController.invalidateHierarchyCache));

// ═══════════════════════════════════════════════════════
// GM SUB-DIVISIONS
// ═══════════════════════════════════════════════════════
router.get('/fg-sub-divisions', h(adminController.getFGSubDivisions));
router.get('/gm-sub-divisions', h(adminController.getGMSubDivisions));
router.get('/fabric-sub-divisions', h(adminController.getFabricSubDivisions));

// ═══════════════════════════════════════════════════════
// USERS (ADMIN ONLY)
// ═══════════════════════════════════════════════════════
router.get('/users', h(adminController.getAllUsers));
router.post('/users', h(adminController.createUser));
router.put('/users/:id', h(adminController.updateUser));
router.delete('/users/:id', h(adminController.deactivateUser));

// ═══════════════════════════════════════════════════════
// EXTRACTIONS (ADMIN ONLY)
// ═══════════════════════════════════════════════════════
router.get('/extractions', h(adminController.getAllExtractions));

// ═══════════════════════════════════════════════════════
// SRM SYNC (ADMIN)
// ═══════════════════════════════════════════════════════
router.get('/srm/status', h(adminController.getSrmSyncStatus));
router.post('/srm/sync', h(adminController.triggerSrmSync));
router.post('/srm/enrich', h(adminController.triggerSrmEnrichment));
router.post('/srm/sync-by-ref', h(adminController.syncSrmByRef));

// ═══════════════════════════════════════════════════════
// SRM FAILED EXTRACTIONS (ADMIN)
// ═══════════════════════════════════════════════════════
// ORDER MATTERS: retry-all must come before :id/retry so Express
// doesn't treat "retry-all" as a record id.
router.get('/srm/failed-extractions',                  h(adminController.getSrmFailedExtractions));
router.post('/srm/failed-extractions/retry-all',       h(adminController.retrySrmFailedAll));
router.post('/srm/failed-extractions/:id/retry',       h(adminController.retrySrmFailedRecord));

// ═══════════════════════════════════════════════════════
// VENDOR MASTER SYNC (ADMIN)
// ═══════════════════════════════════════════════════════
router.get('/vendor-master/status', h(adminController.getVendorMasterSyncStatus));
router.post('/vendor-master/sync', h(adminController.triggerVendorMasterSync));
router.get('/snowflake-sync/status', h(adminController.getSnowflakeFlatSyncStatus));
router.post('/snowflake-sync/sync', h(adminController.triggerSnowflakeFlatSync));

// ═══════════════════════════════════════════════════════
// MAJ-CAT GRID (ADMIN)
// ═══════════════════════════════════════════════════════
router.get('/majcat-grid/status', h(adminController.getMajCatGridStatus));
router.get('/majcat-grid/values', h(adminController.getMajCatGridValues));
router.get('/majcat-grid/template', h(adminController.downloadMajCatGridTemplate));
router.get('/majcat-grid/download', h(adminController.downloadMajCatGridData));
router.post('/majcat-grid/upload', excelUpload.single('file'), h(adminController.uploadMajCatGrid));
router.get('/majcat-grid/upload-status/:jobId', h(adminController.getMajCatGridUploadStatus));

// ═══════════════════════════════════════════════════════
// MANDATORY GRID (ADMIN)
// ═══════════════════════════════════════════════════════
router.get('/mandatory-grid/status', h(adminController.getMandatoryGridStatus));
router.get('/mandatory-grid/values', h(adminController.getMandatoryGridValues));
router.get('/mandatory-grid/template', h(adminController.downloadMandatoryGridTemplate));
router.get('/mandatory-grid/download', h(adminController.downloadMandatoryGridData));
router.post('/mandatory-grid/upload', excelUpload.single('file'), h(adminController.uploadMandatoryGrid));

// ═══════════════════════════════════════════════════════
// GM MAJOR CATEGORY DETAILS (ADMIN) — gm_major_category_details
// ═══════════════════════════════════════════════════════
router.get('/gm-mct/status', h(adminController.getGMMajCatDetailsStatus));
router.get('/gm-mct/template', h(adminController.downloadGMMajCatDetailsTemplate));
router.get('/gm-mct/download', h(adminController.downloadGMMajCatDetailsData));
router.post('/gm-mct/upload', excelUpload.single('file'), h(adminController.uploadGMMajCatDetails));
router.get('/gm-mct/upload-status/:jobId', h(adminController.getGMMajCatDetailsUploadStatus));

// ═══════════════════════════════════════════════════════
// GM MAJOR CATEGORY GRID (ADMIN) — gm_major_category_grid_values
// ═══════════════════════════════════════════════════════
router.get('/gm-grid/status', h(adminController.getGMGridStatus));
router.get('/gm-grid/template', h(adminController.downloadGMGridTemplate));
router.get('/gm-grid/download', h(adminController.downloadGMGridData));
router.post('/gm-grid/upload', excelUpload.single('file'), h(adminController.uploadGMGrid));
router.get('/gm-grid/upload-status/:jobId', h(adminController.getGMGridUploadStatus));

// ═══════════════════════════════════════════════════════
// SIZE MASTER (ADMIN) — maj_cat_sizes
// ═══════════════════════════════════════════════════════
router.get('/size-master/status', h(adminController.getSizeMasterStatus));
router.get('/size-master/template', h(adminController.downloadSizeMasterTemplate));
router.get('/size-master/download', h(adminController.downloadSizeMasterData));
router.post('/size-master/upload', excelUpload.single('file'), h(adminController.uploadSizeMaster));

// ═══════════════════════════════════════════════════════
// SET MC MASTER (ADMIN) — set_mc_master (SAP S- MCs of set articles)
// ═══════════════════════════════════════════════════════
router.get('/set-mc-master/status', h(setMcMasterController.getSetMcMasterStatus));
router.get('/set-mc-master/template', h(setMcMasterController.downloadSetMcMasterTemplate));
router.get('/set-mc-master/download', h(setMcMasterController.downloadSetMcMasterData));
router.post('/set-mc-master/upload', excelUpload.single('file'), h(setMcMasterController.uploadSetMcMaster));

// ═══════════════════════════════════════════════════════
// WEAVE WISE MC (ADMIN) — reference photos per major category x weave x MVGR-2
// ═══════════════════════════════════════════════════════
// Up to 10 images (20 MB each) per request; the page sends big selections 5 at a time.
const weaveWiseImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 10 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error(`Only image files are allowed (${file.originalname} is ${file.mimetype}).`));
  },
});
router.get('/weave-wise-mc/status', h(weaveWiseMcController.getStatus));
router.get('/weave-wise-mc/masters', h(weaveWiseMcController.getMasters));
router.post('/weave-wise-mc/masters/upload', excelUpload.single('file'), h(weaveWiseMcController.uploadMasters));
router.get('/weave-wise-mc/major-categories', h(weaveWiseMcController.getMajorCategories));
router.get('/weave-wise-mc/folder-counts', h(weaveWiseMcController.getFolderCounts));
router.get('/weave-wise-mc/images', h(weaveWiseMcController.getImages));
router.post('/weave-wise-mc/images', weaveWiseImageUpload.array('images', 10), h(weaveWiseMcController.uploadImages));
router.delete('/weave-wise-mc/images/:id', h(weaveWiseMcController.deleteImage));

// ═══════════════════════════════════════════════════════
// HO WAREHOUSE (ADMIN) — photos to R2 articlecreation/V2-PULSE-<TYPE>/ (2026-12-21)
// ═══════════════════════════════════════════════════════
// 10 MB per photo, up to 10 per request; the page sends big folders 5 at a time.
const hoWarehouseUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 10 },
  fileFilter: (_req, file, cb) => {
    if (file.mimetype.startsWith('image/')) cb(null, true);
    else cb(new Error(`Only image files are allowed (${file.originalname} is ${file.mimetype}).`));
  },
});
router.post('/ho-warehouse/check', h(hoWarehouseController.checkNames));
router.post('/ho-warehouse/upload', hoWarehouseUpload.array('images', 10), h(hoWarehouseController.uploadImages));

router.get('/gm-size-master/status',   h(gmSizeMasterController.getGmSizeMasterStatus));
router.get('/gm-size-master/template', h(gmSizeMasterController.downloadGmSizeMasterTemplate));
router.get('/gm-size-master/download', h(gmSizeMasterController.downloadGmSizeMasterData));
router.post('/gm-size-master/upload',  excelUpload.single('file'), h(gmSizeMasterController.uploadGmSizeMaster));
router.get('/gm-size-master/sizes',    h(gmSizeMasterController.getGmSizes));

// ═══════════════════════════════════════════════════════
// COLOR MASTER (ADMIN) — color_master
// ═══════════════════════════════════════════════════════
router.get('/color-master/status', h(adminController.getColorMasterStatus));
router.get('/color-master/template', h(adminController.downloadColorMasterTemplate));
router.get('/color-master/download', h(adminController.downloadColorMasterData));
router.post('/color-master/upload', excelUpload.single('file'), h(adminController.uploadColorMaster));

// ═══════════════════════════════════════════════════════
// SEGMENT MASTER (ADMIN) — maj_cat_segment
// ═══════════════════════════════════════════════════════
router.get('/segment-master/status', h(adminController.getSegmentMasterStatus));
router.get('/segment-master/template', h(adminController.downloadSegmentMasterTemplate));
router.get('/segment-master/export', h(adminController.exportSegmentMaster));
router.post('/segment-master/upload', excelUpload.single('file'), h(adminController.uploadSegmentMaster));
router.get('/fabric-main-mvgr-mapping/status', h(adminController.getFabricMainMvgrMappingStatus));
router.get('/fabric-main-mvgr-mapping/template', h(adminController.downloadFabricMainMvgrMappingTemplate));
router.get('/fabric-main-mvgr-mapping/export', h(adminController.exportFabricMainMvgrMapping));
router.post('/fabric-main-mvgr-mapping/upload', excelUpload.single('file'), h(adminController.uploadFabricMainMvgrMapping));

// ═══════════════════════════════════════════════════════
// BASIC ACCESSORIES (ADMIN) — basic_trim_cost_master + basic_trim_cost_component
// ═══════════════════════════════════════════════════════
router.get('/basic-accessories/status', h(adminController.getBasicAccessoriesStatus));
router.get('/basic-accessories/template', h(adminController.downloadBasicAccessoriesTemplate));
router.get('/basic-accessories/export', h(adminController.exportBasicAccessories));
router.post('/basic-accessories/upload', excelUpload.single('file'), h(adminController.uploadBasicAccessories));

// ═══════════════════════════════════════════════════════
// CMP COST MASTER (ADMIN) — rough_cmp_cost_master
// ═══════════════════════════════════════════════════════
router.get('/cmp-cost-master/status', h(adminController.getCmpCostMasterStatus));
router.get('/cmp-cost-master/template', h(adminController.downloadCmpCostMasterTemplate));
router.get('/cmp-cost-master/export', h(adminController.exportCmpCostMaster));
router.post('/cmp-cost-master/upload', excelUpload.single('file'), h(adminController.uploadCmpCostMaster));

// ═══════════════════════════════════════════════════════
// BASIC TRIM MASTER (basic_trim_master)
// ═══════════════════════════════════════════════════════
router.get('/basic-trim-master/status', h(adminController.getBasicTrimMasterStatus));
router.get('/basic-trim-master/template', h(adminController.downloadBasicTrimMasterTemplate));
router.get('/basic-trim-master/export', h(adminController.exportBasicTrimMaster));
router.post('/basic-trim-master/upload', excelUpload.single('file'), h(adminController.uploadBasicTrimMaster));

// ═══════════════════════════════════════════════════════
// GRID VALUES EDITOR (ADMIN) — maj_cat_grid_values
// Group → Attribute → Major Category browser + per-value add/delete.
// POST used for mutations to avoid the Express 5 DELETE registration quirk.
// ═══════════════════════════════════════════════════════
router.get('/grid-values/attributes', h(adminController.getGridValueAttributes));
router.get('/grid-values/categories', h(adminController.getGridValueCategories));
router.get('/grid-values/values', h(adminController.getGridValues));
router.get('/grid-values/audit', h(adminController.getGridValueAudit));
router.post('/grid-values/add', h(adminController.addGridValue));
router.post('/grid-values/delete', h(adminController.deleteGridValue));

// Status dashboard — generic-article counts by status, grouped division → sub-division
router.get('/status-dashboard', h(adminController.getStatusDashboard));


// Size Master editor (maj_cat_sizes) — browse per major category, add/remove with audit
router.get('/size-master/categories', h(adminController.getSizeMasterCategories));
router.get('/size-master/sizes', h(adminController.getSizeMasterSizes));
router.get('/size-master/audit', h(adminController.getSizeMasterAudit));
router.post('/size-master/add', h(adminController.addSizeMasterSize));
router.post('/size-master/delete', h(adminController.deleteSizeMasterSize));

// ═══════════════════════════════════════════════════════
// MODIFY LOGS (ADMIN)
// ═══════════════════════════════════════════════════════
// ORDER MATTERS: group/:groupId must come before plain :id would interfere
router.get('/modify-logs/group/:groupId', h(adminController.getModifyLogsByGroup));
router.get('/modify-logs/groups',        h(adminController.getModifyLogGroups));
router.get('/modify-logs',               h(adminController.getModifyLogs));

router.get('/national-grid',             h(adminController.getNationalGrid));
router.get('/national-grid/download',    h(adminController.downloadNationalGridData));
router.post('/national-grid/import',     h(adminController.importNationalGrid));

// NOTE: Expense Data read/edit-workflow routes moved to routes/expense.ts,
// mounted at /api/expense (not ADMIN-only), so the sub-division editors and
// approval-chain users in that workflow can reach them too.

// ═══════════════════════════════════════════════════════
// EXPENSE ACCESS CONTROL (ADMIN) — expense_access_grants
// Which email addresses may raise / sign off Expense Data changes.
// ORDER MATTERS: /options must come before a bare :id would swallow it.
// ═══════════════════════════════════════════════════════
router.get('/expense-access/options', h(expenseAccessController.getExpenseAccessOptions));
router.get('/expense-access',         h(expenseAccessController.getExpenseAccessGrants));
router.post('/expense-access',        h(expenseAccessController.createExpenseAccessGrant));
router.put('/expense-access/:id',     h(expenseAccessController.updateExpenseAccessGrant));
router.delete('/expense-access/:id',  h(expenseAccessController.deleteExpenseAccessGrant));

// ═══════════════════════════════════════════════════════
// EXPENSE APPROVAL STAGES (ADMIN) — expense_approval_stages
// The editable approval CHAIN itself (today: Category Head, then MDM).
// Add a stage here to lengthen the chain for every table — no code change.
// ORDER MATTERS: /reorder must come before a bare :id would swallow it.
// ═══════════════════════════════════════════════════════
router.get('/expense-approval-stages',           h(expenseAccessController.getExpenseApprovalStages));
router.post('/expense-approval-stages',          h(expenseAccessController.createExpenseApprovalStage));
router.post('/expense-approval-stages/reorder',  h(expenseAccessController.reorderExpenseApprovalStages));
router.put('/expense-approval-stages/:id',       h(expenseAccessController.updateExpenseApprovalStage));
router.delete('/expense-approval-stages/:id',    h(expenseAccessController.deleteExpenseApprovalStage));

// ═══════════════════════════════════════════════════════
// EXPENSE AUDIT LOG (ADMIN) — expense_audit_log
// The durable record of every step: raised, each stage's action, and every
// real write to a master table (or failed attempt) — see
// services/expenseAuditLogService.ts.
// ORDER MATTERS: the bare list must come before /:requestId would swallow it.
// ═══════════════════════════════════════════════════════
router.get('/expense-audit-log',              h(expenseAuditLogController.getExpenseAuditLog));
router.get('/expense-audit-log/requests',     h(expenseAuditLogController.getExpenseAuditRequests));
router.get('/expense-audit-log/:requestId',   h(expenseAuditLogController.getExpenseAuditLogForRequest));

// ═══════════════════════════════════════════════════════
// FABRIC ARTICLE DATA (ADMIN) — fabric_article_data
// ═══════════════════════════════════════════════════════
router.get('/fabric-article-data/status',   h(adminController.getFabricArticleDataStatus));
router.get('/fabric-article-data/template', h(adminController.downloadFabricArticleDataTemplate));
router.post('/fabric-article-data/upload',  excelUpload.single('file'), h(adminController.uploadFabricArticleData));
router.get('/fabric-article-data/export',   h(adminController.downloadFabricArticleDataMaster));
router.get('/fabric-article-data/delete-template',     h(adminController.downloadFabricArticleDataDeleteTemplate));
router.post('/fabric-article-data/bulk-delete/preview', excelUpload.single('file'), h(adminController.previewFabricArticleDataBulkDelete));
router.post('/fabric-article-data/bulk-delete/confirm', h(adminController.confirmFabricArticleDataBulkDelete));

// ═══════════════════════════════════════════════════════
// FABRIC ARTICLE MASTER (ADMIN) — fabric_article_master
// ═══════════════════════════════════════════════════════
router.get('/fabric-article-master/status',   h(adminController.getFabricArticleMasterStatus));
router.get('/fabric-article-master/template', h(adminController.downloadFabricArticleMasterTemplate));
router.get('/fabric-article-master/download', h(adminController.downloadFabricArticleMasterData));
router.post('/fabric-article-master/upload',  excelUpload.single('file'), h(adminController.uploadFabricArticleMaster));

// Fabric Grid Values (fabric_maj_cat_grid_values) — Fabric FAB dropdown codes + full forms
router.get('/fabric-grid-values/status',   h(adminController.getFabricGridValuesStatus));
router.get('/fabric-grid-values/template', h(adminController.downloadFabricGridValuesTemplate));
router.get('/fabric-grid-values/download', h(adminController.downloadFabricGridValuesData));
router.post('/fabric-grid-values/upload',  excelUpload.single('file'), h(adminController.uploadFabricGridValues));

// ═══════════════════════════════════════════════════════════════
// PRECISE BODY ARTICLE CONSUMPTION — precise_body_article_consumption
// ═══════════════════════════════════════════════════════════════
router.get('/precise-body-article/status',   h(adminController.getPreciseBodyArticleStatus));
router.get('/precise-body-article/template', h(adminController.downloadPreciseBodyArticleTemplate));
router.get('/precise-body-article/download', h(adminController.downloadPreciseBodyArticleData));
router.post('/precise-body-article/upload',  excelUpload.single('file'), h(adminController.uploadPreciseBodyArticle));

// ═══════════════════════════════════════════════════════════════
// PRECISE FABRIC ARTICLE DATA — precise_fabric_article_data
// ═══════════════════════════════════════════════════════════════
router.get('/precise-fabric-article-data/status',   h(adminController.getPreciseFabricArticleDataStatus));
router.get('/precise-fabric-article-data/template', h(adminController.downloadPreciseFabricArticleDataTemplate));
router.get('/precise-fabric-article-data/export',   h(adminController.exportPreciseFabricArticleData));
router.post('/precise-fabric-article-data/upload',  excelUpload.single('file'), h(adminController.uploadPreciseFabricArticleData));

// ═══════════════════════════════════════════════════════
// BODY ARTICLE DATA (ADMIN) — body_article_data
// ═══════════════════════════════════════════════════════
router.get('/body-article-data/status',   h(adminController.getBodyArticleDataStatus));
router.get('/body-article-data/template', h(adminController.downloadBodyArticleDataTemplate));
router.post('/body-article-data/upload',  excelUpload.single('file'), h(adminController.uploadBodyArticleData));
router.get('/body-article-data/export',   h(adminController.downloadBodyArticleDataMaster));
router.get('/body-article-data/delete-template',     h(adminController.downloadBodyArticleDataDeleteTemplate));
router.post('/body-article-data/bulk-delete/preview', excelUpload.single('file'), h(adminController.previewBodyArticleDataBulkDelete));
router.post('/body-article-data/bulk-delete/confirm', h(adminController.confirmBodyArticleDataBulkDelete));

// ═════════════════════════════════════════════════════
// BROADER MENU (ADMIN) — broader_menu
// ═════════════════════════════════════════════════════
router.get('/broader-menu/status',   h(adminController.getBroaderMenuStatus));
router.get('/broader-menu/template', h(adminController.downloadBroaderMenuTemplate));
router.post('/broader-menu/upload',  excelUpload.single('file'), h(adminController.uploadBroaderMenu));

// ═════════════════════════════════════════════════════
// BODY FABRIC CONSUMPTION — body_fabric_consumption
// ═════════════════════════════════════════════════════
router.get('/body-fabric-consumption/status',   h(adminController.getBodyFabricConsumptionStatus));
router.get('/body-fabric-consumption/template', h(adminController.downloadBodyFabricConsumptionTemplate));
router.get('/body-fabric-consumption/download', h(adminController.downloadBodyFabricConsumptionData));
router.post('/body-fabric-consumption/upload',  excelUpload.single('file'), h(adminController.uploadBodyFabricConsumption));
router.delete('/body-fabric-consumption/all',   h(adminController.deleteAllBodyFabricConsumption));

router.get('/major-category-details/status',   h(adminController.getMcdStatus));
router.get('/major-category-details/template', h(adminController.downloadMcdTemplate));
router.get('/major-category-details/download', h(adminController.downloadMcdData));
router.post('/major-category-details/upload',  excelUpload.single('file'), h(adminController.uploadMcd));
// Admin › Hierarchy tab (row-level add / edit / activate-deactivate)
router.get('/major-category-details/rows',     h(adminController.getMcdRows));
router.post('/major-category-details',         h(adminController.createMcdRow));
router.put('/major-category-details/rename',   h(adminController.renameMcdGroup));
router.put('/major-category-details/:id',      h(adminController.updateMcdRow));

router.get('/value-addition-accessories-cost/status',   h(adminController.getVaacStatus));
router.get('/value-addition-accessories-cost/lookup',   h(adminController.lookupVaacTotalValue));
router.get('/value-addition-accessories-cost/template', h(adminController.downloadVaacTemplate));
router.get('/value-addition-accessories-cost/download', h(adminController.downloadVaacData));
router.post('/value-addition-accessories-cost/upload',  excelUpload.single('file'), h(adminController.uploadVaac));

export default router;
