# Big Size (B-) articles — implementation context

Hand-off note for building the same Big Size feature in another portal.
Source: Article Creation portal (FG articles), built 2026-12-09 → 2026-12-15.

> **Latest (2026-12-15):** Big sizes can be split into **price groups**. Each distinct cost + MRP becomes its own Big Size article, with **at most 2 per base**. Sizes can be left out, and the user can decline Big Size completely. See sections 3, 4 and 6.

---

## 1. What the business wants

- A **MENS** or **LADIES** design is created in SAP as the **normal** generic article plus **0, 1 or 2 Big Size** generic articles:
  - **Normal** — the article's own major category (e.g. `M_W_SHIRT_FS`), normal sizes.
  - **Big Size** — major category `B-` + the normal one (e.g. `B-M_W_SHIRT_FS`), with its own MC code, Big sizes, and its own cost and MRP.
- **Price groups.** Big sizes (e.g. 3XL / 4XL / 5XL, or 32 / 34 / 36 / 38 / 40) can carry different cost and MRP:
  - every Big size gets the **same price** → **1** Big Size article with all those sizes;
  - **2 different prices** → **2** Big Size articles ("Big A", "Big B"), each with only its own sizes. Example: 32 + 34 at one price, 36 + 38 + 40 at another;
  - more than 2 prices is not allowed;
  - a size can be **left out**, and is then not created at all.
- The user may **decline** Big Size; then only the normal article is submitted.
- Everything else (attributes, cards, vendor, design no., image, colours) is the same as the normal article.
- KIDS and other divisions have no Big Size.
- B- articles never get their own Big Size copy.

## 2. Master data

| Master | What was added | Rule |
|---|---|---|
| `major_category_details` | 112 `B-` rows (96 ACT, 16 IN) | One row per B- name, with its **own MC code** (e.g. `M_W_SHIRT_FS` 111010301 → `B-M_W_SHIRT_FS` 111210101). HSN and Segment are copied from the normal major category's row. |
| `maj_cat_sizes` (Size Master) | B- sizes per B- major category | Users add them on the Grid Data page. The popup lists these sizes, one row each. |
| `maj_cat_segment` (Segment Master) | **No B- rows** | Segment ranges always come from the **base** major category. |
| Mandatory grid / dropdown (major-category) grids | **No B- rows** | Always read with the **base** major category. |

## 3. Data model — columns on the article table (`extraction_results_flat`)

| Column | Type | On | Meaning |
|---|---|---|---|
| `big_size_id` | TEXT, indexed | Big copy | id of the base (normal) article. The base row is not changed; find its copies with `WHERE big_size_id = <base id>`. |
| `big_size_generic_article` | VARCHAR(100) | Big copy | The base's SAP generic article number, filled in once the base has one. |
| `big_size_base_maj_cat` | VARCHAR(100) | Big copy | Base major category (e.g. `M_W_SHIRT_FS`), used for segment and all grid lookups. |
| `big_size_sizes` | TEXT | Big copy | **New 2026-12-15.** Comma-separated sizes of this copy's price group (e.g. `36,38,40`). NULL means all B- sizes (old copies made before price groups). |

- **Up to 2 copies per base.** The two copies' size lists never overlap.
- A plain (non-Big) duplicate sets all four columns to NULL.
- **Run `ANALYZE` on the table after adding the columns.** Without statistics, the `big_size_id` lookup did a full table scan (274 ms → 0.3 ms after ANALYZE). Also don't add an `ORDER BY` to that lookup in SQL; sort the copies by `created_at` in code.

SQL used:
```sql
ALTER TABLE extraction_results_flat
  ADD COLUMN IF NOT EXISTS big_size_id TEXT,
  ADD COLUMN IF NOT EXISTS big_size_generic_article VARCHAR(100),
  ADD COLUMN IF NOT EXISTS big_size_base_maj_cat VARCHAR(100),
  ADD COLUMN IF NOT EXISTS big_size_sizes TEXT;
CREATE INDEX IF NOT EXISTS idx_extraction_results_flat_big_size_id ON extraction_results_flat (big_size_id);
ANALYZE extraction_results_flat;
```

