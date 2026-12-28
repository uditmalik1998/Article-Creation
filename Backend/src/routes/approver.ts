import { Router } from 'express';
import multer from 'multer';
import { ApproverController } from '../controllers/ApproverController';
import { getMajorCategories, lookupVaacTotalValue } from '../controllers/adminController';
import { getActiveSetCategories } from '../controllers/setMcMasterController';
import { authenticate, blockCannotApprove, requireAdmin, requireApprover, requireApprovalRights, requireRejectRights, requireModifyRights, requireBodyApprovalRights, requireFabricApprovalRights, requireGMApprovalRights, requireGMModifyRights, requireArticleType } from '../middleware/auth';
import { asyncHandler } from '../middleware/asyncHandler';

const router = Router();
const h = asyncHandler; // shorthand — wraps every handler so unhandled errors become 500s

// In-memory multer for image uploads (per-color variant images). 15MB cap, images only.
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: parseInt(process.env.MAX_FILE_SIZE || '15728640', 10) },
  fileFilter: (_req, file, cb) => {
    const ok = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(file.mimetype);
    if (ok) cb(null, true);
    else cb(new Error('Only JPEG/PNG/WEBP images are allowed'));
  },
});

// Apply middleware to all routes
router.use(authenticate);
router.use(requireApprover);

// Get attributes for dropdowns

// Get items for dashboard
// Article-type guards cover only the list + approve endpoints: Fabric/GM pages still
// reuse some /items/:id helpers (duplicate, variants, modify), so those stay open.
router.get('/items', requireArticleType('FG'), h(ApproverController.getItems));

// Export ALL items matching current filters (capped at 10k rows)
router.get('/items/export-all', h(ApproverController.exportAll));

// Rough Costing Excel report — for FG Created articles
router.get('/items/rough-costing-export',   h(ApproverController.roughCostingExport));
// Precise Costing Excel report — NEW-RAM SIR 360° format
router.get('/items/precise-costing-export', h(ApproverController.preciseCostingExport));
// Summary Costing Excel report — "360 REQUIRE AUTO MODIFY" format
router.get('/items/summary-costing-export', h(ApproverController.summaryCostingExport));

// Export ALL items with SAP-created variants interleaved (generic row then its variant rows)
router.get('/items/export-all-with-variants', h(ApproverController.exportAllWithVariants));

// Get / Update / Delete a specific item
// router.all used because Express 5 DELETE registration has a matching quirk in this setup
router.all('/items/:id', h(async (req, res, next) => {
  if (req.method === 'GET')    return ApproverController.getById(req, res);
  if (req.method === 'PUT')    return ApproverController.updateItem(req, res);
  if (req.method === 'DELETE') return ApproverController.deleteItem(req, res);
  next();
  return;
}));

// Change history for a single FG article
router.get('/items/:id/history', h(ApproverController.getFgArticleHistory));

// Validate changes against National Grid without touching SAP or the DB.
router.post('/items/:id/validate-modify', h(ApproverController.validateModify));

// Modify an already-created (SAP-synced) article: pushes attribute changes to
// SAP via patch-bulk, then persists locally only on success.
router.post('/items/:id/modify', requireModifyRights, h(ApproverController.modifyItem));
// Modify that timed out at the RFC proxy → checked against SAP later (2026-12-01)
router.post('/items/:id/modify-pending', requireModifyRights, h(ApproverController.createModifyPending));
router.get('/items/:id/modify-pending', h(ApproverController.getModifyPending));
// GRC lock for MRP / vendor (2026-12-01)
router.get('/items/:id/grc', h(ApproverController.getGrcLock));
router.get('/modify-pending/notifications', h(ApproverController.takeModifyPendingNotifications));

// FINAL submit — creates the article in SAP.
router.post('/approve', blockCannotApprove('FG'), requireApprovalRights, requireArticleType('FG'), h(ApproverController.approveItems));

// GM Article approve — same handler as /approve but allows GM_APPROVER role.
router.post('/gm-approve', blockCannotApprove('FG', 'GM'), requireGMApprovalRights, h(ApproverController.approveItems));

// Combo/Set articles (Kurti Set, Baba Suit, ...) — a parent FG article linked
// to its child pieces. Submitting goes through POST /approve on the parent.
router.get('/set-categories', h(getActiveSetCategories));
router.get('/combo-articles/:parentId', h(ApproverController.getComboArticle));
router.get('/big-size-pair/:id', h(ApproverController.getBigSizePair));
router.delete('/big-size/:id', h(ApproverController.deleteBigSizeCopy));
router.post('/combo-articles/:parentId/children', h(ApproverController.addComboChild));
router.delete('/combo-articles/children/:childId', h(ApproverController.deleteComboChild));

