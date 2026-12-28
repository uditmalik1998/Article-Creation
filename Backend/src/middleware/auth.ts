/**
 * 🔐 Authentication & Authorization Middleware
 * Handles JWT verification and role-based access control
 */

import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { UserRole } from '../generated/prisma';
import { prismaClient as prisma, withPrismaRetry } from '../utils/prisma';

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';
const AUTH_USER_CACHE_TTL_MS = 60 * 1000;
const ENABLE_SINGLE_SESSION = String(process.env.ENABLE_SINGLE_SESSION || 'false').toLowerCase() === 'true';

type CachedAuthUser = {
  id: number;
  email: string;
  name: string;
  role: UserRole;
  division: string | null;
  subDivision: string | null;
  businessDivision: string | null;
  articleTypes: string[];
  isActive: boolean;
  lastLogin: Date | null;
  passwordChangedAt: Date | null;
};

const authUserCache = new Map<number, { user: CachedAuthUser; expiresAt: number }>();
const pendingAuthUserLookups = new Map<number, Promise<CachedAuthUser | null>>();

function getCachedAuthUser(userId: number): CachedAuthUser | null {
  const cached = authUserCache.get(userId);
  if (!cached) return null;

  if (cached.expiresAt < Date.now()) {
    authUserCache.delete(userId);
    return null;
  }

  return cached.user;
}

function setCachedAuthUser(user: CachedAuthUser): void {
  authUserCache.set(user.id, {
    user,
    expiresAt: Date.now() + AUTH_USER_CACHE_TTL_MS
  });
}

async function fetchAuthUserById(userId: number): Promise<CachedAuthUser | null> {
  const cached = getCachedAuthUser(userId);
  if (cached) return cached;

  const pendingLookup = pendingAuthUserLookups.get(userId);
  if (pendingLookup) return pendingLookup;

  const lookupPromise = withPrismaRetry(() =>
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        division: true,
        subDivision: true,
        businessDivision: true,
        articleTypes: true,
        isActive: true,
        lastLogin: true,
        passwordChangedAt: true,
      },
    })
  ).then((user) => {
    const typedUser = user as CachedAuthUser | null;
    if (typedUser) {
      setCachedAuthUser(typedUser);
    }
    return typedUser;
  }).finally(() => {
    pendingAuthUserLookups.delete(userId);
  });

  pendingAuthUserLookups.set(userId, lookupPromise);
  return lookupPromise;
}

export function invalidateAuthUserCache(userId?: number): void {
  if (typeof userId === 'number' && Number.isFinite(userId)) {
    authUserCache.delete(userId);
    return;
  }

  authUserCache.clear();
}

function isPoolExhaustionError(error: any): boolean {
  const message = String(error?.message || '').toLowerCase();
  return (
    message.includes('maxclientsinsessionmode') ||
    message.includes('max clients reached') ||
    message.includes('too many clients')
  );
}

// Supabase/Postgres is unreachable or has tripped its circuit breaker. This is a
// transient INFRASTRUCTURE problem, not an auth failure — surface it as a 503 so
// the client retries and NEVER treats it as a reason to log the user out.
function isDbUnavailableError(error: any): boolean {
  const message = String(error?.message || '').toLowerCase();
  return (
    message.includes('ecircuitbreaker') ||
    message.includes('too many authentication failures') ||
    message.includes('new connections are temporarily blocked') ||
    message.includes('can\'t reach database server') ||
    message.includes('server has closed the connection') ||
    message.includes('connection reset') ||
    message.includes('timed out fetching a new connection')
  );
}

// Extend Express Request to include user
declare global {
  namespace Express {
    interface Request {
      user?: {
        id: number;
        email: string;
        role: UserRole;
        name: string;
        division?: string | null;
        subDivision?: string | null;
        businessDivision?: string | null;
        /** FG / FABRIC / GM. Empty = no restriction (role decides, as before). */
        articleTypes?: string[];
      };
    }
  }
}

/**
 * Authenticate JWT token and attach user to request
 */