**The size list limits variants everywhere.** The one shared "create colour variants" function (used when creating the copy, by Add Color, and by the approve auto-generate) takes the B- major category's sizes, then keeps only the sizes in `big_size_sizes`. It throws an error if none are left. Do the same in the other portal, or a copy will get every Big size.

## 4. Backend endpoints

### `GET /user/big-size-major-category?division=&majorCategory=`
- Looks up `B-<majorCategory>` in the major category master for the division, with any status.
- Returns `{ bigMajCat, found, active, subDiv, mcCode }`.

### `GET /approver/sizes-for-majcat/:majCat?articleId=`
- Returns the active sizes of a major category from the Size Master, in size order.
- With `articleId`, it filters by that article's `big_size_sizes`, so a copy's Add Color size count matches.

### `POST /approver/items/:id/duplicate` with `{ bigSize: true, majorCategory, rate, mrp, sizes?, keepLinks? }`
One call per price group. `sizes` is that group's size list.

Checks, in order:
1. Division must be MENS or LADIES.
2. The source must be PENDING (New page) or APPROVED (Created page). An APPROVED source always behaves as `keepLinks: true`.
3. The source major category must not start with `B-`.
4. Existing copies (409):
   - 2 copies already exist;
   - an existing copy has no size list (an old full copy covers every size);
   - a copy exists and this request sends no `sizes`.
5. A requested size already used by the other copy → 400 "Size X is already in the other Big Size article."
6. `majorCategory` must equal `B-` + the source major category.
7. Cost > 0 and MRP > 0.
8. **Cost ≥ base cost and MRP ≥ base MRP** (new 2026-12-15) → 400 "Cost / MRP can't be below the base article's …".
9. Markdown `(MRP − cost) / MRP` must be **15%–50%**.
10. The B- row must exist in the master ("First add the Big size major category … to the Major Category master"). It must also be ACT ("… is inactive. Activate it first").
11. With `keepLinks` or `sizes`:
    - the B- major category must have sizes in the Size Master;
    - every requested size must be one of them (400 "not an active size").

The copy takes every field of the source, then overrides:
- `majorCategory` = B-, plus `subDivision` and `mcCode` from the B- master row.
- `rate` and `mrp` from the request.
- `segment` from the base major category's Segment Master range at the new MRP. If no range matches, the source article's segment.
- `big_size_id`, `big_size_generic_article` and `big_size_base_maj_cat` as in section 3.
- `big_size_sizes` = the requested `sizes` joined with commas, or NULL when none are sent.
- Status fields: PENDING, not synced, no SAP / article number.

The rest depends on `keepLinks` (the popup always sends `true` from Save & Submit):

| Field | `keepLinks` false | `keepLinks` true |
|---|---|---|
| Colour | NULL | copied |
| Body Article No. / Desc | NULL | copied |
| Fabric Article No. / Desc | NULL | copied |
| Variants | none (added later on the copy) | every base colour — the main colour plus Add Color colours, with their photos — created with **this group's sizes only** |

Returns `{ success, id, variants }`.

### `GET /approver/big-size-pair/:id`
- Works with the base id or any copy's id.
- Returns `{ base, bigs: [...], big }`:
  - `bigs` holds the copies, oldest first (Big A, then Big B);
  - `big` = `bigs[0]`, kept for old callers.
- Fills `big_size_generic_article` on the copies once the base has a SAP number.

### `DELETE /approver/big-size/:id`
- Only for a PENDING Big copy that has no article number and is not synced.
- Deletes that copy and its variants in one transaction. The base and the other copy are untouched.

