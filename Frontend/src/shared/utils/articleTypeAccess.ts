/**
 * Article-type access set on Admin › Users (users.article_types). A user with no
 * article types keeps today's role-only behaviour; otherwise only the picked
 * areas show and can be approved. ADMIN is never restricted. The backend
 * enforces the same rule (middleware/auth.ts hasArticleTypeAccess).
 */
export type ArticleType = 'FG' | 'FABRIC' | 'GM';

type UserLike = { role?: string | null; articleTypes?: unknown } | null | undefined;

const APPROVAL_ROLES = ['ADMIN', 'APPROVER', 'CATEGORY_HEAD', 'SUB_DIVISION_HEAD', 'PO_COMMITTEE', 'PD'];

export const userArticleTypes = (user: UserLike): string[] =>
  Array.isArray(user?.articleTypes) ? (user!.articleTypes as string[]) : [];

/** Stored instead of the plain type when the user may edit but not approve. */
export const noApproveValue = (type: ArticleType) => `${type}_NO_APPROVE` as const;

export const typesInclude = (types: readonly string[], type: ArticleType): boolean =>
  types.includes(type) || types.includes(noApproveValue(type));

export const canAccessArticleType = (user: UserLike, type: ArticleType): boolean => {
  if (user?.role === 'ADMIN') return true;
  const types = userArticleTypes(user);
  return types.length === 0 || typesInclude(types, type);
};

/** Admin › Users "Can't approve" for this area: edits like a Creator, no approve / submit / reject / SAP retry. */
export const cannotApproveType = (user: UserLike, type: ArticleType): boolean =>
  user?.role !== 'ADMIN' && userArticleTypes(user).includes(noApproveValue(type));

export const CANNOT_APPROVE_TIP = 'Your access lets you edit these articles, but not approve or reject them';

/** Fabric SAP submit: ADMIN, or an approver role that has the Fabric Article type. */
export const canApproveFabricByType = (user: UserLike): boolean =>
  user?.role === 'ADMIN' ||
  (APPROVAL_ROLES.includes(String(user?.role ?? '')) && userArticleTypes(user).includes('FABRIC'));

/** Which article area a route path belongs to, if any. */
export const articleTypeForPath = (pathname: string): ArticleType | null => {
  if (pathname === '/approver' || pathname.startsWith('/approver/')) return 'FG';
  if (pathname === '/fabric-article' || pathname.startsWith('/fabric-article/')) return 'FABRIC';
  if (pathname === '/gm-article' || pathname.startsWith('/gm-article/')) return 'GM';
  return null;
};