export const authenticate = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    // Extract token from Authorization header
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({
        success: false,
        error: 'Authentication required. Please provide a valid token.',
        code: 'NO_TOKEN'
      });
      return;
    }

    const token = authHeader.replace('Bearer ', '');

    // Verify JWT token
    let decoded: any;
    try {
      decoded = jwt.verify(token, JWT_SECRET);
    } catch (jwtError: any) {
      if (jwtError.name === 'TokenExpiredError') {
        res.status(401).json({
          success: false,
          error: 'Token has expired. Please login again.',
          code: 'TOKEN_EXPIRED'
        });
        return;
      }

      res.status(401).json({
        success: false,
        error: 'Invalid token. Please login again.',
        code: 'INVALID_TOKEN'
      });
      return;
    }

    const userId = Number(decoded.id);
    const user = Number.isFinite(userId) ? await fetchAuthUserById(userId) : null;

    // Check if user exists
    if (!user) {
      res.status(401).json({
        success: false,
        error: 'User not found. Please login again.',
        code: 'USER_NOT_FOUND'
      });
      return;
    }

    // Check if user is active
    if (!user.isActive) {
      res.status(403).json({
        success: false,
        error: 'Your account has been deactivated. Please contact support.',
        code: 'ACCOUNT_INACTIVE'
      });
      return;
    }

    const tokenSessionIssuedAt = Number((decoded as any)?.sessionIssuedAt || 0);
    const tokenIatMs = Number((decoded as any)?.iat || 0) > 0 ? Number((decoded as any).iat) * 1000 : 0;
    const tokenIssuedAtMs = tokenSessionIssuedAt > 0 ? tokenSessionIssuedAt : tokenIatMs;

    // A password change logs out every device: tokens issued before it are refused.
    if (user.passwordChangedAt && tokenIssuedAtMs > 0 && new Date(user.passwordChangedAt).getTime() > tokenIssuedAtMs) {
      res.status(401).json({
        success: false,
        error: 'Your password was changed. Please login again.',
        code: 'SESSION_REVOKED'
      });
      return;
    }

    if (ENABLE_SINGLE_SESSION) {
      // Optional single-session enforcement:
      // A new login updates user.lastLogin and issues a token with sessionIssuedAt.
      // Older tokens become invalid after a later login.
      if (tokenIssuedAtMs > 0 && user.lastLogin) {
        const dbLastLoginMs = new Date(user.lastLogin).getTime();
        if (dbLastLoginMs > tokenIssuedAtMs) {
          res.status(401).json({
            success: false,
            error: 'Session expired because this account was logged in from another device. Please login again.',
            code: 'SESSION_REVOKED'
          });
          return;
        }
      }
    }

    // Attach user to request
    req.user = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      division: user.division,
      subDivision: user.subDivision,
      businessDivision: user.businessDivision,
      articleTypes: user.articleTypes ?? [],
    };

    next();
  } catch (error: any) {
    console.error('Authentication error:', error);

    if (isPoolExhaustionError(error)) {
      res.status(503).json({
        success: false,
        error: 'Database connection pool is busy. Please retry in a few seconds.',
        code: 'DB_POOL_EXHAUSTED'
      });
      return;
    }

    // DB down / circuit-broken → 503 (retryable infra error), NOT an auth failure.
    // Returned with a distinct code so the frontend can show "retry" instead of
    // logging the user out. 401 is reserved for genuine token/session problems.
    if (isDbUnavailableError(error)) {
      res.setHeader('Retry-After', '30');
      res.status(503).json({
        success: false,
        error: 'Database is temporarily unavailable. Your session is still valid — please retry in a moment.',
        code: 'DB_UNAVAILABLE'
      });
      return;
    }

    res.status(500).json({
      success: false,
      error: 'Authentication service error. Please try again.',
      code: 'AUTH_ERROR'
    });
  }
};

/**
 * Require ADMIN role
 * Must be used after authenticate middleware
 */
export const requireAdmin = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  // Check if user is attached (authenticate middleware should have run first)
  if (!req.user) {
    res.status(401).json({
      success: false,
      error: 'Authentication required. Please login.',
      code: 'NOT_AUTHENTICATED'
    });
    return;
  }

  // Check if user has ADMIN role
  if (req.user.role !== 'ADMIN') {
    res.status(403).json({
      success: false,
      error: 'Admin access required. You do not have permission to access this resource.',
      code: 'INSUFFICIENT_PERMISSIONS',
      requiredRole: 'ADMIN',
      userRole: req.user.role
    });
    return;
  }

  next();
};

/**
 * Require USER or ADMIN role
 * Must be used after authenticate middleware
 */