### `POST /approver/approve`
- Group expansion works like Set articles. If any article of the group (the base or a copy) is selected, all the others are added while they are still PENDING. This includes the other copy when the base is already approved.
- Then the usual steps: variants are auto-created from the colour, using each copy's own sizes (`big_size_sizes`), and everything goes to the SAP queue.

## 5. SAP payload rules for the Big copy

- **MC code / MATKL and HSN**: from the **B-** major category.
- **Which characteristics are sent** (mandatory + major-category grid tiers): from `big_size_base_maj_cat || majorCategory`. The B- grids are empty, so without this almost nothing would be sent.
- Segment → `PRICE_BAND_CATEGORY`, as for normal articles.
- Each copy is a separate generic article, with only its group's sizes as variants.

## 6. Frontend behaviour (FG New page)

**Header "Big Size" button**
- Shown when: New page, PENDING, division MENS/LADIES, major category not B-, the open article is the base, and a slot is free: fewer than 2 copies, and every existing copy has a size list.
- Second slot: e.g. Big A = 3XL was made first. The button stays, and the popup shows 3XL greyed and locked (its price read-only, "✓ Big A"). The user prices 4XL and 5XL, which become **Big B**. Only the free slot can be used; once both are used, the button hides.
- Opens the same popup as Save & Submit, without the submit step.

**Big Size popup (design "Option B", 2026-12-15)**
- **Top line**: "Base · <article> · <MC> · Cost ₹x · MRP ₹y" on the left. On the right, a lock icon with `B-<mc>` and its MC code.
  - If B- is missing, inactive or the lookup fails: an amber message, and Create is disabled.
- **Size table**: one row per B- size from the Size Master.
  - Columns: Pick (checkbox), Size, Cost ₹, MRP ₹, Markdown, Article, and a last icon column.
  - Cost and MRP are prefilled with the base cost / MRP.
- **Article badge**: "Big A", "Big B" or "Left out".
  - Rows are grouped automatically by equal cost + MRP.
  - Letters are given in size order.
- **Same price bar**: ticking sizes shows a dark bar "N sizes ticked · Same price: [Cost] [MRP] Apply". Enter also applies.
  - The bar's inputs have a white background so they are visible on the dark bar.
- **Leave out**:
  - a bin icon in the last column clears the size's cost, so the size is left out;
  - a left-out row shows an undo icon instead, which brings the size back at the base cost / MRP;
  - clearing the cost box by hand works the same way.
- **Checks per size** (shown with a red box on the wrong field and a reason under the table):
  - cost > 0 and cost ≥ base cost;
  - MRP > 0 and MRP ≥ base MRP;
  - markdown 15%–50%.

  More than 2 distinct prices shows "At most 2 Big Size articles …". Any problem disables Create.
- **"Will create" cards**: Base · <MC> "Normal sizes", plus Big A / Big B with their sizes, cost / MRP and segment. A note lists the left-out sizes.
- **Segment preview**: from the base major category's ranges at the group's MRP, falling back to the base segment.
- **Footer**: "No Big Size — submit base only" (Save & Submit mode only), Cancel, and "Create N & Submit N+1" (or "Create N Big Size article(s)" from the header button).
- **Create**: one duplicate call per group. Each group is recorded once it succeeds, so if Big B fails, Big A stays and the retry creates only Big B. Decline is disabled after a partial create.

**Created page "Big Size" button** (2026-12-15)
- For when the user declined Big Size on submit. Shown on the Created page for an APPROVED MENS/LADIES article that is not B- and has a free slot (same rule as the New page), once the pair lookup has finished.
- Same popup. Copies keep colours, links and variants, and land PENDING on the New page; "Open Big A" goes there, and the user submits them from there. The base (already in SAP) is not touched.
- The pair strip note on a created base reads "Base is created · Big Size is submitted from New Articles".

