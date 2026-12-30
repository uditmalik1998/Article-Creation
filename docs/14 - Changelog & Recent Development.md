# Changelog & Recent Development

> Rolling log of significant development. Newest entries first.
> Detailed subsystem docs live in the numbered notes ([[00 - Index]]); this note records *what changed and when*.

---

## 2026-12-30 — One-off: image replaced for FG 1134124827 (article-master)
- On request, replaced `1134124827.jpg` (generic) and `1134124827-OLV_GRN.png` (colour) in the article-master bucket with a new photo.
- Generic: the app's own `storageService.replaceApprovedImage` (JPEG, article label stamped, original kept as `1134124827_OLD.jpg`). Colour: original kept as `1134124827-OLV_GRN_OLD.png`, new photo uploaded as PNG without a label (as colour images are made).
- DB `image_url` / `old_image_url` not changed (SQL given to the user).
- Pages still showed the old photo: card thumbnails are cached by image URL (R2 `thumbs/w<width>/<sha1(url)>.webp`, and the browser caches /api/images/thumb for 1 year, immutable). Deleted the stale `thumbs/w320` file for the generic. Browsers that already cached it keep the old one until image_url changes (the ?v= update). Local backups of both originals are in the session scratchpad.

## 2026-12-30 — Grid Data: Mandatory Grid card removed

- `mandatory-grid` added to `HIDDEN_ON_EXPENSE_DATA_PAGE`: the card, its tab count and its share of the totals are gone. The table, article-page checks, the Expenses page upload and its View data page are unchanged.

## 2026-12-30 — Size Master: copy several major categories in one request

- Copy major category on Size Master has its own popup, `CopySizesDialog.tsx`, in the same card layout as Segment Master's: one card per copy (Copy from → New major category, Division, Sub Division, MC Code, sizes to untick, more sizes to type) and a "Copy another major category" button. One submit = one bulk-add request, one division per request.
- MC Code is still filled from the source; a note says so until it is changed. A target that already exists keeps its own division, sub division and MC code, and gets only the sizes it does not have.
- `CopyMajorCategoryDialog.tsx` no longer has size code; it serves Major Category Grid and Mandatory Grid (one copy at a time). No server change.

## 2026-12-30 — Size Master: many sizes for many major categories in one request

- "Propose new row" on Size Master is now **Add Sizes** (`AddSizesDialog.tsx`), same card layout as the Segment Master popups: one card per major category, any number of sizes typed as chips (comma, Enter or paste), "Copy sizes from <previous>", ACT / INACT per card, one reason, Needed by optional.
- Division, Sub Division and MC Code come from the sizes the major category already has. They are asked for only when it is not in Size Master yet.
- Sizes it already has are marked and left out; a size no major category uses gets a spelling note. One submit = one bulk-add request, one division per request.
- `ValueChips` / `valuesOf` are exported from `AddGridRowsDialog.tsx` and shared. No server change.

## 2026-12-30 — Planning sees a request only after the Category Head approved it

- Grid Change Requests, Planning user: a request still waiting at Category Head, or rejected there, is no longer listed (tabs and counts too). It appears once every step before Planning has approved or was skipped, and stays visible after that. Planning's own requests always show.
- Server only: `reachedStageCondition` in `expenseChangeRequestController.ts`; it follows the configured approval chain. Admin, MDM and Category Heads are unchanged.
- The "Pending requests" number on the Grid Data page still counts every open request, and rows with an open request stay locked.

## 2026-12-30 — Segment Master: copy several major categories in one request

- Copy major category (Segment Master only) has its own popup, `CopySegmentsDialog.tsx`, in the same card layout as the edit popup: one card per copy (Copy from → New major category, Sub Division, editable ranges with ticks) and a "Copy another major category" button.
- One submit = one bulk-add request, whatever the number of copies. The same new name twice, or the same name as the source, is refused; segments an existing target already has are not copied.
- `CopyMajorCategoryDialog.tsx` no longer has segment code; it still serves the other tables (one copy at a time).
- When an approver changes a range in a request with several major categories, the history names the category too ("TEST-2 SP: Max 999999 → 888888").

## 2026-12-30 — Segment Master: several major categories in one edit request

- "Edit Major Category Segment" popup: "Add another major category" puts more major categories in the same popup, each with its own E/V/P/SP ranges and a remove button.
- The popup has the same layout as "Add New Attributes Values" (`EditSegmentRangesDialog.tsx`): dark header, one card per major category with its picker, dashed add button, "Copy ranges from <previous>", count in the footer. `RowChangeRequestDialog.tsx` no longer has any segment code. A major category that is not in the master is added with "Add as new" + Sub Division.
- One submit = one row in Grid Change Requests. New request kind `BULK_EDIT` (operation UPDATE, `changes.__bulkRows.new` = one entry per segment with min / max and old_min / old_max; id null = the segment is new). A single changed segment stays an ordinary Edit request.
- `POST /expense/table/segment-master/bulk-edit-requests` (max 200 segments). Mixed divisions are refused; rows in a waiting bulk edit are locked like a normal edit.
- Approvers can change the ranges or untick a segment. The last approval applies everything together, or nothing if a range changed in the meantime (auto-rejected).
- Grid Change Requests and Expense Audit Log show it as "Bulk edit".

## 2026-12-30 — Grid Change Requests: badge said 1, list was empty until a hard refresh

- Cause: the list used the app-wide 5 minute cache while the tab counts used 30 seconds, and the cache was not cleared when another user logged in in the same tab.
- Fix: the list and counts are read again every time the page opens or the window is focused; the open tab's badge comes from its own list. Login and Register clear the query cache (`queryClient.clear()`), so one user never sees the previous user's cached data on any page.

## 2026-12-30 — Size Master: add new sizes while copying a major category

- Copy a major category (Size Master) has an **Add size** button: type one size or several with commas. They go in the same single request with the new Division / Sub Division / MC Code and status ACT. A size no major category uses yet shows a "Check" note (spelling), but can still be sent.
- `size-master` now has `uniqueKeys: major_category + size`, so copying into an existing major category with another MC Code can no longer add the same size twice.

## 2026-12-30 — Approvers can change segment ranges in a bulk request

- Grid Change Requests review popup, Segment Master bulk add: whoever holds the current step (Category Head, Planning, MDM, Admin) sees a table with editable Min / Max, can untick a segment, or fill a missing one to add it. The next step gets the changed ranges.
- History shows what was changed ("E: Max 500 → 555"). Single edit / add requests were already editable at every step.
- The server refuses an approver's Segment Master range that is not a number or has Min above Max (`segmentRangeError`).

## 2026-12-30 — Segment Master and Size Master requests go to the Category Head of the data's division

- **Size Master** works the same way, read from the row's own Division column (MENS / LADIES / KIDS), else as below.

- A MENS segment request goes to the MENS Category Head (and Admin), whoever raised it; before, it followed the requester's own Business Division, so an Admin's request reached no division head. Planning and MDM steps are unchanged.
- Division comes from `major_category_details` by major category, else by sub division, else from the sub division's other segments (`requestDivisionForRows`). Sub divisions with no division there (GM) still follow the requester.
- One request cannot mix divisions: it is refused with a message to send them separately.
- A Category Head's list also shows requests they raised for another division. A Category Head's own request still skips the Category Head step.
- There is no LADIES Category Head user yet, so only Admin can approve that step for LADIES segments.

## 2026-12-30 — Segment Master popup shows the current ranges, editable

- Grid Data › Segment Master › **Edit Major Category Segment** (button and popup title, was "Propose new row"): picking a major category that already has segments lists E / V / P / SP with their current Min and Max, editable in place (`SegmentRangeEditor.tsx`). Only changed segments are sent: one normal edit request per segment, holding only the changed field.
- A segment the major category does not have shows "Not set"; filling it sends an add request. A segment with an edit or delete already waiting is locked.
- Blocks non-numbers and Min above Max. Overlaps and gaps with the neighbouring range show a "Check" note but can still be sent.
- If one request fails, the popup stays open with only that segment left. A new major category name still gets the old form.
- **Needed by is optional** in this popup. The server accepts an empty date for Segment Master edits and adds only (`DATE_OPTIONAL_TABLES`); a past date is still refused.
- **Copy major category** (Segment Master): segments show as a table with editable Min / Max and a tick per segment; the changed ranges go in the same single request. Number, Min above Max, gap and overlap checks as above. Segments the target already has are locked with their own range.
- `segment-master` now has `uniqueKeys: major_category + segment_type`, so a bulk add with a different range can no longer create a second row for the same segment.

## 2026-12-30 — Planning role is back, with its approval step (step ON since 2026-12-30)

- **Planning** is in the Add/Edit user role list, the Excel import and the server's allowed roles (it was removed 2026-11-16). It has no division, business division or article access: the form hides them and the server clears them.
- A Planning user sees only Grid Data (Segment Master + Size Master, view only) and Grid Change Requests, plus the own profile page. Every other page sends them to Grid Change Requests. FG to Fabric Mapping is refused by the server too (`requireUnrestrictedTables`).
- They can also raise requests on these two tables (since later the same day; at first they could only approve): a Planning user's own request skips Category Head and Planning and starts at MDM. No Business Division is needed for it. Chain for both tables: Creator / Approver → Category Head → Planning → MDM → written. A Category Head's own request starts at Planning. Admin can act at every step. Checked with a fake database layer: nothing is written before the MDM approval.
- **Switched on 2026-12-30, after the deploy (PR 489) and with user 106 active:** `UPDATE expense_approval_stages SET is_active = true WHERE key = 'PLANNING' AND table_key IN ('segment-master','size-master');` Local and live share the DB, so this affects live at once (up to 1 minute cache). To switch off, set it back to false.
- Grid Change Requests: the back link goes to Grid Data for non-admins.

## 2026-12-30 — Users: Body Approver and PD roles removed

- Both roles are gone from the Add/Edit user popup, the Excel import and its template, the server's allowed roles, and every access check, route and menu rule. The unused `requirePd` was deleted.
- Body articles can now be submitted / rejected by Admin only. Nobody held Body Approver, so nobody lost access. The creator "Confirm" button stays.
- The two values stay in the Prisma and DB `user_role` enum: inactive user 95 (pd@v2kart.com) still has PD. Editing that user needs a new role.
- The PD **business division**, the PD designer role and Pd Cont% are separate and unchanged.

## 2026-12-29 — Grid Data: Body Articles tab removed

- `body-fabric-consumption` and `precise-body-article` added to `HIDDEN_ON_EXPENSE_DATA_PAGE`, so the tab, its cards (also under All) and its share of the totals are gone. Tables, data, routes and the Expenses page uploads are unchanged.
- A remembered or linked `BODY` tab now opens All.

## 2026-12-29 — Fabric Division, and Fabric Grid Values requests go to it only

- New Business Division **Fabric Division** (`FABRIC`) on the Users page (add, edit, Excel import) and in the Grid Change Requests division filter.
- Fabric Grid Values: only Fabric Division users and Admin can raise a request. It goes to the Category Head with Fabric Division, then MDM, then it is applied. Admin can approve at both stages. An Admin's request is routed to Fabric too. A Fabric Category Head's own request starts at MDM.
- Everyone else can only view the page and sees a note saying why. The server refuses their requests as well.
- `TABLE_OWNER_DIVISIONS` in `expenseAccessService.ts` (`tableOwnerDivision`, `requestDivision`). `requester_business_division` holds FABRIC for this table, whoever raised it. No DB change.

## 2026-12-29 — Fabric Grid Values: "Add New Attributes Values"

- New button + popup (`AddFabricGridValuesDialog.tsx`), like Major Category Grid Values: many attributes and values in one bulk-add request, same approval chain. Fabric values have no major category; each is Code + Full form (empty full form = the code). Two Excel columns can be pasted. Attributes are picked from the list only.
- A code the attribute already has is left out (DB unique key characteristic + code), at request time and again at final approval: `uniqueKeys` on the table config. Too-long text is refused (`maxLength`).
- Bulk add and `rows-by` now support prisma tables too. Approvers see `CODE (FULL FORM)` and add a value as `CODE = FULL FORM` (`pair` in `BULK_ADD_LAYOUT`).
- No delete button on this table (as before).

## 2026-12-29 — Grid Data: a Category Head's own request goes straight to MDM

- Edit, add, bulk add / copy major category and bulk delete raised by a Category Head now start at MDM (single-row delete already did). The Category Head stage is marked done, with an "Automatically skipped" line in the history.
- Requests from everyone else still start at Category Head. If the requester's stage is the last one of the chain, the request waits there; it never applies itself.
- `requireFirstStage(tableKey, user)` in `expenseChangeRequestController.ts`. The Grid Change Request page shows the skipped stage as done (`details.skippedStages`). Requests made before this keep their stage.

## 2026-12-29 — FG Revert (Rejected page) works again

- Revert failed with a Prisma error since 2026-12-16: `displayError` was also sent to `fg_variants_article_data`, which has no such column. The generic was already back to PENDING, but its variants stayed REJECTED and no history was written.
- `revertToPending` now sets `displayError` on the generic only, and updates generic + variants in one transaction (both or neither).

## 2026-12-29 — Grid Change Request page: Admin can approve there

- Admin Panel › Grid Change Request (`/admin/expense-audit-log`) was view-only. Waiting requests now have a **Review** button that opens the same popup as the Change Requests page (`DetailDialog`, now exported): approve, reject with a comment, or adjust the values.
- One approval moves one stage (Category Head → MDM → applied to the master). No server change: an Admin could already act at every stage (2026-11-23).

## 2026-12-29 — GM Save & Submit and Modify: values must be in the dropdown

- GM New Article (Save & Submit) and GM Created (Modify): every GM_* value shown must be in `gm_major_category_grid_values` for the article's major category. Fashion type (C) and BUYING_TYPE (PLANNED / READY) use their fixed lists. The popup shows the value and the allowed ones.
- Upper/lower case is ignored (`Sub_brand` = `SUB_BRAND`), like the server's `validate-modify`. Not checked: empty values, "-", typed attributes (no list), attributes the major category does not show.
- Save & Submit stays clickable when something is wrong and opens the popup. If the grid failed to load, submit and Modify stop and load it again (`preloadGMGridFor` no longer caches a failed load).
- `getInvalidGMDropdownValues` in `GMArticleList.tsx`. Page check; on the server only `validate-modify` checks changed values.

## 2026-12-29 — Fabric Save & Submit: values must be in the dropdown

- Fabric New Article and FG New Article: Save & Submit is stopped when a value shown on the FAB / BOM cards is not in its dropdown (Fabric Grid Values; fixed lists for UOM and BUYING_TYPE). Same rule as FG. The popup shows the value and the allowed ones.
- Not checked: empty values, "-", rows hidden by M_FAB_DIV. M_MVGR_1 is accepted when it is what the MVGR mapping gives, because the grid has no `DNM`.
- Save & Submit stays clickable when something is wrong and opens the popup (before, the button was disabled).
- `getInvalidFabricDropdownValues` in `FabricArticleList.tsx`; page check only, the server does not check.
- **Modify** on Fabric Created and FG Created runs the same check before SAP, on all shown values with the staged changes. Values locked there are skipped (UOM; fashion type on FG Created). 39 of the created FG fabric articles have an old value that must be corrected first.

## 2026-12-29 — Fabric FG New / FG Created: SEGMENT in the BOM card, by fabric rate

- BOM card on FG New Article and FG Created shows **SEGMENT** (read-only). On FG New it follows VENDOR FABRIC RATE + division (same E / V / P / SP limits as the Fabric New Article page) and is corrected when a pending article is opened. FG Created shows the saved value.
- **Create Fabric Article** (FG FAB card, New + Created pages) now sets the fabric segment from the vendor fabric rate (`Backend/src/utils/fabricSegment.ts`), which goes to SAP as `PRICE_BAND_CATEGORY`. Before, it copied the garment's own segment (by garment MRP).
- FG fabric articles created before this keep their old segment in the DB and SAP.

## 2026-12-28 — GM articles: SAP errors in easy words

- `sapDisplayError.ts` has a new rule for "Specify an internal interval" (number range not set up in SAP, contact the MDM team). It also applies to FG `display_error`.
- GM articles now get `displayError` too. It is built when the article is read (no new column), so articles that already failed show it. All FG rules apply.
- GM page: SAP Remark tooltip shows the easy text first and SAP's text below. After a failed Save & Submit a popup opens instead of a toast that disappears.
- `zmmGMArtCreationService` reads `EX_RETURN.MESSAGE`, so the raw SAP text is saved clean instead of as JSON.

## 2026-12-28 — GM "Specify an internal interval" checked again

- HH_P_HOOK (MC 231005001) → article type 1211. In SAP PROD, `T134` 1211 still has internal range 80, which is an external range (made for 1265). It must be F1 (1211090001–1211999999). Same finding as 2026-11-27; the fix is in SAP (OMS2). 35 MCs use 1211.

## 2026-12-28 — Major Category Grid Values: propose many new rows in one request

- **Add New Attributes Values** (was Propose new row, this table only) opens a new popup (design option A, `AddGridRowsDialog.tsx`): one block per major category, any number of attributes in it, many values per attribute (Enter, comma or paste from Excel). "Copy from" fills a new block from the one above.
- **Copy a major category**: "Needed by" is optional too (all tables that have the button).
- Values already in the grid are marked and left out. Everything goes as one BULK_ADD request with one reason and an optional "Needed by" date (existing endpoint, max 5000 rows). Edit, delete and the other Grid Data tables keep the old popup.
- Change Requests popup and Audit Log show `major category · attribute` groups when a request covers several major categories, so an approver's added value goes to the right one.

## 2026-12-28 — Grid Data in the Admin Panel menu

- Admin Panel sidebar menu now has Grid Data (`/admin/expense-masters`) below Expenses. Same page other users already had; menu link only (`AppSidebar.tsx`).
- **Delete major category** button (Major Category Grid Values, Size Master, Mandatory Grid, Segment Master) shows only to ADMIN. Row delete requests are unchanged.
- Grid Data table names: Major Category Grid → **Major Category Grid Values**, National Grid → **FG National Grid** (labels only, `expenseTables.ts`; also shown on the table page and change requests).

## 2026-12-28 — Fabric variants table and Add Color popup in the FG style

- `FabricArticleVariantSubTable.tsx` now uses the shared `VariantGrid` (new `colourRows` mode: one row per colour, columns photo / colour name + code / vendor / rate / SAP article / status), with All / Not synced filters and select + Delete. MRP column removed (Fabric keeps only the rate).
- Add Color popup matches FG: ink header, searchable colour list grouped by family, selected chips, "Done" bar. The picker moved to `ColorDropdown.tsx`, shared with FG (FG looks the same).
- Retry shows only once the article has a SAP number; the table refreshes after Save & Submit.

## 2026-12-28 — Fabric: Add Color without image upload

- Fabric Article New + Created: Add Color Variants is one step (pick colours → Add). A fabric colour always uses the generic's `image_url`; the server ignores uploaded images.
- When SAP creates the generic and its image moves to the stamped `fabric_article/<no>` copy, colours using the generic's image get the new link too (`zmmFabArtCreationService.ts`). Older variants with their own uploaded photo are unchanged. FG and GM still ask for images.

## 2026-12-28 — Article page headers: long sub-division list

- The user's sub-division line takes at most half the header, then "…" (full list on hover), so the action buttons stay on the same row. FG, Fabric, GM and Body article pages, plus all article lists, where the article count now always shows (`ArticleListHeader.tsx`).

## 2026-12-28 — Fabric Article: Reject now works, Revert added

- Reject on the Fabric Article tab posted to `/approver/reject`, which only updates `extraction_results_flat`. No fabric row changed, but the page said "Items rejected".
- New `POST /approver/fabric-article-data/reject`: PENDING rows in the user's fabric scope → REJECTED (moves to Fabric › Rejected), pending colours too, saved in history. Nothing matched → error instead of success. Same rights as Fabric submit.
- FG New and Body pages keep their own delete endpoints.
- Revert (ADMIN only, like FG and GM): Fabric › Rejected, tick articles in the list or open one. REJECTED → PENDING with its rejected colours, back in Fabric New, saved in history. `POST /approver/fabric-article-data/revert` and `/:id/revert`.

## 2026-12-28 — Users: Article access per type (No access / Can't approve / Full)

- Admin › Users › Edit user: **Article access** list with one row each for FG, Fabric and GM (design option B). Replaces the Article type chips.
- **Can't approve** = works like a Creator in that area: opens it, edits values, Modify, colours, duplicate. No Save & Submit, no Reject, no Retry SAP. Any role except ADMIN.
- Stored in `users.article_types` as `FG_NO_APPROVE` / `FABRIC_NO_APPROVE` / `GM_NO_APPROVE` instead of the plain type (no DB change). Use `typesInclude()` to test for an area, not `includes('FG')`.
- Server: `blockCannotApprove(...)` (`middleware/auth.ts`) on approve, gm-approve, reject, retry-sap-sync, fabric submit / delete and GM submit / reject → 403 `CANNOT_APPROVE`. Any new approve or reject route needs it.
- A Creator set to Can't approve also loses FG Reject, which Creators normally have.
- With nothing picked, access still follows the role (as before); the popup now says so.
- Users must log in again to see a change.
- Data: the 19 active Approvers with only FG Article now have `FG` + `FABRIC_NO_APPROVE` and all 36 active fabric sub-divisions; users 68 and 133, who already had the type, got the same 36. Undo: `Backend/prisma/rollback_approvers_fabric_no_approve_2026_12_28.sql`. Needs this code deployed before Fabric opens for them.

## 2026-12-24 — FG Create Fabric Article: "MARA-MEINS is defined as a required field"

- The merged ZUOM change was missing the `KG` fallback, so fabric created from an FG article (no UOM) sent an empty unit; 10 FG articles failed. Restored: `ZUOM = uom || 'KG'`.

## 2026-12-24 — Fabric Article: the picked UOM now goes to SAP

- `ZMM_FAB_ART_CREATION_RFC` gets `ZUOM` = `fabric_article_data.uom` (YD / KG / M) instead of the fixed `KG` (`zmmFabArtCreationService.ts`). It becomes the base unit (MARA-MEINS) and Modify cannot change it later.
- No UOM on the row (fabric created from an FG article) still sends `KG`.
- Replaces the 2026-12-22 "DB only" decision. Articles created 22–24 Dec with UOM M or YD were sent as KG.

## 2026-12-24 — Change history for GM and Fabric articles

- GM and Fabric detail pages have the same **History** button and dialog as FG (who, when, field, old value → new value, Before / After creation).
- Two new tables, same shape as `history_fg_article`: `history_gm_article` and `history_fabric_article` (applied live, `20261224_create_history_gm_fabric_article.sql`, row level security on).
- `Backend/src/services/articleHistoryService.ts` writes and reads them. Recorded: New-page edits, Created-page Modify (including GM changes confirmed later after a 524), GM Revert, GM attributes cleared at submit because the category does not use them, and a pending Fabric row refilled from the FG page.
- Not recorded: auto-built descriptions and MC description (same as FG), Reject (same as FG), variants, Excel uploads. History starts from the deploy; older changes cannot be shown.
- Fixed the same day: "Failed to load history" — GM / Fabric article ids are `uuid`, the history `article_id` is text; the read query now casts.
- Endpoints: `GET /approver/gm-articles/:id/history`, `GET /approver/fabric-article-data/:id/history`.
- The FG dialog moved from `ArticleDetailPage.tsx` to `features/approver/components/ArticleHistoryButton.tsx`, shared by all three. Not shown on Body articles.

## 2026-12-24 — FG New page: changing the major category clears attributes the new one does not show

- Before, e.g. M_BLT_TYPE stayed in the DB after M_JEANS → M_TEES_HS. It never reached SAP: `buildRfcPayload` sends only attributes in the category's grids.
- Now they are set to null in the same PUT as the category (`getAttrsHiddenInCategory`, `ApproverArticleList.tsx`); a message names them and history records them.
- Hidden = no `maj_cat_grid_values` for the category and not mandatory. A mandatory attribute with no list (98 categories for M_BLT_TYPE) still shows an old value, so it is kept and still goes to SAP.
- Never cleared: M_FAB_MAIN_MVGR_1/2, M_IMP_ATBT, ARTICLE FASHION TYPE, M_FAB_TYPE, BUYING_TYPE, M_GSM (follows M_FAB_DIV), typed fields.
- Skipped: set articles, Big Size copies, and when a grid is missing or fails to load. Existing articles are not cleaned up.

## 2026-12-24 — FG: Save & Submit blocks values that are not in the dropdown

