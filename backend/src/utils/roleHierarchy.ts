import type { PoolConnection } from 'mysql2/promise';

export const ROLE_RANK: Readonly<Record<string, number>> = {
  FACULTY: 1,
  HOD: 2,
  ADMIN: 3,
  SUPER_ADMIN: 4,
};

export interface TargetUserRoleInfo {
  id: number;
  role_id: number;
  role_name: string;
  faculty_type_id: number | null;
  approved: boolean;
  active: boolean;
  deleted: boolean;
  email: string;
  name: string;
  department: string | null;
  designation: string | null;
}

export const normalizeRole = (role: unknown): string => {
  return typeof role === 'string' ? role.trim().toUpperCase() : '';
};

export const getRoleRank = (role: unknown): number => {
  const normalized = normalizeRole(role);
  return ROLE_RANK[normalized] ?? 0;
};

export const isSuperAdmin = (role: unknown): boolean => {
  return normalizeRole(role) === 'SUPER_ADMIN';
};

/**
 * Returns true if a caller with `callerRole` is permitted to assign `requestedRole`.
 * - SUPER_ADMIN may assign any valid role.
 * - Non-SUPER_ADMIN callers (e.g. ADMIN) may only assign roles strictly lower than their own rank.
 */
export const canAssignRole = (callerRole: unknown, requestedRole: unknown): boolean => {
  const callerRank = getRoleRank(callerRole);
  const targetRank = getRoleRank(requestedRole);
  if (callerRank === 0 || targetRank === 0) {
    return false;
  }
  if (isSuperAdmin(callerRole)) {
    return true;
  }
  return callerRank > targetRank;
};

/**
 * Returns true if a caller with `callerRole` is permitted to mutate/manage an existing
 * account whose current role is `targetCurrentRole`.
 * - SUPER_ADMIN may manage any valid role (self-modification/deletion checked separately).
 * - Non-SUPER_ADMIN callers (e.g. ADMIN) may only manage accounts strictly lower than their own rank.
 */
export const canManageTargetRole = (callerRole: unknown, targetCurrentRole: unknown): boolean => {
  const callerRank = getRoleRank(callerRole);
  const targetRank = getRoleRank(targetCurrentRole);
  if (callerRank === 0 || targetRank === 0) {
    return false;
  }
  if (isSuperAdmin(callerRole)) {
    return true;
  }
  return callerRank > targetRank;
};

export const isSameUser = (
  callerId: number | string | undefined,
  targetId: number | string | undefined
): boolean => {
  if (callerId === undefined || targetId === undefined) {
    return false;
  }
  const normalizedCallerId = Number(callerId);
  const normalizedTargetId = Number(targetId);
  if (!Number.isFinite(normalizedCallerId) || !Number.isFinite(normalizedTargetId)) {
    return false;
  }
  return normalizedCallerId === normalizedTargetId;
};

/**
 * Queries the caller's live role from the database inside the active transaction,
 * rather than trusting a potentially stale JWT role claim.
 */
export const getCallerLiveRole = async (
  connection: PoolConnection,
  callerId: number | string | undefined
): Promise<string | null> => {
  if (callerId === undefined || callerId === null) {
    return null;
  }
  const [rows]: any = await connection.execute(
    `SELECT r.name as role_name
     FROM faculty f
     JOIN roles r ON f.role_id = r.id
     WHERE f.id = ? AND f.active = TRUE AND f.deleted = FALSE AND f.approved = TRUE`,
    [callerId]
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    return null;
  }
  const roleName = normalizeRole(rows[0].role_name);
  return getRoleRank(roleName) > 0 ? roleName : null;
};

/**
 * Loads an existing target user's current role and metadata from the database
 * inside the active transaction.
 */
export const getTargetUserWithRole = async (
  connection: PoolConnection,
  targetId: number | string,
  options?: { forUpdate?: boolean }
): Promise<TargetUserRoleInfo | null> => {
  const lockClause = options?.forUpdate ? ' FOR UPDATE' : '';
  const [rows]: any = await connection.execute(
    `SELECT f.id, f.role_id, f.faculty_type_id, f.approved, f.active, f.deleted, f.email, f.name, f.department, f.designation, r.name as role_name
     FROM faculty f
     JOIN roles r ON f.role_id = r.id
     WHERE f.id = ?${lockClause}`,
    [targetId]
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    return null;
  }
  const row = rows[0];
  return {
    id: Number(row.id),
    role_id: Number(row.role_id),
    role_name: normalizeRole(row.role_name),
    faculty_type_id: row.faculty_type_id !== undefined && row.faculty_type_id !== null ? Number(row.faculty_type_id) : null,
    approved: Boolean(row.approved),
    active: Boolean(row.active),
    deleted: Boolean(row.deleted),
    email: row.email,
    name: row.name,
    department: row.department ?? null,
    designation: row.designation ?? null,
  };
};
