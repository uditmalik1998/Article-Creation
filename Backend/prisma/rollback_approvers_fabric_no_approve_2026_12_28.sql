-- UNDO for the 2026-12-28 data change: Fabric (can't approve) + all active fabric sub-divisions
-- given to the 19 active Approvers who had only FG Article. NOT applied; run only to undo.
-- Restores the exact earlier values; edits made to these users' access after 2026-12-28 are lost.
BEGIN;
UPDATE public.users u SET article_types = '{FG}', sub_division = v.sub, updated_at = now()
FROM (VALUES
  (22, 'MS-U,MW'),
  (29, 'LU,LW'),
  (42, 'KB-L,KBW-L,KG-L,KGW-L'),
  (45, 'MS-IW,MS-L,MW'),
  (46, 'KB-SETS,KBW-SETS,IB,KIW,KI'),
  (49, 'KB-U,KBW-U'),
  (52, 'KG-U,KG,KI,KIW,IG,IB,KGW-U,KGW-L,KB-U,KB-SETS'),
  (53, 'KIW,KI,IG,IB,IA'),
  (61, 'MW,ML'),
  (71, 'KB-SETS,KB,KB-L,KBW,KB-U,KBW-U,KBW-L,KBW-SETS,INFANT,K_INNER,IB,KI'),
  (72, 'ML,KB-L,KG-L,LL,MU'),
  (99, 'LK&L,LN&L,LW'),
  (101, 'MU,MS-U,MS-L,MW,MO,MS-IW,ML'),
  (107, 'MU,MS-U,MS-L,MW,MO,MS-IW,ML,KB-SETS,KB,KB-L,KBW,KB-U,KG,KBW-U,KBW-L,KGW,KBW-SETS,INFANT,K_INNER,KG-L,KG-U,KGW-U,KGW-L,IB,IG,KI,KIW,LU,L_UPPER,LL,L_LOWER,LK&L,LN&L,L_SETS,L_WINTER,LW'),
  (109, 'LU,L_UPPER,LL,L_LOWER,LK&L,LN&L,L_SETS,L_WINTER,LW,IG,KI,KG-U,KG-L,KGW-U,KGW-L'),
  (121, 'MU,MO,MW'),
  (124, 'LL,L_LOWER,LW'),
  (125, 'KG-U,KGW-U,KI'),
  (132, 'MS-U')
) AS v(id, sub)
WHERE u.id = v.id;
-- Already had Fabric (can't approve); only the 36 sub-divisions were added (2)
UPDATE public.users SET sub_division = 'ML,MO,MS-IW,MS-L,MS-U,MU,MW,K_P_WFL', updated_at = now() WHERE id = 68;
UPDATE public.users SET sub_division = 'LU,L_UPPER,LL,L_LOWER,LK&L,LN&L,L_SETS,L_WINTER,LW', updated_at = now() WHERE id = 133;
COMMIT;