**Pair strip** (above the cards, styled like Set articles)
- Tabs: **Base**, **Big A**, **Big B** (just "Big size" when there is one copy), each with a status dot. Note: "Save & Submit sends both / all three together".
- Info row: major category, MC code, Cost, MRP, Segment, **Sizes** (for a copy with a size list), and status. Fixed height, with a shimmer while switching tabs so it doesn't jump.
- Switching tabs keeps the strip on screen when the new id belongs to the same group.
- The Delete button deletes the open Big tab, or the only copy when the base is open. It shows only for a PENDING copy and asks for confirmation; the dialog names the copy's sizes.

**Save & Submit** (popup optional again since 2026-12-15)
1. Run the normal mandatory checks on the article first.
2. If MENS/LADIES, not B-, not a set, no copy yet, and Big Size not declined for this article: open the popup in **submit mode**.
3. **Decline**: "No Big Size — submit base only" closes the popup, remembers the decline for this article id so it doesn't open again, and continues the normal submit of the base alone.
4. **Create**: first save any cards with unsaved typed values so the copies get them, then call duplicate per group with `keepLinks: true` and the group's sizes.
5. Reload the pair, then continue the normal submit. Validate **every PENDING article of the group**; missing-field labels are prefixed "Base:" / "Big A:" / "Big B:", and clicking one jumps to that tab. The confirm count includes all of them, and `/approve` sends them together.
6. Speed: remember that the page's pair lookup for this article has finished, and open the popup at once. Don't wait for a second lookup.

**Everywhere a grid or segment is looked up**, use `bigSizeBaseMajCat || majorCategory`:
- mandatory fields;
- dropdown values;
- which attributes are shown;
- consumption;
- CMP presets;
- segment.

Display labels stay B-.

## 7. SAP-side problems seen (SAP team fixes only, no app workaround)

1. **`[E] No entry in key field MATNR`**: the B- MC was missing from **ZMC_MASTER** (MATKL → MTART). All 112 B- MCs were in T023 but not in ZMC_MASTER. Fix: add them with the same MTART as the normal MC (e.g. 1110). 111210101 has since been added.
2. **`[E] Classification was not possible`**: the B- class in KLAH/KSML (e.g. class 111210101, CLINT 12266) **lacks characteristics** that the base class has: M_FAB_DIV, M_COMPOSITION, M_FINISH, M_CONSTRUCTION, M_YARN-02 and legacy MVGR_*. The app sends M_FAB_DIV = W. Fix: SAP adds the same characteristics as the base class.
   - How to check: in KLAH, find the CLINT for both classes, then compare their characteristic sets in KSML (IMERK).
3. Before any B- go-live, compare for every B- MC with its normal MC: ZMC_MASTER rows, KLAH class, KSML characteristics, and Size Master sizes.

## 8. Checklist for the other portal

- [ ] Add the 4 link columns (incl. `big_size_sizes`) plus the index, then run `ANALYZE`.
- [ ] B- major categories in the master: own MC code, HSN and segment from the base.
- [ ] B- sizes in the Size Master.
- [ ] Lookup endpoint for `B-<mc>`: found / active / mcCode.
- [ ] Sizes endpoint with the `articleId` filter.
- [ ] Duplicate endpoint with `bigSize`, `sizes` and `keepLinks`, up to 2 copies, no overlapping sizes, cost/MRP ≥ base, and all checks in section 4.
- [ ] The shared variant-creation function keeps only `big_size_sizes`.
- [ ] Pair endpoint returning `bigs[]`, the delete endpoint, and group expansion in approve.
- [ ] All grid and segment lookups use `big_size_base_maj_cat`; MC code and HSN stay B-.
- [ ] UI:
  - the size-table popup: auto price groups (max 2), tick + "Same price" bar, bin / undo to leave out, ≥ base and 15–50% checks, and the "Will create" cards;
  - Base / Big A / Big B tabs, and delete of the open copy;
  - the optional popup on Save & Submit: decline submits the base only; create saves unsaved data first;
  - the Big Size button on the Created page for articles where Big Size was declined.
- [ ] SAP: ZMC_MASTER and class characteristics for every B- MC.
