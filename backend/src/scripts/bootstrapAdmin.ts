import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcrypt';
import dotenv from 'dotenv';
import { pool } from '../config/database.js';
import { validatePasswordStrength } from '../utils/passwordPolicy.js';

dotenv.config();

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const BCRYPT_ROUNDS = 12;

export interface BootstrapAdminConfig {
  email: string;
  name: string;
  password: string;
  employeeId: string;
  department: string;
  designation: string;
  forcePasswordReset: boolean;
}

export interface BootstrapAdminResult {
  created: boolean;
  reason?: string;
  email?: string;
  forcePasswordReset?: boolean;
}

export interface QueryExecutor {
  execute: (sql: string, params?: any[]) => Promise<[any, any]>;
}

export const parseBootstrapAdminEnv = (
  env: NodeJS.ProcessEnv = process.env
): BootstrapAdminConfig => {
  const missing: string[] = [];

  const email = env.BOOTSTRAP_ADMIN_EMAIL?.trim() ?? '';
  const name = env.BOOTSTRAP_ADMIN_NAME?.trim() ?? '';
  const password = env.BOOTSTRAP_ADMIN_PASSWORD ?? '';

  if (!email) missing.push('BOOTSTRAP_ADMIN_EMAIL');
  if (!name) missing.push('BOOTSTRAP_ADMIN_NAME');
  if (!password || password.trim().length === 0) missing.push('BOOTSTRAP_ADMIN_PASSWORD');

  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variable(s) for admin bootstrap: ${missing.join(', ')}`
    );
  }

  if (!EMAIL_REGEX.test(email)) {
    throw new Error('BOOTSTRAP_ADMIN_EMAIL must be a valid email address');
  }

  const strength = validatePasswordStrength(password);
  if (!strength.valid) {
    throw new Error(
      `BOOTSTRAP_ADMIN_PASSWORD does not meet minimum strength requirements: ${strength.errors.join('; ')}`
    );
  }

  const employeeId = env.BOOTSTRAP_ADMIN_EMPLOYEE_ID?.trim() || 'ADMIN001';
  const department = env.BOOTSTRAP_ADMIN_DEPARTMENT?.trim() || 'Administration';
  const designation = env.BOOTSTRAP_ADMIN_DESIGNATION?.trim() || 'System Admin';

  // Default to TRUE so temporary bootstrap passwords must be rotated on first login
  const temporaryPasswordEnv = env.BOOTSTRAP_ADMIN_TEMPORARY_PASSWORD?.trim().toLowerCase();
  const forcePasswordReset = temporaryPasswordEnv !== 'false';

  return {
    email,
    name,
    password,
    employeeId,
    department,
    designation,
    forcePasswordReset
  };
};

export const bootstrapAdmin = async (
  env: NodeJS.ProcessEnv = process.env,
  db: QueryExecutor = pool
): Promise<BootstrapAdminResult> => {
  const config = parseBootstrapAdminEnv(env);

  const [roleRows]: any = await db.execute(
    `SELECT id FROM roles WHERE name = 'SUPER_ADMIN' LIMIT 1`
  );
  if (!Array.isArray(roleRows) || roleRows.length === 0) {
    throw new Error('SUPER_ADMIN role not found in roles table. Ensure database/schema.sql has been imported.');
  }
  const superAdminRoleId = roleRows[0].id;

  const [existingSuperAdmins]: any = await db.execute(
    `SELECT id, email FROM faculty WHERE role_id = ? AND deleted = FALSE LIMIT 1`,
    [superAdminRoleId]
  );
  if (Array.isArray(existingSuperAdmins) && existingSuperAdmins.length > 0) {
    return {
      created: false,
      reason: 'SUPER_ADMIN account already exists; refusing to overwrite existing administrator',
      email: existingSuperAdmins[0].email
    };
  }

  const [existingByIdentity]: any = await db.execute(
    `SELECT id FROM faculty WHERE email = ? OR employee_id = ? LIMIT 1`,
    [config.email, config.employeeId]
  );
  if (Array.isArray(existingByIdentity) && existingByIdentity.length > 0) {
    throw new Error(
      'An account with the specified BOOTSTRAP_ADMIN_EMAIL or BOOTSTRAP_ADMIN_EMPLOYEE_ID already exists'
    );
  }

  const [facultyTypeRows]: any = await db.execute(
    `SELECT id FROM faculty_types WHERE active = TRUE ORDER BY id ASC LIMIT 1`
  );
  if (!Array.isArray(facultyTypeRows) || facultyTypeRows.length === 0) {
    throw new Error('No active faculty_types found. Ensure database/schema.sql has been imported.');
  }
  const facultyTypeId = facultyTypeRows[0].id;

  const passwordHash = await bcrypt.hash(config.password, BCRYPT_ROUNDS);

  await db.execute(
    `INSERT INTO faculty (
       employee_id,
       name,
       email,
       password_hash,
       role_id,
       faculty_type_id,
       department,
       designation,
       doj,
       approved,
       active,
       force_password_reset
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURDATE(), TRUE, TRUE, ?)`,
    [
      config.employeeId,
      config.name,
      config.email,
      passwordHash,
      superAdminRoleId,
      facultyTypeId,
      config.department,
      config.designation,
      config.forcePasswordReset
    ]
  );

  return {
    created: true,
    email: config.email,
    forcePasswordReset: config.forcePasswordReset
  };
};

const isDirectExecution = (): boolean => {
  if (!process.argv[1]) {
    return false;
  }
  return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
};

if (isDirectExecution()) {
  bootstrapAdmin()
    .then(async (result) => {
      if (result.created) {
        console.log(
          `✅ Bootstrapped SUPER_ADMIN account for ${result.email} (force_password_reset=${result.forcePasswordReset})`
        );
      } else {
        console.log(`ℹ️  Skipped admin bootstrap: ${result.reason}`);
      }
      await pool.end();
      process.exit(0);
    })
    .catch(async (error: any) => {
      console.error(`❌ Admin bootstrap failed: ${error?.message || error}`);
      await pool.end().catch(() => {});
      process.exit(1);
    });
}