export const requireUser = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  // Check if user is attached (authenticate middleware should have run first)
  if (!req.user) {
    res.status(401).json({
      success: false,
      error: 'Authentication required. Please login.',
      code: 'NOT_AUTHENTICATED'
    });
    return;
  }

  // CREATOR, PO_COMMITTEE, APPROVER, CATEGORY_HEAD, SUB_DIVISION_HEAD, PD_DESIGNER and ADMIN roles are allowed
  const role = String(req.user.role || '');
  if (role !== 'CREATOR' && role !== 'PO_COMMITTEE' && role !== 'APPROVER' && role !== 'CATEGORY_HEAD' && role !== 'SUB_DIVISION_HEAD' && role !== 'ADMIN' && role !== 'PD_DESIGNER' && role !== 'PD') {
    res.status(403).json({
      success: false,
      error: 'User access required. Invalid role.',
      code: 'INVALID_ROLE',
      userRole: role
    });
    return;
  }

  next();
};

/**
 * Require APPROVER, CATEGORY_HEAD or ADMIN role
 * Must be used after authenticate middleware
 */
export const requireApprover = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  // Check if user is attached (authenticate middleware should have run first)
  if (!req.user) {
    res.status(401).json({
      success: false,
      error: 'Authentication required. Please login.',
      code: 'NOT_AUTHENTICATED'
    });
    return;
  }

  // APPROVER, CATEGORY_HEAD, SUB_DIVISION_HEAD, ADMIN, CREATOR, PO_COMMITTEE, BODY_APPROVER, GM_APPROVER, GM_CREATOR roles are allowed
  const role = String(req.user.role || '');
  if (role !== 'APPROVER' && role !== 'CATEGORY_HEAD' && role !== 'SUB_DIVISION_HEAD' && role !== 'ADMIN' && role !== 'CREATOR' && role !== 'PO_COMMITTEE' && role !== 'PD' && role !== 'BODY_APPROVER' && role !== 'GM_APPROVER' && role !== 'GM_CREATOR') {
    res.status(403).json({
      success: false,
      error: 'Approver access required. You do not have permission to access this resource.',
      code: 'INSUFFICIENT_PERMISSIONS',
      requiredRole: 'APPROVER',
      userRole: role
    });
    return;
  }

  next();
};

/**
 * Require ADMIN, APPROVER, CATEGORY_HEAD, SUB_DIVISION_HEAD or PO_COMMITTEE role
 * (approval rights). Must be used after authenticate middleware.
 */
export const requireApprovalRights = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (!req.user) {
    res.status(401).json({ success: false, error: 'Authentication required.', code: 'NOT_AUTHENTICATED' });
    return;
  }
  const role = String(req.user.role || '');
  if (role !== 'ADMIN' && role !== 'APPROVER' && role !== 'CATEGORY_HEAD' && role !== 'SUB_DIVISION_HEAD' && role !== 'PO_COMMITTEE' && role !== 'PD') {
    res.status(403).json({
      success: false,
      error: 'You do not have permission to approve or reject articles.',
      code: 'INSUFFICIENT_PERMISSIONS',
      userRole: role
    });
    return;
  }
  next();
};

/**
 * FG reject: everyone with approval rights, plus CREATOR (who can reject but not approve).
 * Must be used after authenticate middleware.
 */
export const requireRejectRights = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (req.user?.role === 'CREATOR') {
    next();
    return;
  }
  requireApprovalRights(req, res, next);
};

/**
 * Require ADMIN or BODY_APPROVER role to submit (approve) body articles.
 * Must be used after authenticate middleware.
 */
export const requireBodyApprovalRights = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (!req.user) {
    res.status(401).json({ success: false, error: 'Authentication required.', code: 'NOT_AUTHENTICATED' });
    return;
  }
  const role = String(req.user.role || '');
  if (role !== 'ADMIN' && role !== 'BODY_APPROVER') {
    res.status(403).json({
      success: false,
      error: 'Only Body Approver or Admin can approve body articles.',
      code: 'INSUFFICIENT_PERMISSIONS',
      userRole: role
    });
    return;
  }
  next();
};

/** Roles that can approve FG articles (same list as requireApprovalRights). */
const APPROVAL_ROLES = new Set(['ADMIN', 'APPROVER', 'CATEGORY_HEAD', 'SUB_DIVISION_HEAD', 'PO_COMMITTEE', 'PD']);

export type ArticleType = 'FG' | 'FABRIC' | 'GM';

/**
 * "Can't approve" access (Admin › Users › Article access, 2026-12-28): stored as FG_NO_APPROVE /
 * FABRIC_NO_APPROVE / GM_NO_APPROVE instead of the plain type. The user works like a Creator in
 * that area — opens it and edits values — but cannot approve, submit, reject or retry to SAP.
 */
export const noApproveValue = (type: ArticleType): string => `${type}_NO_APPROVE`;

