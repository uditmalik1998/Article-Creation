-- UNDO for the 2026-12-22 data change: Fabric Article type + all 37 fabric sub-divisions
-- given to active Creators. NOT applied; run only to undo.
-- (Approvers got the same change, then Fabric was taken off them again the same day.)
-- The fabric codes were appended at the end of sub_division, starting with D_MIX.
-- Edits made to these users' fabric codes or article types after 2026-12-22 are lost.
BEGIN;
-- Article type was blank (27)
UPDATE public.users SET article_types = '{}', sub_division = split_part(sub_division, ',D_MIX', 1), updated_at = now()
WHERE id IN (16,24,27,28,31,37,39,40,44,47,48,50,57,81,83,84,85,91,93,94,97,98,100,102,108,110,131);
-- Article type was FG only (5)
UPDATE public.users SET article_types = '{FG}', sub_division = split_part(sub_division, ',D_MIX', 1), updated_at = now()
WHERE id IN (19,51,122,126,130);
-- Already FG + Fabric, only the sub-divisions were added (1)
UPDATE public.users SET sub_division = split_part(sub_division, ',D_MIX', 1), updated_at = now()
WHERE id IN (65);
COMMIT;