// Reject selected items — approver roles + PD + ADMIN
router.post('/reject', blockCannotApprove('FG'), requireRejectRights, h(ApproverController.rejectItems));
router.post('/items/:id/revert', requireAdmin, h(ApproverController.revertRejectedItem));
router.post('/revert', requireAdmin, h(ApproverController.revertRejectedItems));

// Refresh image URL (fixes expired signed URLs)
router.get('/image/:id', h(ApproverController.getImageUrl));

// FG Created tab, vendors starting "V2 S": replace the image (keeps the first one as <article>_OLD)
router.post('/items/:id/replace-image', requireModifyRights, imageUpload.single('image'), h(ApproverController.replaceImage));

// Variant routes
router.get('/items/:id/variants', h(ApproverController.getVariants));
router.post('/items/:id/add-color', h(ApproverController.addColor));
router.post('/items/:id/ensure-color-variants', h(ApproverController.ensureColorVariants));
// Upload a per-color variant image → returns { url }
router.post('/upload-image', imageUpload.single('image'), h(ApproverController.uploadImage));
router.post('/items/:id/duplicate', h(ApproverController.duplicateItem));
router.post('/items/:id/sync-color', h(ApproverController.syncColorToVariants));
router.post('/items/:id/retry-variants', h(ApproverController.retryVariants));
// Re-queue FAILED generics for the background SAP-sync worker (async approval flow)
router.post('/retry-sap-sync', blockCannotApprove('FG'), requireApprovalRights, h(ApproverController.retrySapSync));

// Vendor name search — returns up to 15 matching vendors from master_vendor_details
router.get('/vendor-search', h(ApproverController.vendorSearch));

// Fabric article data search — returns up to 15 matching precise_fabric_article_data rows by desc/number + attribute fallback
router.get('/fabric-article-data/search',    h(ApproverController.searchFabricArticleData));
// Rough-V2 rate — lowest fabric_rate from precise_fabric_article_data matching 5 exact attributes
router.get('/fabric-article-data/rough-v2-rate', h(ApproverController.getRoughV2Rate));
// FG FAB card: fabric vendor + vendor design number for a fabric article number (DB function resolve_fabric_vendor)
router.get('/fabric-vendor', h(ApproverController.getFabricVendor));

// Body article data search — returns up to 10 matching body_article_data rows by number or description
// (an exact Body Article Number match is always included even if outside the top 10)
router.get('/body-article-data/search',     h(ApproverController.searchBodyArticleData));
router.get('/precise-body-article/search',   h(ApproverController.searchPreciseBodyArticle));
router.get('/precise-body-article/by-width', h(ApproverController.getPreciseConsumptionByWidth));
router.get('/precise-body-article/cmp-data', h(ApproverController.getPreciseBodyArticleCmpData));

// basic_trim_master lookup — AUTO-BGT / ROUGH-V2 auto-fill for B TRIM card
router.get('/basic-trim-master/lookup', h(ApproverController.getBasicTrimMasterLookup));
router.get('/body-fabric-consumption',          h(ApproverController.getBodyFabricConsumption));
router.get('/body-fabric-consumption/by-width', h(ApproverController.getBodyFabricConsumptionByWidth));
router.get('/body-fabric-consumption/gsm',      h(ApproverController.getFabricGsmByMajorCategory));
router.get('/rough-cmp-cost',           h(ApproverController.getRoughCmpCost));

// Create body article from FG article — copies Body & Construction fields into body_article_data
router.post('/create-body-article', h(ApproverController.createBodyArticleFromFG));

// Create fabric article from FG article — copies Construction & Fabric fields into fabric_article_data
router.post('/create-fabric-article', h(ApproverController.createFabricArticleFromFG));

// Body Article list (type=FG) — paginated list from body_article_data for the Body Article New Articles page
router.get('/body-articles', h(ApproverController.getBodyArticleItems));

// Fabric Article data list — source=SRM for SRM pages, default=FG for FG New Articles page
router.get('/fabric-article-data', requireArticleType('FABRIC'), h(ApproverController.getFabricArticleDataItems));
router.get('/fabric-article-data/export-all', requireArticleType('FABRIC'), h(ApproverController.getFabricArticleDataExportAll));