/** Whether the user's article types include this area, with full or "can't approve" access. */
export const typesInclude = (types: string[] | null | undefined, type: ArticleType): boolean =>
  !!types && (types.includes(type) || types.includes(noApproveValue(type)));

/** ADMIN is never limited; "can't approve" wins if both values are ever stored. */
export const cannotApproveType = (user: Request['user'], type: ArticleType): boolean =>
  !!user && String(user.role) !== 'ADMIN' && (user.articleTypes ?? []).includes(noApproveValue(type));

/** Guards approve / submit / reject / SAP retry. Users without a "can't approve" type are not affected. */
export const blockCannotApprove = (...areas: ArticleType[]) => (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const area = areas.find((t) => cannotApproveType(req.user, t));
  if (area) {
    const label = area === 'FABRIC' ? 'Fabric' : area;
    res.status(403).json({
      success: false,
      error: `You can edit ${label} articles but not approve, submit or reject them.`,
      code: 'CANNOT_APPROVE',
    });
    return;
  }
  next();
};

/**
 * Article-type access from Admin › Users. A user with no article types keeps
 * today's role-only behaviour; otherwise only the picked types are allowed.
 * ADMIN is never restricted.
 */
export const hasArticleTypeAccess = (user: Request['user'], type: ArticleType): boolean => {
  if (!user) return false;
  if (String(user.role) === 'ADMIN') return true;
  const types = user.articleTypes ?? [];
  return types.length === 0 || typesInclude(types, type);
};

/** Blocks the list / approve endpoints of an article area the user's article types exclude. */
export const requireArticleType = (type: ArticleType) => (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (!req.user) {
    res.status(401).json({ success: false, error: 'Authentication required.', code: 'NOT_AUTHENTICATED' });
    return;
  }
  if (!hasArticleTypeAccess(req.user, type)) {
    const label = type === 'FG' ? 'FG' : type === 'FABRIC' ? 'Fabric' : 'GM';
    res.status(403).json({
      success: false,
      error: `You do not have access to ${label} articles.`,
      code: 'ARTICLE_TYPE_FORBIDDEN',
    });
    return;
  }
  next();
};

/**
 * Fabric SAP submit / delete: ADMIN, or an approver role whose article types
 * include FABRIC (the Fabric Approver role was retired 2026-10-28).
 * Must be used after authenticate middleware.
 */
export const requireFabricApprovalRights = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (!req.user) {
    res.status(401).json({ success: false, error: 'Authentication required.', code: 'NOT_AUTHENTICATED' });
    return;
  }
  const role = String(req.user.role || '');
  const approverWithFabricType = APPROVAL_ROLES.has(role) && (req.user.articleTypes ?? []).includes('FABRIC');
  if (role !== 'ADMIN' && !approverWithFabricType) {
    res.status(403).json({
      success: false,
      error: 'Only Admin or approvers with the Fabric Article type can submit fabric articles.',
      code: 'INSUFFICIENT_PERMISSIONS',
      userRole: role
    });
    return;
  }
  next();
};

/**
 * Require ADMIN, APPROVER, CATEGORY_HEAD, SUB_DIVISION_HEAD, PO_COMMITTEE, PD, or GM_APPROVER
 * to approve GM (FG Article) items. Must be used after authenticate middleware.
 */
export const requireGMApprovalRights = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (!req.user) {
    res.status(401).json({ success: false, error: 'Authentication required.', code: 'NOT_AUTHENTICATED' });
    return;
  }
  const role = String(req.user.role || '');
  if (role !== 'ADMIN' && role !== 'APPROVER' && role !== 'CATEGORY_HEAD' && role !== 'SUB_DIVISION_HEAD' && role !== 'PO_COMMITTEE' && role !== 'PD' && role !== 'GM_APPROVER') {
    res.status(403).json({
      success: false,
      error: 'You do not have permission to approve GM articles.',
      code: 'INSUFFICIENT_PERMISSIONS',
      userRole: role
    });
    return;
  }
  next();
};

/**
 * Require approval rights OR CREATOR — allows modifying already-created article
 * attributes without granting approve/reject permissions to creators.
 * Must be used after authenticate middleware.
 */
export const requireModifyRights = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (!req.user) {
    res.status(401).json({ success: false, error: 'Authentication required.', code: 'NOT_AUTHENTICATED' });
    return;
  }
  const role = String(req.user.role || '');
  if (role !== 'ADMIN' && role !== 'APPROVER' && role !== 'CATEGORY_HEAD' && role !== 'SUB_DIVISION_HEAD' && role !== 'PO_COMMITTEE' && role !== 'PD' && role !== 'CREATOR') {
    res.status(403).json({
      success: false,
      error: 'You do not have permission to modify articles.',
      code: 'INSUFFICIENT_PERMISSIONS',
      userRole: role
    });
    return;
  }
  next();
};