- Reason: M_WEAVE_01 = JAQ on 1130167496 is not a value of its major category. It was picked on 1134124334 after switching the category to IB_KURTA_ST and back, then copied by Duplicate. Nothing checked saved values.
- `getInvalidDropdownValues` (`ApproverArticleList.tsx`): every visible dropdown attribute (FAB, BODY, B TRIM, V. ADD, OTH GRID-1) must hold a value of its list: `maj_cat_grid_values` of the major category (base category for a Big Size copy), or the fixed M_FAB_TYPE / BUYING_TYPE options.
- The Save & Submit popup lists attribute, value and allowed values; a click jumps to the row (B TRIM / V. ADD cells too).
- Not checked: empty values, typed fields, hidden attributes, attributes with no list, set parents (their parts are checked).
- **Modify** on the Created page runs the same check (same day): all visible attributes with the staged changes applied, before anything goes to SAP or the DB. A set article is checked against its Top part's lists.
- Page check only; the approve and modify endpoints do not repeat it.
- Of 1,289 generics approved since 2026-12-16, 193 had such a value (against today's grid).

## 2026-12-23 — Fabric / GM raw jobs: rows no longer stay PROCESSING after a restart

- PRES-05172 and PRES-05196 stayed PROCESSING in `fabric_raw_data`: the server most likely restarted after the article was created but before `flat_id` + COMPLETED were saved, and only PENDING rows were ever picked up. Both articles exist in SAP (2111085426, 2111085467); the 2 rows were linked and marked COMPLETED.
- `fabricRawDataService.ts` and `gmRawDataService.ts`: article and `flat_id` are saved in one transaction. PROCESSING rows whose 20-minute lock has expired are taken back and continue with the article they already have, so no duplicate.
- Rows interrupted by the older version (no `flat_id`) are matched on presentation no., design no. and vendor. Only taken-back rows use this lookup.
- Fabric: Gemini runs again only while the article is PENDING and at most twice (`retry_count`); after that the row completes without AI values.
- Never reset such a row to PENDING by hand: that creates a second article.

## 2026-12-23 — FG: variant sizes follow the Size Master until submit

- Sizes were fixed when a colour was added, so a pending article kept sizes later removed from `maj_cat_sizes` (33 of 136 pending normal articles with variants, mostly 3XL–5XL).
- `syncVariantSizesWithMaster` (`variantCreationService.ts`): every colour of a PENDING article gets exactly the active sizes of its major category. Missing sizes are added with the colour's photo, inactive ones deleted.
- Runs when the Variants table loads (`GET /approver/items/:id/variants`) and on Save & Submit (`approveItems`), which corrects the sizes and continues. Both return `sizeSync`; the page shows "Sizes updated to match the Size Master: …".
- Skipped: Big Size articles (B- category or a Big Size copy), articles with a variant in SAP, approved/rejected articles, categories with no active sizes.
- **Retry Variants to SAP** (created articles) runs the same check first (`forRetry`): removed sizes not in SAP are deleted, new ones added and sent. Variants with a SAP number stay. Rows with no clear SAP answer (timeout, gateway error, "already exists") are kept but not sent (`notSentSizes`), because SAP may have created them.
- User rule: always match, so a single size deleted by hand comes back. Deleting a whole colour still works.

## 2026-12-23 — Fabric Major Category upload: 262 rows in the file, 260 in the table

- Not lost data: KNITS_MIX (911601001) and WOVEN_MIX (921501001) are in the file twice. The table is unique on MC CODE + MC DES, and the upload dropped repeats silently.
- `uploadFabricArticleMaster` now names the repeated Excel rows in the message (shown as a warning) and returns `duplicates`.
- Header row is found by name. It always read from row 5, so re-uploading the **downloaded** file (header in row 1) lost its first 3 rows.
- A file with no usable rows is rejected (400) instead of emptying the table. The template's note row is ignored.

## 2026-12-22 — Fabric Article: UOM row in the FAB card

- **UOM** row below M_LYCRA on the Fabric Article tab pages (`FabricArticleList.tsx`, shared by New, Created, Rejected, FG New Articles, FG Created). Options YD (YARD), KG (KILOGRAM), M (METER). FG Articles' own FAB card is unchanged.
- New column `fabric_article_data.uom` varchar(10) (`prisma/add_fabric_uom.sql`, applied to Supabase 2026-12-22). PUT `/approver/fabric-article-data/:id` accepts only YD / KG / M.
- **DB only, not sent to SAP** (user decision, same day): `ZMM_FAB_ART_CREATION_RFC` still gets the fixed `ZUOM = KG`. No default: the row is empty until someone picks a unit.
- Locked on the Created page, like the other fields Modify doesn't cover.
- **Mandatory for Save & Submit** on the New and FG New Articles pages (check in `FabricArticleDetailPage.tsx`, red star on pending articles). Not checked by Modify on the Created pages.

## 2026-12-22 — Body article "No entry in key field MATNR" for sub-division IA (no code change)

- `ZMM_BODY_ART_CRT_V3` picks the article type from SAP table `ZMC_BODYDIV` by SUB_DIV (not from `ZMC_MASTER`). No row → empty type → "No entry in key field MATNR of header segment".
- `ZMC_BODYDIV` (prod) has 29 sub-divisions, all MTART 2176. Missing against `major_category_details` ACT: **IA, IBW, IGW**.
- Failed so far: 2 body rows, both KI_PILLOW (135330105). KI_TOWEL worked on 2026-12-18 because it was sent as IB.
- Fix: SAP team adds IA, IBW, IGW → 2176, then retry from the article page. IA worked the same day: body 2176038216 created for KI_PILLOW. IBW / IGW rows not re-checked.

## 2026-12-22 — Users: Fabric Article type for all active Approvers and Creators (data only)

- Data change in `users`, no code. 54 active APPROVER / CREATOR users: 42 blank → FG + FABRIC, 9 FG → FG + FABRIC, 3 already FG + FABRIC only got the sub-divisions.
- All 54 also got the 37 fabric sub-divisions from `fabric_article_master`; a Fabric user with none sees an empty Fabric list (`applyFabricUserScope`).
- Unchanged: Fabric-only approvers, the FG + FABRIC creator who already had fabric sub-divisions, the GM-only approver (user's choice), inactive users, GM_* roles.
- The 42 blank users could open GM pages before (blank = everything); now they can't.
- **Later the same day:** Fabric taken off all active Approvers except SATY PRAKASH (76) and kuldeep singh (123), who stay Fabric only. The other 21 are now FG only (15 of them were blank before), fabric sub-divisions removed. Creators keep FG + FABRIC.
- Undo script, Creators only: `Backend/prisma/rollback_users_fabric_type_2026_12_22.sql` (not applied).

## 2026-12-22 — Users page: FG sub-divisions from `major_category_details`

- Admin › Users FG access scope, bulk-upload template and bulk-upload check now read `GET /admin/fg-sub-divisions` (`getFGSubDivisions`: distinct `div` / `sub_div` where `mc_status = ACT`). Before: `departments` + `sub_departments` (old hierarchy tables, still used by extraction).
- Newly available for Kids: IA, IBW, IGW. No longer offered: KB, KBW, KG, KGW, KBW-SETS, INFANT, K_INNER, L_UPPER, L_LOWER, L_SETS, L_WINTER.
- Users who hold an old code keep it (shown under "Other codes", click to remove). Removing a division also removes its old codes, matched by first letter.
- Deploy: backend first (new endpoint), then frontend.

## 2026-12-22 — GM New Article: Duplicate button

- **Duplicate** button on the GM New Article detail page for PENDING articles, all GM divisions (`GMDuplicateDialog.tsx`). Same popup as FG KIDS: design number required, new photo optional, then "Open the copy". The old GM button only showed for KIDS (never a GM division) and called the FG endpoint; removed.
- New column `gm_article_data.isduplicate` (boolean, default false; `prisma/add_gm_isduplicate.sql`, applied to Supabase 2026-12-22). Prisma field `isDuplicate`.
- `POST /approver/gm-articles/:id/duplicate` (`duplicateGmArticle`): PENDING source only, inside the user's sub-divisions. Copies attributes, vendor, cost, description and photos. Not copied: colours/variants, article number, approval and SAP fields. Refused when division, sub-division or major category is empty, because they can't be filled on the copy.
- On a copy, division, sub-division and major category are locked on the page and refused by `PUT /approver/gm-articles/:id`. The header shows a "Duplicate copy" tag. MC description stays editable.

## 2026-12-21 — Workspace › HO Warehouse (photo upload to R2, ADMIN only)

- New sidebar item **HO Warehouse** under WORKSPACE, route `/ho-warehouse`, ADMIN only (sidebar + `AdminRoute`; backend under `/api/admin` = `requireAdmin`).
- Design Option A (type cards + drop zone + "Ready to upload" list), canvas https://claude.ai/artifact/XCqRzXXS43SwWqRCLzxxLg.
- Pick Body / Fabric / Accessories Article, then Browse files, Select folder or drag & drop. Photos go to R2 bucket `articlecreation` (`R2_BUCKET_NAME`) at `V2-PULSE-BODY_ARTICLE/`, `V2-PULSE-FABRIC_ARTICLE/` or `V2-PULSE-ACCESSORIES_ARTICLE/` + the file's own name (folder path from a folder pick is dropped).
- JPG/PNG/WEBP only, 10 MB each; others are listed as Skipped. Same name already in the folder → amber "Name exists · will replace", then "Replaced". Sent 5 per request.
- Backend: `controllers/hoWarehouseController.ts` (`POST /admin/ho-warehouse/check`, `POST /admin/ho-warehouse/upload` multer `images` ×10), `storageService.primaryObjectExists`. No DB table — nothing is recorded besides the R2 object and a console log line.
- Frontend: `features/ho-warehouse/pages/HoWarehousePage.tsx`, `adminApi.checkHoWarehouseNames / uploadHoWarehouseImages`.
- 2026-12-21 fixes after testing with an 861-photo folder:
  - Browse files / Select folder are `<label htmlFor>` tied to `sr-only` inputs (`ho-warehouse-files`, `ho-warehouse-folder`) — the browser opens the picker itself.
  - Freeze on folder pick = 100 full-size photos decoded at once (`loading=lazy` didn't help in the scroll box). Thumbnails now start when the row is visible (IntersectionObserver), run one at a time through a shared queue, `createImageBitmap(resizeWidth 80)` → tiny JPEG blob. Tested 861 × 5.3 MB: adding takes 39 ms, no long tasks.
  - Loader stuck 10 min with no folder picked: the "picker closed" focus listener stayed armed when the picker never took focus, so a later alt-tab turned the loader on. Now armed only if the window blurs within 1.5 s of the click, and the loader gives up after 45 s with no files.
  - Picker still not opening in the user's Chrome (clicks reached the input, no picker). Chrome/Edge now use the File System Access API (`showDirectoryPicker` with a recursive walk, `showOpenFilePicker`); other browsers keep the label → input path. Errors other than closing the picker show in a red message. The Claude app's built-in Browser pane opens no file pickers at all.
  - "Reading folder…" ran 15+ min on an 816-photo folder (files opened one by one, no progress, no limit). Now: list the folder first ("N files found"), then open files 16 at a time with "Opened X of N"; a file taking > 20 s (cloud "online only" files) is left out and counted; Cancel stops the read.
  - Limit: at most 100 photos in the list at once (`MAX_FILES`). A bigger folder/selection gives the first 100 JPG/PNG/WEBP by file name (natural order) and an amber warning "Only the first 100 photos are added at a time — N more were left out. Upload these, then pick the rest." The Chrome folder path opens only those 100 files. Non-photo files (Thumbs.db, PDFs) are no longer listed.
  - Next 100: every pick first asks R2 which names are already in the type's folder (`/ho-warehouse/check`, now up to 20,000 names) and skips them, so picking the same folder again gives the next 100 not yet uploaded. Message "N already uploaded earlier — skipped"; when none are left: "All N photos … are already uploaded". Works for Chrome folder pick (only the next 100 files are opened), Browse files, drag & drop. R2 is the memory — no DB table.
  - "Already uploaded photos came back": they were in V2-PULSE-FABRIC_ARTICLE/ (400 there) but after a hard refresh the page defaulted to Body and checked the Body folder. Now the chosen type is kept in localStorage (`hoWarehouse.type`), and new photos that already sit in another type's folder give an amber "N of these photos are already in V2-PULSE-…/ — check you picked the right type". The check reads R2, so uploads by any user count.
  - Limit raised from 100 to 200 photos per pick (`MAX_FILES = 200`, user ask 2026-12-21).
  - Name check: one `ListObjectsV2` per 1,000 keys of the folder (`storageService.listPrimaryKeys`) instead of a HEAD per file — 861 names 70 s → 0.7 s.
- Big folders (861-photo folder froze the tab): thumbnails now made only for shown rows (lazy `Thumb`), list shows 25 rows per page with Previous / Next ("1–25 of 861"; was 100 + Show more), name check runs outside the state update, header shows ready / name exists / skipped / uploaded / failed counts.
- Loaders: "Reading folder… / Opening files…" over the drop zone once the picker window closes (window focus + 400 ms) and until the files arrive — not on the click itself, after a report that the picker didn't open (cleared by the input's `cancel` event or a Cancel button); "Checking which names already exist…" bar; upload progress bar "Uploading X of N photos … %" with "Keep this tab open".

## 2026-12-16 — Frontend major category catalog from `major_category_details` (frontend JSON removed)
- New `GET /api/article-config/mc-catalog` (articleConfigController `getMcCatalog` → `listMcCatalog()` in mcCodeMapper). It returns name, MC code, division, sub-division and active (mc_status ≠ IN), using the same matching rules as the backend lookups.
- `Frontend/src/data/majorCategoryMcCodeMap.ts` keeps its sync exports (`getMcCodeByMajorCategory`, `MAJOR_CATEGORY_ALLOWED_VALUES`, `getMajorCategoriesByDivision`), now filled by `loadMcCatalog()`. `MainLayout` calls it once after login and shows "Loading…" in the content area until it finishes. A failed load doesn't block the page; it retries on the next mount.
- Dropdown lists (`MAJOR_CATEGORY_ALLOWED_VALUES`, by-division list) now show **active** categories only (IN hidden). The MC code lookup still covers all. Used on the FG/Body dashboards' major category filter and the extraction page.
- Deleted `Frontend/src/data/mc-code-list-major-category.json`. `Backend/scripts/seed-major-categories.ts` (manual one-off, May 2026) read it and no longer runs. Not touched: `data/majorCategoryMap.ts` (separate list used by majCatAttributeMap).
- Deploy: backend first (new endpoint), then frontend.

## 2026-12-16 — FG MC code / division / sub-division from `major_category_details` (mc-code-list-major-category.json removed, backend)
- `utils/mcCodeMapper.ts` rewritten: one cached read of `major_category_details` (5 min, ACT rows first, last good copy kept on DB error) serves `getMcCodeByMajorCategory`, `getDivisionByMajorCategory`, `getSubDivisionByMajorCategory` and `getHsnCodeByMcCode`. All are async; callers await them (ApproverController MC fill, simplifiedExtractionController ×2 category check, flatteningService MC + division + sub-division fallback, srmSyncService).
- Matching: name → `mc_des` first (one MC code per mc_des), then `maj_cat` only if it has exactly one MC code. IBW_THRM_W and L_CO-ORD_SET have several codes and resolve only through their mc_des names (IBW_THRM_L/U, L_CO-ORD_SET_KNITS/WOVEN, L_CO-ORD_SET).
- Compared to the old JSON: MC code and division are the same for every category in both. Sub-division now uses the table's newer values (32 differ, e.g. IB_B_SUIT_FS → IB, was KB-SETS). No longer found: M_HOLI, MW_TXT_JKT_FS, L_SKIRT_LNG_BASIC, L_T_CROP_TOP_HS (no FG articles in the last 60 days). About 190 categories found now that the JSON didn't have.
- Deleted `Backend/src/data/mc-code-list-major-category.json`. The Frontend copy followed the same day (entry above).

## 2026-12-16 — FG HSN code from `major_category_details` (hsncode.json removed)
- `getHsnCodeByMcCode` (utils/mcCodeMapper.ts) now reads `major_category_details` (TRIM mc_code → hsn_code) and caches the whole map for 5 minutes. On a DB error it keeps the last good map. It is now async; all 6 callers `await` it (ApproverController MC/HSN fill ×2 + MC change, enhancedExtractionController save, flatteningService, srmSyncService).
- Checked first: all 313 MC codes in the JSON are in the table with the same HSN; the table adds 240 MC codes the JSON didn't have; no MC code has two HSNs.
- Deleted `src/data/hsncode.json`. (The MC code JSON followed the same day — see entry above.) Backend only; GM and Fabric HSN are unchanged (their own tables).

## 2026-12-16 — Segment: JSON backup removed (`segment-ranges.json`)
- `getSegmentFromMaster` (segmentMasterService.ts) now uses only Admin → Segment Master (`maj_cat_segment`). If a major category has no rows there, the segment is null; the backup to `src/data/segment-ranges.json` is gone.
- Deleted `src/utils/segmentRangeMapper.ts` and `src/data/segment-ranges.json` (no other users). `SEGMENT_RANGE_FILE_PATH` env is no longer read.
- Checked before removing: of the 328 categories in the JSON, only L_D_JOGGER had no table rows (0 FG articles in the last 60 days).
- Unchanged: the `/article-config/segment-ranges` endpoint, which always read the table. Backend only. Docs 05/08/12 updated.

## 2026-12-16 — FG FAB card: FABRIC ARTICLE DESC uses the Fabric Article rule

- Before: the FG FAB card joined **every** filled FAB row in card order (incl. M_WEAVE_02, M_CONSTRUCTION, M_FINISH …), e.g. `K-P-SLD-RIB-MLNG-150D-180-200-97%_P_3%_LYC-NS_FNSH-54"-N_LYC`.
- Now: one shared builder, `Frontend/src/shared/utils/fabricArticleDesc.ts` (`buildFabricArticleDesc`), used by the Fabric Article pages and the FG FAB card. The FG card picks the sequence from **M_FAB_DIV**, because the FG division is MENS / LADIES:
  - K / RFD_K (Knits): M_FAB_DIV-M_YARN-M_WEAVE_01-M_LYCRA-M_FAB_MAIN_MVGR_2-M_WIDTH-**M_GSM**-M_COUNT-M_COMPOSITION
  - W / RFD_W / DNM (Woven / Denim): the same, with **M_OUNZ** in place of M_GSM.
  - The same example article now gives `K-P-RIB-N_LYC-SLD-54"-180-200-150D-97%_P_3%_LYC`.
- Used by the live rebuild effect (PENDING articles; it auto-saves when the value changes), by `handleSave` when a FAB attribute changes, and by the "Auto-fill" link. The Fabric pages behave the same as before; their builder just moved to the shared file.
- Effect: a PENDING FG article that is opened gets its stored description rewritten to the new format. Approved / Created articles are not touched.

## 2026-12-16 — Fabric Created "With variants" download fixed

- Bug: Fabric Article › Created › Download **With variants** called `/approver/fabric-article-data/export-all` with the same parameters as **All**, so it returned generic rows only.
- Fix: the frontend now sends `withVariants=1`. `getFabricArticleDataExportAll` then puts each generic row (Row Type GENERIC, SAP Article ID = fabric article number) followed by its colour variants from `fabric_variants_article_data`, linked by `generic_article_id` = `fabric_article_data.id`. Variant rows have Row Type VARIANT, Parent Fabric Article Number, Variant Color, SAP Article ID = variant article number, and the variant's SAP status and photo. Fabric variants have no size, so Variant Size is empty.
- Columns: Row Type, Variant Color and SAP Article ID come right after Fabric Article Number. Variant Size and Parent Fabric Article Number were removed (fabric variants are colour-only; the GENERIC row above is the parent). VARIANT rows have a light slate fill (`FFEEF2F7`) via the new `rowFill` option of `exportToExcel`.
- The success toast reads "Exported N articles + M variants". "All" is unchanged. At the time there were 86 fabric variants in the DB.

## 2026-12-16 — FG failed articles: plain-language `display_error`

- New column `extraction_results_flat.display_error` (TEXT, applied; SQL in `Backend/prisma/add_display_error.sql`; Prisma `displayError`). The raw SAP text stays in `sap_sync_message`.
- `Backend/src/services/sapDisplayError.ts` → `buildSapDisplayError(message, { majorCategory, mcCode })`. Rules:
  - "The transferred characteristic X does not exist" → "X does not exist in SAP for major category <MC> (MC <code>). Contact the MDM team."
  - "No entry in key field MATNR" → "Major category <MC> is not set up in SAP (ZMC_MASTER). Contact the MDM team."
  - "Classification was not possible" → "SAP could not classify this article under major category <MC> — a characteristic or value is missing in its SAP class. Contact the MDM team."
  - Any other error → NULL, and the UI shows the raw text.
- Set when the approve worker saves the SAP result (NULL on success). Cleared on revert and on the duplicate reset. Not copied by duplicate or the KIDS duplicate. Added to the getItems and getById selects.
- Backfill: existing FAILED rows were updated with the same rules in SQL.
- FG New page "⚠ SAP Remark" tooltip shows `displayError` first (bold), then "SAP message" with the raw text. The post-submit "SAP creation failed" dialog does the same.
- FG only. Fabric, GM and Body still show the raw message.

## 2026-12-15 — Second Big Size slot: add the remaining sizes later

- The **Big Size** header button (New page and Created page) now stays visible while the base has fewer than 2 Big Size articles and every existing one has its own size list (`bigSlotFree`). It hides once both slots are used, or when an old copy has no size list (that copy covers every size).
- In the popup (`existingBigs` prop), sizes that are already in a Big Size article are shown greyed and locked: checkbox disabled, that article's cost / MRP read-only, a "✓ Big A" badge and a lock icon. They can't be ticked or changed. Only the free sizes can be priced, and only the free slots can be used (`maxGroups = 2 − existing`). The new article continues the letters (Big A exists → Big B). The "Will create" section shows the existing article as a dashed "Already made" card.
- Example: Big A = 3XL already created → the button is still there → 4XL and 5XL at one price → Big B.
- No backend change: duplicate already allows a second copy with sizes that don't overlap.

## 2026-12-15 — Big Size button on the FG Created page

- When Big Size was declined on Save & Submit, it can be added later: the Created page (`/approver/created/:id`) shows a **Big Size** header button for an APPROVED MENS/LADIES article that is not B- and has no copy yet. The button appears only after the pair lookup.
- Same popup (price groups, max 2). With `fromCreated`, the dialog sends `keepLinks: true`, so each copy gets the base colours, Body / Fabric links and variants (its own sizes). The copies are PENDING on the New page ("Open Big A" goes there), and the user submits them from there.
- `duplicateItem` now accepts an APPROVED source (`fromCreated`, which always keeps links); REJECTED is still refused.
- Approve: selecting one Big copy now also brings the base's other PENDING copy (needed when the base is already approved).
- Pair strip note on a created base: "Base is created · Big Size is submitted from New Articles".

## 2026-12-15 — Big Size price groups (Option B, max 2 Big Size articles)

- Design canvas: https://claude.ai/artifact/XU7opceVk6yTmtDzFNzkFh — user picked **Option B** (size table, auto-grouped by price), max **2** groups.
- `BigSizeDialog.tsx` rewritten. It shows one row per size of the B- major category (from `/approver/sizes-for-majcat`), each with Cost and MRP prefilled from the base, markdown, and an "Article" badge (Big A / Big B / Left out). Sizes with the same cost + MRP are joined into one article. Clearing a size's cost leaves it out. Ticking sizes shows a dark "Same price" bar with **Apply**. (Fix: its Cost / MRP boxes now have a white background — they were invisible on the dark bar.) Each size's Cost and MRP can't be below the base article's cost / MRP (red box + reason; `duplicateItem` refuses it too with 400). A last column has a bin icon to leave a size out (clears its cost); a left-out size shows an undo icon that adds it back at the base cost / MRP. More than 2 distinct prices blocks Create. Each size is checked against the 15–50% markdown rule. The "Will create" cards show the base, Big A and Big B with their sizes, price and segment.
- Save & Submit popup is **no longer mandatory**: "No Big Size — submit base only" (`onDecline`) submits the base alone. `bigSizeDeclinedRef` stops the popup reopening for that article.
- Create = one `POST /approver/items/:id/duplicate` per group with `sizes`. A retry after a partial failure skips groups already made.
- New column `extraction_results_flat.big_size_sizes` (TEXT, comma list, applied; SQL in `Backend/prisma/add_big_size_link_columns.sql`; Prisma `bigSizeSizes`, added to the explicit selects). `addColorVariants` keeps only those sizes (`parseBigSizeSizes`), so the copy's variants — on create, Add Color and the approve auto-generate — use only its group's sizes. `GET /sizes-for-majcat/:mc?articleId=` filters the same way.
- `duplicateItem`: up to 2 copies per base. Returns 409 when 2 already exist, or when an existing copy has no sizes (old full copy). Returns 400 for a size already in the other copy, or one not active for the B- major category.
- `GET /big-size-pair/:id` now returns `{ base, bigs[], big }`. The page strip shows Base + Big A + Big B tabs, with Sizes in the info row. Delete acts on the open Big tab, or on the only copy. Save & Submit validates and sends all PENDING articles of the group (`bigPairPartners`).

## 2026-12-15 — GM "You have not fully maintained the descriptions" (empty GM description)
- Example: GM e5ffb77f-… (HH_T_MUG, ARON CUP 280). `gm_article_description` was empty, so ZMM_ART_CRT_V3 got a blank `ARTICLE_DES1` and SAP refused it.
- Cause: `gm_major_category_details` was reloaded on 2026-12-14 (all 2,593 rows). 4 major categories now carry new archetype names that `gm_article_description_formate` doesn't have, so `/gm-description-format` returns no format and the page builds an empty description:
  - HH_T_MUG → AR_DRINKWARE (format table has "Drinkware")
  - HF_CUSHION → AR_HOMETEX ("Home textiles")
  - HH_P_LUNCH BOX, HH_S_LUNCH BOX → AR_FOODSTORE ("Food storage")
- `archetype_nm` is used only for the description format. Fix is data only: point those 4 categories at the existing format names (SQL given to the user, not run). A typed description also unblocks a single article.

## 2026-12-14 — Big Size popup is mandatory on Save & Submit (MENS / LADIES)

- FG New page (`ArticleDetailPage.handleApproveClick`): Save & Submit on a PENDING MENS / LADIES article that is not B- and not a set, with no Big Size copy (checked against `/approver/big-size-pair/:id`), first passes the normal mandatory checks, then opens `BigSizeDialog` in **submit mode**. There is no skip — Cancel submits nothing.
- Submit mode: title "Big Size article needed to submit", button "Create Big Size & Submit both". Before the copy is made, unsaved cards (B TRIM / V. ADD / PKG / CMP) are saved so the copy gets them. Then `POST /approver/items/:id/duplicate` with `keepLinks: true`; the page reloads the pair and continues the normal submit (both articles' checks + confirm; `/approve` sends both).
- Backend `duplicateItem` `keepLinks`: the copy keeps colour, Body Article No./Desc and Fabric Article No./Desc; every base colour (BOM colour + Add Color colours, with photo) is added as variants with the B- major category's sizes (`addColorVariants`). Blocked with 400 if the B- major category has no sizes in the Size Master.
- The header **Big Size** button is unchanged (copy without colour / links, success screen, open the copy).
- Speed fix (same day): Save & Submit waited for a fresh `/big-size-pair` call before opening the popup. Now `bigPairCheckedRef` remembers that the page's own pair lookup for this article has finished, and the popup opens at once like the header button. The server call only runs if that lookup hasn't returned yet.

## 2026-12-14 — FG FAB card: M_FAB_VDR shown as M_FAB_TYPE
- Text only. `CARD_LABEL_OVERRIDES.fab_vdr = 'M_FAB_TYPE'` in `ApproverArticleList.tsx`, plus the Save & Submit missing-field name in `ArticleDetailPage.tsx`.
- Unchanged: field `fabVdr`, DB column `fab_vdr`, values NOMINATED/NON-NOMINATED and their logic, Excel export headers, Pool B uploader, extraction page label. Frontend only.

## 2026-12-14 — FG approval → SAP worker stuck since Fri 2026-12-11 (107 PENDING)
- Symptom: FG Created page "Queued"/"SAP …" on every article approved since Fri 11 Dec 03:53 UTC; 107 generics `sap_sync_status = PENDING`, message null. Last SYNCED 08:43 UTC Fri.
- Other crons still run (vendor sync 13 Dec), so the server is up; only `runApprovalSyncTick` stopped. The 08:44 UTC batch claimed 5 rows (lease to 08:59) and never wrote back, so the in-memory `_approvalSyncRunning` flag stayed true and every later tick returned at once. No watchdog resets it; only a restart does.
- Batch: K-17 (L_KURTI_ST), BB-M, BB-D, BB-FF (L_T_TOP_HS), V-2051 (JG_T_SKRT_TOP_ST). SAP prod check: **V-2051 WAS created as 1132142040** (MAKTX matches, ERSDA 20261211) but the app never recorded it; the other 4 are not in SAP.
- Before restarting: mark V-2051 (flat id e1a61a77-…) SYNCED with 1132142040, or the restart re-sends it and creates a duplicate. Its variants and image then go through the retry path.
- Order actually done: backend restarted first, then V-2051 marked SYNCED with 1132142040. SAP still has only one V-2051, so no duplicate.
- After the restart nothing is claimed (no `sap_lock_until` set, 113 PENDING at 03:11 UTC), although the claim query finds 113 rows. So the worker tick isn't running on prod. Check the server log for `[ApprovalSync Cron] enabled` and `DB circuit open`.
- **Correction (03:14 UTC):** the vendor sync is NOT behind `ENABLE_CRON` (index.ts ~440, before the `cronEnabled` block), so it running didn't prove the crons worked. Every `ENABLE_CRON` job stopped Friday: SRM raw processing (5 raw_articles PENDING since 11 Dec 09:39 UTC, last COMPLETED 08:41), GM raw (gm_article_data last updated 10:25), and the approval worker. So the running backend has crons off (`ENABLE_CRON`≠true, or `NODE_ENV`≠production), or the process that runs the crons is down. Check the env and the startup log line (`[GmRaw Cron] Disabled …` vs `[ApprovalSync Cron] enabled`).
- **Watchdog built (not deployed)** in `ApproverController.runApprovalSyncTick`. If a batch runs longer than `APPROVAL_SYNC_MAX_TICK_MS` (default 20 min, longer than the 15-min lease), the next tick abandons it: that batch's still-PENDING rows become FAILED with "No answer from SAP … check SAP before Retry SAP sync", and the flag is freed. They are never re-sent automatically. A run id stops a late-returning old run from clearing a newer run's flag. Backend only.

## 2026-12-10 — Denim "Create Fabric Article" failing: DENIM_MIX missing from fabric_article_master

- FG FAB card → Create Fabric Article maps every DNM fabric to `DENIM_MIX` / mc_des `DENIM_MIX` (`ApproverController.ts` ~8347). `zmmFabArtCreationService` needs a `fabric_article_master` row for maj_cat + mc_des.
- `fabric_article_master` was reloaded on 2026-12-08 07:56 UTC (261 rows). `KNITS_MIX` + `WOVEN_MIX` came back, `DENIM_MIX` did not. Last good Denim create 04:01 that day; 7 rows FAILED since (12-08 → 12-10).
- SAP prod values from the earlier synced DENIM_MIX articles (2111084747 / 2111084725): MATKL `930401001` (T023T "DENIM_MIX"), STEUC/HSN `52114200`, MTART `2111`.
- Fix is data only: row inserted 2026-12-10 (fabric_article_master id 262). The 7 FAILED rows still need resubmitting. No code change.

## 2026-12-09 — GM search finds presentation number

- GM dashboards (New / Created / Rejected) search box already said "PPT no", but `buildGmArticleDataWhere` did not search `ppt_number` → "PRES-05037" found nothing (7 GM rows have it).
- Added `pptNumber contains (insensitive)` to the GM search OR. The GM Excel export uses the same where, so it follows. Backend only.

## 2026-12-10 — Big Size copy: base major category for segment + grids (`big_size_base_maj_cat`)

- New column `extraction_results_flat.big_size_base_maj_cat` (VARCHAR 100, applied, back-filled for existing copies; SQL appended to `Backend/prisma/add_big_size_link_columns.sql`; Prisma `bigSizeBaseMajCat`). Set by the Big Size copy (`duplicateItem` bigSize) to the base's major category; a plain duplicate clears it. Added to the 6 explicit list/detail selects.
- Wherever a Big copy needs master data that has no B- rows, the base major category is used: Segment Master (card auto-segment, startup segment backfill), mandatory grid + dropdown grid (card visibility, Save & Submit checks, grid preloads incl. the pair partner), consumption / CMP presets on the card, and the SAP create / modify payload tiers (`zmmArtCreationService` buildRfcPayload + buildModifyChangesPayload). The page still shows, and SAP still gets, the B- major category / MC code.

## 2026-12-10 — Big Size copy linked to its base article

- New nullable columns on `extraction_results_flat` (applied 2026-12-10, `Backend/prisma/add_big_size_link_columns.sql`, Prisma `bigSizeId` / `bigSizeGenericArticle`), indexed on `big_size_id`.
- Set on the **Big Size copy** only: `big_size_id` = the base (Normal) article's id; `big_size_generic_article` = the base's SAP article number (`article_number`, else `sap_article_id`) — empty while the base is still PENDING. The base row is not changed; its copy is found with `big_size_id = <base id>`.
- One Big Size copy per base: a second attempt returns 409 "This article already has a Big Size article". A plain Duplicate never carries the link.
- Base / Big size tabs — **Option A built** (canvas https://claude.ai/artifact/GPV5HR7L1vfKzq4kNFzoH6):
  - New `GET /api/approver/big-size-pair/:id` → `{ base, big }` from either side (big null = no pair).
  - `ArticleDetailPage` shows a Set-Article-style **Big Size pair** strip above the cards only when a pair exists: tabs `<major category> · Base` and `B-<major category> · Big size` with status dots, plus a line with the active article's major category, MC code, cost, MRP, segment and status.
  - Switching tabs asks first if costing cards are unsaved (guardLeave), loads the other article via `/approver/items/:id` and swaps it into the current ◀ ▶ slot, so Save & Submit / Reject act on that article alone. If the other article is in another flow (Created / Rejected) it opens on its own page.
  - Big Size button hidden when the base already has a Big copy; after creating one and choosing "Stay here" the strip appears.
  - **Delete B-… button** in the strip (only while the Big copy is PENDING, no article number): confirm popup, then `DELETE /api/approver/big-size/:id` removes the copy and its colours (`fg_variants_article_data` by generic_article_id). The base stays; if the copy was open, the base takes its place in the ◀ ▶ list and the Big Size button shows again.
  - **One Save & Submit for the pair (like Set articles):** Save & Submit on either tab validates both articles — the other one's missing fields show in the same "Fill required fields first" list as `Base: …` / `Big size: …`, and clicking one opens that tab and jumps to the field. `approveItems` adds the other PENDING article of the pair to the ids, so both are approved and created in SAP together.
  - Switching tabs keeps the strip on screen (no collapse): the clicked tab turns active at once and the info line shows a shimmer until the other article has loaded. Strip note now reads "Save & Submit sends both together".
  - Slow strip fix: the pair lookup was a full table scan (~300 ms in the DB) — no planner statistics for the new column + `ORDER BY created_at` picked the created_at index. Ran `ANALYZE extraction_results_flat (big_size_id)` (now 0.3 ms via `idx_extraction_results_flat_big_size_id`), dropped the ORDER BY, and the page only asks for the pair on MENS / LADIES articles.
  - `big_size_generic_article` is filled on the Big copy from the base's `article_number` / `sap_article_id` the next time the pair is opened (`GET /big-size-pair/:id`) after the base is created.

## 2026-12-10 — Big Size copy: major category fixed to B-<major category>

- The Big Size popup no longer has a major category picker. It shows **B-<article's major category>** locked (with MC code and sub-division), looked up via new `GET /api/user/big-size-major-category?division=&majorCategory=`.
- If B-<major category> is not in `major_category_details` the popup says "First add the Big size major category … to the Major Category master"; if it is there but **IN**, it says to activate it first. Cost/MRP and the Create button stay disabled.
- Big Size button is hidden on articles whose major category already starts with `B-`.
- Backend `duplicateItem` (bigSize) now derives the major category as `B-` + source major category, refuses B- sources, and gives the same not-added / inactive messages.
- Cost and MRP are **pre-filled from the base article** (still editable and validated 15–50%). Segment now comes from the **base** major category's Segment Master range at the MRP (maj_cat_segment has no B- rows), falling back to the base article's segment — same in the popup preview and in `duplicateItem`.
- 112 B- major categories are already in the master (96 ACT, 16 IN). Big size sizes are added by the user through the Grid Data (expenses) page.

## 2026-12-09 — FG New page: Big Size copy (Option A, UI first step)

- New **Big Size** button before Reject on the FG New article page — only for PENDING MENS / LADIES articles.
- Opens `BigSizeDialog.tsx` (design canvas https://claude.ai/artifact/6s6qmv2NGhTcqbZJvJ9dSt, Option A): mandatory **Big size major category** (active MCs of the same division, current MC excluded, "B-…" sorted first) + mandatory **Cost (₹)**.
- Creates a PENDING copy via `POST /approver/items/:id/duplicate` with `{ bigSize: true, majorCategory, rate }`: all attributes + cards copied, design no. kept; major category, sub-division, mc_code (from major_category_details) and rate replaced. Variants not copied. Success step → "Open the copy".
- `GET /user/major-category-hierarchy` now also returns `mcCode`.
- Follow-up (same day): popup also asks **MRP (₹)** — required, suggested from cost (30% markdown, next ₹25), must give a **15%–50% markdown** (same rule as OTH GRID-1; checked in the popup and in the backend). Copy gets the new MRP, **segment** from the NEW major category's Segment Master range (`maj_cat_segment`, empty if no range covers the MRP — shown live in the popup), and an **empty base colour** (`colour`).
- Not done yet (roadmap): size-type master, Normal→Big mapping master, pair link columns, grid sync, SAP split. No "B-" major categories exist in major_category_details yet.

## 2026-12-09 — MRP / vendor modify lock shared with PO Wise

- Request: Shubham (PO Wise) — one article must never carry two MRPs or two vendors; the portal's Modify (Z_ART_PATCH_RFC_V69) follows the same rule as PO Wise.
- Source: v2srm `public.po_mod_article_lock(p_article, p_root)` (the function PO Wise uses; service_role only) over `/rest/v1/rpc` with `SRM_SUPABASE_SERVICE_KEY`. Returns GRC date, stock pcs, open Pre-POs / SAP POs.
- `grcLockService`: `articleLockFromSrm`, `modifyLockMessage` (order: 1 GRC — SAP EKBE or v2srm, 2 stock, 3 "Pre-PO created: PRE-PO-xxxx … raise it from PO Wise", 4 "PO created: 51xx … PO Modification in PO Wise"), `modifyLockBeforeSap` (SAP EKBE + v2srm in parallel, fail closed), `sapMrpOf` (MARA.FREE_CHAR), `vendorAccountGroup` (LFA1.KTOKK), `FG_BLOCKED_VENDOR_GROUPS` (env `FG_BLOCKED_VENDOR_ACCOUNT_GROUPS`, default `ZFCC`).
- FG Created (`grcBlockForChanges` in validate-modify + modifyItem SAP path) and GM Created (`gmModifyBlock`, cost + MRP) run it right before SAP. `/items/:id/grc` and `/gm-articles/:id/grc` (greying out) now use the v2srm lock instead of `article_last_grc`.
- MRP already in SAP: validate-modify returns `sapAlready: ['FREE_CHAR']`; the FG / GM pages drop FREE_CHAR from IV_CHANGES (DB-only save if nothing is left) — no second VKP0 set. modifyItem drops it server-side.
- Vendor: new vendor must exist in SAP LFA1 and not be a blocked account group. V69 already writes EXTWG to the generic and every size (checked in prod on 1130167189 / 1134124903).
- UI note label: "MRP / vendor locked:" (FG), "Cost / MRP locked:" (GM).
- Tested read-only: 2111084778 free; 1210053573 → GRC; 1134123160 → "Pre-PO created: PRE-PO-2026-3498".
- Deploy: backend first (validate response gains `sapAlready`; old frontend ignores it), then frontend. No SQL.

## 2026-12-08 — Fabric variants: NET_PRICE = MRP = rate

- Cause: Add Color saved fabric variants with `mrp` = parent rate but `rate` NULL, so `ZMM_VAR_ART_CRT_V8` got an empty NET_PRICE → SAP info record net price 0.00 (e.g. 2111084778001).
- `zmmFabArtCreationService.submitFabricVariants`: one price (variant rate → variant mrp → parent rate) is sent as both NET_PRICE and MRP_TYPE, and saved back to the variant's `rate` only.
- `ApproverController` Add Color (fabric): new variants get `rate` = parent rate; `mrp` stays empty in the DB from now on (still sent to SAP as MRP_TYPE).
- Data: `fabric_variants_article_data` backfilled `rate = mrp` for all 60 rows (all had rate NULL). Variants already in SAP keep net price 0 there until fixed in SAP.

## 2026-12-08 — Fabric article create: rate also sent as MRP_CHAR_VAL

- `zmmFabArtCreationService.buildImData` now fills `MRP_CHAR_VAL` with the row's `rate` (was blank) in the `ZMM_FAB_ART_CREATION_RFC` call. Rate keeps going where it went before.
- This is the shared create function, so the Fabric New page submit and FG "Create Fabric Article" (button hidden) both send it. Backend-only change.

## 2026-12-08 — GM articles: MRP markdown must be 15–50% (like FG)

- `GMArticleList.tsx` BOM card: a typed MRP is refused when the markdown ((MRP − rate) ÷ MRP) is below 15% or above 50%. The error names the allowed range for the current rate and the box goes back to the old value.
- The allowed range (₹min – ₹max) shows in small grey text under the MRP box whenever a rate is set.
- Rate → MRP auto-fill is unchanged (rate × 1.3 = 23.1% markdown, inside the range). No snap to 25 (FG-only).
- Applies on New and Created (Modify) pages; frontend only.

## 2026-12-08 — GM Created page: Modify works (like FG)

- **What was broken:** the GM Modify handler was an old copy of FG's. It sent FG characteristics (M_COLLAR_TYPE …) to SAP and saved through the FG endpoints (`/approver/items/:id/...`), which can't find GM ids.
- **What can be edited now** (the user's choice):
  - All GM_* attributes, Fashion type and BUYING_TYPE.
  - COST/RATE and MRP, for ADMIN / APPROVER / GM_APPROVER. Segment follows them, as on the New page.
  - Vendor, division, sub-division, major category and design number stay locked.
- **SAP (`Z_ART_PATCH_RFC_V69`, only changed values):**
  - GM_* go under their own name.
  - Fashion type goes as FASHGRD, rate as NORMT, MRP as FREE_CHAR (SAP also rewrites VK12 for the generic and its variants), segment as PLGTP.
  - BUYING_TYPE and the article description are DB only. V69 has no description (MAKTX) key, and an unknown key makes V69 reject the whole change. **Pending: the ABAP team adds MAKTX to V69.**
- **New backend routes:**
  - `POST /gm-articles/:id/validate-modify` checks:
    - price rights;
    - segment E/V/P/SP;
    - no change still waiting for SAP;
    - GRC lock (SAP EKBE, fail closed) when rate/MRP change;
    - values in `gm_major_category_grid_values`.
  - `POST /gm-articles/:id/modify` saves the DB and copies rate/MRP to `gm_variants_article_data`.
  - `POST /gm-articles/:id/modify-pending` and `GET /gm-articles/:id/modify-pending`.
  - `GET /gm-articles/:id/grc`.
  - All write routes use the new middleware `requireGMModifyRights`: the FG modify roles plus GM_APPROVER and GM_CREATOR.
- **Timeout (524):** parked in `fg_modify_pending` with `changes._articleType = 'GM'`. The existing worker confirms the change from SAP, then calls `modifyGmArticle`. The page shows the same banner and notification as FG. No DB change needed.
- **Card (`GMArticleList`):** cost and MRP unlock for the price roles. A GRC hit (v2srm) greys them out and shows a slate "GRC lock" note in the BOM card.
- **Deploy:** backend first, then frontend.

## 2026-12-04 — Vendor master sync at 11:00 + 15:00 IST; purchasing-blocked cron removed

- **New schedule (`index.ts`):** the vendor master sync (v2srm `vendors`) now runs at **11:00 and 15:00 IST**. Before, it ran at 02:00 and 15:00.
- **Removed:** the separate 06:00 / 12:00 IST purchasing-blocked cron, at the user's request. The vendor master sync already sets `purchasing_blocked` and `purchasing_blocked_synced_at` for every vendor.
- **`vendorBlockedSyncService.ts`** now keeps only `SRM_SUPABASE_URL`, `srmSupabaseKey()` and `blockedVendorSubmitMessage()`. The Save & Submit block on purchasing-blocked vendors and the hiding of blocked vendors in vendor search both still work.
- **Admin card:** now reads "Daily at 11:00 AM and 3:00 PM IST".
- **Side effect:** a vendor that disappears from v2srm keeps its last blocked flag. The removed cron used to reset it to NULL. On 2026-12-03 no vendor of ours was missing from v2srm.

## 2026-12-03 — Vendor master now syncs from v2srm `vendors` (not the DAB API)

- **Why:** vendor 0000204385 (NAPOLEON INTERNATIONAL) was created in SAP on 02-12-2026 and reached v2srm `vendors` the next day. It never reached the DAB API (`DY_SUPPLIER_MST`), so it was missing from `master_vendor_details` and the vendor search.
  - Our table matched DAB exactly: 10,389 vendors each.
  - v2srm had all 10,389 plus 6 newer ones: 204385, 204388, 204391, 607134, 607146 and 607163.
- **`vendorMasterSyncService.ts`** now reads v2srm REST `vendors`, 1,000 rows per page, and upserts into `master_vendor_details`.
  - **Vendor codes:** stored without leading zeros, as before. The ~66 codes that appear twice in v2srm (with and without zeros, same data) become one row each.
  - **`merge_vendor_code`:** "0" or empty is stored as null. DAB used "0" for "not merged"; v2srm uses null.
  - **Purchasing block:** the sync also sets `purchasing_blocked` and `purchasing_blocked_synced_at`.
  - **Safety:** if v2srm returns fewer than 1,000 vendors, the sync stops and changes nothing. It never deletes a vendor.
- **Schedule (`index.ts`):** the sync now runs at **02:00 and 15:00 IST**; before, it ran only at 02:00. v2srm loads new SAP vendors around 14:00 IST, so the 15:00 run picks them up the same day.
- **Shared helpers:** `SRM_SUPABASE_URL` and the new `srmSupabaseKey()` are exported from `vendorBlockedSyncService.ts` and used by both vendor syncs.
- **Key needed:** the public anon key now gets **401** on v2srm `vendors`. Production must have **`SRM_SUPABASE_SERVICE_KEY`**, or both this sync and the purchasing-blocked sync fail.
- 2026-12-04: the card label now reads "Daily at 2:00 AM and 3:00 PM IST" (it still said 2:00 AM only). The first v2srm run, at 02:00 IST on 04-12, synced 10,401 vendors, including 204385.
- **Admin page wording:** the Vendor master card now shows source "v2srm vendors", and the Sync Now text and the Vendor Master table title no longer say "DAB".

## 2026-12-02 — GM Rejected page: Revert (ADMIN), same as FG

- **Backend:** `ApproverController.revertGmRejected` with two routes, both `requireAdmin`: `POST /approver/gm-articles/revert` takes `{ ids }`, and `POST /approver/gm-articles/:id/revert` takes one id.
  - It moves `gm_article_data` rows from REJECTED to PENDING. It resets `sap_sync_status` to NOT_SYNCED and clears `sap_sync_message`, `approved_by` and `approved_at`.
  - Any REJECTED `gm_variants_article_data` rows of those generics go back to PENDING too.
  - Rows that aren't REJECTED are skipped. A single-id call on a row that isn't REJECTED returns 400.
- **GM dashboard (`GMArticleDashboard.tsx`):** on the Rejected tab, ADMIN gets "Revert selected" in the shared `ArticleListHeader`, with a confirm dialog, like FG.
- **GM detail page (`GMArticleDetailPage.tsx`):** ADMIN gets an amber "Revert" button on a REJECTED article, with a confirm dialog.
- There is no GM history table, so nothing is logged (FG writes to `history_fg_article`).

## 2026-12-01 — Snowflake sync fixed: B TRIM columns added; old Windows task removed

- The sync failed with "Supabase has columns the Snowflake table lacks". The failing run was the Windows task `sync_flat.py`.
- The 27 B TRIM columns from 27-Nov (`bt_collar_type` … `rib_final_cost`) were added to `V2RETAIL.BRONZE.ARTICLE_CREATION_EXTRACTION_RESULTS_FLAT`: lower-case quoted, TEXT / NUMBER(p,s) matching Supabase. SQL is in `Backend/prisma/migrations/20261201_snowflake_add_btrim_cols.sql`; it ran OK on 2026-12-01.
- `fg_ai_attributes`: the backend sync excludes it (since 25-Nov), but `sync_flat.py` doesn't. The user chose to **disable the Windows task "Article Flat to Snowflake"** and keep only the backend sync (Sync Now + prod cron 00:00 IST).
- The sync log confirmed the backend runs in production every night (`cron`, `production@…`; it failed on 27–30 Nov only because of the missing columns). A Sync Now after the ALTER returned OK: 1,051 rows, 34,620 = 34,620.
- Windows task **removed** (Unregister-ScheduledTask) at the user's request. Its definition is backed up at `C:\jobs\snowflake-sync\Article-Flat-to-Snowflake.task.xml`; restore it with `Register-ScheduledTask -Xml (Get-Content <file> -Raw) -TaskName "Article Flat to Snowflake"`. The backend sync is the only sync now.

## 2026-12-01 — GRC lock: no MRP / vendor change after goods receipt (Buying Portal rule)

Request from Shubham: once goods are received (GRC) for an article, its MRP and vendor can't be changed from the portal; MDM raises it in SAP.
- `services/grcLockService.ts`:
  - `grcFromTable` reads v2srm `public.article_last_grc` over REST with `SRM_SUPABASE_SERVICE_KEY` (anon has no SELECT; hourly refresh; some non-apparel articles missing).
  - `grcFromSap` reads MARA (SATNR = generic) to get the variants, then EKBE `VGABE = '1'` with RFC_READ_TABLE: 8 numbers per call, ROWCOUNT 1, stopping at the first hit.
  - `grcLockMessage` builds the exact text from the mail.
- **Backend:**
  - `grcBlockForChanges` runs in `validateModify` (just before the page calls the RFC) and in the server-side `modifyItem` SAP path. It returns 409 when MRP or vendor really changes and SAP has a GRC.
  - Fail-closed: if SAP can't be read, the change is blocked with "try again in a minute".
  - New `GET /approver/items/:id/grc` (table only) is used for greying out.
- **FG Created page** (ApproverArticleList, Modify mode): if the table shows a GRC, MRP, RATE (a RATE edit rewrites MRP), vendor code and vendor name are locked, with a slate "GRC lock" note at the top of OTH GRID-1.
- Tested on PROD, read-only:
  - 1132125213: table 24-Dec-2025; SAP first hit 1132125213002, 10-Feb-2026, PO 5800647224 (locked).
  - 1110145341 and 2138002353: none (free).
  - 2110014088 (PAPER): missing in the table, but SAP catches it (29-Mar-2025, PO 5800468478).
  - Each check takes about 1–2 s.
- Prod needs `SRM_SUPABASE_SERVICE_KEY` set. Without it there is no greying out, but the SAP check still blocks.
- Mail note: V69 now writes VKP0 for every variant at about 10 s per number in PROD. A 10-variant article is therefore about 100 s, so the fg_modify_pending timeout path will be common.

## 2026-12-01 — FG FAB card: FABRIC ARTICLE DESC pick also fills the FAB attributes

- FABRIC ARTICLE NO. already filled M_FAB_DIV … M_LYCRA from the picked fabric_article_data row. FABRIC ARTICLE DESC filled only number / desc / AUTO-BGT, on purpose since 2026-11-12. Both now use one helper, `fabPickUpdates`, in ApproverArticleList.
- The helper fills number, desc and the 14 FAB attributes; null clears the field. AUTO-BGT = the fabric rate; if M_FAB_VDR = NOMINATED, ACT-V2 = the rate.
- Small change: a DESC pick with no rate no longer blanks AUTO-BGT; it is left as is, same as NO.
- Frontend only.

## 2026-12-01 — FG BODY card: picking a body article fills the body attributes

- Before: BODY ARTICLE NO. / DESC smart search (precise_body_article_consumption) filled only `bodyArticle`.
- `searchPreciseBodyArticle` now also returns `attributes`, the 16 columns m_neck_type … body_style, m_length, keyed by column name.
- ApproverArticleList `buildPreciseBodyUpdates`: picking a result (NO. or DESC box) sets every BODY attribute from that row via SMART_ATTR_PARAM_MAP. An empty or `-` value clears the field, the same rule as applyBodyArticleRow, so no stale FG value is left. BODY ARTICLE DESC is then rebuilt with buildBodyDescription.
- Works on New pages (saved at once) and Created pages (staged for Modify). M_SET isn't in the table, so it's left as is.
- Data note: some precise rows have gaps or other codes. For example, 2176017722 has m_fit `REG` (not REG_FIT) and no body_style, so required M_FIT / M_BODY_STYLE may need fixing by hand.

## 2026-12-01 — FG Created Modify: timed-out SAP calls are confirmed later (fg_modify_pending)

Why: Z_ART_PATCH_RFC_V69 with FREE_CHAR (MRP) rewrites VK12 for the generic and every variant. It ran longer than Cloudflare's 100 s (524), but SAP still finished. Our DB was never saved, and each repeat click re-sent MRP and rewrote VK12 again (seen on 1110143882, 30-Nov).

- **Page (ArticleDetailPage onModify):**
  - The SAP proxy call has a 115 s abort.
  - A 524/504, an abort, or "Failed to fetch" (Cloudflare's 524 page has no CORS headers) counts as a timeout, not an error.
  - On timeout it posts `{changes, ivChanges}` to `POST /approver/items/:id/modify-pending`, shows an info toast, adds a bell item and shows a slate banner "Modify waiting for SAP".
  - The banner polls `GET /items/:id/modify-pending` every 60 s and refetches the article when the row turns DONE.
- **Backend:**
  - New table `fg_modify_pending`; SQL in `prisma/migrations/20261201_add_fg_modify_pending.sql`, plus the Prisma model `FgModifyPending`.
  - `runModifyPendingTick` (index.ts, every 5 min, ENABLE_CRON gate) checks PENDING rows from 10 min old, then every 5 min.
  - `modifyPendingService.checkSapHasChanges` reads SAP with RFC_READ_TABLE (read-only). MARA keys (NORMT, FREE_CHAR, FASHGRD, PLGTP, EXTWG, BISMT) come from MARA; characteristics come from INOB (026, MARA), then AUSP, with names from CABN. Numbers are compared numerically; EXTWG/BISMT ignore leading zeros.
  - **Match:** runs `modifyItem` with `skipSap: true` as the original user (History, modify_user, description and variant sync all as normal), then DONE.
  - **No match after 30 min:** FAILED with the differing keys; the DB is unchanged.
  - The RFC is **never** re-sent.
- `validateModify` returns 409 while a PENDING row exists for the article, so nobody re-sends and VK12 isn't rewritten twice.
- **Bell:** notifications are stored only in the browser, so AppSidebar polls `GET /approver/modify-pending/notifications` every 60 s. Each DONE/FAILED row is returned once (`notified_at`) to the user who created it.
- Tested: the SAP read-back on 1110143882 matches 210/300/C/K/P and reports mismatches correctly.
- Table applied to the DB 2026-12-01. **Deploy order:** backend first, then frontend.

## 2026-11-30 — Image swap 1116137699 ↔ 1116137704 (data fix, no code change)

The photos of the two articles (same vendor 201394 and PPT FT-70E376D4) had been swapped.
- 1116137699 (design 4050, COF_BRWN) now has the photo that was on 1116137704; 1116137704 (design 4040, CHO_BRWN) has the photo that was on 1116137699.
- The clean source was each article's unstamped variant image `<art>-<COLOR>.jpg`.
- Generic `<art>.jpg` was re-stamped with the target article's own label and the original date 2026-10-20 (watermark.py takes a `date` key). Variant images stay unstamped.
- No `_OLD` copies were made; old_image_url is unchanged.
- `image_url` of both generics and all 16 variant rows got `?v=1796024764406` so the CDN and thumbnail caches refresh.
- The live files were checked against the new files (md5 match).
- Originals are backed up in the session scratchpad `imgswap/cur`.

## 2026-11-30 — FG Created: admin can modify RATE / MRP (→ SAP NORMT / FREE_CHAR, segment → PLGTP)

- FG Articles › Created, OTH GRID-1: RATE / COST and MRP are editable for **ADMIN** only (ApproverArticleList `MODIFY_LOCKED_FIELDS`). As on the New page, RATE recalculates MRP and MRP sets SEGMENT.
- ArticleDetailPage `MODIFY_FIELDS`: `rate → NORMT`, `mrp → FREE_CHAR`, `segment → PLGTP`, sent through Z_ART_PATCH_RFC_V69. They are sent only when the value really changed.
- In the FM (DEV source, Vaibhav, 26/30-Nov): NORMT = direct MARA update. FREE_CHAR = MARA free char via BAPI_MATERIAL_MAINTAINDATA_RT **plus** the VK12 VKP0 price (A073) of the generic and all variants. It fails with NO_VK12 if there is no current VKP0 record. PLGTP is checked against TWPT.
- Backend: modifyItem unlocks rate/mrp/segment for admin, and the non-skipSap path sends NORMT/FREE_CHAR/PLGTP too. validateModify returns 403 for non-admin and 400 if the value isn't > 0.
- User decision: allowed at any time (no 15:00–19:00 block), even though FREE_CHAR touches every store's price.
- **PROD FM doesn't have these keys yet**: a test-mode call on 1111125803 returned UNKNOWN for FREE_CHAR, NORMT and PLGTP. The SAP team must transport V69 first; until then an admin price change fails with "attr not found" and nothing is saved.
- Deploy: backend first, then frontend.
- **Later the same day:** opened to **APPROVER** too (ADMIN + APPROVER). On FG Created (Modify), SEGMENT is now a hand-picked dropdown E / V / P / SP (→ PLGTP) for those roles; it still re-fills from MRP when RATE/MRP change. validateModify checks the role (403) and the segment value (400). ARTICLE FASHION TYPE (→ FASHGRD) was already editable on Modify; no change.

## 2026-11-30 — FG variant queue for older articles (SAP quiet window 15:00–19:00 IST)

Why: SAP PROD locks every store (45,736 MBEW locks on 25-Nov) when **older** articles get new variants in the afternoon. Akash (SAP/PO Wise) asked that new articles keep going any time, but work on older articles wait until 19:00 without dropping anything.

- **Older** = generic's `approvedAt` (IST date) is before today. No date → older. New articles (approval worker path) are never held.
- `Backend/src/utils/sapQuietWindow.ts`: `isInQuietWindow`, `isOlderArticle`, `getQuietHours`. Hours come from env `SAP_QUIET_FROM_HOUR` (15) / `SAP_QUIET_TO_HOUR` (19), the same values as PO Wise's `po_settings`, which is in their Supabase, not ours (user chose our own config, 2026-11-30). If from = to, the window is off.
- `retryVariants` (FG Created "Retry Variants to SAP"): in the window, for an older article the variants are set to `sap_sync_status = 'QUEUED'` with a message, and the endpoint returns 202 "queued". The retry also picks up QUEUED rows, so a manual retry after 19:00 sends them at once.
- `ApproverController.runQueuedVariantTick` runs every 60 s (index.ts, ENABLE_CRON gate). Outside the window it takes the oldest-queued generics, `SAP_QUEUED_VARIANT_CONCURRENCY` (2) at a time and `SAP_QUEUED_VARIANT_CHUNK` (10) variants each per turn, one by one. It re-checks the window before every variant, uploads the image and sends the PO Wise handoff.
- Restart-safe: the queue is in the DB. Each variant is marked `SENDING` just before its call. A `SENDING` row older than 15 min (cut off by a restart) becomes FAILED with "check in SAP before Retry". It is not re-sent automatically, to avoid duplicates.
- UI: VariantSubTable shows "Queued · after 19:00" / "Sending to SAP…" (slate). The ApproverItem `sapSyncStatus` type was widened. No DB migration; `sap_sync_status` is varchar(20). The 1,521 old PENDING variants are untouched.
- Not covered yet: FG Created Modify / Pool B attribute patches, Fabric + GM variants, SRM's srm-fastppt-mdm, plant-scope of extension (SAP FM side).
- Deploy: backend first, then frontend.

## 2026-11-27 — GM create "Specify an internal interval" (investigation, SAP config, no code change)

GM row 8e251140 (HH_P_CLOTH CLIP, MC 231002001) → `ZMC_MASTER` MTART 1211 → `T134` NUMKI = 80, but NRIV 80 is the external 1265 range. The correct ranges for 1211 are F1 (internal 1211090001–1211999999) and 71 (external). Fix is SAP config (OMS2): NUMKI F1, NUMKE 71, then Retry the 7 failed rows. 37 MCs use 1211. Side note: 1212/1213/1215/1231/1242/1264/1265 point NUMKI at 36 (the 1251 range).

## 2026-11-27 — Pool B "OK" but value not shown in ZMM43 (investigation, no code change)

Some articles have two KLART 026 objects: MARA (where the patch FM writes) and an older MARAT. ZMM43 (ZMM_ARTICLE_MASTER_REPORT) reads values through BAPI_MATERIAL_GETCHARMERCHHIER, which returns the MARAT values (blank when the value is no longer in CAWN). Example: 1110102283 M_LYCRA. Fix is SAP-side.

## 2026-11-27 — BUYING_TYPE mandatory (FG, Fabric, GM)

- Required for Save & Submit on all three: FG `ArticleDetailPage.getMissingMandatoryFields`, Fabric + GM `getMissingMandatoryFields` (every mode, incl. FG New under Fabric) → "BUYING_TYPE" in the missing list.
- Cards show it as required (red * / amber "Required" when empty): FG OTH GRID-1 (`mandatory.add('buying_type')`, isMandatory), Fabric BOM row `mandatory: true`, GM BOM field `mandatory: true` (now counted in "Required x/y").
- Frontend only (backend does not check it). Every pending article is blank today, so each needs a pick before submit until SRM fills raw buying_type.

## 2026-11-26 — buying_type on the SRM raw tables

- New `buying_type VARCHAR(50)` on `raw_articles`, `fabric_raw_data`, `gm_raw_data` (SQL `Backend/prisma/migrations/20261126_add_raw_buying_type.sql`, applied 2026-11-26, migration `add_raw_buying_type`). Prisma `buyingType` on RawArticle / FabricRawData / GmRawData.
- Filled by the SRM writer (v2srm side — they need to start writing it). When the raw cron creates the article it copies the value: raw_articles → `srmSyncService.insertRow` (SrmRow.buying_type) → extraction_results_flat.buying_type; fabric_raw_data → fabric_article_data; gm_raw_data → gm_article_data.
- `utils/buyingType.ts` `normalizeBuyingType`: planned/Planned → PLANNED, ready → READY, other text kept (trimmed, max 50), empty → null (user picks on the page).
- User decisions: value stays editable on the page; no backfill — only rows processed after the deploy.
- Deploy order: SQL first (raw_articles is read with a full-row findMany), then backend.

## 2026-11-26 — Buying type label: BUYING_TYPE

- User: show the new field as **BUYING_TYPE** (not M_BUYING_TYPE / "Buying type") everywhere — FG OTH GRID-1 (`CARD_LABEL_OVERRIDES`), Fabric BOM row, GM BOM field. Label only; DB column `buying_type` / field `buyingType` / values PLANNED / READY unchanged.

## 2026-11-26 — Fabric + GM: M_BUYING_TYPE in the BOM card

- Fabric pages (`FabricArticleList.tsx` BOM card): row **M_BUYING_TYPE** right below ARTICLE FASHION TYPE, dropdown PLANNED / READY (`BUYING_TYPE_OPTIONS`), optional, all Fabric modes (incl. FG New Articles under Fabric).
- GM pages (`GMArticleList.tsx` BOM grid): **Buying type** pick next to Fashion type, PLANNED / READY, optional (not in the Required x/y count).
- DB: `fabric_article_data.buying_type` + `gm_article_data.buying_type` VARCHAR(50) — SQL `Backend/prisma/migrations/20261126_add_fabric_gm_buying_type.sql`, applied 2026-11-26 (migration `add_fabric_gm_buying_type`). Prisma `buyingType` on both models; added to FABRIC_ARTICLE_DATA_SELECT / FIELD_MAP / row-to-item and GM_ARTICLE_DATA_SELECT / GM_ARTICLE_UPDATE_FIELDS / row-to-item.
- Not sent to SAP, not in Excel exports. Snowflake unaffected (only the flat table is copied).
- Deploy order: SQL first, then backend, then frontend.

## 2026-11-26 — FG: new attribute M_BUYING_TYPE (PLANNED / READY)

- FG New + Created pages, OTH GRID-1 card: new row **M_BUYING_TYPE** right below M_IMP_ATBT, dropdown PLANNED / READY, always shown, optional (not required for Save & Submit). Not on Body Article pages.
- `ApproverArticleList.tsx`: BUSINESS group field `buyingType` / schema key `buying_type`, `BUYING_TYPE_OPTIONS`, label override, `OTH_GRID_1_ORDER`. `types.ts` `buyingType`.
- DB: `extraction_results_flat.buying_type VARCHAR(50)` — SQL in `Backend/prisma/migrations/20261126_add_flat_buying_type.sql`, applied 2026-11-26 (migration `add_flat_buying_type`). Snowflake: `"buying_type" VARCHAR(50)` added to V2RETAIL.BRONZE.ARTICLE_CREATION_EXTRACTION_RESULTS_FLAT the same day (lowercase quoted like the other columns) so the nightly flat sync keeps working. Prisma `ExtractionResultFlat.buyingType`; added to `ITEM_UPDATE_ALLOWED_FIELDS` + the 6 FG explicit selects in ApproverController.
- Not sent to SAP (no SAP characteristic; not in flatToRfcMap / patch lists), not in Excel exports, not extracted by AI.
- Deploy order: run the SQL first, then backend (Prisma would fail selecting a missing column), then frontend.

## 2026-11-26 — Manual R2 upload: GM 1240064882 image (+ 4 more)

- Same day, same way: 1240064834, 1240064831, 1240064829, 1240064823 (`<no>.jpg`, none existed before, all 200 OK on articlemaster.v2retail.net; none in our GM tables).
- User request: uploaded `Downloads\1240064882.jpg` (1024×768, 125 KB) to R2 bucket `article-master` as `1240064882.jpg` (same key the GM create flow writes) → https://articlemaster.v2retail.net/1240064882.jpg (200 OK). No earlier object existed, nothing overwritten, no watermark.
- 1240064882 is not in gm_article_data / gm_variants_article_data / extraction_results_flat, so no DB row was changed. The photo carries phone EXIF incl. GPS (kept as is).

## 2026-11-25 — FG SAP queue: variants created in the background
- Symptom: FG Created page cards stuck on "SAP …" (Creating in SAP…) for over an hour (18, then 46 articles waiting).
- Cause: the approval worker (`runApprovalSyncTick`, batch 10) waited for a whole batch, variants included, before claiming more. Variants of one generic go to SAP one at a time (`ZMM_VAR_ART_CRT_V8`, about 50 s each). So KRN-21 (1116138031, 99 variants) and then KRN-11 (1116138032, 81 variants), both vendor 200703 M_TEES_HS, held the queue for more than an hour each. Variant results were only saved at the end, so finished variants still showed PENDING.
- Fix (`ApproverController`):
  - `syncApprovedToSap` no longer awaits variants. Each created generic goes to `queueVariantSync`: one background job per generic, up to `SAP_RFC_CONCURRENCY` (7) generics at once, variants of one generic still sequential. The next tick claims new generics right away.
  - `syncVariantsToSapViaRfc` got an `onResult` callback, so each variant is saved the moment SAP answers.
  - PO-Wise handoff is sent per generic when its variants finish.
  - An exception marks only that generic's still-PENDING, unnumbered variants FAILED.
- A restart mid-job leaves unanswered variants PENDING; the shutdown log warns about it.
- Not used: a separate DB-driven variant queue. 1,521 old APPROVED+PENDING variants under SYNCED generics (Jun–Nov) would have been pushed to SAP.
- "Retry Variants to SAP" (`POST /approver/items/:id/retry-variants`) picks every variant without a SAP number, PENDING ones included. Clicked while the background job runs, it would have sent the same variants to SAP in parallel: SAP lock errors, and FAILED could overwrite a saved result.
  - It now returns 409 "Variants are being created in SAP right now (X of Y done)…" while a job for that generic runs.
  - The retry marks the generic busy while it calls SAP, so a double click or a second tab also gets the 409.
  - The check is per server process (in-memory set `_variantJobs`).
- Needs backend deploy.

## 2026-11-25 — Snowflake flat sync: fg_ai_attributes kept out

- 25 Nov 00:00 cron (production) failed: "Snowflake table is missing columns (add them first): fg_ai_attributes" — the sync copies every extraction_results_flat column and requires each in Snowflake; the new FG AI result column isn't there.
- User does not want it in Snowflake: `EXCLUDED_COLUMNS` (`fg_ai_attributes`) in `snowflakeFlatSyncService.buildSelect` — skipped for the column check, export and MERGE. Snowflake table unchanged. Next nightly run (after deploy) or Sync Now picks up the missed changes (watermark not advanced on failure).
- Old standalone job `C:\jobs\snowflake-sync\sync_flat.py` (last ran 14 Nov) has the same strict check and would fail too if re-enabled — not changed.

## 2026-11-25 — Data fix: PPT APP-00288 vendor → 203811 PAL FASHIONS PRIVATE LIMITED

- User request: the 33 FG articles of `ppt_number = 'APP-00288'` (1124040413–419, 431–438, 446–463; all APPROVED / SYNCED, were 203450 PAL INTERNATIONAL) + their 264 variants in `fg_variants_article_data` set to vendor_code 203811 / vendor_name PAL FASHIONS PRIVATE LIMITED (direct SQL, updated_at on the generics).
- DB only — SAP still has the old vendor (EXTWG) on these articles; no history_fg_article rows written.
- 1124025252 (in the user's list) is NOT in APP-00288 (ppt 506415, was vendor_code NULL / PAL INTERNATIONAL, no variants) — changed too after the user confirmed. Total: 34 articles + 264 variants.

## 2026-11-25 — FG Variants table: bigger text, centred columns

- `VariantGrid.tsx` new `fgStyle` prop (only FG `VariantSubTable` passes it): text ~1.5px larger (headers 11.5px, rows 13.5px, colour header 12–12.5px) and every column centred — header and cells line up (SAP ARTICLE # was left-aligned with its data far left of centre; WEIGHT header left while values were right).
- FG `WeightCell` (VariantSubTable): value / button / input centred, 13px, 28px high.
- Fabric and GM variant tables unchanged. Frontend only.
- Follow-up same day: headings 11.5 → 12.5px, rows 13.5 → 14px, colour bar 12.5–13px.
- **Weight removed** from the FG variants table (user: not needed): no WEIGHT column, no "Missing weight" filter, no "Set weight…" bulk action, no "Needs weight" status (unsynced rows show "Pending SAP"). `WeightCell` + `handleBulkWeight` deleted from VariantSubTable. Weight was not required anywhere (Save & Submit weight check already commented out; no FG variant weight DB column). VariantGrid keeps its optional `weight` prop (no one passes it now).

## 2026-11-24 — FG FAB + BODY card heading + AI result bigger

- FAB / BODY card title bar: 10px → 13.5px, icon 16px, more padding (other cards' title bars unchanged).
- Column header (ATTRIBUTE / AI RESULT / VALUE): 11.5px → 12.5px.
- AI result values (e.g. M_YARN = P): 13px → 14.5px, semibold, slate-600.

## 2026-11-24 — FG FAB + BODY cards: "Refined rows" (Option A)

- Design canvas: https://claude.ai/artifact/2aeCehrq27XgsQVNz5aBJk — user picked **A**. Same structure (Attribute | AI result | Value).
- `renderAttributeRow(…, big)` in ApproverArticleList.tsx (FG FAB + BODY only): rows 34 px, flush with thin dividers; number 13 px, name 14.5 px, AI result 13 px mono grey (110 px column), value 15 px bold; empty optional "—" in light grey, missing mandatory row light amber with amber "Required"; soft zebra (#f8fafc) on other rows, user-edited rows faint green, editing row light blue; editors 32 px / 14.5 px. Column header on slate-50 at 11.5 px.
- FAB / BODY footers (Fabric / Body Article No. + Desc): labels 11.5 px, values 15 px, padding px-3 py-2 on slate-50.
- Same day, the other FG cards matched (~+1.5 px everywhere, same layouts): B TRIM + V. ADD (CostingGridCard: all text +1.5 px, 32 px cell editors, soft zebra on item rows), PKG COST, CMP COST, OTH GRID-1 rows (names 14 / values 14.5, 28 px editors, 30 px rows) + its cost summary, BOM card, AUTO-BGT / ACT-V2 CONSUMPTION cards, B TRIM extra rows (13 / 13.5). Body Article's own PRECISE CONSUMPTION card not touched.

## 2026-11-24 — Blocked vendors hidden from Vendor Name / Vendor Code pickers

- `GET /approver/vendor-search` (used by FG New/Created, Fabric and GM pages — Vendor Name and Vendor Code dropdowns) now returns only vendors with `purchasing_blocked` false or NULL (NULL = new DAB vendor not yet synced from v2srm; shown).
- FG Created page admin vendor change (both modify paths in ApproverController) refuses a blocked vendor: "Vendor code X is blocked for purchasing."
- Articles that already have a blocked vendor keep it (not cleared). Backend only.
- **Save & Submit blocked** when an article's vendor is purchasing-blocked: FG `POST /approver/approve` (+ `/gm-approve`, checked after set parts are added), Fabric `POST /approver/fabric-article-data/submit`, GM `POST /approver/gm-articles/submit` → 422 `VENDOR_BLOCKED`, nothing approved / sent to SAP; detail lists design no. + vendor code + name (`blockedVendorSubmitMessage` in vendorBlockedSyncService; match on ltrim zeros; NULL flag allowed). The pages already show `detail` in the error toast. FG "Create Fabric Article" (hidden button) not guarded. At the time 24 pending FG articles had a blocked vendor (Fabric 0, GM 0).

## 2026-11-24 — master_vendor_details: purchasing_blocked columns

- DB (applied 2026-11-24, migration `add_master_vendor_purchasing_blocked`): `purchasing_blocked BOOLEAN` (NULL = not synced yet, not "unblocked"). Prisma `MasterVendorDetail.purchasingBlocked`. `purchasing_blocked_synced_at TIMESTAMPTZ` kept (user decided after a declined drop): each 06:00 / 12:00 run stamps `now()` on every matched vendor (changed or not); vendors not in v2srm get NULL for both. Prisma `purchasingBlockedSyncedAt`.
- Filled daily at **06:00 and 12:00 IST** from v2srm `vendors.purchasing_blocked` (`services/vendorBlockedSyncService.ts`, scheduler in index.ts next to the 02:00 DAB vendor sync, which is unchanged). Reads v2srm REST (1000/page) with `SRM_SUPABASE_SERVICE_KEY` → `SRM_SUPABASE_ANON_KEY` → the public v2srm anon key hard-coded like srmSyncService, so prod needs no new env setting (anon read of `vendors` tested OK). Match on `ltrim(code,'0')` (v2srm has leading zeros, ours not; its ~66 duplicate codes agree, blocked wins). Updates existing rows only; vendors missing in v2srm → NULL. Raw SQL so `synced_at` (@updatedAt) isn't bumped. Dry-run fetch 2026-11-24: 10,334 codes, 1,775 blocked. First real run 2026-11-24 (manual, 5 s): all 10,323 vendors matched — 1,775 blocked, 8,548 not blocked, 0 unknown; synced_at untouched. No UI yet. DAB vendor sync (`vendorMasterSyncService`) only writes its named fields, so it never overwrites these.
- Note: `synced_at` is Prisma `@updatedAt`, so a future Prisma write of purchasing_blocked would also bump synced_at — use raw SQL or accept it.

## 2026-11-24 — Workspace (Extraction + Model Generation) for Category Head / Sub-division Head

- Sidebar (`AppSidebar.tsx`): Extraction now shows for every role except PD (was hidden for CATEGORY_HEAD); Model Generation adds CATEGORY_HEAD + SUB_DIVISION_HEAD.
- Routes (`AppModern.tsx`): `ExtractionRoute` no longer redirects CATEGORY_HEAD to /approver; `ModelGenerationRoute` allows CATEGORY_HEAD + SUB_DIVISION_HEAD.
- Backend unchanged — `requireUser` already allowed both roles on extraction and /api/model-generation. Frontend only.

## 2026-11-24 — FG FAB / BODY cards: AI result column

- Same idea as the Fabric FAB card: a read-only grey "AI result" column between Attribute and Value on the FG New + Created pages (FAB and BODY cards, `ApproverArticleList.tsx`; header row Attribute / AI result / Value). "—" when empty (costing rows, Shade, M_FAB_VDR, M_FAB_DIV / Set are never extracted).
- DB (applied 2026-11-24): `extraction_results_flat.fg_ai_attributes JSONB` — flat, keyed by card schema key, all 31 keys present: `{"yarn_01":"C","weave":"POP","neck":"RN","fit":null,…}`. Prisma `fgAiAttributes Json?`.
- Written only at extraction time: SRM / raw-articles VLM (`enrichSrmRowWithVlm`, same grid-snapped values it writes to the columns) and the manual extraction page (`enhancedExtractionController`, snapshot of the flat row after flatten + direct fill, before watcher overrides). Helper `services/fgAiAttributes.ts` (FG_AI_FIELDS field ↔ schema key). Page saves can't touch it (not in the update whitelist).
- Added to the 5 FG explicit selects in ApproverController; Duplicate + KIDS duplicate copy it (`?? Prisma.DbNull`).
- No backfill: only articles extracted after the backend deploy get values; older rows show "—". Backend needs restart (new Prisma client).

## 2026-11-24 — Renamed: Expense Data → Grid Data, Expense Change Requests → Grid Change Requests

- Labels only: sidebar items, page titles (Grid Data, Grid Change Requests), breadcrumb / back links ("Back to Grid Data"), Change Requests description, no-access messages (frontend + backend `requireExpenseView`, "no approval stages configured for Grid Data changes").
- Unchanged on purpose: routes (/admin/expense-masters, /admin/expense-change-requests), API paths (/api/expense/…), DB tables, code names, and the admin-only "Expense Audit Log" / Expenses admin page.
- Later the same day: Admin Panel › "Expense Audit Log" renamed to **"Grid Change Request"** (sidebar item + page title; route /admin/expense-audit-log unchanged).

## 2026-11-24 — Propose new row: sectioned form (Option A)

- Design canvas: https://claude.ai/artifact/UWJXtQPET9RszXVDHfDzDc — user picked **A**.
- `RowChangeRequestDialog` create mode on Major Category Grid / Size / Segment / Mandatory Grid: **1 · Where** (Major Category first, then the carry columns — Size: Division / Sub Division / MC Code; Segment: Sub Division; Mandatory: Division / Sub Division — auto-filled from that major category's existing rows via rows-by, tagged "auto-filled", still editable), **2 · Row** (other fields in 2 columns; the value field shows "Already has: …" chips for that major category (+ attribute on Major Category Grid) and warns in amber on a duplicate), **3 · Why** (reason + needed-by side by side).
- All tables: white inputs with slate focus, `status` as an ACT / INACT switch (defaults ACT on a new row), reason now a one-line input. Carry columns per table live in `BULK_ADD_LAYOUT.carry` (config/expenseSections.ts).

## 2026-11-24 — Bulk delete: one request, new modal (Option A)

- Design canvas: https://claude.ai/artifact/UoeGjtoM5u8L9uYCznrHYz — user picked **A**.
- New request kind **`BULK_DELETE`** (operation DELETE, row snapshots incl. id in `changes.__bulkRows.new`): `POST /api/expense/table/:tableKey/bulk-delete-requests` { rowIds, reason, dueDate, label } (requireExpenseOperation('delete')). Refuses rows already under an open request (409 + busyRowIds); drops rows that no longer exist. Was: one request per row (200 rows = 200 requests).
- Final approval deletes whichever rows still exist in one statement (`applyExpenseRowsBulkDelete`, 120 s tx); APPLIED details { deleted, alreadyGone }. Approver may keep rows back (send the smaller list); history "N rows kept (not deleted)".
- Rows inside a pending bulk delete show "Delete pending" on the table page and are locked against other edit/delete requests (`idsInPendingBulkDeletes`).
- New `BulkDeleteDialog.tsx` (RowChangeRequestDialog hands over when several rows are ticked): header "Delete N rows from <table>", tiles (rows to delete / attributes / kept back), rows grouped by attribute as red struck chips — click to keep, Keep all / Delete all per group, reason + needed-by side by side, red note, footer "N rows · sent as one request" + red "Submit N deletions".
- **Delete major category** (same 4 tables as Copy: Major Category Grid, Size, Segment, Mandatory Grid): red-outline button for users with delete rights → `DeleteMajorCategoryDialog.tsx` (pick a major category, shows its row count) → "Review rows" opens the bulk-delete modal with all its rows (keep some back) → one BULK_DELETE request. `rows-by?includeId=1` returns ids; registry flag `allowBulkDelete` lets Mandatory Grid do this while single "Delete Row" stays off.
- Change Requests: "Bulk delete" pill, "−N rows"; popup lists rows grouped with the same keep-back chips for the approver. Audit log: "Bulk delete", "N rows deleted", "−N" per attribute.

## 2026-11-24 — Expense Data page: three GM master cards

- GM section now also shows **GM Major Category Details** (`gm_major_category_details`, key `gm-major-category-details`), **GM Major Category Grid Values** (`gm_major_category_grid_values`, `gm-major-category-grid-values`) and **GM Article Description Format** (`gm_article_description_formate`, `gm-article-description-format`), next to GM Size Master.
- Backend `EXPENSE_TABLE_REGISTRY` (raw tables, all columns, add/delete allowed — required on add: details div/sub_div/maj_cat_nm; grid maj_cat_nm/family_code/grid_val; desc format all five NOT NULL cols). Frontend `expenseTables.ts` + `TABLE_META` in `expenseSections.ts`.
- Changes go through the default approval chain (no table-specific stages). Non-admin users need access granted for the new keys. Needs backend deploy (else the table page 404s on the new keys).

## 2026-11-24 — Expense requests need the requester's Business Division

- Why: a CREATOR with no Business Division raised a National Grid add; the request was stored with no division, so no Category Head (who only see their own division) could see or approve it.
- Backend `requireExpenseOperation` (add / bulk add / edit / delete routes) now refuses non-ADMIN users with no Business Division — 403 `NO_BUSINESS_DIVISION`, "Ask an admin to set it on the Users page".
- Table page: for such users the propose buttons (new row, edit, delete, copy major category) are hidden and an amber note explains why; they can still view.
- Approver can edit a bulk add (option A, canvas https://claude.ai/artifact/LxbbjGpgdD9mYqKpnrz4ur): in the request popup, value chips get × (removed = red, struck, undo), "Remove all / Keep all" per group, "+ Add" types a new value (blue NEW; row copied from a sibling in that group), find box for big lists; summary "470 → 467 rows · 4 removed · 1 added"; Approve shows "(N changes)". Sent as changes.__bulkRows (whole list); backend actOnExpenseChangeRequest cleans/validates like a new bulk add, saves it on the request, history shows "4 rows removed, 1 row added". Removing every row is refused (reject instead).
- Approval chain for non-admins: the popup read stages from ADMIN-only /api/admin/expense-approval-stages, so MDM / Category Head saw only "Requested → Applied" and "passes it to the next stage" even at the last stage. New read-only `GET /api/expense/approval-stages` (requireExpenseView); `getExpenseApprovalStages` now calls it.
- Request popup fonts: title in Inter 17px semibold (was 18px monospace), bulk-add attribute names Inter 13px, value chips Inter 12.5px with border; header row 13px.
- Table page breadcrumb: the section crumb (e.g. "FG Articles") was plain text — now a link to /admin/expense-masters?section=FG; ExpenseMastersPage opens that tab from the `section` param (and remembers it). Current table crumb has aria-current.
- Data fix: the pending "Test" request (national-grid, M_AGE_GROUP / TEST, id 1c1e2a5d…) moved to requester_business_division = MENS so the Mens Category Head sees it. The Test user's own division is still unset (set it on Admin › Users).

## 2026-11-23 — Expense tables: request form is a modal + "Copy major category" bulk add

- Propose edit / new row / delete (and bulk delete) now open as a centred modal (`RowChangeRequestDialog` variant `dialog`, header with the row, scrolling body, fixed footer) instead of the side panel.
- **Copy major category** (Major Category Grid, users who can add): `CopyMajorCategoryDialog.tsx` — pick a source major category, type the new name (warns if it already exists / same as source), all its attributes + values load ticked (untick values or whole attributes, filter, collapse), reason + needed-by → ONE request.
- Value picker (`ExistingValuePicker`) no longer caps at 50 options (Copy from showed only 50 of 359 major categories) — lists all with a "N values / N of M match" header; slate focus + highlight instead of orange.
- **Mandatory Grid** also gets "Copy major category" (2026-11-23): new registry flag `allowBulkAdd` (bulk add allowed while single "Add Row" stays off); requiredOnCreate major_category + sap_key; list = SAP keys with Active / Inactive; Division (div) + Sub Division (sub_div) carried + editable; on apply the mandatory-grid + field-visibility caches are cleared. Copy button now shows for anyone with create rights on a COPYABLE table (not tied to allowCreate).
- **Segment Master** also gets "Copy major category" (2026-11-23): segments (E/V/P/SP) as the list with their Min – Max shown; Sub Division carried + editable; min/max copied as-is.
- **Size Master** also gets "Copy major category" (2026-11-23): same dialog driven by `COPY_CONFIGS` in CopyMajorCategoryDialog.tsx — no left list, just the sizes; Division / Sub Division / MC Code pre-filled from the source and editable for the new one; each new row = source row + new major category + those overrides. Popup / audit log group bulk rows via `BULK_ADD_LAYOUT` (config/expenseSections.ts).
- Copy modal redesigned the same day to option B (canvas https://claude.ai/artifact/PVaF68ZEHhr4cVdUq2Gbsy): source → new name on top; left pane = attribute list (tri-state box, n/total, find attribute or value), right pane = the open attribute's values as tick buttons (Select all / None); empty state until a source is picked; reason + needed-by row; footer "Adds N rows to X · M left out".
- New request kind **`BULK_ADD`** (operation CREATE, `changes.__bulkRows.new` = rows, rowLabel "NEW — copied from SRC (N rows)"): `POST /api/expense/table/:tableKey/bulk-add-requests` (raw tables, max 5000 rows; drops blanks, refuses missing required fields, skips in-batch duplicates and rows already in the table). Walks the table's normal chain (Category Head → MDM). Approvers cannot edit values; final approval re-skips rows that appeared meanwhile and inserts the rest with multi-row INSERTs (500/statement, tx timeout 120 s); APPLIED details { inserted, skippedExisting }.
- `GET /api/expense/table/:tableKey/rows-by?column=&value=` — all rows of one major category (editable cols, max 5000).
- Change Requests list: "Bulk add" pill, "+N rows"; popup shows rows grouped by attribute with value chips. Audit log card shows "Bulk add" and per-attribute counts. Contribution-chain checks now test BGT_CONT / PD_CONT explicitly (not "any requestKind").

## 2026-11-23 — Expense requests: ADMIN can approve at every stage

- User asked that ADMIN can approve / reject at Category Head, Planning, MDM and contribution-approver stages (before: ADMIN had no automatic right — only via MDM tag or a grant).
- Backend: `canActOnExpenseRequestStage` returns true for role ADMIN; `getExpenseAccess` gives ADMIN every active stage key + CONT_APPROVER in `approvableStageKeys`; "Pending my action" (`mineToApprove`) lists every open request for ADMIN.
- Frontend: request popup shows Reject / Approve to ADMIN on any pending request (`access.isAdmin`). Approving still goes stage by stage (Category Head first, then MDM) — ADMIN approves each step.

## 2026-11-23 — Expense Change Requests: clean table with due dates (Option A)

- Design canvas: https://claude.ai/artifact/JMpp6ALuUJsz8ypPMZ8v9o — user picked **A**.
- `ExpenseChangeRequestsPage.tsx` (list only; DetailDialog approve/reject unchanged): slate-50 page, white table (beige DataTable tokens re-pointed like the Expense table page), "Audit log" link for admins.
- Tabs are a slate segmented control with a count each (one `limit=1` query per tab, same filters); Overdue count red when > 0.
- Filters apply straight away (search on Enter); the Apply button is gone.
- Request popup restyled (same approve / reject / adjust logic): header with type + table, row label as title, status + needed-by; requester card with reason; approval path stepper (Requested → stages → Applied, "(you)" on your stage); changes table (current struck red, proposed green; editable values highlight "adjusted" with Undo); History list; fixed footer with comment + Reject / Approve (shows "N adjusted"), or Close with a note when you cannot act. Old Badge helpers removed.
- Columns: Request (type pill + table + row label), Change (one field = old → new, else "N fields", delete = "Removes the row"), Requested by (initials, name, division · time), Reason, Status (Applied / Rejected / Waiting · <stage>), Needed by (red "Nd late" when overdue, amber "today / in N days" within 3 days). Whole row opens the request.

## 2026-11-23 — Expense Audit Log: one card per request (Option B)

- Design canvas: https://claude.ai/artifact/5N5WfJK8CoNrj8ysKwaV82 — user picked **B**.
- `ExpenseAuditLogPage.tsx` rewritten: slate-50 page; filter bar (search incl. request id, table, type, "Has: <event>", date range) + status chips All / Waiting / Applied / Rejected with counts.
- Each request is a card: type pill, table, row label / row id, short request id, status badge (Applied / Rejected / Apply failed / Waiting · <stage>), stepper Requested → <table's approval chain> → Applied (done = ink, current = amber, rejected = red), Activity list (initials, actor, action, stage, time, comment, "Edited while approving"), and Changes (old struck red → new green; Delete shows the removed row; Needed by date).
- Cards are accordions (option A, canvas https://claude.ai/artifact/DxNxJGdj2ryUKXQhZPY6zk): closed = one line (type, table, row, change summary, mini progress bar, last action, status); open = stepper + activity + changes; Expand all / Collapse all; all start closed. Bulk add changes = 3-column grid of "+N" per attribute, 12 shown + "Show all".
- New `GET /admin/expense-audit-log/requests` (`getExpenseAuditRequests` in expenseAuditLogController): groups audit events by request (latest activity first), event filters pick the requests, `status` filters on expense_change_requests.status, returns each request's record + all its events + its active chain (`getActiveApprovalStages`, contribution requests use `major-category-grid#contribution`) + `counts` per status. Old `/expense-audit-log` list endpoint kept.

## 2026-11-23 — Expense Data table page: spreadsheet view (Option C)

- Design canvas: https://claude.ai/artifact/CcFAMMycc99XoaEmwT9A3J — user picked **C** (spreadsheet with bulk actions).
- `ExpenseTableDetailPage.tsx`: slate-50 page, white table. Breadcrumb Expense Data / section / table; header shows rows, DB table, "Updated …", pending badge, "Used for".
- Toolbar: search, filter chips (ink), sort + Asc/Desc, Compact / Comfortable (localStorage `expenseTableDensity`), Columns chooser (hidden columns per table in localStorage `expenseTableHiddenCols:<key>`), Export = current page's visible columns as CSV.
- Table: checkbox column (only when the user can delete), row #, data columns, **Request** column (Edit pending / Delete pending), row actions in a ⋯ menu (Fill contribution %, Propose edit, Propose delete — disabled while a request is open on the row). Booleans show as green/red dot + Yes/No.
- Table header, sticky ⋯ column and borders are white / slate: the page re-points the theme vars (--color-background / --color-border / --color-muted) on the table card, since DataTable paints them beige.
- Column filter popup (`ColumnCheckboxFilter.tsx`) restyled: white panel, slate/ink (no coral), header "N of M selected", search with match highlight, select-all of matches with tri-state box, applied values listed first, hover "Only" per value, Clear / Cancel / Apply (N) footer, Enter applies, Esc closes; header funnel turns ink with a count when active.
- Bulk: ticking rows shows an ink bar "N rows selected · Propose delete for N". `RowChangeRequestDialog` got a `bulkRows` prop: one DELETE request per row with the same reason + date; failures (e.g. already pending) are listed, the rest still go.
- New `GET /api/expense/table/:tableKey/pending-rows` → `{ rowId: 'UPDATE' | 'DELETE' }` (`getExpenseTablePendingRows`).
- Section/table info moved to `features/admin/config/expenseSections.ts` (shared by both Expense Data pages).

## 2026-11-23 — Expense Data page: sections + table stats (Option C)

- Design canvas: https://claude.ai/artifact/UA6bMisq9u2XTX4h18Gc1U — user picked **C** (summary tiles + section tabs).
- `ExpenseMastersPage.tsx`: four tiles (Tables, Pending requests, Read-only, Total rows); segmented tabs All / FG / Fabric / GM / Body / Others (remembered in localStorage `expenseDataTab`); search across title, DB table and "used for"; one card per table with Used for, access badge (Add·Edit·Delete / Edit only / Read-only), DB table name, Rows, Updated, pending badge. Whole card is the link.
- Section + DB table + "used for" text live in `TABLE_META` in the page; a new registry key falls into Others until added there.
- Follow-up: matched the canvas colours — page on slate-50, cards / tiles / buttons / search white (were theme beige `bg-card` / `bg-background`); tabs read "FG Articles", "Fabric Articles", "GM Articles", "Body Articles".
- Removed from the cards page (2026-11-23): Broader Menu, Basic Accessories, Hierarchy, Rough CMP Cost Master, Precise Basic Trim Master, then Fabric Article Data + Precise Fabric Article Data, then Raw Articles, then Vendor Master + Body Article Data — `HIDDEN_ON_EXPENSE_DATA_PAGE` in config/expenseSections.ts. Tables, their /admin/expense/:key pages and the admin Expenses page unchanged; tiles and tab counts leave them out.
- New `GET /api/expense/table-stats` (`getExpenseTableStats` in adminController): per table key `{ rows, updatedAt, pending }`. Rows/updated cached 60 s (max of updated_at / uploaded_at / created_at column found in the config); pending counts from `expense_change_requests` are never cached.

## 2026-11-23 — Expenses Analytics table: row key = flat row id

- `getDetailedExpenses` (`GET /admin/analytics/expenses/detailed`, reads `extraction_results_flat`) now returns `key = id` instead of `key = job_id`; `jobId` still returned as its own field.
- Why: Duplicate-button copies have `job_id` NULL (tokens/cost cleared on purpose, so they show 0 / 0 / $0), so several rows shared one key. Backend only.
- Also: the table and its total count now skip rows with `api_cost` NULL or 0 (`apiCost: { gt: 0 }`) — at the time 12,891 hidden, 66,615 shown. Summary cards unchanged.
- Also: the table now loads 250 rows per call (was one call of 500). Pager uses the backend `total` (all rows); moving past the loaded rows fetches the next 250 with `offset` and appends. `api.getDetailedExpenses` now returns `{ rows, total }` (only used by `Admin.tsx`).

## 2026-11-23 — GM pages: FG/Fabric grid calls removed

- GM pages no longer call `/approver/fabric-grid-values`, `/article-config/majcat-grid` or `/article-config/mandatory-grid`. GM uses its own GM grid (`preloadGMGridFor`), which stays.
- `GMArticleList.tsx`: removed dead FG-style attribute logic (`visibleAttrs` memo, never rendered), the fabric-grid fetch helper, and the maj-cat / mandatory grid preload effects.
- `GMArticleDetailPage.tsx`: Save & Submit gate no longer runs the FG mandatory-grid loop (it checked FG fields not on the GM card); preload effect now loads only the GM grid. VENDOR NAME / MRP checks unchanged.
- Frontend only.

## 2026-11-23 — Fabric pages: mandatory grid removed

- Fabric has no mandatory-grid concept, so the Fabric pages no longer call `GET /article-config/mandatory-grid?majorCategory=…`.
- `FabricArticleList.tsx`: FAB card shows every FAB row (minus Shade/Weight, BOM-only, and the M_FAB_DIV-hidden M_OUNZ/M_GSM); no grid `*`/Required marks. Values still from `fabric_maj_cat_grid_values` (maj-cat grid fallback, unchanged).
- `FabricArticleDetailPage.tsx`: preload effect + `gridVersion` removed; `getMissingMandatoryFields` keeps only VENDOR NAME / MRP / ARTICLE FASHION TYPE (other Save & Submit checks — Division, Sub-Division, Major Category, MC desc, SRM segment/fashion type — unchanged). FAB attributes are no longer required by the grid.
- FG / GM pages untouched. Frontend only.
- Follow-up: garment maj-cat grid call (`GET /article-config/majcat-grid?majorCategory=…`) also removed from the Fabric card. FAB dropdowns now come only from `fabric_maj_cat_grid_values`; `fabric-article/` no longer imports `articleConfigService`.

## 2026-11-23 — Fabric FAB card: M_MVGR_1 auto-filled from M_MVGR_2

- Fabric New + Created pages (`FabricArticleList.tsx`): picking M_MVGR_2 looks up `m_fabric_main_mvgr_mapping` via `GET /approver/fabric-main-mvgr1/:mvgr2` (same as FG FAB card) and saves M_MVGR_1 with it in one update. Created page: both staged for Modify.
- M_MVGR_1 is now read-only (tooltip "Auto-filled from M_MVGR_2"). Cleared MVGR-2 or no mapping row → MVGR-1 cleared (warning names the missing mapping); lookup error → MVGR-2 saved, MVGR-1 unchanged.
- Frontend only.
- Fix: an M_MVGR_2 change sent 2 PUTs to `/approver/fabric-article-data/:id` (+ CORS preflight = 3 in Network tab). The instant `setLocalValues` before the lookup fired the FABRIC ARTICLE DESC auto-save effect. The MVGR-2 branch now marks the new description in `autoSavedFabDescRef`, so only the single combined PUT (MVGR-2 + MVGR-1 + desc) is sent.

## 2026-11-23 — Fabric FAB card: M_OUNZ / M_GSM hidden by M_FAB_DIV

- Fabric pages (`FabricArticleList.tsx`, new `isFabRowHiddenByDiv`): M_FAB_DIV = K / RFD_K / W / RFD_W → M_OUNZ row hidden; DNM → M_GSM row hidden. Reacts to the unsaved pick too.
- Save & Submit mandatory check (`FabricArticleDetailPage` `getMissingMandatoryFields`) skips the hidden row.
- Display only: an existing value in the hidden field is not cleared. FG pages unchanged.

## 2026-11-20 — Fabric Article Image: full width (cover), blur fill removed

- User prefers the photo using the full width even if it crops a little: Fabric box stays `h-[480px]`, photo back to `object-cover object-center`; blurred background copy removed. Expand/click still shows the whole photo. FG unchanged.

## 2026-11-20 — FG Duplicate popup: slate focus + optional new image

- Design-number input focus was the coral theme ring (`--primary`); now `bg-white` with slate border/ring (`focus-visible:border-slate-700 ring-slate-900/10`).
- New optional **IMAGE** field (dashed "Upload a different image", thumbnail + remove). Image only, max 15 MB.
- Flow (`handleDuplicate`): file → `POST /approver/upload-image?purpose=duplicate` (primary R2 bucket `articlecreation`, folder `duplicate-images/YYYY/MM/<uuid>.<ext>`) → `POST /approver/items/:id/duplicate` with `{ designNumber, imageUrl }`.
- Backend `duplicateItem`: `imageUrl` must be https and start with `R2_PUBLIC_URL_BASE`; when given, the copy's `image_url` **and** `source_image_url` (the clean, un-watermarked image — correct column) are set to it and `back_image_url` is cleared. Without an image nothing changes.
- Type-checks; not checked live (no login).

## 2026-11-20 — Fabric Article Image: no crop, blurred fill, 480px

- Cover crop cut too much of the photo. Fabric box is now `h-[480px]` (was 420px); the photo is `object-contain` (whole photo, no crop) on top of a blurred `object-cover` copy of the same photo (`blur-2xl opacity-70`, aria-hidden) that fills the side space.
- FG pages unchanged (original square box).

## 2026-11-20 — Article Image: original height back, photo fills the width (cover)

- Replaces the "height follows the photo" change: tall photos made the card too high.
- Fabric (`FabricArticleList.tsx`): box back to fixed `h-[420px]`; photo is `object-cover`, so it fills the full width and is cropped top/bottom; the expand button / click still opens the whole photo.
- FG (`ApproverArticleList.tsx`): fully back to the original — square box, whole photo shown (`object-contain p-2`), user's choice.

## 2026-11-20 — Fabric FAB card: read-only AI result column + 2px bigger text

- Canvas (4 designs): https://claude.ai/artifact/XgPqFPZyNRBbW5f9WYHEMQ — user picked **A · plain grey AI column, without the tick**.
- DB: new column `fabric_article_data.fabric_ai_attributes JSONB` (applied 2026-11-20), e.g. `{"M_FAB_DIV":"K","M_YARN":"P"}`. Nothing writes it yet.
- Backend: Prisma `FabricArticleData.fabricAiAttributes Json?`; added to `FABRIC_ARTICLE_DATA_SELECT` and `fabricArticleDataRowToItem` → item field `fabricAiAttributes`. Not in `FABRIC_ARTICLE_DATA_FIELD_MAP`, so the page can't overwrite it. Backend must be restarted (new Prisma client).
- Frontend `FabricArticleList.tsx`: FAB card has headings Attribute | AI result | Value; the AI result column (110px, mono, grey, read-only, "—" when missing) reads `FAB_AI_KEY` (fabDiv→M_FAB_DIV, mainMvgr→M_FAB_MAIN_MVGR_1, fabricMainMvgr→M_FAB_MAIN_MVGR_2, mFab2→M_WEAVE_02, weave→M_WEAVE_01 …), keys matched case-insensitively. FAB text +2px: names 15px, values 16px, numbers 14px, inputs/dropdown triggers 15px.
- Follow-up: AI result centred in the row — name and value halves are both `flex-1 basis-0` (value right-aligned in a 180px box).
- Type-checks (frontend + backend); not checked on the live page (no login).

## 2026-11-20 — Fabric Article Image card: photo fills the width

- `FabricArticleList.tsx`: the photo box no longer has a fixed 420px height with `object-contain` (left big empty side bands for landscape photos). Height now follows the photo (`w-full h-auto`, capped at 680px); inner padding removed. "No image" placeholder keeps 420px.
- Same day ported to FG (`ApproverArticleList.tsx`, FG pages only — the Body branch keeps its own image box): square box removed, photo `w-full h-auto` capped at 680px; "No image" placeholder stays square.

## 2026-11-20 — FG Article pages: same left-panel fold (Option A)

- `ApproverArticleList.tsx` (FG New / Created / Rejected / Old, and Body Article pages that reuse it): same "Collapse panel" button + 44px ink rail with vertical card names as the Fabric pages.
- Collapsed, the grid is `44px | 1fr`; FG cards already sit 2 columns, so they just get wider (no 2-column rows inside a card).
- Remembered in localStorage `fgLeftPanelCollapsed` (separate from Fabric's `fabricLeftPanelCollapsed`).
- Type-checks; not checked on the live page (no login).

## 2026-11-20 — Fabric Article pages: left panel folds into a dark rail (Option A)

- Canvas with 5 designs: https://claude.ai/artifact/DDNRxggJiyEqXGnW8GmtPw — user picked **A · Dark rail, vertical names**.
- `FabricArticleList.tsx`: "Collapse panel" button above Article Image / Article Information / Reference & Vendor (lg+ only). Collapsed, the left column becomes a 44px ink rail (CARD_THEME) with the three card names written vertically; clicking it opens the panel again.
- While collapsed the grid is `44px | 1fr` and attribute rows inside each group show in 2 columns (lg+); FAB extra fields (fabric article no./desc) stay full width.
- State remembered per browser in localStorage `fabricLeftPanelCollapsed`. Below lg the panel always shows (stacked layout).
- Checked the rail in a harness page only; not checked on the live page (no login).

## 2026-11-19 — Rows view: centred columns, bigger photo, SAP column

User picked **option A** from a 4-option canvas (https://claude.ai/artifact/CtSwVA2QwHVYe1oohpGaC8), with every column centred like Vendor.
- Photo 44×58 (was 36×48).
- APPROVED / SAP ✓ / SAP … / SAP ✗ badges removed from the Article cell (card view keeps them).
- New **SAP** column at the far right on Created pages only (`dateField === 'approvedAt'`): amber "Queued" (APPROVED + sap PENDING) or red "Failed", grey "Synced" when synced (user follow-up); Article no. text and Synced pill use the header grey (text-muted-foreground), header renamed "SAP status".
- All headers and cells centred. Widths: Article 18 · Article no. 11 · Design 10 · Vendor 21 · Date 9 · Cost/MRP/Margin 8 · SAP 8 (%).
- All row-view text +2px on user request (headers 13.5px, MC 17px, cells 15.5px, cost/MRP 16px) — shared, so FG, Fabric, FG-Fabric, Body and GM dashboards all change.
- Files: `ArticleSpecCard.tsx` (ArticleSpecRow), `ArticleCardGrid.tsx` (ArticleRowsTable `showSapStatus`). Checked in a test page, not with live data.

## 2026-11-20 — Fabric VLM: Gemini fills the FAB attributes of fabric articles

- **Why:** FG articles go raw_articles → Gemini → extraction_results_flat, but fabric went fabric_raw_data → fabric_article_data with every `m_*` FAB column left empty (979 of 1,272 SRM fabric articles had no FAB values).
- **New service** `Backend/src/services/fabricVlmService.ts`: fabric-specific Gemini call (`GEMINI_MODEL`, default gemini-2.5-flash, `GOOGLE_API_KEY`). Prompt = textile rules + every allowed code from `fabric_maj_cat_grid_values` (same list as the Fabric FAB card); `responseSchema` enums so Gemini can only answer a valid code or null; reads the swatch label first (GSM 190 → 180-200, width 63" → 62"); major category code used as a hint (K_P_JAQ = knit/poly/jacquard). Answers under confidence 40 are dropped (`FABRIC_VLM_MIN_CONFIDENCE`). MVGR-1 follows MVGR-2 via `m_fabric_main_mvgr_mapping`. Fills only EMPTY m_* columns (never overwrites user values).
- **Pipeline** `fabricRawDataService`: after creating the fabric_article_data row, runs the extraction (4 rows in parallel, lock 10 → 20 min) and stores the full result (values, label text, confidence, tokens, cost, raw JSON) in `fabric_raw_data.extracted_data.vlm`. A Gemini/image failure never fails the row. Off switch: `FABRIC_VLM_ENABLED=false`.
- **fabric_ai_attributes** (2026-11-20, user spec): on a successful extraction the AI values are saved as a FLAT JSON of all 14 SAP keys, e.g. {"M_FAB_DIV":"K","M_YARN":"P","M_GSM":null,…} — exactly what the Fabric FAB card AI RESULT column reads (FAB_AI_KEY). Empty VALUE (m_*) fields are still filled with the same values (user chose both). On failure nothing is written to the article. Label text / confidence / tokens / cost / raw answer stay in fabric_raw_data.extracted_data. No backfill.
- **Admin endpoint** (test-api, Admin JWT): `POST /api/test-api/fabric-vlm/extract/:id?overwrite=1` (one article, returns the result). **No backfill** — user decision: existing fabric articles are not processed; only new rows from the cron. Batch = FG: 40 rows claimed per run, 4 Gemini calls in parallel. No retry at all: one Gemini call per article; on failure the FAB fields stay empty.
- Dry run (no DB write) on 2 K_P_JAQ swatches: ~4 s and ~$0.002 each; label read correctly. No DB migration. Backend only — deploy backend.

## 2026-11-20 — Fabric FAB card: M_MVGR_1 / M_MVGR_2 labels

- Fabric Article pages (FabricArticleList FAB card): rows **M_FAB_MAIN_MVGR_1** / **M_FAB_MAIN_MVGR_2** now display as **M_MVGR_1** / **M_MVGR_2**. Display only (`FAB_CARD_LABELS` + `cardLabel()`); field keys, SAP names (Modify IV_CHANGES, create payload), grid lookups and MVGR-2 → MVGR-1 mapping unchanged. FG FAB card unchanged. Frontend only.

## 2026-11-20 — Fabric Article pages: M_FAB_VDR removed from the FAB card

- `FabricArticleList.tsx` FAB group no longer lists `fabVdr` (M_FAB_VDR) — gone from every page on that card (Fabric New / Created, FG New / FG Created). FG Articles' FAB card keeps it.
- `FabricArticleDetailPage.tsx` `getMissingMandatoryFields` skips `fab_vdr`, so a category grid can't block Save & Submit on a field that isn't shown. Values already stored are untouched; Modify still only sends changed fields (M_FAB_VDR can no longer change there). Frontend only.

## 2026-11-19 — Fabric Article Save & Submit: Division + Sub-Division + Major Category required

- `FabricArticleDetailPage.tsx` `approveBlockedReasons`: Save & Submit is blocked when **DIVISION**, **SUB-DIVISION** or **MAJOR CATEGORY** is empty (Major Category wasn't required before, and with it empty the category's mandatory-attribute checks were skipped too) (listed in the missing-fields popup after VENDOR CODE). Applies to every page on this detail component (Fabric Article › New articles, FG New Articles). Modify not affected (division is locked there). Frontend only.

## 2026-11-19 — Dashboard Rows view: Article no. column

- Rows view (all 5 dashboards, shared `ArticleRowsTable` + `ArticleSpecRow`): new **Article no.** column between Article and Design no. (blue mono, `—` when the article has no number yet). The blue number badge next to the major category in the Article cell is removed (moved to the column). Cards view unchanged.
- Widths: Article 24→20%, Article no. 11%, Design no. 13→11%, Vendor 26→21%.
- Files: `Frontend/src/shared/components/articles/ArticleCardGrid.tsx`, `ArticleSpecCard.tsx`. Frontend only.

## 2026-11-19 — FG FAB card: rough-v2-rate API fills AUTO-BGT too

- Why AUTO-BGT was empty on FG › New: the on-open API `/approver/fabric-article-data/rough-v2-rate` (cheapest `precise_fabric_article_data` rate matching M_YARN, M_FAB_DIV, M_FAB_MAIN_MVGR_1, M_WEAVE_01, M_LYCRA) only filled ACT-V2 (`roughV2`, ex ROUGH-V2), and it bypasses `handleSave`, so the ACT-V2 → AUTO-BGT copy never ran. The old VENDOR COST → AUTO-BGT/ROUGH-V2 fallback was removed in commit 18906cb (2026-11-12).
- Now (user option A): on open, the API runs when ACT-V2 **or** AUTO-BGT is empty and fills whichever is empty with the same rate. AUTO-BGT is only auto-filled outside Modify mode (Created page), so opening a created article doesn't stage a change. Same in the (currently unused) `lookupRoughV2Rate`.
- FABRIC ARTICLE NO. pick now also sets AUTO-BGT = the picked row's `fabricRate` (overwrites, like the DESC pick; left as is when the row has no rate). NOMINATED → ACT-V2 rule unchanged.
- File: `Frontend/src/features/approver/components/ApproverArticleList.tsx`. Frontend only.

## 2026-11-19 — Precise Costing Excel: AUTO-BGT / ACT-V2 PR PC CONS. columns

- FG Articles › Created › Precise Costing export (`preciseCostingExport`), MATERIAL TYPE table: `PR PC CONS.` renamed **AUTO-BGT PR PC CONS.** (col I) and a new **ACT-V2 PR PC CONS.** column (col J) added right after it. Everything after moved one column right: AUTO -BGT K, ROUGH-V2 L, VDR PR PC COST M, FINAL N, DIFF O, RATIO P, REMARKS Q (sheet is now A..Q).
- FAB row: I = AUTO-BGT consumption (Kg, else Meter), J = ACT-V2 consumption (Kg, else Meter); AUTO -BGT = `Fab AUTO-BGT * I`, ROUGH-V2 = `Fab ACT-V2 * J`, VDR PR PC COST = `RATE * J` (user: VDR uses ACT-V2). UOM follows the ACT-V2 consumption, else AUTO-BGT (user choice). Formulas reference the cells again (no literal numbers).
- Other rows (B TRIM, PKG, VAL. ADD., BODY) show `-` in both consumption columns. TOTAL row, DIFF, COST label, top summary (MRP / AUTO -V2 / ROUGH-V2 / VDR / FINAL) and CMP COST SUM formulas re-pointed to the new letters. Backend only.
- **Summary Costing export** (`summaryCostingExport`) same change: `BGT FAB CONS` renamed **AUTO-BGT PR PC CONS.** (E), new **ACT-V2 PR PC CONS.** (F); AUTO -V2 G, ROUGH-V2 H, VEND PR COST I (TOTAL = article rate), VDR PR PC COST J, FINAL K, DIFF L (block is now B..L). FAB: G = `E*D`, H = `<Fab ACT-V2>*F`, J = `F*<vendor rate>`. Other rows leave E/F empty (orange na). 10% margin + SUBTOTAL formulas, widths and header/summary/line styles moved with the columns.

## 2026-11-19 — OTH GRID-1 COST SUMMARY: FAB row uses its own column's consumption

- FAB **AUTO-BGT** = FAB card AUTO-BGT × AUTO-BGT CONSUMPTION (Consumption in Kg, else Consumption in Meter).
- FAB **ACT-V2** = FAB card ACT-V2 × ACT-V2 CONSUMPTION (Consumption in Kg, else Consumption in Meter).
- VDR COST / FINAL COST unchanged: first of ACT-V2 Kg, AUTO-BGT Kg, ACT-V2 Meter, AUTO-BGT Meter. Still no wastage.
- Before: every column used that one fallback chain, so AUTO-BGT could be multiplied by the ACT-V2 consumption.
- **Precise Costing Excel export** (`preciseCostingExport`, ApproverController) follows the same rule on the FAB row: AUTO -BGT cell = `+<Fab AUTO-BGT>*<AUTO-BGT cons>` (rough Kg, else Meter), ROUGH-V2 cell = `+<Fab ACT-V2>*<ACT-V2 cons>` (precise Kg, else Meter); a missing consumption leaves the cell blank. PR PC CONS. (col I) + UOM unchanged (old chain), VDR PR PC COST still = RATE × I. Backend change.
- **Summary Costing export** (`summaryCostingExport`) FAB row too: E (BGT FAB CONS) = AUTO-BGT consumption (rough Kg, else Meter), F (AUTO -V2) = E×D (Fab AUTO-BGT); G (ROUGH-V2) = `+<Fab ACT-V2>*<ACT-V2 cons>` (was Fab AUTO-BGT × precise cons); I (VDR PR PC COST) = vendor rate × ACT-V2 cons (unchanged values).
- Rule is `FAB_CONS_FIELDS` (exported from `ApproverArticleList.tsx`); the set parent's sum of parts (`setFabCostSummary` in `ArticleDetailPage.tsx`) uses it too. Frontend + backend (export).
- Also: `ApproverArticleList.tsx` working copy back to all-LF (stray CR bytes from earlier edits removed); its diff is now only the real changes.

## 2026-11-19 — FG Save & Submit: Consumption in Meter required (AUTO-BGT + ACT-V2)

- FG Articles pages: Save & Submit now blocks when **AUTO-BGT CONSUMPTION › Consumption in Meter** (`roughConsumptionMeter`) or **ACT-V2 CONSUMPTION › Consumption in Meter** (`preciseConsumptionMeter`) is empty. Popup items: `AUTO-BGT CONSUMPTION: Consumption in Meter` / `ACT-V2 CONSUMPTION: Consumption in Meter`; clicking one jumps to the row.
- Same scope as the other costing-card checks: not on a set parent (each part is checked). Body Article pages untouched (their consumption card is different).
- Both cards' text +1px (12.5px → 13.5px: labels, values, edit input); card headings 10px → 11px (new optional `titleSize` arg on `renderCollapsibleHeader`, other cards unchanged).
- Files: `ArticleDetailPage.tsx` (check in the approve-blocked list), `ApproverArticleList.tsx` (red `*` on both Meter labels + `data-field-label`/`data-item-id` on the consumption rows). Frontend only.

## 2026-11-19 — Article detail pages: photo opens the new card viewer

- Clicking the ARTICLE IMAGE on the FG, Fabric and GM detail pages (New + Created, and Body, which shares the FG list) used the old modal (title bar with − 100% + ⟳ Reset). It now opens the same viewer as the dashboard cards: `ImagePreviewDialog` (ink header, 3:4 skeleton frame, floating zoom/fit/rotate toolbar, drag to pan).
- `ImagePreviewDialog` is now exported from `Frontend/src/shared/components/articles/ArticleSpecCard.tsx`; used in `ApproverArticleList.tsx`, `FabricArticleList.tsx`, `GMArticleList.tsx` (mounted only while open). Old zoom/rotate/pan/frame-size state and unused icon imports removed from those three files.
- Old modal was inline JSX in those three files (no separate component); after removal no copy remains in the frontend. `useDragToPan` kept — the new viewer uses it.
- Frontend only.

## 2026-11-19 — Pool B Uploader: FASHGRD + PLGTP columns

- **Template** (Admin › Pool B Uploader › Template) now ends with two more columns: `FASHGRD` (ARTICLE FASHION TYPE) and `PLGTP` (SEGMENT). Drop-zone hint lists them too. File: `Frontend/src/features/admin/pages/PoolBUploaderPage.tsx`.
- **Parser** `Backend/src/services/poolBPatchService.ts`: `CHAR_HEADER` only took `M_*`, `NET_WEIGHT`, `DSG_NO`, so the new columns would have been silently ignored — regex now also accepts `FASHGRD` and `PLGTP`. Values go into `IV_CHANGES` like any other column (BLANK clears).
- Template headers are readable labels: `ARTICLE FASHION TYPE : FASHGRD` and `SEGMENT : PLGTP` (wider columns). Parser takes the SAP key after the last `:` in any header, so plain `FASHGRD` / `PLGTP` still work too.
- Needs `SAP_ART_PATCH_FM=Z_ART_PATCH_RFC_V69` (local .env has it). Prod V69 still lacks the two keys (UNKNOWN "attr not found in ZCT04 nor CABN") until the SAP transport; QA works.
- Deploy: backend + frontend together (frontend-only = columns ignored).

## 2026-11-17 — Article dashboards: Cards / Rows view

User picked **option A** from a 4-option canvas (https://claude.ai/artifact/VkTUWXzkBB4dr32ieZZFKg): a "View: Cards | Rows" segmented control next to Group by on all 5 card dashboards (FG, Fabric, FG-Fabric, Body, GM).
- `ArticleCardGrid.tsx` — `useArticleView()` (one choice for all dashboards, localStorage `articleDashboardView`, default cards), `ViewControl`, `ArticleRowsTable` (fixed column widths so grouped tables line up; header checkbox selects/deselects the rows shown). New grid props `view`, `renderRow`, `dateField` (sets the Added / Approved column header).
- `ArticleSpecCard.tsx` — new `ArticleSpecRow` (same props as the card): checkbox, photo thumb (click zooms), division › sub-div + MC with status / article no. / SAP badges, design no., vendor + code, date, PR cost, PR MRP, margin badge. Row click / Enter opens the article.
- Column widths are percentages (Article 24 · Design 13 · Vendor 26 · Date 10 · Cost/MRP/Margin 9 each) so wide screens spread the space evenly — the first build left a big empty gap after the Article column (user feedback).
- Row text ~1px bigger on user request (MC 15px, design/vendor/date 13.5px, cost/MRP 14px, header 11.5px).
- Group by, filters, paging, selection and Export/Reject work the same in both views. No column sorting (paging is server-side). Frontend only; checked in a test page with sample data, not with live data.

## 2026-11-17 — Fabric Article › Created: Modify works (SAP + DB)

Modify on the Fabric Created page failed for two reasons:
- **SAP said no.** The page sent the full FG attribute list (FAB + BODY + VA + BUSINESS, ~55 keys) to `Z_ART_PATCH_RFC_V69`. The fabric class (e.g. 920501011) holds only the FAB characteristics, so M_COLLAR_TYPE / M_NECK_TYPE / M_AGE_GROUP / M_IMP_ATBT came back `NOT_IN_CLASS` and the FM answered `ok:false`. The toast showed SAP's generic "RFC executed successfully…" text. A test-mode dry run on 2111083026 with only the 15 FAB keys returns `ok:true`.
- **The DB save used the FG table.** After SAP, the page called `/approver/items/:id/modify`, which looks the id up in `extraction_results_flat` → 404 for fabric rows.

Fix:
- `FabricArticleDetailPage.tsx` — when `itemsBaseEndpoint` is `/approver/fabric-article-data` (Fabric + FG New pages), only the FAB attributes the user actually changed (out of M_FAB_DIV … M_LYCRA) go into `IV_CHANGES`; nothing to send → "Only FAB attributes can be modified". On `ok:false` the toast lists the failing attributes and their SAP status. DB save goes to the new endpoint. Body Article pages are unchanged.
- New `POST /approver/fabric-article-data/:id/modify` (`modifyFabricArticleData`, `requireModifyRights` + FABRIC article type) — APPROVED rows with an article number only; saves the FAB fields + `fabricArticleDescription`; everything else is ignored.
- Deploy backend first.
- Later the same day: ARTICLE FASHION TYPE and SEGMENT can also be modified. The user added two MARA keys to `Z_ART_PATCH_RFC_V69`: **FASHGRD** (fashion type) and **PLGTP** (segment). On the Created page SEGMENT is now a dropdown (E / V / P / SP); ARTICLE FASHION TYPE was already editable. Both go into `IV_CHANGES` only when changed, and the backend modify endpoint saves them. Test-mode check: QA (2111076569) plans both on route MARA; **prod V69 does not know them yet** ("attr not found in ZCT04 nor CABN") — transport the FM before using it in prod.
- Then (user request): **FG Articles › Created** Modify also sends ARTICLE FASHION TYPE as `FASHGRD=<value>` when it changes (`ArticleDetailPage.tsx` MODIFY_FIELDS; segment stays locked there). **Fabric Article › FG Created** (isFGMode) does NOT send FASHGRD/PLGTP — FAB attributes only; fashion type is locked in its Modify and the backend ignores fashionType/segment for `fabric_article_type = 'FG'` rows. FASHGRD/PLGTP stay on the Fabric Article › Created page.
- Final (user request): **SEGMENT is not modifiable anywhere** — it follows RATE + division (Woven 80/125/200, Knits 300/400/500, Denim 225/275/350 → E/V/P/SP) and RATE is locked on Created pages. The E/V/P/SP dropdown was removed, SEGMENT is read-only again, PLGTP is never sent, and the backend no longer accepts `segment` on fabric modify. Only FASHGRD remains.

## 2026-11-17 — Precise Costing export: CMP COST row falls back to the saved CMP totals

- BODY › CMP COST row, per column (AUTO -BGT / ROUGH-V2 / VDR PR PC COST / FINAL): `SUM` of the process rows (CUTTING … FINISHING) when any of them has a value in that column; otherwise the DB total `total_bgt_pr_val` / `total_act_pr_val` / `total_vendor_pr_val` / `total_final_pr_val`. (User choice: process sum wins when both exist.)
- FINAL is now filled for BODY: process rows show `*_final_pr_val`, CMP COST sums them or uses `total_final_pr_val`.
- The BODY section now also appears when only totals are saved (no process values).
- Example 1112133989: ACT process values all NULL, total_act_pr_val 190 → CMP COST ROUGH-V2 = 190 (was 0). ~472 approved FG articles have an ACT total with no ACT process values.
- Backend only (ApproverController.ts `preciseCostingExport`: select, `materialPlan` bodyTotals/hasBody, `matRow` nFormula, CMP row).

## 2026-11-17 — Precise Costing export: 10% margin in the TOTAL row

- FG Created › Precise download: the MATERIAL TYPE **TOTAL** row formulas for AUTO -BGT, ROUGH-V2, VDR PR PC COST and FINAL are now `=(SUM(materials)+CMP COST)*1.1` (was without margin). The top summary (AUTO -V2 / ROUGH-V2 / VDR PR PC COST / FINAL, which reference the TOTAL row) and DIFF (FINAL − ROUGH-V2) follow automatically. Material rows unchanged.
- Backend only (ApproverController.ts precise costing export, `sumCol`). Matches the OTH GRID-1 Cost Summary 10% margin (2026-11-11).

## 2026-11-17 — FG FAB card: FABRIC ARTICLE NO. dropdown scrolls

- The NO. result list was an absolutely-positioned div inside the card with no height limit, so the card clipped it and it couldn't scroll. It now opens in a portalled Popover (like FABRIC ARTICLE DESC), max height 240px with its own scroll; clicking the scrollbar keeps focus so the list stays open. Closing still happens on input blur / Escape / pick.
- Frontend only (ApproverArticleList.tsx).

## 2026-11-17 — FG FAB card: NOMINATED pick writes the fabric rate into ACT-V2

- When M_FAB_VDR = NOMINATED, picking a row in **FABRIC ARTICLE NO.** or **FABRIC ARTICLE DESC** also sets **ACT-V2** (`roughV2`) to that fabric article's `fabric_rate`, overwriting the old value. A row with no rate leaves ACT-V2 unchanged.
- NON-NOMINATED: unchanged (no ACT-V2 change). DESC pick still fills AUTO-BGT with the rate in both cases; NO. pick still fills no AUTO-BGT.
- Frontend only (ApproverArticleList.tsx, `isFabVdrNominated`).

## 2026-11-17 — Fabric Article › Created: All download uses the Ram sir column order

- The **All** button on the Created page now writes columns in the order of row 4 of "Fabric-Article-Ram sir points in article master.xlsx" (Division, Sub Division, Major Category, Fabric Article Number, Fabric Article Description, MC Description, Vendor Name, Vendor Code, Design Number, SEGMENT, Status, M_FAB_DIV … M_LYCRA, Fabric Rate, V2 Fabric Rate, Value Add Cost, Article Fashion Type).
- Photo HL stays right after Fabric Article Description (user choice). Columns not in that sheet go at the end: Source, Created Date, Approved By. SAP Sync Status still left out.
- Only Created › All (`CREATED_ALL_EXPORT_HEADERS` in FabricArticleDashboard.tsx). Export selected, With variants and other pages keep the old order. Frontend only.

## 2026-11-16 — SAP payloads: SEGMENT and ARTICLE FASHION TYPE lined up for FG and Fabric

- Before: FG sent `segment → PRICE_BAND_CATEGORY` but never ARTICLE FASHION TYPE; Fabric sent `articleFashionType → FASHION_GRADE` but `PRICE_BAND_CATEGORY` was hard-coded `''`.
- **FG** (`ZMM_ART_CREATION_RFC`): `flatToRfcMap.ts` adds `{ rfc: 'FASHION_GRADE', flat: 'articleFashionType' }`; `FASHION_GRADE` added to `RFC_ALWAYS_SEND_IF_PRESENT` (sent on create when non-empty, any major category). On **modify** it is removed from the patch payload like `PRICE_BAND_CATEGORY` (header field, not a characteristic) — ApproverController modify delete list.
- **Fabric** (`ZMM_FAB_ART_CREATION_RFC`, zmmFabArtCreationService.ts): `PRICE_BAND_CATEGORY: str(row.segment)`.
- Not verified against SAP: the FG create endpoint's structure could not be read (FUPARAREF has no ZMM_ART_CREATION_RFC). Test one FG create with a fashion type after deploy. ~21k approved FG rows have a value (F / RF / C / RC).
- Backend only.

## 2026-11-16 — Fabric Article: ARTICLE FASHION TYPE options from Fabric Grid Values

- The ARTICLE FASHION TYPE dropdown (Fabric Article New / Created / FG pages, FabricArticleList.tsx) was hard-coded to `['C']`. It now uses the same source as M_FAB_DIV: `fabric_maj_cat_grid_values` rows with `characteristic = 'ARTICLE_FASHION_TYPE'` (today C, H, HH), returned by `/approver/fabric-grid-values`. Falls back to `['C']` if the table has none.
- Frontend only. The Fabric Article Data uploader does not yet validate Article Fashion Type against this table.
- Same day: the plain Select was replaced with the FAB attribute dropdown design (title + "N options", "Search code or name…", Clear selection, code + full name — C CORE / H HERO / HH DOUBLE HERO — slate highlight + check).

## 2026-11-16 — SRM fabric rows: price also fills `rate`

- `fabric_raw_data → fabric_article_data` worker now copies SRM `price` into both `fabric_rate` (as before) and `rate`. Backend only (fabricRawDataService.ts `processRow`). Applies to new rows only; existing rows not backfilled (411 SRM rows had rate NULL, 25 had a different rate on 2026-11-16).

## 2026-11-16 — Admin › Users: Planning removed from the Role dropdown

- **Planning** removed from the Users page completely: Add/Edit role dropdown, form validation, bulk-upload template role list + parser, role badge colour. Also removed from frontend role types (adminApi.ts, types/auth) and from the backend create/update user validation (adminController.ts), so the API rejects role PLANNING.
- Only Planning user was id 106, an inactive test account (left as-is in DB).
- **Not changed:** DB `user_role` enum + Prisma enum still have PLANNING; the Expense Change Request chain for Segment Master / Size Master had an active PLANNING stage (Category Head → Planning → MDM) in `expense_approval_stages`, and expenseAccessService still handles it. Those two PLANNING stage rows were then **deactivated** (`is_active=false`, DB change 2026-11-16), so Segment/Size Master now go Category Head → MDM. No requests were at that stage. Rows kept, can be re-activated.

## 2026-11-16 — FG article pages: attribute dropdown text +2px

- The attribute value dropdowns on the FG article cards (search box, Clear selection, options, "No options found", option sub-text) went from 11px → 13px (sub-text 10px → 12px). Body Article pages (same component, `allowGroups` set) keep the old sizes. The fabric/body article number search lists are unchanged.
- Frontend only (ApproverArticleList.tsx).

## 2026-11-16 — FG FAB card: M_FAB_VDR decides the fabric article search source

- FABRIC ARTICLE NO. and FABRIC ARTICLE DESC (typed + open-time exact-attribute search) now send `fabVdr` (the card's M_FAB_VDR; blank counts as NON-NOMINATED, the card default) to `/approver/fabric-article-data/search`.
  - **NON-NOMINATED** → `fabric_article_data` where `fabric_article_type = 'FG'` AND APPROVED (Fabric Article › FG Created page).
  - **NOMINATED** (or param not sent, e.g. cards without the M_FAB_VDR row) → `fabric_article_type IN ('Fabric Article','UPLOADER')` AND APPROVED (unchanged flow).
- AUTO-BGT fallback from `precise_fabric_article_data` unchanged for both (user choice).
- **Create Fabric Article** button is disabled when M_FAB_VDR = NOMINATED.
- Files: ApproverController.ts (`searchFabricArticleData`), ApproverArticleList.tsx (`fabVdrVal` / `fabVdrParam` / `isFabVdrNominated`). Backend + frontend deploy; old frontend without `fabVdr` keeps the old search.

## 2026-11-16 — Fabric Article Data uploader: Fabric Rate also fills `rate`

- The Excel "Fabric Rate" column is now saved to both `fabric_rate` and `rate` in `fabric_article_data` (insert and update). Template unchanged. Backend only (`uploadFabricArticleData`, adminController.ts).

## 2026-11-16 — FG FAB card: FABRIC ARTICLE NO. / DESC dropdowns include UPLOADER rows

- `searchFabricArticleData` (`/approver/fabric-article-data/search`) now reads `fabric_article_data` where `fabric_article_type IN ('Fabric Article', 'UPLOADER')` and `approval_status = 'APPROVED'` (was 'Fabric Article' only). Applies to the NO. text search, DESC text search and DESC open-time exact-attribute search. Rate fallback still uses `precise_fabric_article_data`.
- Backend only (ApproverController.ts).

## 2026-11-16 — FG FAB card: picking FABRIC ARTICLE NO. fills the FAB grid again (reverts 2026-11-13)

- User asked to bring back the old behaviour: choosing a row in the FABRIC ARTICLE NO. dropdown sets number + description **and** M_FAB_DIV, M_YARN, M_FAB_MAIN_MVGR_1/2, M_CONSTRUCTION, M_OUNZ, M_WIDTH, M_WEAVE_01/02, M_COUNT, M_COMPOSITION, M_FINISH, M_GSM, M_LYCRA from that fabric article (blank values clear the field). Mapping restored from commit 18906cb.
- Frontend only (ApproverArticleList.tsx). The 2026-11-13 entry "picking FABRIC ARTICLE NO. no longer changes the FAB attributes" is superseded.

## 2026-11-16 — Fabric Article Data uploader: Download errors Excel

- After an upload with failed rows, the card shows **Download errors (N)**. The Excel has the template layout (mand row 3, headers row 4) plus two leading columns, **Row in your file** and **What to fix**; each row keeps the values the user uploaded and the cells to fix are red. Fix and upload the same file again (the extra columns are ignored).
- Reasons rewritten in plain language: "Fill in: segment, M_GSM.", "M_FAB_DIV \"UDIT\" is not a valid value. Use a value from Fabric Grid Values (e.g. DNM, K, …).", "Fabric Rate must be a number…", "…also on row 12 of the file. Keep it only once.", "…already exists as a Fabric Article on the Created/New page. It can't be changed from this upload…".
- Backend `uploadFabricArticleData` now returns per rejected row `badColumns` + `values` (by header) and `columns` (template headers + mand). Frontend builds the file with ExcelJS (`downloadFabricArticleDataErrors` in Admin.tsx). This card only.

## 2026-11-16 — Admin › Expenses › Fabric Article Data uploader: new format, validation, upsert

- **Template** now matches the "Final Report Sequencing" sheet: title row 1, `mand` markers in row 3, headers in row 4 (Division … Article Fashion Type, same order as the Fabric Article download), sample row 5.
- **Mandatory:** Major Category, Fabric Article Number, Fabric Article Description, Vendor Name, Vendor Code, Design Number, segment, M_FAB_DIV, M_YARN, M_FAB_MAIN_MVGR_1/2, M_WIDTH, M_WEAVE_01, M_GSM, M_LYCRA, Fabric Rate, Article Fashion Type.
- **Per-row validation** (row is not uploaded, the rest still go in): blank mandatory column; non-numeric Fabric Rate / V2 Fabric Rate / Value Add Cost; any M_ value not in `fabric_maj_cat_grid_values` (characteristic names matched loosely, e.g. `WEAVE-01` = M_WEAVE_01; case-insensitive); Status not APPROVED/PENDING/REJECTED; number repeated in the file; number already used by a non-UPLOADER row (SRM "Fabric Article" / FG).
- **Save:** `fabric_article_type = 'UPLOADER'`. Existing UPLOADER number → UPDATE (blank optional cells keep the old value); new number → INSERT. Status from the Excel, default APPROVED; APPROVED rows get `sap_sync_status = SYNCED` + `approved_at`, others NOT_SYNCED. `user_name` = uploader. One transaction.
- Headers are found by name (first 10 rows), so column order can vary.
- **Card** shows Inserted / Updated / Not uploaded and a table of not-uploaded rows (Excel row, Fabric Article Number, reasons).
- Note: the shared sample file (230 rows) would upload 0 rows: segment is blank in all of them and all 230 numbers already exist as SRM "Fabric Article" rows.
- Files: `adminController.ts` (`FAD_UPLOAD_COLUMNS`, `downloadFabricArticleDataTemplate`, `uploadFabricArticleData`), `Admin.tsx`.

## 2026-11-16 — fabric_article_data: delete UPLOADER rows (SQL handed over)

- Requested: remove all 12,553 rows with `fabric_article_type = 'UPLOADER'`. No foreign keys reference `fabric_article_data`. SQL given to the user to run: `DELETE FROM fabric_article_data WHERE fabric_article_type = 'UPLOADER';`
- After it runs, the Fabric › Created "Uploader" switch shows no rows, and UPLOADER rows no longer count in the fabric description duplicate checks. Code unchanged.

## 2026-11-16 — Fabric Article Excel download: Photo HL hyperlink column

- New **Photo HL** column after Fabric Article Description in the Fabric Article downloads (All, With variants, Export selected; all tabs). Each cell reads "View photo" and links to `fabric_article_data.image_url` (public R2 URL); blank when there's no image.
- Shared export helper `extractionExport.ts`: `ExportDataItem` values may now be an `ExcelLink` `{ text, hyperlink }` (built with `excelLink(url)`); `exportToExcel` writes it as a real Excel hyperlink, blue + underlined. Other exports unaffected.
- Frontend only.

## 2026-11-16 — Fabric Article › Created: Export selected gets Approved By

- **Export selected** on the Created tab now has an **Approved By** column (approver's name) after Created Date, like the All download.
- Backend: `getFabricArticleDataItems` (card list) now selects `approvedBy` and returns `approvedByName`; the users lookup is shared with export-all via `fabricApproverNames`.
- Frontend: FabricArticleDashboard.tsx `handleExportSelected` (Created branch) adds the header.

## 2026-11-16 — Fabric Article Excel download: SEGMENT column

- New **SEGMENT** column right after Design Number in the Fabric Article downloads (All, With variants, Selected) on every Fabric tab. Value is `fabric_article_data.segment` (already returned by `/fabric-article-data/export-all`).
- Frontend only (FabricArticleDashboard.tsx: `SIMPLE_APPROVER_EXPORT_HEADERS`, `buildApproverExportData`, `mapVariantExportRow`).

## 2026-11-13 — CMP COST card: AI SAM → AUTO-BGT toggle

- New switch under the AI SAM column header (no text label; tooltip explains it). ON fills AUTO-BGT PR VAL from AI SAM: CUTTING = AI SAM, STITCHING = AI SAM × 3.25, IRONING × 2.50, FINISHING × 3.00 (`AI_SAM_BGT_RATE`). Processes with no AI SAM are left as they are. OFF puts back the AUTO-BGT PR VALs from before it was switched ON.
- Marks the card unsaved; values are stored by the card's Save (or Save & Submit's unsaved-card save) into the existing `*_bgt_pr_val` / `total_bgt_pr_val` columns. The toggle state itself is UI-only (OFF after reload). Disabled when locked or the article has no AI SAM.
- Frontend only (CmpCostCard.tsx).

## 2026-11-13 — FAB card: "Create Fabric Article" button hidden

- The button under FABRIC ARTICLE DESC is no longer rendered (flag `SHOW_CREATE_FABRIC_ARTICLE_BTN = false` in ApproverArticleList.tsx). All its logic is kept: click handler, `onCreateFabricArticle`, the modify-mode confirm dialog (`fabConfirmItem`), `fabricCreating`. Set the flag to `true` to bring it back.
- Frontend only.

## 2026-11-13 — FG FAB card: picking FABRIC ARTICLE NO. no longer changes the FAB attributes

- Selecting a row in the FABRIC ARTICLE NO. dropdown now sets only `fabricArticleNumber` + `fabricArticleDescription`. M_FAB_DIV, M_YARN, MVGR 1/2, CONSTRUCTION, OUNZ, WIDTH, WEAVE 1/2, COUNT, COMPOSITION, FINISH, GSM, LYCRA stay as the user set them (was: all overwritten, empty values cleared). Same as the DESC dropdown (which also sets AUTO-BGT).
- Typing a number + Enter is unchanged (saves the number only). Frontend only (ApproverArticleList.tsx).

## 2026-11-13 — FG FAB card: FABRIC ARTICLE NO. / DESC search Fabric Article › Created rows

- `searchFabricArticleData` (`/approver/fabric-article-data/search`) now reads `fabric_article_data` where `fabric_article_type = 'Fabric Article'` and `approval_status = 'APPROVED'` (the Fabric Article › Created page rows, 205 today) instead of `precise_fabric_article_data`.
- Text search: description contains the text, or the fabric article number starts with the typed digits (was: exact number). Attribute search (`byAttrs=1`) unchanged, same filter applied.
- Unchanged (still `precise_fabric_article_data`): the no-result attribute rate fallback inside the same endpoint and `/fabric-article-data/rough-v2-rate`.
- Backend only.

## 2026-11-13 — FG Save & Submit requires PKG COST saved first

- Save & Submit is blocked with "PKG COST: not saved (click Save on the PKG COST card)" until the user saves PKG COST with the card's own Save button. The default rates the card shows don't count, and typed-but-unsaved values block too (the mandatory check runs before the unsaved-cards popup, so PKG is never auto-saved by Save & Submit).
- `PkgCostCard` publishes a live saved flag per article (`getLivePkgSaved` / `useLivePkgSavedVersion`, new `articleId` prop): saved tab and no unsaved edits. Card off screen → saved `pkgCostType` present.
- Files: PkgCostCard.tsx, ApproverArticleList.tsx, ArticleDetailPage.tsx. Frontend only.

## 2026-11-13 — FG Save & Submit requires B TRIM + V. ADD TOTAL ACT-V2

- Save & Submit is blocked with "B TRIM: TOTAL ACT-V2" / "V. ADD: TOTAL ACT-V2" when that card's TOTAL row ACT-V2 is empty (the typed override, else the sum of the row ACT-V2 values).
- Same pattern as CMP COST: `CostingGridCard` publishes the live total per article + card (`getLiveCostActTotal(articleId, totalField)` / `useLiveCostActVersion`, via the new `articleId` prop), so unsaved typed values count — Save & Submit saves the card first. When the card is not on screen, the saved `bTrimTotalRoughV2` / `vaddTotalRoughV2` is used.
- Files: CostingGridCard.tsx, ApproverArticleList.tsx (passes `articleId`), ArticleDetailPage.tsx (approveBlockedReasons). Frontend only.

## 2026-11-12 — FG Created page: M_FAB_VDR showed "Required" although the DB had a value

- Cause: `ApproverController.getItems` and `getById` use explicit Prisma `select` lists that never included `fabVdr` (column `m_fab_vdr`), so the page got `undefined`.
- New page hid it: the PENDING-only default effect fills NON-NOMINATED locally. Created (APPROVED) articles have no such default, so the mandatory row showed Required.
- Fix: added `fabVdr: true` to both selects (Backend/src/controllers/ApproverController.ts). Backend-only deploy.

## 2026-11-12 — Fabric Article › Created: "Uploader" toggle

- New switch next to the SAP SYNC chips (Created page only). On → list shows `fabric_article_type = 'UPLOADER'` rows (12,553 copied fabric master rows); off → normal SRM fabric articles. Starts off (or on with `?uploader=1`).
- Same source applies to the list, All / With variants exports and card → detail navigation (`source=UPLOADER`). Division tabs, filters, SAP SYNC chips and user scoping still apply.
- Backend: `buildFabricArticleDataWhere` — `source=UPLOADER` → `{ fabricArticleType: 'UPLOADER' }`.
- Files: `Frontend/src/features/fabric-article/pages/FabricArticleDashboard.tsx`, `Backend/src/controllers/ApproverController.ts`.

## 2026-11-12 — precise_fabric_article_data copied into fabric_article_data as UPLOADER (data only)

- INSERT … SELECT DISTINCT ON (fabric_article_number) from precise_fabric_article_data (latest id per number), skipping numbers already in fabric_article_data → **12,553 rows**.
- Set: fabric_article_type='UPLOADER', approval_status='APPROVED', approved_at=now(), sap_sync_status='SYNCED' (real SAP fabrics). number / vendor_code cast to text; all 14 m_* + desc, div, sub-div, MC, vendor, fabric_rate copied.
- Not shown on any page (FG pages = type FG, Fabric pages = source SRM). Effects: FG "Create Fabric Article" now finds these APPROVED descriptions and fills the existing number (409); fabric SAP creation blocks a new fabric whose description matches one of them.
- One-off copy: later Admin uploads of precise_fabric_article_data do not update these rows.
- Table now: UPLOADER APPROVED 12,553 · FG APPROVED 3,237 · FG PENDING 31 · Fabric Article PENDING 1,017 · Fabric Article APPROVED 194.

## 2026-11-12 — fabric_article_data: 346 orphan PENDING rows deleted (data only)

- User ran `DELETE … WHERE source IS NULL AND fabric_article_type IS NULL AND approval_status='PENDING'` — 346 rows (16 Sep–6 Oct 2026), shown on no page (not SRM, not FG). No variants; 14 FG articles keep the fabric numbers as text.
- Then the user also deleted the 406 broken rows (NULL source/type, approval_status holding attribute values like N_LYC / 2W_LYC — columns shifted by an old upload).
- Table now: FG APPROVED 3,230 · FG PENDING 31 · SRM Fabric Article PENDING 1,023 · SRM Fabric Article APPROVED 188 — every row is shown on a page.

## 2026-11-12 — fabric_article_data: SRM rows with NULL type → 'Fabric Article'

- `UPDATE fabric_article_data SET fabric_article_type='Fabric Article' WHERE fabric_article_type IS NULL AND source='SRM'` — 583 rows.
- Now: FG 3,260 (source NULL) · Fabric Article 1,211 (all SRM) · NULL 752 (source NULL, old rows, untouched).
- Code: `fabricRawDataService.ts` — new SRM fabric rows default to 'Fabric Article' when SRM sends no presentationsType (was NULL).

## 2026-11-12 — fabric_article_data: 'uploader' rows deleted (data only)

- User ran `DELETE FROM fabric_article_data WHERE fabric_article_type = 'uploader'` — 148 rows (22 APPROVED), no backup. Last written 2026-09-11 by an old Excel upload.
- Remaining types: FG 3,260 · NULL 1,335 · Fabric Article (SRM) 628.
- 11 FG articles in extraction_results_flat still hold those fabric article numbers (text only, no FK). precise_fabric_article_data (FABRIC ARTICLE DESC search) untouched.

## 2026-11-12 — fabric_article_master.div: Denim/Knits/Woven → D/K/W (data only)

- `UPDATE fabric_article_master` (run in Supabase): Denim → D (9 rows), Knits → K (72), Woven → W (61). No code change.
- Effect: Fabric Article Division dropdown now shows D / K / W, and new fabric articles store D / K / W (matches most of `fabric_article_data`, which already used single letters). Fabric user scoping matches on the first letter, so unaffected.
- Existing `fabric_article_data.division` values (Knits 464, Woven 650, Denim 1, KNITS 2, WOVEN 5) not changed.
- Note: Admin › Fabric Major Category upload replaces the whole table — a re-upload with full words brings them back.

## 2026-11-12 — FG FAB card: ACT-V2 mandatory + fills empty AUTO-BGT

- ACT-V2 (`roughV2`) row now has the red * on the FG FAB card; Save & Submit blocked with "ACT-V2" in the ⚠ list / popup when empty (`getMissingMandatoryFields` in ArticleDetailPage).
- Typing an ACT-V2 value while AUTO-BGT is empty saves the same value into AUTO-BGT in the same request (`handleSave`). AUTO-BGT with a value is never overwritten. Automatic ACT-V2 rate lookups don't trigger it.
- Files: `Frontend/src/features/approver/components/ApproverArticleList.tsx`, `Frontend/src/features/approver/pages/ArticleDetailPage.tsx`.

## 2026-11-12 — FG FAB card: VENDOR COST no longer auto-fills empty AUTO-BGT / ACT-V2

- Removed the "vendor-cost fallback" effect that copied VENDOR COST into AUTO-BGT and ACT-V2 (roughV2) when they were empty.
- AUTO-BGT / ACT-V2 still fill from their own lookups (fabric pick / attribute rate). Values already saved by the old fallback are left as they are.
- File: `Frontend/src/features/approver/components/ApproverArticleList.tsx`.

## 2026-11-12 — FG FAB card: FABRIC ARTICLE DESC dropdown searches by card attribute values

- Problem: the page rebuilds FABRIC ARTICLE DESC from the FAB values in its own order, while `precise_fabric_article_data.fabric_article_description` stores them in another order (e.g. 2111076553) → clicking the field showed "No Fabric Article found".
- Now: opening the field calls `GET /approver/fabric-article-data/search?byAttrs=1&mFabDiv=…` — rows whose columns **exactly** (case-insensitive) equal every filled FAB card value; empty card values skipped; up to 15 rows. User chose exact match only.
- Columns: m_fab_div, m_yarn, m_fab_main_mvgr_1/2, m_construction, m_ounz, m_width, m_weave_01/02, m_count, m_composition, m_finish, m_gsm, m_lycra.
- No card values yet → old text search on open. Typing still does the text search (desc contains / exact number); Enter fallback for AUTO-BGT unchanged.
- Update (same day): compares **every FAB row shown on the card** for the major category — an empty card value (e.g. M_FAB_DIV) only matches a NULL / '' column; rows hidden by the grid (e.g. M_GSM for M_W_TRSR) are not compared. Example d586e003…: card had M_FAB_DIV / M_WEAVE_01 empty but 2111078800 has K / JAQ → no longer listed.
- Picking a row from this dropdown now fills **only** FABRIC ARTICLE NO., FABRIC ARTICLE DESC and AUTO-BGT — FAB attributes (M_FAB_DIV, M_YARN, …) are no longer overwritten. FABRIC ARTICLE NO. dropdown still fills all attributes (unchanged).
- Files: `Backend/src/controllers/ApproverController.ts` (`searchFabricArticleData`, `FABRIC_ATTR_COLUMNS`), `Frontend/src/features/approver/components/ApproverArticleList.tsx` (`runFabAttrSearch`).

## 2026-11-11 — OTH GRID-1 text 1 px bigger (Cost Summary unchanged)

- Fixed rows (RATE / COST, MRP, colours, MARKDOWN, AFTER TAX): 12 → 13 px; MRP range hint 11 → 12 px. Body article Rough Consumption card unchanged (11 px).
- Business attr rows (M_AGE_GROUP … SEGMENT): new `plus1 = 2` level in `renderAttributeRow` (values 13 px, names 12.5 px); B TRIM extra rows keep `plus1 = true`.
- COST SUMMARY inside OTH GRID-1 deliberately **not** changed.
- Labels "Base Color" / "Secondary Color" → BASE COLOR / SECONDARY COLOR (FG card only).
- Secondary Color / MARKDOWN / AFTER TAX names now semibold (600) like M_AGE_GROUP (were 400; mandatory ones already 600). Body article card unchanged.
- File: `Frontend/src/features/approver/components/ApproverArticleList.tsx`.

## 2026-11-11 — OTH GRID-1 Cost Summary: 10% margin on TOTAL

- New **MARGIN 10%** row above TOTAL = 10% of each column's cost sum (FAB + BODY + B TRIM + V. ADD + PKG COST).
- TOTAL = cost sum × 1.10 in all 4 columns (AUTO-BGT / ACT-V2 / VDR COST / FINAL COST); empty column stays "—".
- UI only, nothing saved. File: `Frontend/src/features/approver/components/ApproverArticleList.tsx` (`MARGIN_PCT`).

## 2026-11-11 — OTH GRID-1 Cost Summary: FAB row no longer adds 4% wastage

- FAB row = FAB card cost × PR PC CONS. (was × 1.04). Applies to all 4 columns (AUTO-BGT / ACT-V2 / VDR COST / FINAL COST).
- Precise Costing Excel export still adds WST 4% — the two now differ by design.
- File: `Frontend/src/features/approver/components/ApproverArticleList.tsx` (cost summary block).

## 2026-11-11 — Login page shows the real reason instead of "Login failed: 401"

- backendApi.login threw `Login failed: <status>` before reading the body. Now it reads the server's error and shows:
  401 → "Invalid email or password", 403 → "Account is disabled — contact the admin", 400 → missing fields,
  429 → too many attempts, 5xx / non-JSON (proxy down) → "Server error (<code>) — please try again in a moment",
  network failure → existing "Unable to connect to server" (Login.tsx). The global 401 interceptor skips /login, so
  the toast isn't lost.

---

## 2026-11-11 — M_FAB_VDR now sent to SAP for FG generics

- It was never in the payload: buildRfcPayload sends a characteristic only if it's in a grid for the major category
  (maj_cat_mandatory_grid / maj_cat_grid_values have no M_FAB_VDR) or in RFC_ALWAYS_SEND_IF_PRESENT. Added 'M_FAB_VDR'
  to RFC_ALWAYS_SEND_IF_PRESENT (zmmArtCreationService) → sent whenever set (always, with the NON-NOMINATED default).
- Created-page Modify (buildModifyChangesPayload) sends it only when it has a value (no "" for older articles).
- Variants use their own payload — unchanged. Risk: if an FG SAP class doesn't have characteristic M_FAB_VDR, SAP may
  reject that article — test one article per class family after deploy.

---

## 2026-11-11 — "ACT" → "ACT-V2" on the FG article page

- FAB card row (CARD_LABEL_OVERRIDES rough_v2), B TRIM + V. ADD cost column (roughLabel), CMP COST stage header
  (STAGE_LABEL — stage key 'ACT' / cell keys / saved fields unchanged), OTH GRID-1 Cost Summary column + row tooltips,
  Save & Submit missing-field text "CMP COST: ACT-V2 TOTAL PR VAL" (+ matching data-field-label). Labels only.
- Then: Actual Consumption card → "ACT-V2 CONSUMPTION"; CMP COST BGT header → "AUTO-BGT" (STAGE_LABEL; key 'BGT' unchanged).
- FG FAB card: M_FAB_VDR moved to just below M_LYCRA (ApproverArticleList ATTRIBUTE_GROUPS; Fabric page order unchanged).

---

## 2026-11-11 — Prod fix: "Failed to update item" (fab_vdr rename) + M_FAB_VDR leaking into FABRIC ARTICLE DESC

- Commit 72b55e6 (Prisma fabVdr @map("m_fab_vdr")) went live before the DB rename → every PUT /approver/items/:id with
  fabVdr failed ("Failed to update item"). Ran `ALTER TABLE extraction_results_flat RENAME COLUMN fab_vdr TO m_fab_vdr`
  on Supabase (verified: column is m_fab_vdr) — saves work again.
- Bug from the M_FAB_VDR default: FG FAB_FIELDS (FABRIC ARTICLE DESC parts) included fabVdr, so descriptions got
  "-NON-NOMINATED-". Excluded fabVdr (also no longer clears Fabric Article No. on change). Fixed the one saved row
  (95ff0c75…, pending, no fabric number): "K-CP-E_STP-NOMINATED-SJ-…" → "K-CP-E_STP-SJ-…". Needs a frontend deploy;
  until then the live frontend keeps adding it.

---

## 2026-11-11 — extraction_results_flat.fab_vdr → m_fab_vdr (DB renamed same day, see prod fix above)

- Prisma ExtractionResultFlat.fabVdr now @map("m_fab_vdr"); field name unchanged so no code changes. No views,
  functions, indexes or raw SQL use the column (the other "fab_vdr" hits are Gemini attribute keys).
- SQL: Backend/prisma/migrations/20261111_rename_fab_vdr_to_m_fab_vdr_extraction_results_flat.sql — run it together
  with the backend deploy (old backend reads fab_vdr, new one m_fab_vdr; either side breaks FG pages until both match).
- Not touched: Article360Flat.fab_vdr, reference_article_data.fab_vdr, Snowflake copy.

---

## 2026-11-11 — B TRIM card: ROUGH-V2 column header → ACT

- CostingGridConfig.roughLabel (default "ROUGH-V2"); BTRIM_CONFIG sets "ACT". Header + TOTAL cell label only —
  same fields (*RoughV2, b_trim_total_rough_v2), fill rules and exports. V. ADD renamed to ACT the same day (roughLabel).
- FG FAB card row ROUGH-V2 → ACT too: ApproverArticleList CARD_LABEL_OVERRIDES { rough_v2: 'ACT' } (card label only;
  SCHEMA_KEY_TO_EXCEL_ATTR keeps 'ROUGH-V2' for grid lookups / exports). OTH GRID-1 Cost Summary column ROUGH-V2 → ACT too.

---

## 2026-11-11 — FG BODY tab: "Rough Consumption" → "AUTO-BGT Consumption", "Precise Consumption" → "Actual Consumption"

- Card titles only (ApproverArticleList, FG BODY tab). Fields / DB columns (rough_consumption_*, precise_consumption_*),
  fill rules and exports unchanged. Body Article page cards keep their old titles.

---

## 2026-11-11 — FG FAB card: M_FAB_VDR always shown, mandatory, NOMINATED / NON-NOMINATED (default NON-NOMINATED)

- No grid had any M_FAB_VDR values, so the row was hidden on FG cards. ApproverArticleList now always shows it on FG
  (not body pages) with fixed options NOMINATED / NON-NOMINATED (user's exact spelling, sent to SAP as M_FAB_VDR).
- Default: a PENDING FG article opened with M_FAB_VDR empty (or "-") gets NON-NOMINATED set and auto-saved (not in
  Created/modify mode, not on approved articles). The user can switch to NOMINATED.
- ArticleDetailPage Save & Submit: "M_FAB_VDR" required (skipped for a set parent — it copies the Top piece's value).

---

## 2026-11-11 — Fabric Article FAB card: same row order as the FG FAB card

- FabricArticleList ATTRIBUTE_GROUPS FAB order now matches ApproverArticleList: FAB_DIV, YARN, MVGR_1, MVGR_2, fab vendor,
  WEAVE_01, WEAVE_02, COUNT, GSM, OUNZ, CONSTRUCTION, COMPOSITION, FINISH, WIDTH, LYCRA (shade/weight hidden).
  Was FAB_DIV, YARN, MVGR_1, MVGR_2, CONSTRUCTION, WIDTH, WEAVE_02, COUNT, WEAVE_01, COMPOSITION, FINISH, GSM, LYCRA, VDR, OUNZ.
- Display only: Fabric Article Desc keeps its own FAB_DESC_SEQUENCE_KNITS / _WOVEN_DENIM order; visibility / mandatory
  still from the grids.

---

## 2026-11-11 — FG Save & Submit requires CMP COST ACT TOTAL PR VAL

- User choice: only ACT TOTAL PR VAL (sum of the ACT PR VALs, or a typed TOTAL) is required; it blocks Save & Submit
  only — the card's own Save still works with ACT empty. Other "Req." cells stay hints.
- ArticleDetailPage approveBlockedReasons checks every pending item (set parent + pieces): the card's live ACT TOTAL
  (CmpCostCard publishes it — getLiveCmpActTotal + useLiveCmpActVersion (useSyncExternalStore) re-runs the check on
  every change, so typed-but-unsaved values count; Save & Submit saves them first) or, when the card isn't on screen,
  the saved total / ACT PR VALs. Missing → "CMP COST: ACT TOTAL PR VAL" in the ⚠ badge, its hover list and the
  popup; clicking it jumps to the card's TOTAL row (data-field-label).
- First version checked only at click time, so the ⚠ hover list didn't show it (user report) — fixed same day.

---

## 2026-11-06 — FG Reference & vendor card: vendor only from the dropdown

- Bug: typed VENDOR NAME was saved as-is on blur (New page), and any 6-digit VENDOR CODE too — e.g. aa8618e1…
  has vendor_name "abc" (not in master_vendor_details) with code 200681.
- ApproverArticleList: both Autocompletes now only save through pickVendor (name + code together from the vendor
  master). Leaving the box with typed text keeps the old vendor (`dropTypedVendor`) and warns "Pick a vendor from the
  list — typed text is not saved." (no warning right after a pick). New and Created (modify) pages alike.
- Existing typed names aren't changed — re-pick the vendor to fix them.

---

## 2026-11-06 — GM Save & Submit: Division, Sub-division, Major category, MC description mandatory

- GMArticleDetailPage approveBlockedReasons: DIVISION, SUB-DIVISION, MAJOR CATEGORY, MC DESCRIPTION, DESIGN NUMBER are now checked for
  every GM article (MC DESCRIPTION was FG-mode only); a missing one opens the "mandatory fields missing" popup and
  nothing goes to SAP. GMArticleList Article details card shows the red * on those four labels.
- Save & Submit on the detail page is the only GM submit path (/approver/gm-articles/submit).

---

## 2026-11-06 — FG Precise Consumption in Meter: manual only (no auto-fill)

- User request: the Precise Consumption card's Consumption in Meter is no longer fetched from
  precise_body_article_consumption on M_WIDTH change / open. The user types it; Kg is still derived
  (width × GSM × meter × 2.54 / 100000) — on typing, on GSM change, on width change, and backfilled on open if missing.
- Removed the precise by-width fetch effect + applyPreciseUpdates (ApproverArticleList). The backend by-width endpoint
  stays (the Rough card uses it with exact=1). Saved meters are unchanged.

---

## 2026-11-06 — FG typed MRP snaps to a multiple of 25

- ApproverArticleList handleSave (mrp, FG): a typed MRP is snapped by `snapFgMrp` before the 15–50% check — next
  multiple of 25 up (310 → 325); if that passes 50% markdown, the multiple below (rate 211: 420 → 400); if neither fits
  (small rates) the typed value is kept and the check decides. Silent — no toast (user request), the field just shows it.
  Segment is derived from the snapped MRP.

---

## 2026-11-05 — Rough Consumption meter from the picked body article's exact width

- FG Rough Consumption card: when the article has a body article, Consumption in Meter = that body article's
  precise_body_article_consumption value at the width's own column (e.g. width48); if that cell is empty (or the body
  article isn't in the same major category) it falls back to the existing body_fabric_consumption logic
  (major category + width, else the category's lowest). Kg recomputed as before.
- Runs when M_WIDTH changes or a body article is picked (effect key now majCat:width:bodyArticle). Opening an article
  still never overwrites a saved meter — re-pick the body article to refresh an old one.
- Backend: GET /approver/precise-body-article/by-width?exact=1 → own width column only (no earlier-column fallback).
- e.g. 12273faf… (48", body 2176014819001): 0.245 (M_W_SHIRT_FS rough) → 1 (width_48) after re-picking.

---

## 2026-11-05 — Precise consumption by width: empty width falls back to the earlier column

- GET /approver/precise-body-article/by-width (getPreciseConsumptionByWidth, fills the FG Consumption in Meter from
  precise_body_article_consumption): the width's own column, else the nearest EARLIER (narrower) column with a value
  (48 → 46 → 44 → 43 …), else the nearest later one. Was: minimum value across all 39 width columns.
  Response also returns `widthUsed`. e.g. 2176021922001 at 48": 0.822 (old min) → 0.988 (width 46).
- 2,166 of 2,169 rows have no 48" value; 43 of them get a value from an earlier column.

---

## 2026-11-05 — CMP COST: picking a body article fills BGT (not ACT)

- User: picking BODY ARTICLE NO. / DESC must fill BGT only, overwriting every BGT cell; ACT is no longer auto-filled.
- ApproverArticleList: fetchCmpBodyBgtPreset (precise_body_article_consumption → BGT SAM / SAM VAL / PR VAL);
  refreshCmpBgtFromBody on both body pickers (all BGT cells replaced, card shows Unsaved changes until Save).
  On open, empty BGT cells fill from the article's body article, else rough_cmp_cost_master by major category; saved
  values win. ACT preset effect, state and prop removed.
- Summary Costing export (ApproverController) follows the card: BGT preset = body article, else major category;
  ACT uses saved values only.

---

## 2026-11-05 — FG OTH GRID-1: MRP from 30% markdown, rounded up to 25; markdown limit 15–50%

- RATE now fills MRP = rate ÷ (1 − 0.30), rounded UP to the next multiple of 25 (rate 100 → 142.86 → 150;
  105 → 150; 110 → 175; 999 → 1450). Was rate × 1.3. Same on page load when no MRP is saved.
- A hand-typed MRP is rejected (toast, not saved) unless its markdown (MRP − rate) ÷ MRP is 15–50%
  (rate 100 → MRP 117.65–200). Check runs on save (blur / Enter), FG only (ApproverArticleList handleSave).
- Not changed: MRPs already saved, GM BOM card (still rate × 1.3), backend (no server-side check).
- Auto MRP also obeys 15–50% (user found rate 1 → MRP 25 = 96%): next 25 if markdown ≤ 50%, else the lower 25 if
  ≥ 15%, else the unrounded rate ÷ 0.70 (rate 1 → 1.43, 20 → 25, 22 → 31.43, 40 → 75). Checked 1–999: all in range.
- Friendlier rejection: notification "MRP ₹3 not saved — markdown 66.7% is too high" + "Markdown must be between 15% (min)
  and 50% (max). For Rate ₹1, enter an MRP from ₹1.18 to ₹2." While editing MRP the label shows
  "Allowed ₹117.65 – ₹200 (markdown 15–50%)" (helpers fgMrpRange / fmtRs).

---

## 2026-11-05 — Admin › Expenses › Fabric & body: new "Fabric Grid Values" card

- New card for `fabric_maj_cat_grid_values` (529 values, 14 characteristics — the Fabric FAB dropdowns M_FAB_DIV,
  M_YARN, M_COMPOSITION, WEAVE-01 …): Download, Template, Upload, View Data, Refresh. Group count 5 -> 6.
- Backend (adminController): GET /admin/fabric-grid-values/status|template|download, POST /upload. One Excel layout for
  all three (sheet FABRIC GRID VALUES, title row 1, headers CHARACTERISTIC | CODE | FULL FORM in row 3, data from row 5),
  so a downloaded file can be edited and re-uploaded (verified: 529 rows read back).
- Upload replaces the whole table in a transaction; incomplete / too-long rows and duplicate (characteristic, code)
  pairs are skipped and counted; a file with no valid rows is rejected without touching the table.
- View Data config `fabric-grid-values` added on both sides (adminController table config + expenseTables.ts).

---

## 2026-11-05 — Admin › Expenses: "Fabric Article Master" card renamed "Fabric Major Category"

- User asked for a new Fabric Major Category card (Download / Template / Upload) on fabric_article_master; the existing
  "Fabric Article Master" card in the Fabric & body group already does exactly that (142 major categories), so it was
  renamed instead of duplicated (user's choice). Card title, empty-state text, upload heading, View Data title
  (expenseTables.ts) and download names (FABRIC_MAJOR_CATEGORY_<date>.xlsx / FABRIC_MAJOR_CATEGORY_TEMPLATE.xlsx).
- Endpoints (/admin/fabric-article-master/*), upload format and sheet names unchanged.

---

## 2026-11-04 — Fabric Created page "All" Excel: no SAP Sync Status, Approved By at the end

- FabricArticleDashboard handleExportAll on the Created tab drops the "SAP Sync Status" column and adds "Approved By"
  (approver's name) as the last column. Other tabs / With variants / Select page unchanged.
- Backend getFabricArticleDataExportAll now also selects approved_by and returns `approvedByName` (users lookup).
- approved_by is only saved since 2026-10-28, so 616 of 2,910 created Fabric articles show a name; older rows are blank.
- Fabric Article page download names: Fabric-Article-<Tab>[-Variants|-Selected][-<division>]-<date>.xlsx
  (e.g. Fabric-Article-Created-2026-11-04.xlsx) via exportToExcel options.fileBaseName.

---

## 2026-11-04 — GM Created page Excel downloads use GM data

- Bug: GMArticleDashboard's All / With variants / Select-page export was copied from the Fabric page — Fabric headers
  (M_FAB_DIV, Fabric Rate, …) and the FG endpoint `/approver/items/export-all`, so the file had nothing to do with GM.
- New `GET /approver/gm-articles/export-all` (ApproverController.exportGmArticles; same filters + GM sub-division scope as
  the list via new `applyGmSubDivScope`): gm_article_data rows, no paging; `ids=` for ticked cards; `withVariants=1`
  interleaves each generic with its SAP-created gm_variants_article_data rows (variant inherits the generic's attributes,
  like FG). Approved By name looked up from users.
- Excel columns: article / hierarchy / status / vendor / PPT / Rate, MRP, Rough V2, Vendor Cost, Final Cost / segment /
  dates / Approved By (+ Row Type, Parent Article Number, Variant Color, Variant Size with variants), then every GM_*
  attribute code that has a value in at least one exported row.
- Created tab today: 299 generics; With variants adds 106 SAP variant rows (82 articles).
- With variants layout: Parent Article Number, Variant Article Number (empty on the generic row), Variant Color,
  Variant Size lead (row colours per group were tried and removed at the user's request). Shared `exportToExcel`
  got an optional `options.fileBaseName` (exact name, no "fashion-extraction-" prefix).
- GM file names: GM-Created-Article[-Variants|-Selected][-<division>]-<date>.xlsx (other tabs GM-New-Article etc.).

---

## 2026-11-04 — Column drops applied in Snowflake; Supabase partly

- Snowflake `V2RETAIL.ARTICLE_CREATION.EXTRACTION_RESULTS_FLAT` (one-time manual load of approved rows, no sync job,
  no views): dropped size, article_type, macro/main/m_fab2 *_full_form, generic_article_id, variant_color,
  variant_size, variant_weight, pd_status (363 -> 353 columns, 29,919 rows kept). image_name was never there; weight kept.
- Supabase: image_name indexes + trigger change already applied by the user (table 248 -> 226 MB). Still pending:
  the generic_article_id + idx_erf_approval_pd indexes, and all column drops (only after the backend is deployed).

---

## 2026-11-04 — extraction_results_flat: size, article_type, MVGR full forms, pd_status removed from code

- At the user's request. Removed from the Prisma model (+ `PdStatus` enum, `idx_erf_approval_pd`) and all code:
  FG list / export / getById / SAP-sync selects, ITEM_UPDATE_ALLOWED_FIELDS, extraction writers (flatteningService,
  flatExtractionController map, SRM VLM enrichment), combo-parent mirroring (comboLinkService), the dead non-generic
  size guard, the KIDS-duplicate pdStatus reset, FG export "Article Type" column, history label, frontend item types.
- Model generation framing now uses major category only (article_type was the second hint).
- `weight` kept (user decision) — it is sent to SAP (M_FAB_WEIGHT / NET_WEIGHT).
- DB NOT changed yet: `Backend/prisma/migrations/20261104_drop_size_articletype_fullform_pdstatus_extraction_results_flat.sql`
  (Step 1 drop index any time; Step 2 drop columns + type after the backend is deployed).

---

## 2026-11-04 — extraction_results_flat: unused variant columns removed from code

- `generic_article_id`, `variant_size`, `variant_color`, `variant_weight` were NULL in all 79k rows (FG variants live in
  `fg_variants_article_data` since 2026-10-16). Removed from the Prisma model and every flat select / edit whitelist
  (ApproverController list, getById, SAP-sync select, ITEM_UPDATE_ALLOWED_FIELDS, approved-item exception), the dead
  non-generic variantColor->colour sync, the `OR generic_article_id = ANY(...)` in the sap_lock_until reset,
  variantCreationService and articleModelSourceService.
- Kept: `size` and `article_type` — still written by extraction / SRM, exported, editable, `size` mirrored to combo
  parents, `article_type` used in model-generation framing.
- DB NOT changed yet (migration declined): `Backend/prisma/migrations/20261104_drop_unused_variant_columns_extraction_results_flat.sql`
  — Step 1 drop the generic_article_id index (any time); Step 2 DROP the 4 columns after the backend is deployed.

---

## 2026-11-04 — Fabric article image watermark (like FG)

- When SAP creates a Fabric article (`submitFabricArticles`, zmmFabArtCreationService.ts — used by the Fabric New page and
  "Create fabric article" from FG), the image copied to `fabric_article/<SAP no>.jpg` is now stamped with the same label
  as FG / GM: Article, PPT No., Cost (rate), Category, Design No., Vendor, Approved By (submitting user), Date.
- New `storageService.watermarkImage()` returns the stamped JPEG or null; on a watermark failure the original image is
  uploaded as before, so creation is never blocked. Same R2 path as before (primary bucket, `fabric_article/`).
- Fabric variants: unchanged (no watermark, same as FG variants).

---

## 2026-11-02 — extraction_results_flat.image_name removed from code

- `image_name` only ever held the storage UUID (SRM rows: always null) and was used only as a label fallback.
  Removed from the Prisma model and all selects/writes (ApproverController, flatteningService, srmSyncService,
  backfill script) and from the FG / Fabric / GM item types and their `articleNumber || … || imageName || id` fallbacks.
- Admin expenses and `/api/user/costs` keep their `imageName` label field, now `articleNumber || designNumber || 'Unknown'`.
- DB NOT changed yet (migration declined): `Backend/prisma/migrations/20261102_drop_image_name_extraction_results_flat.sql`.
  Step 1 (any time): drop the 2 image_name indexes (~22 MB, almost unused) + drop the image_name clause from the
  `set_is_old_article` trigger (0 rows depended on it). Step 2 (after backend deploy): DROP COLUMN.

---

## 2026-10-07 — GM Article review page redesign (design H)

- Picked H from two canvas rounds (A–E, then F–I). The GM card now has a wide photo + "Article details" rail
  (division, sub-division, major category, MC description, design no., article no., description, vendor as
  real fields), the GM grid split into Required / Optional only, a separate BOM card, and a Colour variants card.
- Header Save & Submit / Reject restyled to slate. Details: [[11 - Frontend Architecture]] → GM Article review page.
- Then shortened per Round 3 option K: 5:4 photo, Article details two fields per line (Created in its header),
  GM grid two attributes per line (38 px rows), BOM on one line, Colour variants full width under both columns.
  Left column ~1,320 → ~824 px at 1440 wide.
- Round 4 on the canvas: K in five colour themes (Slate, Navy, Teal, Aubergine, Dark) — awaiting the user's pick.
- Pending: GM article-description auto-build rule (user to send the attribute sequence).

---

## 2026-10-07 — Admin Dashboard (Expenses) + View Data redesign

- Option A from a 5-option canvas: jump menu, one Pipelines card, compact Vendor sync row, and the
  18 master-data uploaders as compact grouped cards that expand in place to the original upload panel.
- Option E for View Data: breadcrumb, removable filter chips, propose edit/delete/add as a side panel
  (`RowChangeRequestDialog variant="panel"`) with "Current: …" hints. Details: [[10 - Admin Panel]].

---

## 2026-10-07 — Admin › Users page redesign

- Option A ("refined table") from a 5-option canvas: role chips + Active/Inactive filter, compact scope chips
  with "+N more", relative last login, status dot, icon actions, no horizontal scroll. Inactive users are now
  viewable (default filter is still Active). Details: [[10 - Admin Panel]] → Users Management.
- Add/Edit user dialog redesigned (option A): sectioned form, locked email, "Set a new password" link,
  division toggles + sub-division chip grid replacing the two MultiSelects, Deactivate in the dialog footer.

---

## 2026-10-06 — Spec Sheet cards + Group by on all article dashboards

- New shared `shared/components/articles/ArticleSpecCard.tsx` + `ArticleCardGrid.tsx` replace the 4 duplicated
  card components on FG / Fabric / FG-Fabric / Body / GM dashboards (design option B, picked from a 4-option canvas).
- New **Group by: None / Vendor / Category** control; remembered per dashboard (URL + localStorage).
- Backend: list endpoints `/approver/items`, `/fabric-article-data`, `/body-articles`, `/gm-articles` accept
  `groupBy=vendor|category` (included in the `getItems` response cache key). Groups are ordered by their newest
  article (today's vendor/category first), newest-first inside — `ApproverController.findGroupedPage`.
- Filter bar redesign (option C, same day): Division as tabs in the header, one even-height filter row with
  date presets (Any / Today / 7 days / 30 days / Custom), Reset filters, SAP sync chips on Created tabs —
  `shared/components/articles/ArticleFilters.tsx`, applied to the same five dashboards.
- Details: [[11 - Frontend Architecture]] → "Article list dashboards — shared card grid".

---

## 2026-06-04 → 2026-07-21 — main merged into `feat/tailwind-ui-redesign`

119 non-merge commits from `main` (spanning 2026-06-04 → 2026-07-21) were pulled into the branch on **2026-07-22**. The Tailwind/shadcn redesign work was already merged upstream, so this resolved to a **clean fast-forward — local branch now equals `origin/main`** (tip `9a10c47`, PR #159).

### New subsystems

- **KSML class/char batch** — MDM classification character assignment.
  - `Backend/src/controllers/ksmlController.ts`, `routes/ksml.ts`, `services/ksmlAssignService.ts`
  - `Frontend/src/features/admin/pages/KsmlUploaderPage.tsx`
  - Portable batch runner: `scripts/class-char-batch/` (+ `insert_pool.json`)
  - Handover: [[UDIT_HANDOVER_KSML_CLASS_CHAR_2026-06-22]]

- **Pool B pipeline** — queued bulk job processing with failure surfacing.
  - `Backend/src/controllers/poolBController.ts`, `routes/poolB.ts`
  - `services/poolBJobService.ts`, `services/poolBPatchService.ts`
  - `Frontend/src/features/admin/pages/PoolBUploaderPage.tsx`
  - Queue + error handling for failed articles.

- **National Grid vertical / MC-wise grid validation** — major-category-wise mandatory grid & dropdown.
  - `Backend/src/services/nationalGridValidation.ts`, `scripts/importNationalGrid.ts`
  - `Frontend/src/features/admin/components/GridValuesEditor.tsx`, `utils/gridSnap.ts`
  - MC × sizes validation; manual size validation; National Grid removed from labels on new-articles & PO_COMMITE approver pages.

- **Model generation "From Article List"** — bulk model image generation.
  - `POST /bulk/from-articles`; article-list parser (xlsx/text) + R2 key builders (`services/articleListParser.ts`, `articleModelSourceService.ts`)
  - `Frontend/.../model-generation/components/ArticleListPanel.tsx`, `ModelImagesBrowser.tsx`
  - 5-view mode (adds side + three_quarter prompt views), R2 fetch/upload worker, concurrency pool with restart-resume, model-images R2 bucket.
  - Spec: [[2026-07-08-model-generation-from-article-list-design]] · Plan: [[2026-07-08-model-generation-from-article-list]]

- **SAP attribute SoT push** — attributes pushed to standard SAP AUSP via V64 chain after article create.
  - `Backend/src/services/sapAttributePushService.ts`, `sapModifyService.ts`, `data/flatToRfcMap.ts`
  - Legacy ZCT04 write/read scripts removed (standard SAP AUSP only).
  - `zart-sot-sync`: Supabase `maj_cat_sizes` → SAP `ZART_GRID_VALUES` mirror.
  - `zmmVarArt`: pre-flight `Z_ART_VALIDATE_VARIANT_SIZE` before BAPI.
  - Docs: [[ATTRIBUTE_WRITE_PATH]], [[SPEC_MC_ATTRIBUTE_SOT]], [[UDIT_HANDOVER_ARTICLE_SOT]]

### Admin & UI additions

- **Modification audit log** — `modify_logs` table + `ModifyLog` Prisma model; per-label diffs logged on successful article modification. `GET /api/admin/modify-logs` + `ModificationLogsPage`.
- **Multi-division users** — a user can hold multiple divisions; MultiSelect with orphan sub-division confirmation, sub-dept union filtering, edit preload.
- **Size Master editor UI** + sizes uploader + duplicate-article fixes (`SizeMasterEditor.tsx`).
- **Status Dashboard** page (`StatusDashboard.tsx`).
- Export-with-variants on created articles (`buildExportWhere` shared); name/email added to created-article Excel; toast dismiss button.

### Variants & BOM

- Color added into BOM fields — variants auto-created from BOM field colors; images attached per variant color.
- Variant size fixes; `M_SET` fixes; bulk-modification download template.

### Infra / performance

- `eventLoopWatchdog` + `concurrency` utils; performance fixes; Gemini model added in env.
- `PD → PENDING` migration plan: [[2026-06-29-pd-to-pending-migration]]

### Housekeeping note

Upstream `main` keeps re-committing junk that should be gitignored — `Backend/src/generated/prisma/query-engine-windows.exe.tmp*` binaries and a `.claude/worktrees/agent-*` gitlink. Drop these on each merge.

#v2kart #article-creation #changelog

- 2026-10-22: FG Articles pages no longer call `/approver/value-addition-accessories-cost/lookup` (removed VAAC auto-fill of VALUE ADD ACC. COST in ApproverArticleList.tsx). Backend route and Admin VAAC upload left in place.
- 2026-10-22: Removed unused `/approver/bom-art-numbers/:majCat` (route, controller, majCatGridMap loader) and its dead fetch/state in FG, GM and Fabric article lists. `Backend/src/data/majCatGridMap.json` is now unreferenced.
- 2026-10-22: FG/GM/Fabric article lists no longer call `GET /admin/attributes` (attribute-group card layout feature removed). Cards always use the hardcoded `ATTRIBUTE_GROUPS`; removed `preloadAttributeGroups`, `buildCardGroups`, `forceStaticGroups` prop. The endpoint itself stays (Admin attribute screens use it).
- 2026-10-22: Card thumbnails. New public `GET /api/images/thumb?url=&w=320` (Backend/src/routes/images.ts + services/thumbnailService.ts) shrinks article photos with sharp to WebP (~4 MB → ~35 KB) and caches them in the main R2 bucket under `thumbs/w<width>/<sha1>.webp`. `ArticleSpecCard` uses it (falls back to the original on error); zoom still shows the original. Fixes FG/GM/Fabric dashboard scroll hang.
- 2026-10-22: Backend clean-up. Deleted 9 unreachable src files (queueManagementService + in-memory repository, vlmFusionConfig, vlmLogger, modelGenerationAuth, src/scripts/*), unused data (majCatGridMap.json x2, src/data/mccode.json, MANDATORY GRID DATA_backup.xlsx, variant-sizes-mapping.xlsx) and loose debug files in Backend/ (_dbtest.js, _e2e2.ts, check-*.cjs, gen-token.cjs, test-update.cjs, render.yaml, .env.sentry.example).
- 2026-10-22: Frontend clean-up. Deleted unused old pages/components (features/analytics, old extraction Discovery/Export UI, src/components/*, admin Category/Department managers, CategoryAttributeMatrix, BulkDeleteByArticleNumberDialog, admin/hooks, old AppHeader/ModernAppHeader/Sidebar, ImageModal, StatsCard, app/hooks, theme index/antd/spacing/typography, both lazyLoader.ts copies) and src/data/archived/maj-cat-attribute-values.json (5.1 MB). theme/colors.ts kept (LandingPage). tsc + vite build pass.
- 2026-10-22: GM SAP create (ZMM_ART_CRT_V3) now sends `PURCH_PRICE` = rate and `PRICE_BAND_CATEGORY` = segment (both were missing / hardcoded blank) in zmmGMArtCreationService.buildImData.
- 2026-10-22: Extraction › FG Article: Sub-division and Major category dropdowns now come from `major_category_details` (active rows), fetched per chosen division via new `GET /api/user/major-category-hierarchy?division=` (cached per division). Replaces hardcoded SIMPLIFIED_HIERARCHY sub-divs and the mc-code-list JSON for this page. Division list itself is still hardcoded (Kids/Ladies/MENS).
- 2026-10-22: Article cards (FG/GM/Fabric/Body) no longer call `GET /article-config/category-attributes/:majCat`. The Edit Article pop-up Attributes tab on FG/GM/Fabric detail pages now decides required/visible fields from the mandatory grid (new `getMandatoryGridKeys()` in majCatAttributeMap.ts), same as the cards. Extraction pages still use getMajCatMandatoryKeys (category_attributes).
- 2026-10-23: Removed Extraction › Fabric Article page (FabricExtractionPage.tsx + /extraction/fabric-article route; sidebar link was already gone since 2026-09-22), the SimplifiedCategorySelector component (file now only holds SIMPLIFIED_HIERARCHY + SimplifiedCategory type) and unused getMajorCategoriesBySubDivision().
- 2026-10-23: GM Article: removed the "Proceed for FG Article Creation" button entirely (GMArticleList button + onProceedFGArticle prop, GMArticleDetailPage confirm dialog + doProceedFG). FG/Fabric pages and backend /approver/proceed-fg-article untouched.
- 2026-10-23: GM colour-variant table text +2px. Shared VariantGrid.tsx got a `large` prop (FONT/FONT_LG size maps) and StatusPill a `large` prop; only GMVariantTable passes them, so FG/Fabric tables are unchanged.
- 2026-10-23: Vendor Code field on FG/Fabric/GM cards is now a search dropdown like Vendor Name (type 2+ digits → vendors whose code starts with them; picking fills code + name). Backend `/approver/vendor-search` takes `by=code`. Shared `pickVendor()` helper per card.
- 2026-10-23: Stopped mirroring to `360article.article_360_flat` (write-only copy, never read by any code/API). Removed `utils/mirror360Flat.ts` and every mirror360FlatUpdate/upsert360ArticleFlatRow call (ApproverController, enhanced/flat extraction controllers, flatteningService incl. dead upsertTo360ArticleFlat, srmSyncService, variantCreation, kidsDuplication, prisma/backfill-srm-vendor-name). Table itself (115,766 rows, 114 MB) still exists — back up + DROP pending.
- 2026-10-23: audit_logs: local Backend/.env set to ENABLE_AUDIT_LOGGING=false (production already false via deploy-backend.yml). All recent rows came from 127.0.0.1 (local dev). Table (57.7k rows, 233 MB) not yet cleared.
- 2026-10-23: Removed the audit_logs request logger: deleted Backend/src/middleware/auditLogger.ts, its middleware on /api/admin, /api/expense, /api/user, /api/user/simplified, /api/approver and the shutdown flush in index.ts; removed ENABLE_AUDIT_LOGGING from .env, .env.example and deploy-backend.yml. Prisma model AuditLog + table audit_logs (57.7k rows, 233 MB) kept for now.
- 2026-10-23: Removed Prisma model AuditLog from schema.prisma (prisma generate + tsc pass). DROP TABLE audit_logs not run yet (permission prompt declined).
- 2026-10-23: Extraction › FG Article: attribute dropdowns now come from the selected major category's maj_cat_grid_values (preloadMajCatGridFor + getMajCatAllowedValues(majorCategory, key, division)); attribute_allowed_values is only the fallback when the grid has no values for an attribute. Previously the division was passed as the major category so the grid never matched.
- 2026-10-23: FG/GM/Fabric cards no longer call `/article-config/values?division=` (global attribute_allowed_values). Removed the preload effect + cacheReady flag and the dead BOM dropdown branches (impAtrbt2 via 'IMP ATBT' — no BOM row uses it; getCachedValues fallback). Card attribute dropdowns already came from maj_cat_grid_values (IMP ATBT = M_IMP_ATBT), colours from colour master, Fabric ARTICLE FASHION TYPE fixed [C].
- 2026-10-23: Extraction › FG Article dropdown fallback is now national_grid_master (new preloadNationalGrid() in articleConfigService, /approver/national-grid-values) instead of the division list from attribute_allowed_values. Order: maj_cat_grid_values → national grid → schema list. Page no longer calls /article-config/values.
- 2026-10-23: Extraction › FG Article: national grid is now a per-category fallback — a major category with its own maj_cat_grid_values uses only that grid and never calls /approver/national-grid-values; the national grid is loaded only when the category has no grid or none is picked. New hasMajCatGridData() in articleConfigService.
- 2026-10-23: Extraction › FG Article no longer uses attribute_allowed_values at all: removed /user/attributes?includeValues=true load, the AttributeCell "persist typed value" POST (/user/attributes/by-key/:key/values) and local add-to-schema; dropdowns = category grid, or national grid only if the category has no grid; an attribute neither grid lists shows no options with hint "add them in Admin › Grid Values". Export Excel dropdown lists now use the same grid values (columns still from /user/attributes without values).
- 2026-10-23: Extraction national-grid fallback only for a picked major category with no grid (upload is locked until a major category is picked, so the "none picked" branch was removed).
- 2026-10-23: Removed the Products page (/products route, features/dashboard/pages/Products.tsx + Products.css, ProductsPage export) and the now-unused CreatorRoute guard in AppModern.tsx. It was the last frontend caller of /user/attributes?includeValues=true.
- 2026-10-23: Stopped wasted attribute_allowed_values reads: FG/GM/Fabric detail pages no longer fetch /approver/attributes and the `attributes` prop is gone from the card lists and variant tables; SRM getEnrichSchema no longer includes allowedValues (grid replaces them). FG VariantSubTable: removed the never-opened EditVariantModal. Fabric variant Edit Neck dropdown now from maj_cat_grid_values (national grid if category has no grid). Add Color fallback (only if colour master fails) is now the fixed list.
- 2026-10-23: Fabric variant Edit pop-up: removed the Neck dropdown (field, form value, grid loading). Saving no longer sends `neck`, so a variant keeps its existing neck.
- 2026-10-23: Fabric variant table: removed the Edit button and the Edit variant pop-up entirely (EditVariantModal, form imports). Rows now have no action column, like FG.
- 2026-10-23: attribute_allowed_values clean-up (watcher untouched). Backend: removed GET /article-config/values + /article-config/category-attributes/:code, POST /user/attributes/by-key/:key/values, admin POST/DELETE /attributes/:id/values (+ AllowedValueSchema), includeValues on GET /attributes, and the /categories/hierarchy|:code/schema|search endpoints on /api/user and /api/extract. Frontend: removed the unreachable Edit Article pop-ups on FG/GM/Fabric detail pages (+ onEdit prop), deleted ApproverTable/FabricArticleTable/GMArticleTable (+css) after moving their types to features/{approver,fabric-article,gm-article}/types.ts, removed value/category-attribute caches from articleConfigService, getMajCatAllowedValues/getMandatoryGridKeys, admin addAllowedValue/deleteAllowedValue, GMAddColorModal attributes fallback. tsc + vite build pass.
- 2026-10-23: FG article detail page: removed the variant-weight pre-check effect (fetched /items/:id/variants for every selected pending article; its result was no longer used). Variants now load once, from the Colour variants table.
- 2026-10-26: Admin › Hierarchy: removed the Export JSON button (handleExport, Download icon), adminApi.exportHierarchy, and backend GET /api/admin/hierarchy/export (adminController.exportHierarchy). That export was one of the last readers of attribute_allowed_values.
- 2026-10-26: Removed unused attribute_allowed_values endpoints: GET /approver/attributes (+ its cache), admin GET /categories/:id, /categories/:id/all-attributes, /categories/:code/attributes (+ /user copy), POST /categories/:categoryId/attributes, GET /attributes/:id, POST /user/extract/category and /api/extract/extract/category (+ extractFromCategoryCode, schemaService.ts deleted). Frontend: deleted useHierarchyQueries, useCategoryExtractionQueries, categoryExtractionService, both useCategorySelector and categoryHelpers copies; removed adminApi getCategoryById/addAttributeToCategory/getMasterAttributeById/getCategoryWithAllAttributes, hierarchyService getCategoryWithAttributes/getCategoryConfigByCode, backendApi.extractWithCategory and the never-taken category branch in useImageExtraction. Only the watcher path still reads the table.
- 2026-10-26: FG article detail: (1) hard refresh / direct link no longer re-reads the article right after loading it (freshlyFetchedIdRef). (2) FG card automatic fills (MRP, ROUGH V2/AUTO BGT, segment, descriptions, consumption) are merged by queueAutoSave() into one silent PUT 1.5 s after the last fill (flushed on unmount) instead of one PUT each; queued values survive the server sync.
- 2026-10-26: Backend uses one shared VLMService (`export const vlmService` in services/vlm/vlmService.ts) instead of six (4 EnhancedExtractionController routes, SimplifiedExtractionController, srmSyncService) — AI provider clients built and "Claude provider initialized" logged once. POST /api/vlm/vlm/configure now requires ADMIN (it changes the shared service).
- 2026-10-26: VLMService now creates only the providers listed in VLM_PROVIDERS (default `google-gemini`); Claude and OpenAI are off but can be re-enabled via env. Fallback chain skips disabled providers; startup logs "[VLM] Providers enabled: ...". Documented in Backend/.env.example.
- 2026-10-26: Removed MvgrMappingService (startup "Loaded N MVGR mappings" logs) and its data files Backend/src/data/Book10.json, Book11.json, FAB2.json. It only filled macroMvgrFullForm / mainMvgrFullForm / mFab2FullForm on extraction + SRM import, which nothing reads. Also removed the scripts that depended on it: scripts/refresh-mfab2-from-json.ts (db:refresh:mfab2), scripts/normalize-fabric-attribute-values.ts (db:normalize:fabric-values), prisma/seed-mvgr-lookup.ts.
- 2026-10-26: Added nullable `back_image_url TEXT` to public.raw_articles (Supabase migration add_back_image_url_to_raw_articles; also Backend/prisma/migrations/add_back_image_url_to_raw_articles.sql) and `backImageUrl` to the Prisma RawArticle model. Not yet written or read by any code.
- 2026-10-26: Added nullable `back_image_url TEXT` to public.extraction_results_flat (Supabase migration add_back_image_url_to_extraction_results_flat; repo copy in Backend/prisma/migrations/) and `backImageUrl` to the Prisma ExtractionResultFlat model. Not yet written or read by any code.
- 2026-10-26: SRM back photo connected. SRM may send `back_image_url` per image (sync feed, by-presentation fetch, webhook). Stored in raw_articles.back_image_url, mirrored to R2 into extraction_results_flat.back_image_url (new attachSrmBackImage() in srmSyncService; also backfilled on existing articles when first sent). Returned by /approver/items list + /items/:id. FG article detail photo card: Front / Back (/ Old after a replace) arrows, dots and label.
- 2026-10-26: back_image_url extended to GM/Fabric: columns on gm_raw_data, fabric_raw_data, gm_article_data, fabric_article_data (migration add_back_image_url_to_gm_fabric_tables + Prisma). gm/fabricRawDataService copy it into the article row only when SRM filled it (mirrored to R2; never affects COMPLETED/FAILED). GM/Fabric item APIs return backImageUrl. GM and Fabric detail photo cards have Front/Back arrows. No Gemini, no watermark on the back photo.
- 2026-10-27: FG CMP COST card: TOTAL row = sum of PR VAL per stage (BGT/ACT/VENDOR/FINAL), editable — typing overrides, clearing returns to the sum. Saved with the card Save into new extraction_results_flat columns total_{bgt,act,vendor,final}_pr_val NUMERIC(10,4) (migration add_cmp_total_pr_val_to_extraction_results_flat; Prisma + update allow-list + item selects).
- 2026-10-27: FG B TRIM card TOTAL row: AUTO-BGT total stays read-only (always the sum); ROUGH-V2, VDR COST and FINAL COST totals are editable — typing overrides the sum, clearing returns to it. Saved with Save BT-xx into new extraction_results_flat columns b_trim_total_{rough_v2,vdr_cost,final_cost} NUMERIC(10,2) (migration add_btrim_total_columns_to_extraction_results_flat; Prisma bTrimTotalRoughV2/VdrCost/FinalCost + update allow-list + item selects). On load a saved total that differs from the rows' sum is shown as an override. V. ADD TOTAL unchanged.
- 2026-10-27: Added b_trim_total_auto_bgt NUMERIC(10,2) to extraction_results_flat (migration add_btrim_total_auto_bgt_to_extraction_results_flat; Prisma bTrimTotalAutoBgt + allow-list + selects). B TRIM Save BT-xx now also saves the AUTO-BGT total (always the rows' sum; still read-only on screen).
- 2026-10-27: FG V. ADD card now has the same sticky ink TOTAL row as B TRIM: AUTO-BGT total read-only (sum), ROUGH-V2 / VDR COST / FINAL COST editable overrides (clear = back to sum); sums include PRINT/EMB repeat copies. Saved on the card Save into new extraction_results_flat columns vadd_total_{auto_bgt,rough_v2,vendor_cost,final_cost} NUMERIC(10,2) (migration add_vadd_total_columns_to_extraction_results_flat; Prisma vaddTotal* + allow-list + selects). TOTAL label shows '+ N copies' when repeat rows exist.
- 2026-10-27: FG OTH GRID-1 COST SUMMARY: FAB row now uses the Precise Costing export's FAB formula — each of AUTO-BGT / ROUGH-V2 / VDR COST / FINAL COST = Fab card value × PR PC CONS. × (100 + 4% WST) / 100, PR PC CONS. = first of precise kg, rough kg, precise meter, rough meter. No consumption → FAB shows —. (The export leaves FINAL blank; the summary applies the same formula to the Fab card FINAL COST.)
- 2026-10-27: FG major category change rebuilds colour variants. PUT /approver/items/:id on a generic with fg_variants_article_data rows and a different majorCategory: blocked (409) if any variant is in SAP (variant_article_number or SYNCED); blocked (422) if the new category has no active maj_cat_sizes; otherwise after the update rebuildVariantsForMajCat() (variantCreationService) deletes the variants and re-creates each colour (keeping its photo) with all sizes of the new category. FG card reloads the Variants table after the save. Note: fg_variants_article_data has no weight column, so there is no variant weight to carry over.
- 2026-10-27: Major category change made quick: rebuildVariantsForMajCat now takes the updated generic + the sizes already fetched by the check and runs one read + one transaction (deleteMany + createMany) instead of per-colour addColorVariants (~20 round trips). FG Variants table shows a "Re-creating colour variants with <MC> sizes…" loader while the save runs (VariantSubTable `rebuilding` prop).
- 2026-10-27: New master table public.m_fabric_main_mvgr_mapping (id, mvgr1, mvgr1_full_form, mvgr2 UNIQUE, mvgr2_full_form, created_at, updated_at; migration create_m_fabric_main_mvgr_mapping) loaded with the 39 rows of "MVGR1 AND MVGR2 MAPPING.xlsx" (MVGR-1: DNM, STP, OD, PRT, SLD, CHK). Admin › Expenses › FG Attributes & Grid has a new "Fabric Main MVGR Mapping" card (status, View → /admin/expense/fabric-main-mvgr-mapping with add/edit/delete, Download, Template, Upload). Endpoints /admin/fabric-main-mvgr-mapping/{status,template,export,upload}; upload replaces the table and accepts the template or the original sheet layout. Not used by any article logic yet.
- 2026-10-27: FG FAB card: M_FAB_MAIN_MVGR_1 (mainMvgr) is read-only. Choosing M_FAB_MAIN_MVGR_2 calls GET /approver/fabric-main-mvgr1/:mvgr2 (m_fabric_main_mvgr_mapping) and saves MVGR-2 + its MVGR-1 together (staged together in Modify mode on Created). No mapping row → MVGR-1 cleared + warning; MVGR-2 cleared → MVGR-1 cleared; lookup error → MVGR-2 saved, MVGR-1 unchanged. Lookups cached per page load. Existing articles are not re-mapped; fabric-article search autofill still copies both MVGR values from the fabric master.
- 2026-10-28: FG major category change sends one PUT /approver/items/:id instead of two: handleSave first loads the new category's segment ranges (cached per MC), then saves majorCategory + mcCode + cleared body/fabric fields + the re-derived segment together. Removed the follow-up {segment} PUT.
- 2026-10-28: FG card: segment-ranges request no longer fires twice on a major category change (the save pre-step and the card's MC effect now share one in-flight request in fetchSegmentRangesFor). Same in-flight sharing (getJsonShared) for body-fabric-consumption/by-width GETs.
- 2026-10-28: extraction_results_flat: new nullable columns creator_user, modify_user (VARCHAR(200); Prisma creatorUser / modifyUser). Columns only, nothing writes them yet. Migration add_creator_modify_user_to_extraction_results_flat.
- 2026-10-28: creator_user is now JSONB: every distinct user (name + email) who saves a field on the FG New article page (PUT /approver/items/:id — grid attributes like M_FAB_DIV, costs, variants…) is appended once, in first-edit order: [{"name","email"}]. Atomic jsonb append, deduped by email; recorded fire-and-forget after the update. Copy/kids-duplicate start with creator_user = NULL.
- 2026-10-28: modify_user is now JSONB too: every distinct user who modifies the article on the FG Created page (POST /approver/items/:id/modify, only when a value really changed) is appended once as {name, email}. Shared helper ApproverController.recordArticleEditor(id, column, user). creator_user now skips APPROVED rows (internal Created-page saves via PUT /items/:id). Copies reset both columns.
- 2026-10-28: FG Created page "All" Excel export: two last columns creator_user and modify_user ("Name (email), Name (email)"); export-all select now includes creatorUser/modifyUser.
- 2026-10-28: FG change history uses one table. Created-page Modify (POST /approver/items/:id/modify) now writes history_fg_article via recordFgArticleHistory (same as the New page; History button reads it) from a full-row snapshot, and no longer writes modify_logs. One-time copy of 8,378 old modify_logs rows into history_fg_article (SAP keys mapped back to field names, description/V. ADD JSON fields skipped; migration copy_modify_logs_into_history_fg_article). Admin › Modification Logs page left as is: it reads modify_logs, so it shows only changes up to 2026-10-28.
- 2026-10-28: FG Article Change History dialog: new Stage column + filter — "Before creation" (changed while new) / "After creation" (changed after approval, e.g. Created-page Modify). GET /approver/items/:id/history returns stage = AFTER when changed_at >= the article's approved_at. Unlabelled field names now shown as words (preciseConsumptionMeter → Precise Consumption Meter). Dialog widened to max-w-4xl.
- 2026-10-28: Admin › Users: Download button next to All/Active/Inactive — exports the users currently shown (search, role and status filters) to users-<status>-<date>.xlsx with Name, Email, Role, Division, Sub Division, Business Division, Status, Last Login, Created At. No password column (columns picked explicitly). Frontend only (UsersManagement.tsx, exceljs).
- 2026-10-28: Admin › Users: Add/Edit user modal no longer offers the Fabric Approver role (still shown when editing a user who already has it). New multi-select "Article type" (FG Article / Fabric Article / GM Article) saved to new column users.article_types TEXT[] NOT NULL DEFAULT '{}' (migration add_article_types_to_users; Prisma User.articleTypes). Backend create/update accept articleTypes (enum FG|FABRIC|GM, deduped) and all user selects return it. Users table has a new Article type column; the Download export has an Article Type column. Bulk Excel upload does not set it.
- 2026-10-28: Admin › Users modal: Access scope now follows Article type. FG Article → the existing Mens/Ladies/Kids division + sub-division picker ("FG access scope"); Fabric Article → new "Fabric access scope" (Denim/Knits/Woven sub-divisions from fabric_article_master, new GET /api/admin/fabric-sub-divisions); GM Article → the GM sub-division picker (now also shown for non-GM roles). GM and Fabric share a new GroupedSubDivPicker component. All codes still go into users.sub_division (FG, GM and Fabric codes don't overlap); on save, codes of unselected types are dropped and division is cleared when FG isn't picked. No article type = old role-only behaviour. Backend create/update only require Division when the user is FG-scoped (FG picked or no type). Fabric Approver / GM Approver roles kept for now.
- 2026-10-28: Article type now controls access. Users with no article types work exactly as before; ADMIN is never restricted. Otherwise: sidebar shows only the FG / Fabric / GM groups they have (AppSidebar.tsx), ApproverRoute redirects /approver*, /fabric-article*, /gm-article* they lack to their first allowed area (AppModern.tsx), Home FG quick links hidden without FG. Backend: req.user.articleTypes (auth.ts, also in login and /me responses); new requireArticleType(type) on GET /approver/items + POST /approve (FG), GET /fabric-article-data, export-all, submit, delete (Fabric), GET /gm-articles, reject, submit (GM) — other /items/:id helpers stay open because Fabric/GM pages reuse them. requireFabricApprovalRights also allows ADMIN/APPROVER/CATEGORY_HEAD/SUB_DIVISION_HEAD/PO_COMMITTEE/PD with the Fabric type (frontend canApproveFabricByType). Scope: APPROVER/SUB_DIVISION_HEAD/CREATOR with GM type get the GM-role sub-division filter (list + gm-hierarchy); with Fabric type, the Fabric list/export is limited to divisions of their picked fabric sub-divs (first letter D/K/W, data mixes K/Knits/KNITS) and their sub-divs (codes not in fabric_article_master, e.g. SRM K_Lower, and empty ones pass); Fabric type with no fabric sub-div shows nothing. Admin user update now clears the auth cache. Frontend reads articleTypes from localStorage user, so users must log in again to see the new sidebar (backend applies at once). New file Frontend/src/shared/utils/articleTypeAccess.ts.
- 2026-10-28: Fabric Article page BOM card: SEGMENT is now a dropdown with E / V / P / SP only (was free text). Auto-fill from RATE via segment ranges unchanged. FabricArticleList.tsx.
- 2026-10-28: FABRIC_APPROVER role retired in code. Fabric SAP submit/delete (requireFabricApprovalRights) and the Fabric pages' approve/submit buttons (canApproveFabricByType) now allow ADMIN, or ADMIN/APPROVER/CATEGORY_HEAD/SUB_DIVISION_HEAD/PO_COMMITTEE/PD with the Fabric Article type. Removed from role lists (Users page, bulk upload, zod create/update, requireApprover, ApproverRoute, sidebar, /dashboard redirect, TS role types); FGNewArticleDetailPage no longer passes approveRoles. DB enum user_role and Prisma enum still contain FABRIC_APPROVER (DB migration declined); only inactive user 120 'Test Fabric' has it.
- 2026-10-28: fabric_article_data.approved_by was never set (all 2,291 APPROVED rows NULL): submitFabricArticles(ids) had no user. It now takes approvedById and writes approved_by (users.id) with approved_at on SAP success; passed req.user.id from POST /approver/fabric-article-data/submit and from the FG page's create-fabric-number flow. Old rows not backfilled (approver unknown).
- 2026-10-28: Same fix for GM: gm_article_data.approved_by was never set (all 191 APPROVED rows NULL; the approver name only went to the image watermark). submitGmArticles now takes approvedById and writes approved_by with approved_at on SAP success; POST /approver/gm-articles/submit passes req.user.id. Old rows not backfilled.
- 2026-10-29: Fabric Article pages: FABRIC ARTICLE DESC now follows "FABRIC ARTICLE SEQUENCE.xlsx" — M_FAB_DIV, M_YARN, M_WEAVE_01, M_LYCRA, M_FAB_MAIN_MVGR_2, M_WIDTH, M_GSM (Knits) / M_OUNZ (Woven & Denim), M_COUNT, M_COMPOSITION, joined with '-'. Division K… = Knits, else Woven/Denim (falls back to fabDiv). Construction, M_FAB2, Finish, Fab Vendor no longer in the description. One helper buildFabricArticleDesc in FabricArticleList.tsx used by the live rebuild, the auto-save, the save-on-edit (also re-runs on division change) and the Auto-fill button. Pending SRM articles re-save the new description when opened; FG New only fills when empty; approved articles unchanged.
- 2026-10-29: Fabric Article BOM SEGMENT is now read-only and computed from RATE (mrp field) by division — Fabric Segment master: Woven E ≤80, V ≤125, P ≤200, SP >200; Knits E ≤300, V ≤400, P ≤500, SP >500; Denim E ≤225, V ≤275, P ≤350, SP >350 (division first letter K/D/W, fallback fabDiv; unknown division = no segment). Recomputed on RATE or division change and on open for PENDING articles (silent save). Replaces the major-category segment-range lookup (/article-config/segment-ranges) on Fabric pages and the E/V/P/SP dropdown from 2026-10-28. FabricArticleList.tsx.
- 2026-10-29: Body article create no longer blocks with "Body Article is already Present: N/A". Cause: submitNow marks the body_article_data row APPROVED before the SAP call; when ZMM_BODY_ART_CRT_V3 timed out (120s abort) the row stayed APPROVED with no number, and Check 2a then blocked every retry. Check 2a now blocks only when the APPROVED row has a number; an APPROVED row without one is re-submitted (path b). A timeout now writes "SAP did not answer within 120s — the body article may still have been created in SAP. Check SAP before retrying." Data fix for flat 1535840c… (IB_KURTA_ST): SAP had created the article despite the timeout — two of them, 2176033328 and 2176033329 (same grid, ERSDA 2026-10-29). Linked 2176033328 to the row and to extraction_results_flat.body_article; 2176033329 is an unused duplicate in SAP.
- 2026-10-29: Duplicate button now also on the FG Created page (KIDS division only, same as New). Uses the same POST /approver/items/:id/duplicate with a design number. The copy is always PENDING / NOT_SYNCED with no article number, SAP id/message, approver, fabric number or fabric description (as before). When the source is APPROVED (Created page) it also clears body_article, attr_article_nums, old_image_url, set_link_status, srm_unique_id, srm_original_design_number, is_old_article, and resets pd_status to PENDING. Attributes and costing values are copied; variants are not. The copy shows in the New Articles tab. New-page duplicate behaviour unchanged.
- 2026-10-29: Duplicate (New and Created pages) no longer creates a fake extraction_jobs row. The copy gets job_id = NULL (like SRM imports; 5,507 such rows already) and input/output/total tokens, api_cost and processing_time_ms = NULL. Before, the fake job copied the original's Gemini tokens and cost, so each duplicate counted as a new paid AI run in the stats. A source with no job_id gave "Source job not found"; it can now be duplicated.
- 2026-10-29: FG New article page Save & Submit: cards with their own Save button (B TRIM, V. ADD, PKG COST, CMP COST) that hold unsaved changes register in a small shared list (features/approver/components/unsavedCards.ts, useRegisterUnsavedCard). The Approve confirm popup names them ("You have unsaved changes in: V. ADD, CMP COST") and its button becomes "Save & Approve"; on click each card is saved first, then /approver/approve runs. If a card save fails, the popup closes with "Could not save <card>. Nothing was sent to SAP" and nothing is submitted. CMP COST counts as unsaved when master presets (BGT/ACT PR VAL) were filled but not saved. Card saves now await the PUT and keep "Unsaved changes" if it fails (onSave option throwOnError, SaveFailedError in ArticleDetailPage). Locked (approved) articles are skipped. Frontend only.
- 2026-10-29: FG New article Confirm Approval popup redesigned (design option A, ArticleDetailPage.tsx): dark ink header "APPROVE & SEND TO SAP · Approve 1 article?" with an article chip (number · major category · vendor), a small "Unsaved changes — saved first" list (one row per unsaved card), a "can't be undone" note, and a slate footer with Cancel + Save & Approve (ink button, not coral). While approving, Cancel/close/Esc/outside-click are blocked. Reject/create popups unchanged. Frontend only.
- 2026-10-29: FG Duplicate popup (KIDS Duplicate button, ApproverArticleList.tsx) redesigned — design option C: compact popup titled "Duplicate <design no.>" with one Design Number field (no red "required" error before typing; Duplicate button stays grey until filled; Enter submits), "What gets copied?" folded away on the Created page, slate buttons. A failed duplicate keeps the popup open with the server error under the field. On success the popup turns into "Copy created — <design no.> is now in New Articles as PENDING" with Stay here / Open the copy (navigates to /approver/<new id>, from the duplicate endpoint's { id }). The old "Article duplicated successfully" toast is gone. Frontend only.
- 2026-11-13: FG Add Color Variants popup redesigned — design option A with a search dropdown (VariantSubTable.tsx AddColorModal): ink header "ADD COLOUR VARIANTS · <article>" + 2-step stepper (Colours → Images). Step 1: searchable multi-select dropdown (name or code, grouped by colour family = last word of the name, already-added colours greyed at the bottom, ↑↓/Enter/Esc), a Selected tray with removable chips, footer "N colours × S sizes = V variants". Step 2: grid of upload cards, one per colour (click or drop an image), "x of N images ready", button "Create V variants". Close is blocked while uploading/saving. Same /approver/colors, upload-image and add-color endpoints. Frontend only; Fabric/GM add-colour popups unchanged.
- 2026-11-11: User Profile page redesigned — design option A (features/dashboard/pages/Profile.tsx): ink header with initials, name, email, role + business-division chips, Refresh / Log out; Account card (user ID, member since, email, status) and Work scope card (business division, division, sub-divisions, article types); Security card with last sign-in and a new **Change password** button. Change password popup: current / new / confirm (show-hide eye), live rules (8+ chars, a number, different from current), mismatch check, server error shown under the current-password field. Backend: new POST /api/auth/change-password (authenticated; bcrypt-checks current, same rules server-side, hashes new, invalidates auth cache); /auth/me now also returns businessDivision and isActive.
- 2026-11-11: Changing a password now logs the user out of every device. New column users.password_changed_at (Prisma passwordChangedAt; SQL in Backend/prisma/add_password_changed_at.sql — applied to the Supabase DB on 2026-11-11, nullable, empty for everyone until they change password). Set by POST /auth/change-password and by an admin password reset (adminController update user). middleware/auth.ts and /auth/verify refuse any token issued before it (401 SESSION_REVOKED, "Your password was changed"); other devices hit the existing 401 → /login redirect. The Profile popup says so up front and, after success, logs this device out too and goes to /login.
- 2026-11-02: FG article page "Unsaved changes" leave popup (sidebar, back, ◀ ▶) redesigned — design option A (ArticleDetailPage.tsx): ink header "UNSAVED CHANGES · Save before leaving?" with the article number, a list of the cards with changes (amber dot → spinner → tick while saving), red-text "Leave without saving" on the far left, Stay + slate Save & leave on the right. If a card fails to save the popup now stays open (was: closed with a toast), marks that card "save failed", and the button becomes Try again (only cards still unsaved are retried). Closing is blocked while saving. Frontend only.
- 2026-10-30: FG CMP COST card (CmpCostCard.tsx) — new read-only AI SAM column between PROCESS and BGT (design option A): sparkle icon + "read-only" header, plain values, CUTTING always "—", TOTAL = sum of AI SAM. Values come from a new optional `aiSam` prop ({ STITCHING, IRONING, FINISHING }); nothing passes it yet, so the column shows "—" until an AI SAM source is decided. UI only, nothing saved.
- 2026-10-29: B TRIM card no longer shows "Unsaved changes" on open when nothing changed (e.g. 91c0288a…, BT-01 saved, 0/20 OTHER ACC). On load the card fills OTHER ACC rows with no RATE from basic_trim_master and marked itself dirty, but unticked rows are saved empty, so there was nothing to save. Now it is dirty only if a filled row is ticked (fillOtherFromMaster returns the filled rows). This also stops B TRIM from appearing in the Save & Submit unsaved-cards popup for these articles.
- 2026-10-29: Duplicate also sets ai_model, avg_confidence, total_attributes and extracted_count to NULL (AI-run metadata of the original). extraction_status stays COMPLETED so the SRM gate/cron leave the copy alone. The duplicate's card shows no AI confidence badge.
- 2026-10-29: New column extraction_results_flat.source_image_url = the clean (un-watermarked) image. SAP creation overwrites image_url with the watermarked approved-bucket copy, so a Created-page duplicate used to get watermarked twice. Filled by DB trigger trg_set_flat_source_image_url (function set_flat_source_image_url): on INSERT from image_url (covers FG page / Watcher extraction via flatteningService, SRM raw_articles VLM via srmSyncService, combo child, duplicates); on an image_url change it follows only while the row is not APPROVED and not SYNCED. Backfill: pending rows from image_url; approved rows from raw_articles.image_url (SRM), else extraction_jobs.image_url. SQL: Backend/prisma/add_source_image_url.sql (run manually; the MCP migration was declined). Duplicate: when the source is APPROVED and division KIDS (Created page), image_url = source_image_url (falls back to image_url). New-page duplicates unchanged.
- 2026-10-29: Outage: "Failed to update item" on every FG article (PUT /approver/items/:id). The running backend had the new Prisma field sourceImageUrl but the column did not exist ("The column extraction_results_flat.source_image_url does not exist"). Fixed by adding the column (ALTER TABLE … ADD COLUMN source_image_url text); reads verified OK. The trigger and the backfill from add_source_image_url.sql still had to be run by the user. Lesson: run the SQL before deploying or restarting with a Prisma schema change.
- 2026-10-29: source_image_url — no DB trigger after all (its creation was declined). The code now sets it at every pre-approval image_url write: flatteningService.mapToFlatStructure (FG extraction page / Watcher = job.imageUrl), srmSyncService (insert, R2 mirror, patch of a missing image, enrichment backfill re-mirror), combo child (parent's source), kidsDivisionDuplicationService, duplicateItem. Backfill run: PENDING 43,765/43,799, REJECTED 5,071/5,086, APPROVED 23,716/29,225 filled. The 5,509 approved rows with no clean original fall back to image_url on duplicate.
- 2026-10-29: gm_article_data: three new nullable columns rough_v2, vdr_cost, final_cost (NUMERIC(10,2), like rate/mrp; Prisma GmArticleData.roughV2 / vdrCost / finalCost). Migration add_cost_columns_to_gm_article_data. Columns only; nothing reads or writes them yet.
- 2026-10-29: GM Article page BOM card: three new optional fields after Segment — Rough V2, Vendor cost, Final cost — saved to gm_article_data.rough_v2 / vdr_cost / final_cost. Typed like other BOM text fields (save on blur/Enter); only numbers with up to 2 decimals are accepted, empty clears. Backend: GM_ARTICLE_UPDATE_FIELDS accepts roughV2 / vdrCost / finalCost (empty string → NULL for decimal columns, incl. rate/mrp); GM list select + gmArticleDataRowToItem return them. Locked on approved articles like the rest of the card. Not sent to SAP.
- 2026-10-29: GM submit to SAP (ZMM_ART_CRT_V3) is now blocked when the major category has no HSN code in gm_major_category_details.hsn_cd: the article stays PENDING with sap_sync_status FAILED and message "HSN code missing for major category …", same as the existing missing-MC-code block. Before, it went to SAP with a blank HSN_CODE and SAP created the article with an empty MARC-STEUC (e.g. 1233051939, ST_STATIONARY_SET). The lookup now prefers a row with a filled hsn_cd. Note: on 2026-10-29 hsn_cd is empty for all 2,152 rows, so every GM submit is blocked until HSN codes are loaded.
- 2026-10-29: FG OTH GRID-1 MRP rule: entering RATE / COST now sets MRP = rate + 30% (rate 100 → MRP 130, 2 decimals, no rounding to 50); before it was rate × 1.47 rounded up to the next 50. MRP stays editable but must be between rate + 15% and rate + 50% (rate 100 → 115…150), else "MRP must be between 115 and 150 (rate + 15% to rate + 50%)". Replaces the old "markdown below 20%" check. Also used by the auto-fill of an empty MRP on open. Helpers calcFgMrpFromRate / fgMrpLimits in ApproverArticleList.tsx. GM and extraction pages keep ×1.47.
- 2026-10-29: GM Article BOM card gets the same MRP rule as FG OTH GRID-1: entering Cost / rate sets MRP = rate + 30% (2 decimals), and now always resets MRP on a rate change (before: × 1.47 rounded up to the next 50, only when MRP was empty). A typed MRP must be between rate + 15% and rate + 50%, else "MRP must be between … (rate + 15% to rate + 50%)". Helpers calcGmMrpFromRate / gmMrpLimits in GMArticleList.tsx.
- 2026-10-29: gm_major_category_details.hsn_cd filled for all 2,152 rows (119 major categories, 47 distinct HSN codes) from "GM_GRID_VALUE_FINAL_-_FINAL APPROVED - RAW.xlsx", sheet 07_REQ_BY_CATEGORY (MAJ_CAT_NM → HSN_CD; one HSN per category, no conflicts). Migration fill_gm_major_category_hsn_cd. GM submits are no longer blocked by the missing-HSN check. In the Excel, MA_MOBILE CHARGER and MA_USB CABLE have their MC code (310103001 / 310106001) in HSN_CD — not in the table, not loaded.
- 2026-10-29: Admin › Expenses › GM › GM Major Category Details card: hsn_cd added as the last column (13th) of the Template (green = required, text format, sample HSN values) and of the Download (current data) Excel. The upload now reads hsn_cd too — before, the upload truncated the table and re-inserted without hsn_cd, so any re-upload would have wiped the HSN codes. Rows without hsn_cd are still accepted (stored NULL), but GM submit to SAP blocks on a missing HSN. Backend only (adminController.ts).
- 2026-10-29: Removed the MRP limit check on FG OTH GRID-1 and GM BOM ("MRP must be between … (rate + 15% to rate + 50%)"). RATE still fills MRP = rate + 30%; the user can now type any MRP. The old FG "markdown below 20%" check is not coming back either.
- 2026-10-30: CREATOR role can now reject FG articles (not approve). Backend: new requireRejectRights (auth.ts) = CREATOR or requireApprovalRights, used on POST /approver/reject; /approver/approve unchanged. Reject stays scoped to the creator's division/sub-division (applyApproverScope already covers CREATOR). Frontend ArticleDetailPage: Reject button enabled for canReject = canApprove || CREATOR; Save & Submit still needs canApprove. The FG New dashboard "Reject selected" button was already shown to everyone and now works for creators. rejected rows store the creator in approved_by (same column the approver used).
- 2026-10-30: FG Rejected Articles page: new Revert button in the article header, shown only to ADMIN and only when the article is REJECTED. Confirm popup, then POST /approver/items/:id/revert (requireAdmin): approval_status → PENDING, sap_sync_status NOT_SYNCED, sap_sync_message / approved_by / approved_at cleared; fg_variants_article_data rows of that article that are REJECTED go back to PENDING the same way. The change is logged in history_fg_article (approvalStatus REJECTED → PENDING). The article then shows in New Articles again.
- 2026-10-30: FG Rejected Articles list: "Revert selected" button in the selection bar (ArticleListHeader onRevertSelected, shown only to ADMIN on the Rejected page). Confirm popup, then POST /approver/revert { ids } (requireAdmin): every selected REJECTED article goes back to PENDING (non-rejected ids skipped), with its rejected variants; each logged in history_fg_article. Single-article Revert (POST /approver/items/:id/revert) now shares the same revertToPending helper.
- 2026-10-30: CMP COST card "AI SAM" column now has data. New nullable columns extraction_results_flat.ai_cmp_cost_cutting / _stitching / _ironing / _finishing (NUMERIC(10,2), SAM minutes; Prisma aiCmpCost*; migration add_ai_cmp_cost_columns_to_extraction_results_flat). Filled by the existing Gemini extraction call, no extra API call: googleVisionProvider.buildPrompt adds an "AI SAM" section + "ai_sam" {cutting, stitching, ironing, finishing} to the output JSON, anchored on the major category's SAM from rough_cmp_cost_master (new services/cmpSamReferenceService.ts, cached 10 min, sent as FashionExtractionRequest.cmpSamReference); parseResponse → result.aiSam (only positive numbers < 1000, 2 dp). Saved by both paths: FG extraction page (enhancedExtractionController base64 + upload/watcher → directFill) and raw_article / SRM VLM enrichment (srmSyncService.enrichSrmRowWithVlm, after the usable-attributes check). Read-only: not in the PUT whitelist. Approver item selects return the fields; ApproverArticleList passes them to CmpCostCard aiSam. Only new extractions get values; existing articles show —. The card still shows CUTTING AI SAM as — by design.
- 2026-10-30: CMP COST card AI SAM now shows CUTTING too (the card hard-coded "—" for cutting even when ai_cmp_cost_cutting had a value); AI SAM TOTAL includes it. Seen on d7b73a53… (IB_BERMUDA): AI SAM = 0.9 / 8.5 / 0.6 / 1.6, identical to the rough_cmp_cost_master anchor.
- 2026-10-30: AI SAM is now estimated from the image only: removed the rough_cmp_cost_master reference numbers from the Gemini prompt (deleted services/cmpSamReferenceService.ts and FashionExtractionRequest.cmpSamReference). Reason: d7b73a53… returned exactly the master SAM, so the anchor was being copied. Same single extraction call, same ai_sam output and columns. Articles extracted before this keep their anchored values.
- 2026-10-30: Fix: AI SAM was empty on every new extraction (e.g. 6fba4d1e…). Without the reference numbers Gemini copied the 0.0 placeholders from the OUTPUT FORMAT ("ai_sam": {"cutting": 0, …}) and parseAiSam drops 0. Prompt now uses descriptive placeholders ("minutes as a number"), says it is an estimate (always a positive number, never 0/null) and gives generic per-piece ranges (cutting 0.3–3, stitching 3–60, ironing 0.3–5, finishing 0.5–8 min) — not per-category numbers. Probe on 6fba4d1e…'s image: 1.5 / 15 / 1 / 2. Articles extracted between the two changes stay empty until re-extracted.
- 2026-11-02: AI SAM prompt section (googleVisionProvider.buildPrompt aiSamSection) replaced with the user's "AI SAM — AGGRESSIVE GARMENT INDUSTRY ESTIMATION" text: objective (aggressive, commercially achievable SAM), image analysis, per-process guidelines (cutting / stitching / ironing / finishing), estimation rules (always positive, minutes, max 2 dp, no breakdowns). The generic per-piece ranges were dropped. Output placeholder in OUTPUT FORMAT unchanged (descriptive, not 0).
- 2026-11-02: Gemini extraction prompt (googleVisionProvider.buildPrompt, shared by FG Extraction page and raw_article/SRM) replaced with the user's "FASHION GARMENT IMAGE ATTRIBUTE EXTRACTION AND STRICT DATABASE VALIDATION SYSTEM" prompt: 1 category context (Division / Sub-Division / Major Category — new FashionExtractionRequest.majorCategory passed by all three callers), 2 image analysis, 3 strict database rules (grid = the allowed lists), 4 M_AGE_GROUP (4 fixed values), 5 pattern, 6 embroidery, 7 print, 8 validation, 9 AI SAM. Its [INSERT …] placeholders were filled with the existing pattern / embroidery / print definitions. Kept from the old prompt because the code depends on them: 10 field-specific and board/tag OCR rules (neck details, child belt, belt rule, zone inspection incl. macro/main MVGR, M_FAB2, weave guidance, bottom fold, OCR of vendor/design/PPT/price/size/GSM/G-weight, FAB line → yarn_01/yarn_02/fabric_main_mvgr, colour OCR, lycra, wash, patch NUM), and 11 the OUTPUT FORMAT JSON (metadata / ai_sam / attributes {rawValue, schemaValue, visualConfidence, reasoning} / all_extracted_attributes) — parseResponse needs it. Dropped: the old "lookup machine" identity, garment-type conditional lists, examples, terminology, checklists and stray JSON. Probe on 6fba4d1e…'s image (IB_BERMUDA, 39 grid attrs): before 16 filled / 16.4k input tokens, after 15 filled / 13.9k tokens; values parsed fine. Old prompt text saved in the session scratchpad (old_extraction_prompt.txt).
- 2026-11-02: AI SAM prompt section replaced again with the user's "AI SAM — AGGRESSIVE, CONSISTENT GARMENT SAM" text (construction analysis, per-process rules incl. cutting = bulk time per piece, aggressive estimation rules, consistency/validation, ai_sam output requirements). Rest of the extraction prompt unchanged.
- 2026-11-02: AI SAM prompt section replaced with the user's "AI SAM — UNIVERSAL GARMENT INDUSTRY ESTIMATION" text: garment context (Division = request.department, Sub-Division = request.subDepartment, Major Category = request.majorCategory || categoryName), category SAM benchmarks (samBenchmarks = null, so the prompt's own fallback "No category-specific benchmark supplied…" is shown — image only), construction analysis, per-process rules, aggressive estimation, consistency, output. raw_article/SRM path sends no division/sub-division, so those show "not supplied" there.
- 2026-11-02: AI SAM prompt section replaced with the user's "AI SAM ESTIMATION PROMPT" (Industrial Engineer role; analyse garment; cutting / stitching / ironing / finishing considerations; BGT benchmark rules; realistic, not idealised, estimates; internal validation). Two adaptations: its output example uses "number" instead of 0.00 (Gemini copies 0s → blank AI SAM), and "return JSON only" now means fill the "ai_sam" field of the main output. ai_sam now also carries total_sam (ignored by parseAiSam; the card sums itself). No benchmark is sent (image only). Probe on 6fba4d1e…: 17 attributes filled, AI SAM 2.5 / 15 / 1.5 / 2 (total 21), $0.0115 per image.
- 2026-11-02: AI SAM prompt section replaced with the user's "AI GARMENT SAM ESTIMATION — OPERATION-BASED IE APPROACH" (role, 6 stages: construction analysis, operation-wise time estimation per department, benchmark calibration, estimation rules, internal validation, JSON output). Adapted: Stage 6 example numbers (5.00 / 20.50 / 6.00 / 4.50 / 36.00) replaced by "number" placeholders, and output goes into the "ai_sam" field of the main JSON. Probe on 6fba4d1e…: AI SAM 1.8 / 12.5 / 1.5 / 1.2 (total 17), 14 attributes, $0.0114 per image.
- 2026-11-02: AI SAM prompt (Stage 4 rules) now states the production basis explicitly: bulk production of 500+ pieces per style — spreading / marker / set-up shared across the lay, balanced production line, no sample or small-batch time. Keeps AI SAM on the same basis as BGT / ACT SAM (bulk).
- 2026-11-02: AI SAM production basis changed from bulk (500+ pcs) to SINGLE-PIECE production: full spreading / marker / cutting / set-up charged to the one piece, one operator makes the whole garment (make-through). Expect higher SAM than before and higher than BGT / ACT SAM (which are bulk figures).
- 2026-11-02: FG New article page — unsaved costing cards (CMP COST, B TRIM, V. ADD, PKG COST) are no longer lost, with no extra API calls while typing. (B) Leave popup: sidebar navigation, the header back button and ◀ ▶ go through a new leave guard (shared/utils/leaveGuard.ts — BrowserRouter has no blocker) — "Unsaved changes in …: Stay / Leave without saving / Save & leave" (saves each card; a failed save keeps you on the page). Refresh / close tab / typed URL get the browser's "Leave site?" warning. Only user-typed changes trigger it (getUserEditedCards; CMP master presets and B TRIM master auto-fill don't). (C) Local drafts: features/approver/components/cardDrafts.tsx useCardDraft — each card copies its unsaved state to localStorage (fgCardDraft:v1:<articleId>:<card>, 400 ms after typing) incl. CMP's UI-only SAM / SAM VAL cells; reopening the article shows an amber "Unsaved changes from <time> were kept on this computer — Restore / Discard" banner on the card. Drafts are removed on card Save, Save & leave, Leave without saving, Discard, article approve (Save & Submit) or reject (detail page and dashboard Reject selected), and after 7 days. Drafts only on the New page (draftId omitted on the Created page / locked articles). Browser back button is not intercepted — the draft covers it.
- 2026-11-02: Fix GM Save & Submit error "for SELECT DISTINCT, ORDER BY expressions must appear in select list" (Postgres 42P10) in zmmGMArtCreationService — the 2026-10-29 HSN lookup combined SELECT DISTINCT with ORDER BY (hsn_cd IS NULL …). Removed DISTINCT (LIMIT 1 makes it unnecessary). Every GM submit since 29-Oct failed at this query before reaching SAP.
- 2026-11-04: extraction_results_flat copied to Snowflake: V2RETAIL.ARTICLE_CREATION.EXTRACTION_RESULTS_FLAT (79,085 rows, 361 columns, snapshot of 2026-11-04 ~10:06 IST). Path: DuckDB export of the Supabase table to Parquet, PUT to stage V2RETAIL.ARTICLE_CREATION.FLAT_STAGE, table created with INFER_SCHEMA, COPY INTO MATCH_BY_COLUMN_NAME. Column names are lower-case and must be double-quoted ("approval_status"); JSONB columns are text (use PARSE_JSON). Role DATA_PLATFORM_ADMIN cannot create databases, only schemas in V2RETAIL. One-time copy: no sync.
- 2026-11-04: Snowflake copy narrowed to APPROVED (Created-page) articles only: deleted 49,166 PENDING/REJECTED rows; V2RETAIL.ARTICLE_CREATION.EXTRACTION_RESULTS_FLAT now holds 29,919 APPROVED rows. Future refreshes must export with WHERE approval_status = 'APPROVED'.
- 2026-11-04: Snowflake EXTRACTION_RESULTS_FLAT: created_at, updated_at and approved_at had loaded as NUMBER (microseconds since 1970; the Parquet held Postgres timestamp-without-time-zone as integers). The table was rebuilt with TO_TIMESTAMP_NTZ(col, 6) (SELECT * REPLACE, column order kept, then SWAP). The values match Supabase exactly. extraction_date (DATE), sap_lock_until and set_linked_at (TIMESTAMP_NTZ) were already correct.
- 2026-11-04: Snowflake EXTRACTION_RESULTS_FLAT now has approved_by_name and approved_by_email, placed right after approved_by and filled from Supabase users (66 approvers). Rebuilt with a CTAS LEFT JOIN on a temporary user list, then SWAP. 29,429 of the 29,919 APPROVED rows have an approver; the other 490 have approved_by NULL in Supabase too.

### 2026-11-04 — Nightly Snowflake sync (changed rows only)
- `C:\jobs\snowflake-sync\sync_flat.py`, Windows task **"Article Flat to Snowflake"**, daily 00:00 IST (runs as Administrator, only while logged on; start-when-available, 2 retries).
- Each run: watermark = last OK run in `V2RETAIL.BRONZE.ARTICLE_CREATION_SYNC_LOG` − 10 min → exports APPROVED rows with `updated_at` > watermark (+ approver name/email; filter + join run inside Postgres via `postgres_query`) and all APPROVED ids → MERGE on id into `BRONZE.ARTICLE_CREATION_EXTRACTION_RESULTS_FLAT` → deletes rows no longer APPROVED. Guards: column check, stage row counts, max 10% deleted.
- Timestamps sent as text so Snowflake gets TIMESTAMP_NTZ (stage file format has USE_LOGICAL_TYPE=false).
- First run 2026-11-04: full load 30,035; second run 23 changed rows, counts equal (30,040).
- `Backend/prisma/flat_updated_at_trigger.sql`: trigger so `updated_at` changes on every write (raw SQL too, skips sap_lock_until-only). **Not applied** — execution was declined; run it in Supabase SQL editor. Until then raw-SQL changes (syncSetsFromRaw set fields, backfills) aren't picked up.

### 2026-11-04 — Snowflake sync card (Admin › Expenses) + backend sync
- New card **Snowflake sync** under Vendor master sync (`#snowflake`, nav item "Snowflake sync"): rows, last sync (IST), last run (rows sent / removed / duration / who / server), Refresh, Sync Now.
- Backend `snowflakeFlatSyncService.ts` (Node port of the Python job, `snowflake-sdk` key-pair JWT): watermark from `BRONZE.ARTICLE_CREATION_SYNC_LOG` − 10 min → changed APPROVED rows as NDJSON (row_to_json, timestamptz → UTC) + all APPROVED ids → PUT to user stage `@~/article_flat_sync/<runId>` → per-run transient staging tables → MERGE on id + delete non-approved, in one transaction. Same guards (column check, stage counts, ≤10% deletes). Log rows now have TRIGGERED_BY (`cron` / `admin:<email>` / `windows-task`) and SOURCE (`NODE_ENV@host`); all log times UTC.
- Endpoints: `GET /api/admin/snowflake-sync/status`, `POST /api/admin/snowflake-sync/sync` (202, poll status).
- Cron in `index.ts`: daily 00:00 IST when `SNOWFLAKE_SYNC_CRON=true`, or by default in production; needs env.
- Env: `SNOWFLAKE_ACCOUNT`, `SNOWFLAKE_USER`, `SNOWFLAKE_PRIVATE_KEY_B64` (base64 of unencrypted .p8), `SNOWFLAKE_ROLE`, `SNOWFLAKE_WAREHOUSE`. Without them the card shows "Not configured".
- Windows task "Article Flat to Snowflake" stays until prod has the code + env, then disable it.

### 2026-11-20 — Fabric New page duplicate check adds design number
- `submitFabricArticles(ids, approvedById, { matchDesignNumber })` in `zmmFabArtCreationService.ts`. With the flag, the duplicate block needs the same description AND the same design number (case-insensitive); if the row's design number is blank, it falls back to description-only.
- Only `POST /approver/fabric-article-data/submit` (Fabric Article tab Save & Submit) passes the flag. FG "Create Fabric Article" (`createFabricArticleNumber`, its own 409 pre-check plus the service call) is unchanged: description only.
- Trigger: CAMBAY 55211 (`485acc13…`) was blocked by CAMBAY 55210 → 2111083412 (same PPT, same 7-attribute description).
