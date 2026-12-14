# Big Size (B-) articles — implementation context

Hand-off note for building the same Big Size feature in another portal.
Source: Article Creation portal (FG articles), built 2026-12-09 → 2026-12-14.

---

## 1. What the business wants

- Every **MENS** and **LADIES** design is created in SAP as **two generic articles**:
  - **Normal** — the article's own major category (e.g. `M_W_SHIRT_FS`), normal sizes.
  - **Big Size** — major category `B-` + the normal one (e.g. `B-M_W_SHIRT_FS`), with its own MC code, Big sizes, and its own cost and MRP.
- Everything else (attributes, cards, vendor, design no., image, colours) is the same as the normal article.
- KIDS and other divisions: no Big Size.
- B- articles never get their own Big Size copy.

## 2. Master data

| Master | What was added | Rule |
|---|---|---|
| `major_category_details` | 112 `B-` rows (96 ACT, 16 IN) | One row per B- name, with its **own MC code** (e.g. `M_W_SHIRT_FS` 111010301 → `B-M_W_SHIRT_FS` 111210101). HSN and Segment are copied from the normal major category's row. |
| `maj_cat_sizes` (Size Master) | B- sizes, 3 per B- major category | Added by users on the Grid Data page. |
| `maj_cat_segment` (Segment Master) | **No B- rows** | Segment ranges always come from the **base** major category. |
| Mandatory grid / dropdown (major-category) grids | **No B- rows** | Always read with the **base** major category. |

## 3. Data model — columns on the article table (`extraction_results_flat`)

| Column | Type | On | Meaning |
|---|---|---|---|
| `big_size_id` | TEXT, indexed | Big copy | id of the base (normal) article. The base row is not changed; find its copy with `WHERE big_size_id = <base id>`. |
| `big_size_generic_article` | VARCHAR(100) | Big copy | Base's SAP generic article number. Filled lazily once the base has one. |
| `big_size_base_maj_cat` | VARCHAR(100) | Big copy | Base major category (e.g. `M_W_SHIRT_FS`), used for segment and all grid lookups. |

- One copy per base article: creating a second one returns 409.
- A plain (non-Big) duplicate sets all three to NULL.
- **Run `ANALYZE` on the table after adding the columns.** Without statistics, the `big_size_id` lookup did a full table scan (274 ms → 0.3 ms after ANALYZE). Also don't add an `ORDER BY` to that lookup.

SQL used:
```sql
ALTER TABLE extraction_results_flat
  ADD COLUMN IF NOT EXISTS big_size_id TEXT,
  ADD COLUMN IF NOT EXISTS big_size_generic_article VARCHAR(100),
  ADD COLUMN IF NOT EXISTS big_size_base_maj_cat VARCHAR(100);
CREATE INDEX IF NOT EXISTS idx_extraction_results_flat_big_size_id ON extraction_results_flat (big_size_id);
ANALYZE extraction_results_flat;
```

## 4. Backend endpoints

### `GET /user/big-size-major-category?division=&majorCategory=`
- Looks up `B-<majorCategory>` in the major category master for the division, with any status.
- Returns `{ bigMajCat, found, active, subDiv, mcCode }`.

### `POST /approver/items/:id/duplicate` with `{ bigSize: true, majorCategory, rate, mrp, keepLinks? }`
Checks, in order:
1. Division must be MENS or LADIES.
2. The source must be PENDING.
3. The source major category must not start with `B-`.
4. The base must not already have a copy (409).
5. `majorCategory` must equal `B-` + the source major category.
6. Cost > 0, MRP > 0, and the markdown `(MRP − cost) / MRP` must be **15%–50%**.
7. The B- row must exist in the master ("First add the Big size major category … to the Major Category master"). It must also be ACT ("… is inactive. Activate it first").
8. With `keepLinks`, the B- major category must have sizes in the Size Master.

The copy takes every field of the source, then overrides:
- `majorCategory` = B-, plus `subDivision` and `mcCode` from the B- master row.
- `rate` and `mrp` from the request.
- `segment` from the base major category's Segment Master range at the new MRP. If no range matches, the source article's segment.
- `big_size_id`, `big_size_generic_article` and `big_size_base_maj_cat` as in section 3.
- Status fields: PENDING, not synced, no SAP / article number.