/**
 * GM Created page "Modify" (2026-12-08): the FG modify roles plus the GM roles.
 */
export const GM_MODIFY_ROLES = ['ADMIN', 'APPROVER', 'CATEGORY_HEAD', 'SUB_DIVISION_HEAD', 'PO_COMMITTEE', 'PD', 'CREATOR', 'GM_APPROVER', 'GM_CREATOR'];
export const requireGMModifyRights = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (!req.user) {
    res.status(401).json({ success: false, error: 'Authentication required.', code: 'NOT_AUTHENTICATED' });
    return;
  }
  const role = String(req.user.role || '');
  if (!GM_MODIFY_ROLES.includes(role)) {
    res.status(403).json({
      success: false,
      error: 'You do not have permission to modify GM articles.',
      code: 'INSUFFICIENT_PERMISSIONS',
      userRole: role
    });
    return;
  }
  next();
};

/**
 * Require PD or ADMIN — the only roles allowed to do the FINAL submit that
 * creates the article in SAP. Approvers hand off to PD via /send-to-pd.
 * Must be used after authenticate middleware.
 */
export const requirePd = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  if (!req.user) {
    res.status(401).json({ success: false, error: 'Authentication required.', code: 'NOT_AUTHENTICATED' });
    return;
  }
  const role = String(req.user.role || '');
  if (role !== 'ADMIN' && role !== 'PD') {
    res.status(403).json({
      success: false,
      error: 'Only PD or Admin can submit articles to SAP.',
      code: 'INSUFFICIENT_PERMISSIONS',
      userRole: role
    });
    return;
  }
  next();
};

/**
 * Require one of a specific set of roles (ADMIN is NOT auto-included — pass it
 * explicitly if it should be allowed). Must be used after authenticate middleware.
 */
export const requireRole = (...roles: string[]) => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({ success: false, error: 'Authentication required.', code: 'NOT_AUTHENTICATED' });
      return;
    }
    const role = String(req.user.role || '');
    if (!roles.includes(role)) {
      res.status(403).json({
        success: false,
        error: 'You do not have permission to access this resource.',
        code: 'INSUFFICIENT_PERMISSIONS',
        requiredRoles: roles,
        userRole: role,
      });
      return;
    }
    next();
  };
};

/**
 * Optional authentication - attach user if token present, but don't fail
 * Useful for endpoints that have different behavior for authenticated users
 */
export const optionalAuth = async (
  req: Request,
  res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const authHeader = req.headers.authorization;

    // If no token, just continue
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      next();
      return;
    }

    const token = authHeader.replace('Bearer ', '');

    // Try to verify token
    try {
      const decoded = jwt.verify(token, JWT_SECRET) as any;

      // Try to fetch user
      const userId = Number(decoded.id);
      const user = Number.isFinite(userId) ? await fetchAuthUserById(userId) : null;

      if (user && user.isActive) {
        req.user = {
          id: user.id,
          email: user.email,
          name: user.name,
          role: user.role,
          division: user.division,
          subDivision: user.subDivision,
          businessDivision: user.businessDivision,
          articleTypes: user.articleTypes ?? [],
        };
      }
    } catch (jwtError) {
      // Token invalid or expired - just continue without user
    }

    next();
  } catch (error) {
    // Any error - just continue without user
    next();
  }
};

/**
 * Check if user owns the resource
 * Useful for ensuring users can only access their own data
 */
export const requireOwnership = (resourceUserIdField: string = 'userId') => {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!req.user) {
      res.status(401).json({
        success: false,
        error: 'Authentication required.',
        code: 'NOT_AUTHENTICATED'
      });
      return;
    }

    // ADMIN can access any resource
    if (req.user.role === 'ADMIN') {
      next();
      return;
    }

    // Check if resource belongs to user
    const resourceUserId = req.params[resourceUserIdField] || req.body[resourceUserIdField];

    if (!resourceUserId) {
      res.status(400).json({
        success: false,
        error: 'Resource user ID not found.',
        code: 'MISSING_RESOURCE_ID'
      });
      return;
    }

    if (parseInt(resourceUserId) !== req.user.id) {
      res.status(403).json({
        success: false,
        error: 'You do not have permission to access this resource.',
        code: 'NOT_RESOURCE_OWNER'
      });
      return;
    }

    next();
  };
};