// Submit FG New Articles to SAP via ZMM_FAB_ART_CREATION_RFC
// Submit fabric articles to SAP via ZMM_FAB_ART_CREATION_RFC — ADMIN, or approvers with the Fabric Article type
router.post('/fabric-article-data/submit', blockCannotApprove('FABRIC'), requireFabricApprovalRights, requireArticleType('FABRIC'), h(ApproverController.submitFabricArticleData));

// Reject on the Fabric Article tab (New / Failed): PENDING → REJECTED
router.post('/fabric-article-data/reject', blockCannotApprove('FABRIC'), requireFabricApprovalRights, requireArticleType('FABRIC'), h(ApproverController.rejectFabricArticles));

// Revert on the Fabric Rejected page (ADMIN): REJECTED → PENDING, many or one
router.post('/fabric-article-data/revert', requireAdmin, h(ApproverController.revertFabricRejected));
router.post('/fabric-article-data/:id/revert', requireAdmin, h(ApproverController.revertFabricRejected));

// Delete FG-type fabric_article_data rows on reject (FG New Articles page only)
router.post('/fabric-article-data/delete', blockCannotApprove('FABRIC'), requireFabricApprovalRights, requireArticleType('FABRIC'), h(ApproverController.deleteFGFabricArticles));

// Fabric Article Variants (fabric_variants_article_data) — SRM Fabric Articles tab only
router.get('/fabric-article-data/:genericId/variants', h(ApproverController.getFabricArticleVariants));
router.post('/fabric-article-data/:genericId/variants', h(ApproverController.addFabricArticleVariants));
router.post('/fabric-article-data/:genericId/retry-variants', h(ApproverController.retryFabricArticleVariants));
router.put('/fabric-article-variant/:id', h(ApproverController.updateFabricArticleVariant));
router.delete('/fabric-article-variant/:id', h(ApproverController.deleteFabricArticleVariant));

// Get / Update a single fabric_article_data record (used by FG New Articles detail page)
router.get('/fabric-article-data/:id', h(ApproverController.getFabricArticleDataById));
router.get('/fabric-article-data/:id/history', requireArticleType('FABRIC'), h(ApproverController.getFabricArticleHistory));
router.put('/fabric-article-data/:id', h(ApproverController.updateFabricArticleData));
// Fabric Created page "Modify" — saves FAB attribute changes after the page patched SAP
router.post('/fabric-article-data/:id/modify', requireModifyRights, requireArticleType('FABRIC'), h(ApproverController.modifyFabricArticleData));

// Delete body articles (used on reject in Body Article New Articles page)
router.post('/body-articles/bulk-delete', requireBodyApprovalRights, h(ApproverController.deleteBodyArticles));

// Submit body articles to SAP via ZMM_BODY_ART_CRT_V3 — BODY_APPROVER and ADMIN only
router.post('/body-articles/submit', requireBodyApprovalRights, h(ApproverController.submitBodyArticles));

// Get / Update a single body_article_data record (used by Body Article detail page)
router.get('/body-articles/:id',         h(ApproverController.getBodyArticleById));
router.put('/body-articles/:id',         h(ApproverController.updateBodyArticle));
// Creator confirms body article — makes it visible to BODY_APPROVER
router.post('/body-articles/:id/confirm', h(ApproverController.creatorConfirmBodyArticle));

// Sizes for a given major category (from maj_cat_sizes table)
router.get('/sizes-for-majcat/:majCat', h(ApproverController.getSizesForMajCat));
router.get('/fabric-main-mvgr1/:mvgr2', h(ApproverController.getFabricMainMvgr1));

// Color master list for the Add Color Variants dropdown (from color_master table)
router.get('/colors', h(ApproverController.getColorMaster));

// Admin: backfill article descriptions for a date range
// POST /api/approver/backfill-descriptions?fromDate=2026-04-10&toDate=2026-04-16
router.post('/backfill-descriptions', h(ApproverController.backfillDescriptions));

// Cascading Division → Sub-Division → Major Category hierarchy from fabric_article_master
router.get('/fabric-article-master/hierarchy', h(ApproverController.getFabricArticleMasterHierarchy));
// Cascading Division → Sub-Division → Major Category hierarchy from gm_major_category_details
router.get('/gm-hierarchy', h(ApproverController.getGMHierarchy));

// GM attribute family codes for a major category (from gm_major_category_details.family_code)
router.get('/gm-attributes', h(ApproverController.getGMAttributes));

