import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { pool } from '../config/database.js';

export interface AuthRequest extends Request {
  user?: {
    id: number;
    email: string;
    role: string;
    purpose?: string;
    forcePasswordReset?: boolean;
  };
}

export interface AuthStatusCacheEntry {
  active: boolean;
  deleted: boolean;
  approved: boolean;
  email: string;
  role: string;
  tokenVersion: number;
  expiresAt: number;
}

const DEFAULT_AUTH_STATUS_CACHE_TTL_MS = 30_000;
const DEFAULT_AUTH_STATUS_CACHE_MAX_SIZE = 2_000;

const authStatusCache = new Map<number, AuthStatusCacheEntry>();

const getAuthStatusCacheTtlMs = (): number => {
  const raw = process.env.AUTH_STATUS_CACHE_TTL_MS;
  if (!raw) {
    return DEFAULT_AUTH_STATUS_CACHE_TTL_MS;
  }
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_AUTH_STATUS_CACHE_TTL_MS;
};

const getAuthStatusCacheMaxSize = (): number => {
  const raw = process.env.AUTH_STATUS_CACHE_MAX_SIZE;
  if (!raw) {
    return DEFAULT_AUTH_STATUS_CACHE_MAX_SIZE;
  }
  const parsed = Math.floor(Number(raw));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_AUTH_STATUS_CACHE_MAX_SIZE;
};

const getCachedAuthStatus = (facultyId: number): AuthStatusCacheEntry | null => {
  const entry = authStatusCache.get(facultyId);
  if (!entry) {
    return null;
  }

  if (Date.now() >= entry.expiresAt) {
    authStatusCache.delete(facultyId);
    return null;
  }

  // Refresh LRU order on valid hit
  authStatusCache.delete(facultyId);
  authStatusCache.set(facultyId, entry);
  return entry;
};

const setCachedAuthStatus = (
  facultyId: number,
  status: Omit<AuthStatusCacheEntry, 'expiresAt'>
): void => {
  const maxSize = getAuthStatusCacheMaxSize();
  authStatusCache.delete(facultyId);

  while (authStatusCache.size >= maxSize) {
    const oldestKey = authStatusCache.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    authStatusCache.delete(oldestKey);
  }

  authStatusCache.set(facultyId, {
    ...status,
    expiresAt: Date.now() + getAuthStatusCacheTtlMs()
  });
};

export const invalidateAuthStatusCache = (
  facultyId: number | string | ReadonlyArray<number | string>
): void => {
  const ids = Array.isArray(facultyId) ? facultyId : [facultyId];
  for (const id of ids) {
    const normalizedId = Number(id);
    if (Number.isFinite(normalizedId)) {
      authStatusCache.delete(normalizedId);
    }
  }
};

export const clearAuthStatusCache = (): void => {
  authStatusCache.clear();
};

export const getAuthStatusCacheSize = (): number => {
  return authStatusCache.size;
};

const createAuthenticateMiddleware = (options: { allowPasswordResetToken: boolean }) => {
  return async (req: AuthRequest, res: Response, next: NextFunction) => {
    const token = req.headers.authorization?.split(' ')[1];
    
    if (!token) {
      console.log('❌ No token provided');
      return res.status(401).json({ error: 'No token provided' });
    }

    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET!) as any;
      const isPasswordResetToken =
        decoded?.purpose === 'password_reset' || decoded?.forcePasswordReset === true;

      if (isPasswordResetToken && !options.allowPasswordResetToken) {
        console.log('❌ Password reset required before accessing protected routes');
        return res.status(403).json({
          error: 'Password reset required',
          code: 'PASSWORD_RESET_REQUIRED'
        });
      }

      const facultyId = Number(decoded?.id);
      const tokenVersion = decoded?.tokenVersion;

      if (!Number.isFinite(facultyId)) {
        console.log('❌ Invalid token subject');
        return res.status(401).json({ error: 'Invalid token' });
      }

      if (typeof tokenVersion !== 'number' || !Number.isInteger(tokenVersion) || tokenVersion < 1) {
        console.log('❌ Token missing valid tokenVersion');
        return res.status(401).json({ error: 'Token revoked or expired' });
      }

      const cachedStatus = getCachedAuthStatus(facultyId);

      let status: Omit<AuthStatusCacheEntry, 'expiresAt'> | null = cachedStatus;

      if (!status) {
        const [users]: any = await pool.execute(
          'SELECT f.id, f.email, f.active, f.deleted, f.approved, f.token_version, r.name AS role_name FROM faculty f JOIN roles r ON f.role_id = r.id WHERE f.id = ?',
          [facultyId]
        );

        if (users.length === 0) {
          console.log('❌ User account inactive, deleted, or not approved');
          return res.status(401).json({ error: 'Account deactivated or removed' });
        }

        status = {
          active: Boolean(users[0].active),
          deleted: Boolean(users[0].deleted),
          approved: Boolean(users[0].approved),
          email: users[0].email ?? decoded.email,
          role: String(users[0].role_name || users[0].role || decoded.role || ''),
          tokenVersion: Number(users[0].token_version ?? 1)
        };

        setCachedAuthStatus(facultyId, status);
      }

      if (!status.active || status.deleted || !status.approved) {
        console.log('❌ User account inactive, deleted, or not approved');
        return res.status(401).json({ error: 'Account deactivated or removed' });
      }

      if (status.tokenVersion !== tokenVersion) {
        console.log('❌ Token version mismatch (session revoked)');
        return res.status(401).json({ error: 'Session revoked. Please log in again.' });
      }

      req.user = {
        ...decoded,
        id: facultyId,
        email: status.email,
        role: status.role
      };
      console.log('✅ User authenticated:', req.user!.email, 'Role:', req.user!.role);
      next();
    } catch (error) {
      console.error('❌ Authentication error:', error);
      return res.status(401).json({ error: 'Invalid token' });
    }
  };
};

export const authenticate = createAuthenticateMiddleware({ allowPasswordResetToken: false });
export const authenticatePasswordChange = createAuthenticateMiddleware({ allowPasswordResetToken: true });

export const authorize = (...roles: string[]) => {
  return (req: AuthRequest, res: Response, next: NextFunction) => {
    if (!req.user) {
      console.log('❌ Unauthorized: No user in request');
      return res.status(403).json({ error: 'Access denied' });
    }
    if (!roles.includes(req.user.role)) {
      console.log(`❌ Forbidden: User role '${req.user.role}' not in allowed roles:`, roles);
      return res.status(403).json({ error: 'Access denied' });
    }
    console.log(`✅ Authorization passed for role: ${req.user.role}`);
    next();
  };
};