The rest depends on `keepLinks`:

| Field | Header button (`keepLinks` false) | Save & Submit (`keepLinks` true) |
|---|---|---|
| Colour | NULL | copied |
| Body Article No. / Desc | NULL | copied |
| Fabric Article No. / Desc | NULL | copied |
| Variants | none (added later on the copy) | every base colour — the main colour plus Add Color colours, with their photos — created with the **B- sizes** |

### `GET /approver/big-size-pair/:id`
- Works with either id. Returns `{ base, big }`.
- Fills `big_size_generic_article` lazily.

### `DELETE /approver/big-size/:id`
- Only for a PENDING Big copy that has no article number and is not synced.
- Deletes the copy and its variants in one transaction. The base is untouched.

### `POST /approver/approve`
- Pair expansion works like Set articles. If either article of the pair is selected, the other one is added while it is still PENDING.
- Then the usual steps: variants are auto-created from the colour using the article's own major-category sizes (B- sizes for the copy), and both go to the SAP queue.

## 5. SAP payload rules for the Big copy

- **MC code / MATKL and HSN**: from the **B-** major category.
- **Which characteristics are sent** (mandatory + major-category grid tiers): from `big_size_base_maj_cat || majorCategory`. The B- grids are empty, so without this almost nothing would be sent.
- Segment → `PRICE_BAND_CATEGORY`, as for normal articles.

## 6. Frontend behaviour (FG New page)

**Header "Big Size" button**
- Shown when: New page, PENDING, division MENS/LADIES, major category not B-, and no copy exists yet.

**Big Size dialog**
- Major category: locked to `B-<mc>` with a lock icon, MC code and sub-division.
- If B- is missing, inactive or the lookup fails: an amber message, and the inputs are disabled.
- Cost and MRP: prefilled from the base and editable. Shows the allowed MRP range and the markdown %. When the user changes cost and hasn't touched MRP, MRP is suggested as cost ÷ 0.7 rounded up to the next ₹25.
- Segment: preview from the base major category's ranges, falling back to the base segment.

**Pair strip** (above the cards, styled like Set articles)
- Header "Big Size pair" with two tabs, **Base** and **Big size**, each with a status dot. Note: "Save & Submit sends both together".
- Info row: major category, MC code, Cost, MRP, Segment, status. Fixed height, with a shimmer while switching tabs so it doesn't jump.
- Switching tabs keeps the strip on screen when the new id belongs to the same pair.
- "Delete Big Size article" button, for a PENDING copy only, with a confirm dialog.

**Save & Submit** (made mandatory 2026-12-14)
1. Run the normal mandatory checks on the article first.
2. If MENS/LADIES, not B-, not a set, and no copy yet: open the dialog in **submit mode**. Title "Big Size article needed to submit", button "Create Big Size & Submit both". **Cancel submits nothing**; there is no skip.
3. In submit mode, save any cards with unsaved typed values first, so the copy gets them. Then duplicate with `keepLinks: true`.
4. Reload the pair, then continue the normal submit. Validate **both** articles; missing-field labels are prefixed "Base:" / "Big size:", and clicking one jumps to the partner's tab. The confirm count is +1, and `/approve` sends both.
5. Speed: remember that the page's pair lookup for this article has finished, and open the popup at once. Don't wait for a second lookup.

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

- [ ] Add the 3 link columns plus the index, then run `ANALYZE`.
- [ ] B- major categories in the master: own MC code, HSN and segment from the base.
- [ ] B- sizes in the Size Master.
- [ ] Lookup endpoint for `B-<mc>`: found / active / mcCode.
- [ ] Duplicate endpoint with the `bigSize` and `keepLinks` rules and all validations in section 4.
- [ ] Pair endpoint, delete endpoint, and pair expansion in approve.
- [ ] All grid and segment lookups use `big_size_base_maj_cat`; MC code and HSN stay B-.
- [ ] UI: locked major category, cost/MRP with the 15–50% rule, segment preview, pair tabs, delete, and the mandatory popup on Save & Submit (saving unsaved data first).
- [ ] SAP: ZMC_MASTER and class characteristics for every B- MC.