// GM attribute grid values for a major category (from gm_major_category_grid_values)
router.get('/gm-grid-values', h(ApproverController.getGMGridValues));

// GM description format — ordered family_code list for auto-building gmArticleDescription
router.get('/gm-description-format', h(ApproverController.getGmDescriptionFormat));

// GM Article data list — paginated list from gm_article_data
router.get('/gm-articles', requireArticleType('GM'), h(ApproverController.getGmArticleItems));
// Excel download (All / With variants / ticked cards) — before /gm-articles/:id so "export-all" isn't read as an id
router.get('/gm-articles/export-all', requireArticleType('GM'), h(ApproverController.exportGmArticles));

// Get / Update a single gm_article_data record
router.get('/gm-articles/:id', h(ApproverController.getGmArticleById));
router.get('/gm-articles/:id/history', requireArticleType('GM'), h(ApproverController.getGmArticleHistory));
router.put('/gm-articles/:id', h(ApproverController.updateGmArticleData));
// Duplicate a PENDING GM article (GM New page, 2026-12-22)
router.post('/gm-articles/:id/duplicate', requireArticleType('GM'), h(ApproverController.duplicateGmArticle));

// GM Created page "Modify" (2026-12-08): validate → page patches SAP (V69) → DB save.
// A 524 is parked in fg_modify_pending (same worker as FG). GRC greys out RATE / MRP.
router.post('/gm-articles/:id/validate-modify', requireGMModifyRights, requireArticleType('GM'), h(ApproverController.validateGmModify));
router.post('/gm-articles/:id/modify', requireGMModifyRights, requireArticleType('GM'), h(ApproverController.modifyGmArticle));
router.post('/gm-articles/:id/modify-pending', requireGMModifyRights, requireArticleType('GM'), h(ApproverController.createGmModifyPending));
router.get('/gm-articles/:id/modify-pending', h(ApproverController.getModifyPending));
router.get('/gm-articles/:id/grc', h(ApproverController.getGmGrcLock));

// GM variants (gm_variants_article_data, size × color) + GM sizes (gm_size_master)
router.get('/gm-articles/:genericId/variants', h(ApproverController.getGmArticleVariants));
router.post('/gm-articles/:genericId/variants', h(ApproverController.addGmArticleVariants));
router.delete('/gm-article-variant/:id', h(ApproverController.deleteGmArticleVariant));
router.post('/gm-articles/:genericId/retry-variants', h(ApproverController.retryGmArticleVariants));
router.get('/gm-sizes-for-majcat/:majCat', h(ApproverController.getGmSizesForMajCat));

// Reject GM articles — sets approvalStatus to REJECTED in gm_article_data
router.post('/gm-articles/reject', blockCannotApprove('GM'), requireGMApprovalRights, requireArticleType('GM'), h(ApproverController.rejectGmArticles));
// Revert rejected GM articles back to PENDING — ADMIN only (like FG /revert)
router.post('/gm-articles/revert', requireAdmin, h(ApproverController.revertGmRejected));
router.post('/gm-articles/:id/revert', requireAdmin, h(ApproverController.revertGmRejected));

// Submit GM articles to SAP via ZMM_ART_CRT_V3 — synchronous, returns { results: [...] }
router.post('/gm-articles/submit', blockCannotApprove('GM'), requireGMApprovalRights, requireArticleType('GM'), h(ApproverController.submitGmArticles));

// Fabric attribute grid values from fabric_maj_cat_grid_values (M_FAB_DIV, M_YARN, etc.)
router.get('/fabric-grid-values', h(ApproverController.getFabricGridValues));

// Body attribute grid values from national_grid_master (M_COLLAR_TYPE, M_NO_OF_POCKET, etc.)
router.get('/national-grid-values', h(ApproverController.getNationalGridValues));

// Major category details — full table (seg, div, sub_div, maj_cat, mc_code, mc_des, hsn_code, mc_status)
// Supports ?div=MENS&mcStatus=ACT&search=SHIRT for optional filtering
router.get('/major-category-details', h(ApproverController.getMajorCategoryDetails));

// Major categories list — accessible to all authenticated roles (Creator, Approver, Admin, etc.)
router.get('/major-categories', h(getMajorCategories));

// VAAC lookup — accessible to all authenticated roles so the FG Article detail page can auto-fill Value Add Acc. Cost
router.get('/value-addition-accessories-cost/lookup', h(lookupVaacTotalValue));

export default router;
